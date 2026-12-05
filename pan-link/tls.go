package link

// The HTTPS link (board 1247, the owner Dec 5): a second way for a device to reach the hub,
// beside WireGuard, for networks where WireGuard is blocked or not allowed (mainland China,
// docs/research/CHINA.md). It is plain TLS 1.3 from the device straight to the hub on a high
// TCP port: only the app's own traffic to its own hub, no system VPN, no relay of ours.
//
// Trust both ways comes from pairing, never from an address or a certificate authority:
//   - the hub has its own self-signed certificate; the pairing code carries the SHA-256 of
//     its public key (the pin) and the device accepts nothing else;
//   - each device has its own key and self-signed certificate and presents it on every
//     connection; the hub knows the device by that key's pin, the way WireGuard knows it by
//     its tunnel address. Requests reach PAN with the same identity headers as the tunnel's.
//
// A device pairs over HTTPS with the code's one time key (POST /.pan-link/tls-finish), or,
// already paired over WireGuard, adds its HTTPS key through the tunnel (POST
// /.pan-link/tls-key) and can then switch back and forth with no new code.

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// DefaultTLSPort is the hub's HTTPS link port: high, and next to the WireGuard one.
const DefaultTLSPort = 41721

// NewTLSCert makes a key and a self-signed certificate (ECDSA P-256, 20 years). Nothing
// checks its names or dates: it is trusted only by its pin.
func NewTLSCert(commonName string) (certPEM, keyPEM string, err error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", "", err
	}
	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	tpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: commonName},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().AddDate(20, 0, 0),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return "", "", err
	}
	kb, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return "", "", err
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb})), nil
}

// PinOf is a certificate's pin: base64url of the SHA-256 of its public key (SPKI), so a
// certificate made again for the same key keeps its pin.
func PinOf(c *x509.Certificate) string {
	h := sha256.Sum256(c.RawSubjectPublicKeyInfo)
	return base64.RawURLEncoding.EncodeToString(h[:])
}

func pinOfPEM(certPEM string) (string, error) {
	b, _ := pem.Decode([]byte(certPEM))
	if b == nil {
		return "", errors.New("no certificate")
	}
	c, err := x509.ParseCertificate(b.Bytes)
	if err != nil {
		return "", err
	}
	return PinOf(c), nil
}

func validPin(p string) bool {
	b, err := base64.RawURLEncoding.DecodeString(p)
	return err == nil && len(b) == sha256.Size
}

// ensureTLS gives a hub its HTTPS certificate when it has none. True when it made one.
func (st *HubState) ensureTLS() (bool, error) {
	if st.TLSCert != "" && st.TLSKey != "" {
		return false, nil
	}
	c, k, err := NewTLSCert("pan-link hub")
	if err != nil {
		return false, err
	}
	st.TLSCert, st.TLSKey = c, k
	return true, nil
}

// EnableTLS turns the HTTPS link on for this hub on port (DefaultTLSPort when 0): it makes
// the certificate if needed, and pairing codes carry the pin and port from now on.
func (h *Hub) EnableTLS(port int) error {
	if port <= 0 {
		port = DefaultTLSPort
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	made, err := h.state.ensureTLS()
	if err == nil && made {
		err = h.save()
	}
	if err != nil {
		return err
	}
	h.TLSPort = port
	return h.loadTLSLocked()
}

// loadTLSLocked reads the hub's certificate (and the next one, during a rotation) from the
// state into the fields the handshake and the answers use. Caller holds h.mu.
func (h *Hub) loadTLSLocked() error {
	cert, err := tls.X509KeyPair([]byte(h.state.TLSCert), []byte(h.state.TLSKey))
	if err != nil {
		return err
	}
	pin, err := pinOfPEM(h.state.TLSCert)
	if err != nil {
		return err
	}
	next := ""
	if h.state.TLSNextCert != "" {
		if next, err = pinOfPEM(h.state.TLSNextCert); err != nil {
			return err
		}
	}
	h.tlsCert, h.tlsPin, h.tlsNextPin = &cert, pin, next
	return nil
}

// TLSPin is the hub certificate's pin ("" while the HTTPS link is off).
func (h *Hub) TLSPin() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.tlsPin
}

// TLSConfig is the hub's TLS: 1.3 only, and every client must show a certificate (which
// the handler then looks up by pin; an unknown one may only pair). The certificate is read
// at each handshake, so a rotation (tlsrotate.go) needs no restart.
func (h *Hub) TLSConfig() (*tls.Config, error) {
	h.mu.Lock()
	ok := h.tlsCert != nil
	h.mu.Unlock()
	if !ok {
		return nil, errors.New("the https link is off on this hub")
	}
	return &tls.Config{MinVersion: tls.VersionTLS13, ClientAuth: tls.RequireAnyClientCert,
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			h.mu.Lock()
			defer h.mu.Unlock()
			return h.tlsCert, nil
		}}, nil
}

func (h *Hub) lookupPin(pin string) (Device, bool) {
	if pin == "" {
		return Device{}, false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, d := range h.devices {
		if d.TLSPin == pin {
			return d, true
		}
	}
	return Device{}, false
}

// SetTLSPin gives a paired device its HTTPS key (or takes it away with ""). A key already
// held by another device is refused.
func (h *Hub) SetTLSPin(id, pin string) (Device, error) {
	if pin != "" && !validPin(pin) {
		return Device{}, errors.New("bad pin")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	var found netip.Addr
	for ip, d := range h.devices {
		if d.TLSPin == pin && pin != "" && d.ID != id {
			return Device{}, errors.New("key already paired")
		}
		if d.ID == id {
			found = ip
		}
	}
	if !found.IsValid() {
		return Device{}, errors.New("no such device")
	}
	d := h.devices[found]
	d.TLSPin = pin
	h.devices[found] = d
	return d, h.save()
}

// claimPairingTLS finishes a pairing over HTTPS: the device proves it holds the code by
// sending the one time key's public half (as WireGuard proves it by holding the private half).
func (h *Hub) claimPairingTLS(oneTimePub, permanentPub, name, pin string) (Device, string, error) {
	if !validPin(pin) {
		return Device{}, "", errors.New("bad device certificate")
	}
	if _, ok := h.lookupPin(pin); ok {
		return Device{}, "", errors.New("key already paired")
	}
	h.mu.Lock()
	var from netip.Addr
	for ip, p := range h.pending {
		if p.oneTimePub == oneTimePub && oneTimePub != "" {
			from = ip
		}
	}
	h.mu.Unlock()
	if !from.IsValid() {
		return Device{}, "", errors.New("no pairing in progress for this code")
	}
	d, oneTime, _, err := h.claimPairing(from, permanentPub, name, "")
	if err != nil {
		return Device{}, "", err
	}
	d.TLSPin = pin
	return d, oneTime, nil
}

type ctxDevice struct{}

// TLSHandler is what devices reach over the HTTPS link: the same rules as TunnelHandler,
// with the device known by its certificate's pin instead of its tunnel address.
func (h *Hub) TLSHandler() http.Handler {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(h.backend)
			r.Out.Host = r.In.Host
			r.Out.Header.Del(HeaderDevice)
			r.Out.Header.Del(HeaderDeviceName)
			r.Out.Header.Del(HeaderSecret)
			if d, ok := r.In.Context().Value(ctxDevice{}).(Device); ok {
				r.Out.Header.Set(HeaderDevice, d.ID)
				r.Out.Header.Set(HeaderDeviceName, d.Name)
				r.Out.Header.Set(HeaderSecret, h.state.Secret)
			}
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pin := ""
		if r.TLS != nil && len(r.TLS.PeerCertificates) > 0 {
			pin = PinOf(r.TLS.PeerCertificates[0])
		}
		dev, paired := h.lookupPin(pin)
		switch {
		case r.URL.Path == "/.pan-link/ping":
			writeJSON(w, 200, map[string]any{"ok": true, "paired": paired, "via": "https"})
		case r.URL.Path == "/.pan-link/record" && r.Method == http.MethodGet && paired:
			writeJSON(w, 200, h.RecordInfo())
		case r.URL.Path == "/.pan-link/tls-finish" && r.Method == http.MethodPost && !paired && pin != "":
			var body struct {
				OneTime   string `json:"one_time"`        // the code's one time key, public half
				Secret    string `json:"one_time_secret"` // or its private half, as the code carries it
				PublicKey string `json:"public_key"`      // the device's own WireGuard key (kept for a later switch)
				Name      string `json:"name"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad request"})
				return
			}
			// A device with no WireGuard in it (the China edition) sends the code's own secret,
			// which only goes back to the hub that made it, over the pinned connection, and no
			// WireGuard key: it gets one nobody holds, so the tunnel is closed to it.
			if body.OneTime == "" && body.Secret != "" {
				if pub, err := PublicKey(b64urlOrStd(body.Secret)); err == nil {
					body.OneTime = pub
				}
			}
			if body.PublicKey == "" {
				if _, pub, err := GenerateKey(); err == nil {
					body.PublicKey = pub
				}
			}
			d, oneTime, err := h.claimPairingTLS(body.OneTime, body.PublicKey, body.Name, pin)
			if err != nil {
				writeJSON(w, 409, map[string]string{"error": err.Error()})
				return
			}
			writeJSON(w, 200, map[string]any{"device_id": d.ID, "name": d.Name, "record": h.RecordInfo()})
			go func() {
				if err := h.commitPairing(d, oneTime); err != nil && h.OnError != nil {
					h.OnError(fmt.Errorf("pairing %s over https: %w", d.ID, err))
				}
			}()
		case r.URL.Path == "/.pan-link/tls-info" && r.Method == http.MethodGet && paired:
			h.serveTLSInfo(w, r, dev) // addresses, pins, record keys (tlsrotate.go)
		case r.URL.Path == "/.pan-link/tls-key" && r.Method == http.MethodPost && paired:
			// A paired device replaces its own key (rotation); the old one stops working.
			h.serveTLSKey(w, r, dev)
		case strings.HasPrefix(r.URL.Path, "/.pan-link/"):
			http.Error(w, "not allowed", http.StatusForbidden)
		case paired && !allows(dev.Allow, r):
			h.noteRefused(dev, r)
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "this device is limited and may not send " + r.Method + " " + r.URL.EscapedPath()})
		case paired:
			proxy.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxDevice{}, dev)))
		default:
			http.Error(w, "unknown device", http.StatusForbidden)
		}
	})
}

// serveTLSKey is the tunnel's POST /.pan-link/tls-key: a device paired over WireGuard gives
// the pin of its HTTPS key, and gets the hub's pin and port back, so it can switch later.
func (h *Hub) serveTLSKey(w http.ResponseWriter, r *http.Request, dev Device) {
	if h.TLSPin() == "" {
		writeJSON(w, 404, map[string]string{"error": "the https link is off on this hub"})
		return
	}
	var body struct {
		Pin string `json:"pin"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body); err != nil {
		writeJSON(w, 400, map[string]string{"error": "bad request"})
		return
	}
	if _, err := h.SetTLSPin(dev.ID, body.Pin); err != nil {
		writeJSON(w, 409, map[string]string{"error": err.Error()})
		return
	}
	// The hub's addresses, pins and address record keys come along (tls-info's answer), so
	// a device switching over needs nothing else.
	info := h.tlsInfo()
	info["ok"] = true
	writeJSON(w, 200, info)
}

// ServeTLS answers the HTTPS link on ln (a TCP listener on the TLS port).
func (h *Hub) ServeTLS(ln net.Listener) error {
	cfg, err := h.TLSConfig()
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: h.TLSHandler(), TLSConfig: cfg, ReadHeaderTimeout: 15 * time.Second}
	return srv.ServeTLS(ln, "", "")
}

// ---- The device's side (the PC client and tests; the phone has its own in the app) ----

// ClientTLSConfig is a device's TLS for its hub: its own certificate, and the hub's pin as
// the only thing trusted.
func ClientTLSConfig(certPEM, keyPEM, hubPin string) (*tls.Config, error) {
	return ClientTLSConfigPins(certPEM, keyPEM, hubPin)
}

// ClientTLSConfigPins trusts any of the hub pins given: during a hub certificate rotation
// (tlsrotate.go) a device holds the current one and the next.
func ClientTLSConfigPins(certPEM, keyPEM string, hubPins ...string) (*tls.Config, error) {
	cert, err := tls.X509KeyPair([]byte(certPEM), []byte(keyPEM))
	if err != nil {
		return nil, err
	}
	return &tls.Config{
		Certificates: []tls.Certificate{cert},
		MinVersion:   tls.VersionTLS13,
		// The hub's certificate is self-signed: no name or authority check, only the pin.
		InsecureSkipVerify: true,
		VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
			if len(raw) == 0 {
				return errors.New("hub sent no certificate")
			}
			c, err := x509.ParseCertificate(raw[0])
			if err != nil {
				return err
			}
			got := PinOf(c)
			for _, p := range hubPins {
				if p != "" && p == got {
					return nil
				}
			}
			return errors.New("this is not your hub (its certificate does not match the pairing)")
		},
	}, nil
}

// TLSAddrs are the hub's HTTPS addresses: its link addresses with the TLS port, IPv6 first
// (in China IPv6 is the usual way into a home, docs/research/CHINA.md).
func TLSAddrs(endpoints []string, port int) []string {
	var v6, v4 []string
	seen := map[string]bool{}
	for _, e := range endpoints {
		ap, err := netip.ParseAddrPort(e)
		if err != nil {
			continue
		}
		a := netip.AddrPortFrom(ap.Addr().Unmap(), uint16(port)).String()
		if seen[a] {
			continue
		}
		seen[a] = true
		if ap.Addr().Unmap().Is6() {
			v6 = append(v6, a)
		} else {
			v4 = append(v4, a)
		}
	}
	return append(v6, v4...)
}

// DialFirst opens a TLS connection to whichever address answers first; the others are
// dropped. IPv6 addresses get a 150 ms head start, the way browsers do it.
func DialFirst(ctx context.Context, addrs []string, cfg *tls.Config, timeout time.Duration) (*tls.Conn, string, error) {
	if len(addrs) == 0 {
		return nil, "", errors.New("no hub address")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	type res struct {
		c    *tls.Conn
		addr string
		err  error
	}
	out := make(chan res, len(addrs))
	for i, a := range addrs {
		go func(i int, a string) {
			if i > 0 {
				select {
				case <-time.After(time.Duration(i) * 150 * time.Millisecond):
				case <-ctx.Done():
					out <- res{err: ctx.Err()}
					return
				}
			}
			d := tls.Dialer{Config: cfg, NetDialer: &net.Dialer{Timeout: timeout}}
			c, err := d.DialContext(ctx, "tcp", a)
			if err != nil {
				out <- res{err: err, addr: a}
				return
			}
			out <- res{c: c.(*tls.Conn), addr: a}
		}(i, a)
	}
	var errs []string
	for range addrs {
		r := <-out
		if r.err == nil {
			cancel()
			go func(left int) { // close any later winner
				for ; left > 0; left-- {
					if x := <-out; x.c != nil {
						x.c.Close()
					}
				}
			}(len(addrs) - 1 - len(errs))
			return r.c, r.addr, nil
		}
		errs = append(errs, r.err.Error())
	}
	sort.Strings(errs)
	return nil, "", fmt.Errorf("no hub address answered: %s", strings.Join(errs, "; "))
}

// PairTLS pairs a device over the HTTPS link with a pairing code that carries the hub's pin
// and port. The device gets a WireGuard key too, so it can switch to WireGuard later.
func PairTLS(ctx context.Context, uri, name string) (*ClientState, error) {
	info, err := ParsePairURI(uri)
	if err != nil {
		return nil, err
	}
	if info.TLSPin == "" || info.TLSPort == 0 {
		return nil, errors.New("this pairing code is from a hub without the https link")
	}
	if time.Now().After(info.Expires) {
		return nil, errors.New("this pairing code has expired; make a new one on the computer")
	}
	priv, pub, err := GenerateKey()
	if err != nil {
		return nil, err
	}
	oneTimePub, err := PublicKey(info.OneTime)
	if err != nil {
		return nil, err
	}
	certPEM, keyPEM, err := NewTLSCert("pan-link device")
	if err != nil {
		return nil, err
	}
	cfg, err := ClientTLSConfig(certPEM, keyPEM, info.TLSPin)
	if err != nil {
		return nil, err
	}
	addrs := TLSAddrs(info.Endpoints, info.TLSPort)
	c, addr, err := DialFirst(ctx, addrs, cfg, 10*time.Second)
	if err != nil {
		return nil, fmt.Errorf("could not reach the computer over https: %w", err)
	}
	body, _ := json.Marshal(map[string]string{"one_time": oneTimePub, "public_key": pub, "name": name})
	tr := &http.Transport{DialTLSContext: func(context.Context, string, string) (net.Conn, error) { return c, nil }}
	defer tr.CloseIdleConnections()
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://"+addr+"/.pan-link/tls-finish", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Transport: tr, Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var out struct {
		DeviceID string     `json:"device_id"`
		Name     string     `json:"name"`
		Record   RecordInfo `json:"record"`
		Error    string     `json:"error"`
	}
	json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&out)
	if resp.StatusCode != 200 || out.DeviceID == "" {
		return nil, fmt.Errorf("the computer refused pairing: %s", out.Error)
	}
	st := &ClientState{PrivateKey: priv, HubKey: info.HubKey, HubIP: info.HubIP, DeviceIP: info.DeviceIP,
		Endpoints: info.Endpoints, DeviceID: out.DeviceID, Name: out.Name, HubName: info.HubName,
		TLSCert: certPEM, TLSKey: keyPEM, HubTLSPin: info.TLSPin, TLSPort: info.TLSPort, Mode: ModeHTTPS}
	st.setRecordInfo(out.Record)
	return st, nil
}

// The link modes a device can be in.
const (
	ModeWireGuard = "wireguard"
	ModeHTTPS     = "https"
)

// TLSProxy is a device's local port over the HTTPS link: plain connections from apps on
// this device go to the hub inside TLS, one TLS connection each. The address that answered
// last is tried first next time; when it fails, all are tried again.
type TLSProxy struct {
	Addrs  func() []string
	Config *tls.Config
	Log    func(string)

	mu   sync.Mutex
	last string
}

func (p *TLSProxy) order() []string {
	all := p.Addrs()
	p.mu.Lock()
	last := p.last
	p.mu.Unlock()
	if last == "" {
		return all
	}
	out := []string{last}
	for _, a := range all {
		if a != last {
			out = append(out, a)
		}
	}
	return out
}

// Via is the hub address the last connection used.
func (p *TLSProxy) Via() string { p.mu.Lock(); defer p.mu.Unlock(); return p.last }

// Serve pipes every connection on ln to the hub. It returns when ln closes.
func (p *TLSProxy) Serve(ln net.Listener) error {
	for {
		c, err := ln.Accept()
		if err != nil {
			return err
		}
		go p.pipe(c)
	}
}

func (p *TLSProxy) pipe(c net.Conn) {
	defer c.Close()
	addrs := p.order()
	// The address that worked last time goes alone first; a stale one costs one try.
	var hub *tls.Conn
	var addr string
	var err error
	if len(addrs) > 1 {
		hub, addr, err = DialFirst(context.Background(), addrs[:1], p.Config, 3*time.Second)
	}
	if hub == nil {
		hub, addr, err = DialFirst(context.Background(), addrs, p.Config, 10*time.Second)
	}
	if err != nil {
		if p.Log != nil {
			p.Log("https link: " + err.Error())
		}
		return
	}
	p.mu.Lock()
	p.last = addr
	p.mu.Unlock()
	defer hub.Close()
	done := make(chan struct{}, 2)
	go func() { io.Copy(hub, c); hub.CloseWrite(); done <- struct{}{} }()
	go func() { io.Copy(c, hub); done <- struct{}{} }()
	<-done
}

// PortOf is the port in a "host:port" address, or 0.
func PortOf(a string) int {
	_, p, err := net.SplitHostPort(a)
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(p)
	return n
}

// b64urlOrStd takes a key in either base64 alphabet (the pairing code carries URL-safe).
func b64urlOrStd(k string) string {
	if std, err := b64url2std(k); err == nil {
		return std
	}
	return k
}
