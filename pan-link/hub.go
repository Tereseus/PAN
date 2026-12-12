package link

import (
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// Header names the hub adds before a request reaches PAN. PAN trusts them only when the
// secret matches, which only pan-link and PAN know (it lives in PAN's data folder).
const (
	HeaderDevice     = "X-PAN-Device"
	HeaderDeviceName = "X-PAN-Device-Name"
	HeaderSecret     = "X-PAN-Link-Secret"
)

// DefaultPairTTL is how long a pairing QR works.
const DefaultPairTTL = 10 * time.Minute

type pendingPair struct {
	oneTimePub string
	name       string
	expires    time.Time
	allow      []string // the device's limits from its first request (allow.go)
	pskSeed    string   // half of the device's preshared key, shown only in the QR (psk.go)
	kind       string   // "" or KindFriend (friend.go)
}

// Hub forwards tunnel traffic to PAN on the computer itself, says which device sent it,
// and pairs new devices.
type Hub struct {
	link      *Link
	backend   *url.URL
	state     *HubState
	statePath string // "" keeps state in memory only (tests)
	hubPub    string

	// Endpoints returns the addresses a new device should try, best first. Set by the
	// program (home address, public address with an opened port, IPv6).
	Endpoints func() []string
	// OnError hears about failures that happen after an answer was sent (optional).
	OnError func(error)
	// OnPunch hears when the hub starts punching toward a device's outside addresses
	// (punch.go), for the log (optional).
	OnPunch func(d Device, addrs []string)
	// OnPSK hears what happens to a device's preshared key (psk.go), for the log (optional).
	// The key itself is never in it.
	OnPSK func(d Device, note string)
	punch punchBook
	// Relays and RelayClient are where PublishAddresses puts the address record
	// (record.go). nil means DefaultRelays and a client with a 20 s limit.
	Relays      []string
	RelayClient *http.Client
	now         func() time.Time

	mu      sync.Mutex
	devices map[netip.Addr]Device
	pending map[netip.Addr]pendingPair

	endpointsPath string            // device addresses kept across restarts ("" = not kept)
	remembered    map[string]string // device id -> address, as last written
	kickKeys      []string          // devices to reach out to once Serve is listening

	refused map[string]bool // limited requests already reported (device, method, path)

	pskSwitch map[string]time.Time // device id -> when its preshared key changed, on trial (psk.go)
	pskTrial  time.Duration        // how long a new preshared key has to show a handshake

	recMu    sync.Mutex // one PublishAddresses at a time; guards the fields below
	recLast  string     // secret and addresses of the last published record
	recAt    time.Time  // when it went out
	recSeq   uint64     // its sequence number
	recCount int        // how many addresses it held

	// The HTTPS link (tls.go): its TCP port and the pin of the hub's certificate; 0 and ""
	// while it is off. Set by EnableTLS.
	TLSPort    int
	tlsPin     string
	tlsNextPin string           // the next certificate's pin during a rotation (tlsrotate.go), else ""
	tlsCert    *tls.Certificate // what the handshake shows; guarded by mu

	letterURL    *url.URL // where friends' letters go (friend.go); nil: refused. Guarded by mu
	letterSecret string
}

// NewHub wraps a running link and loads the paired devices into it. backend is PAN on
// this computer, for example "http://127.0.0.1:7777". Devices with an address saved by
// RememberEndpoints get it back, and Serve reaches out to them first.
func NewHub(l *Link, backend string, st *HubState, statePath string) (*Hub, error) {
	u, err := url.Parse(backend)
	if err != nil {
		return nil, err
	}
	if st.Secret == "" {
		return nil, errors.New("empty link secret")
	}
	pub, err := PublicKey(st.PrivateKey)
	if err != nil {
		return nil, err
	}
	h := &Hub{link: l, backend: u, state: st, statePath: statePath, hubPub: pub,
		Endpoints: func() []string { return nil }, now: time.Now,
		devices: map[netip.Addr]Device{}, pending: map[netip.Addr]pendingPair{},
		pskSwitch: map[string]time.Time{}, pskTrial: PSKTrial}
	if statePath != "" {
		h.endpointsPath = endpointsFile(statePath)
	}
	// A hub set up before address records gets their keys now.
	if st.ensureRecordKeys() && statePath != "" {
		if err := st.Save(statePath); err != nil {
			return nil, err
		}
	}
	h.remembered = loadEndpoints(h.endpointsPath)
	for _, d := range st.Devices {
		p := Peer{PublicKey: d.PublicKey, TunnelIP: d.TunnelIP, PresharedKey: d.PSK}
		if ep, err := netip.ParseAddrPort(h.remembered[d.ID]); err == nil {
			p.Endpoint = ep.String()
		}
		err := l.AddPeer(p)
		if err != nil && p.Endpoint != "" {
			p.Endpoint = "" // a bad saved address must never keep the hub from starting
			err = l.AddPeer(p)
		}
		if err != nil {
			return nil, fmt.Errorf("device %s: %w", d.ID, err)
		}
		if p.Endpoint != "" {
			h.kickKeys = append(h.kickKeys, d.PublicKey)
		}
		h.devices[d.TunnelIP] = d
	}
	return h, nil
}

// RememberEndpoints saves the address each device last used (link-endpoints.json next to
// link.json), so that after a restart the hub can reach out first. The program calls it
// every few seconds and when it stops; it writes only when something changed.
func (h *Hub) RememberEndpoints() error {
	if h.endpointsPath == "" {
		return nil
	}
	eps, err := h.link.peerEndpoints()
	if err != nil {
		return err
	}
	cur := map[string]string{}
	h.mu.Lock()
	for _, d := range h.devices {
		if pub, err := keyHex(d.PublicKey); err == nil && eps[pub] != "" {
			cur[d.ID] = eps[pub]
		}
	}
	same := maps.Equal(cur, h.remembered)
	h.mu.Unlock()
	if same {
		return nil
	}
	if err := saveEndpoints(h.endpointsPath, cur); err != nil {
		return err
	}
	h.mu.Lock()
	h.remembered = cur
	h.mu.Unlock()
	return nil
}

func (h *Hub) save() error {
	h.state.Devices = h.state.Devices[:0]
	for _, d := range h.devices {
		h.state.Devices = append(h.state.Devices, d)
	}
	sort.Slice(h.state.Devices, func(i, j int) bool {
		return h.state.Devices[i].TunnelIP.Less(h.state.Devices[j].TunnelIP)
	})
	if h.statePath == "" {
		return nil
	}
	return h.state.Save(h.statePath)
}

// nextIP finds a free tunnel address after the hub's. Caller holds h.mu.
func (h *Hub) nextIP() (netip.Addr, error) {
	ip := h.state.HubIP
	for i := 0; i < 65000; i++ {
		ip = ip.Next()
		if !ip.IsValid() {
			break
		}
		if _, used := h.devices[ip]; used {
			continue
		}
		if _, used := h.pending[ip]; used {
			continue
		}
		return ip, nil
	}
	return netip.Addr{}, errors.New("no free tunnel address")
}

// StartPairing makes a one time key for a new device and returns what its QR shows.
func (h *Hub) StartPairing(name string, ttl time.Duration) (PairInfo, error) {
	return h.StartPairingLimited(name, ttl, nil)
}

// StartPairingLimited is StartPairing for a device that may send only the requests in
// allow (allow.go), from its very first request. nil or empty: no limit.
func (h *Hub) StartPairingLimited(name string, ttl time.Duration, allow []string) (PairInfo, error) {
	return h.startPairing(name, ttl, allow, "")
}

func (h *Hub) startPairing(name string, ttl time.Duration, allow []string, kind string) (PairInfo, error) {
	if err := CheckAllow(allow); err != nil {
		return PairInfo{}, err
	}
	if ttl <= 0 {
		ttl = DefaultPairTTL
	}
	priv, pub, err := GenerateKey()
	if err != nil {
		return PairInfo{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	ip, err := h.nextIP()
	if err != nil {
		return PairInfo{}, err
	}
	if err := h.link.AddPeer(Peer{PublicKey: pub, TunnelIP: ip}); err != nil {
		return PairInfo{}, err
	}
	exp := h.now().Add(ttl)
	seed := newPSK()
	h.pending[ip] = pendingPair{oneTimePub: pub, name: name, expires: exp, allow: append([]string(nil), allow...), pskSeed: seed, kind: kind}
	return PairInfo{HubKey: h.hubPub, HubIP: h.state.HubIP, OneTime: priv, DeviceIP: ip,
		Endpoints: h.Endpoints(), Expires: exp, HubName: h.state.Name, PSKSeed: seed,
		TLSPin: h.tlsPin, TLSPort: h.TLSPort}, nil
}

// ExpirePending drops pairing codes past their time. The program calls it every so often.
func (h *Hub) ExpirePending() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ip, p := range h.pending {
		if h.now().After(p.expires) {
			h.link.RemovePeer(p.oneTimePub)
			delete(h.pending, ip)
		}
	}
}

// pairCommitDelay lets the answer to /.pan-link/finish travel back on the one time key
// before that key is swapped out (after the swap, packets to that address go to the
// new key, which the phone only starts using once it has the answer).
var pairCommitDelay = 300 * time.Millisecond

// claimPairing checks a finish request and takes the pairing out of the pending list,
// so the same code can never be finished twice. commitPairing does the key swap.
// pskAsk is what the device sent in "psk" (pskVersion when it can take a preshared key);
// then the device gets one and nonce is the half that goes back to it.
func (h *Hub) claimPairing(from netip.Addr, permanentPub, name, pskAsk string) (d Device, oneTimePub, nonce string, err error) {
	if _, err := keyBytes(permanentPub); err != nil {
		return Device{}, "", "", err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	p, ok := h.pending[from]
	if !ok {
		return Device{}, "", "", errors.New("no pairing in progress for this address")
	}
	if h.now().After(p.expires) {
		delete(h.pending, from)
		// Drop the key after the answer has gone back on it (see pairCommitDelay).
		go func(pub string) { time.Sleep(pairCommitDelay); h.link.RemovePeer(pub) }(p.oneTimePub)
		return Device{}, "", "", errors.New("pairing code expired")
	}
	if permanentPub == p.oneTimePub {
		return Device{}, "", "", errors.New("send a new key, not the one time key")
	}
	for _, d := range h.devices {
		if d.PublicKey == permanentPub {
			return Device{}, "", "", errors.New("key already paired")
		}
	}
	delete(h.pending, from)
	if name == "" {
		name = p.name
	}
	d = Device{ID: NewDeviceID(), Name: name, PublicKey: permanentPub, TunnelIP: from, Added: h.now().UTC(), Allow: p.allow, Kind: p.kind}
	if p.pskSeed != "" && pskAsk == pskVersion {
		nonce = newPSK()
		if d.PSK, err = derivePSK(p.pskSeed, nonce, permanentPub); err != nil {
			return Device{}, "", "", err
		}
	}
	return d, p.oneTimePub, nonce, nil
}

// commitPairing swaps the one time key for the device's permanent key and saves.
func (h *Hub) commitPairing(d Device, oneTimePub string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := h.link.RemovePeer(oneTimePub); err != nil {
		return err
	}
	if err := h.link.AddPeer(Peer{PublicKey: d.PublicKey, TunnelIP: d.TunnelIP, PresharedKey: d.PSK}); err != nil {
		return err
	}
	h.devices[d.TunnelIP] = d
	return h.save()
}

// RemoveDevice unpairs a device. Its session ends at once, and the address record gets
// a new encryption key, so the device can't read where the hub is any more. The other
// devices fetch the new key the next time they are connected.
func (h *Hub) RemoveDevice(id string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ip, d := range h.devices {
		if d.ID == id {
			if err := h.link.RemovePeer(d.PublicKey); err != nil {
				return err
			}
			delete(h.devices, ip)
			h.state.RecordSecret = newRecordSecret()
			return h.save()
		}
	}
	return errors.New("no such device")
}

// SetAllow changes what a paired device may send (allow.go); empty lifts the limit. It
// holds from the device's next request.
func (h *Hub) SetAllow(id string, allow []string) (Device, error) {
	if err := CheckAllow(allow); err != nil {
		return Device{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for ip, d := range h.devices {
		if d.ID == id {
			if d.Kind == KindFriend {
				return Device{}, errors.New("a friend's hub can only send letters; that is not changed")
			}
			if len(allow) == 0 {
				d.Allow = nil
			} else {
				d.Allow = append([]string(nil), allow...)
			}
			h.devices[ip] = d
			return d.public(), h.save()
		}
	}
	return Device{}, errNoSuchDevice
}

var errNoSuchDevice = errors.New("no such device")

// noteRefused reports a limited device's refused request once per device, method and
// path, so a device that keeps trying doesn't fill the log.
func (h *Hub) noteRefused(d Device, r *http.Request) {
	key := d.ID + " " + r.Method + " " + r.URL.EscapedPath() // as sent: notify%2Finbound stays escaped
	h.mu.Lock()
	if h.refused == nil || len(h.refused) >= 256 {
		h.refused = map[string]bool{}
	}
	seen := h.refused[key]
	h.refused[key] = true
	h.mu.Unlock()
	if !seen && h.OnError != nil {
		h.OnError(fmt.Errorf("refused %q (%s), a limited device: %s %.100s", d.Name, d.ID, r.Method, r.URL.EscapedPath()))
	}
}

// Devices lists the paired devices.
func (h *Hub) Devices() []Device {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]Device, 0, len(h.devices))
	for _, d := range h.devices {
		out = append(out, d.public())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TunnelIP.Less(out[j].TunnelIP) })
	return out
}

func remoteAddr(r *http.Request) netip.Addr {
	ap, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return netip.Addr{}
	}
	return ap.Addr().Unmap()
}

func (h *Hub) lookup(ip netip.Addr) (Device, bool, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d, ok := h.devices[ip]
	_, pend := h.pending[ip]
	return d, ok, pend
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

// TunnelHandler is what devices reach inside the tunnel. /.pan-link/ is answered by
// pan-link itself; everything else goes to PAN, for paired devices only.
func (h *Hub) TunnelHandler() http.Handler {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(h.backend)
			r.Out.Host = r.In.Host
			// Never pass on identity headers a device sent itself.
			r.Out.Header.Del(HeaderDevice)
			r.Out.Header.Del(HeaderDeviceName)
			r.Out.Header.Del(HeaderSecret)
			if d, ok, _ := h.lookup(remoteAddr(r.In)); ok {
				r.Out.Header.Set(HeaderDevice, d.ID)
				r.Out.Header.Set(HeaderDeviceName, d.Name)
				r.Out.Header.Set(HeaderSecret, h.state.Secret)
			}
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip := remoteAddr(r)
		dev, paired, pending := h.lookup(ip)
		switch {
		case paired && dev.Kind == KindFriend && strings.HasPrefix(r.URL.Path, "/.pan-link/") && !friendLinkPaths[r.URL.Path]:
			// A friend's hub (friend.go) keeps only the link's calls for finding the hub.
			http.Error(w, "not allowed", http.StatusForbidden)
		case paired && dev.Kind == KindFriend && !strings.HasPrefix(r.URL.Path, "/.pan-link/"):
			h.serveFriend(w, r, dev) // a letter, or nothing: never PAN
		case r.URL.Path == "/.pan-link/ping" && (paired || pending):
			writeJSON(w, 200, map[string]any{"ok": true, "paired": paired})
		case r.URL.Path == "/.pan-link/record" && r.Method == http.MethodGet && paired:
			writeJSON(w, 200, h.RecordInfo())
		case r.URL.Path == "/.pan-link/outside" && r.Method == http.MethodPost && paired:
			// The device's outside addresses, sent over whatever path is up (punch.go).
			var body struct {
				Addrs []string `json:"addrs"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad request"})
				return
			}
			n := h.NoteOutside(dev, body.Addrs)
			if n > 0 && h.OnPunch != nil {
				h.OnPunch(dev, cleanOutside(body.Addrs))
			}
			// The hub's own addresses go back with the answer: a device that has been on the
			// backup route all along has never read the address record, and would send its
			// handshakes to addresses the hub is no longer at while the hub opens the right one.
			var hubAddrs []string
			if h.Endpoints != nil {
				hubAddrs = h.Endpoints()
			}
			writeJSON(w, 200, map[string]any{"ok": true, "punched": n, "hub": hubAddrs})
		case r.URL.Path == "/.pan-link/finish" && r.Method == http.MethodPost && pending:
			var body struct {
				PublicKey string `json:"public_key"`
				Name      string `json:"name"`
				PSK       string `json:"psk"` // pskVersion: the device can take a preshared key
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
				writeJSON(w, 400, map[string]string{"error": "bad request"})
				return
			}
			d, oneTimePub, nonce, err := h.claimPairing(ip, body.PublicKey, body.Name, body.PSK)
			if err != nil {
				writeJSON(w, 409, map[string]string{"error": err.Error()})
				return
			}
			w.Header().Set("Connection", "close")
			answer := map[string]any{"device_id": d.ID, "name": d.Name, "record": h.RecordInfo()}
			if nonce != "" {
				answer["psk_nonce"] = nonce
			}
			writeJSON(w, 200, answer)
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			go func() {
				time.Sleep(pairCommitDelay)
				if err := h.commitPairing(d, oneTimePub); err != nil && h.OnError != nil {
					h.OnError(fmt.Errorf("pairing %s: %w", d.ID, err))
				}
			}()
		case r.URL.Path == "/.pan-link/psk" && r.Method == http.MethodPost && paired:
			h.servePSKOffer(w, dev)
		case r.URL.Path == "/.pan-link/psk/switch" && r.Method == http.MethodPost && paired:
			h.servePSKSwitch(w, r, dev)
		case r.URL.Path == "/.pan-link/tls-key" && r.Method == http.MethodPost && paired:
			h.serveTLSKey(w, r, dev) // the HTTPS link (tls.go)
		case r.URL.Path == "/.pan-link/tls-info" && r.Method == http.MethodGet && paired:
			h.serveTLSInfo(w, r, dev) // a phone on WireGuard keeps its HTTPS details current
		case strings.HasPrefix(r.URL.Path, "/.pan-link/"):
			http.Error(w, "not allowed", http.StatusForbidden)
		case paired && !allows(dev.Allow, r):
			// A limited device (allow.go): this request never reaches PAN.
			h.noteRefused(dev, r)
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "this device is limited and may not send " + r.Method + " " + r.URL.EscapedPath()})
		case paired:
			proxy.ServeHTTP(w, r)
		default:
			http.Error(w, "unknown device", http.StatusForbidden)
		}
	})
}

// AdminHandler is for PAN and PAN Setup on this computer only. Every call needs the link
// secret in X-PAN-Link-Secret, which also stops web pages from calling it (a custom
// header forces a CORS preflight that this handler never approves).
func (h *Hub) AdminHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /admin/pair", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Name       string   `json:"name"`
			TTLMinutes int      `json:"ttl_minutes"`
			Allow      []string `json:"allow"` // a limited device (allow.go); empty: no limit
			Kind       string   `json:"kind"`  // "" a device, or "friend": a friend's hub (friend.go)
		}
		// No body at all asks for a code with no limit. A body that can't be read is refused:
		// read as empty it would drop the limit it asked for.
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAllowBody)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeJSON(w, 400, map[string]string{"error": "bad request"})
			return
		}
		if err := CheckAllow(body.Allow); err != nil {
			writeJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		if body.Kind != "" && (body.Kind != KindFriend || len(body.Allow) > 0) {
			writeJSON(w, 400, map[string]string{"error": "kind is \"\" or \"friend\", and a friend's hub takes no allow list"})
			return
		}
		info, err := h.startPairing(body.Name, time.Duration(body.TTLMinutes)*time.Minute, body.Allow, body.Kind)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		uri, err := info.URI()
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		// kind says what the code makes: PAN refuses a friend code from a pan-link that does not
		// say "friend" (one from before friends would make a full device out of it).
		writeJSON(w, 200, map[string]any{"uri": uri, "expires": info.Expires.UTC(), "device_ip": info.DeviceIP, "kind": body.Kind})
	})
	mux.HandleFunc("GET /admin/devices", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, h.Devices())
	})
	mux.HandleFunc("PUT /admin/devices/{id}/allow", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Allow []string `json:"allow"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxAllowBody)).Decode(&body); err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad request"})
			return
		}
		if err := CheckAllow(body.Allow); err != nil {
			writeJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		d, err := h.SetAllow(r.PathValue("id"), body.Allow)
		if errors.Is(err, errNoSuchDevice) {
			writeJSON(w, 404, map[string]string{"error": err.Error()})
			return
		}
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, d)
	})
	mux.HandleFunc("DELETE /admin/devices/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := h.RemoveDevice(r.PathValue("id")); err != nil {
			writeJSON(w, 404, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	// Hub certificate rotation for the HTTPS link (tlsrotate.go).
	mux.HandleFunc("GET /admin/tls", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, h.TLSRotationStatus())
	})
	mux.HandleFunc("POST /admin/tls/rotate", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Now bool `json:"now"` // switch at once, without waiting for devices (they then use the record)
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeJSON(w, 400, map[string]string{"error": "bad request"})
			return
		}
		if _, err := h.RotateTLS(); err != nil {
			writeJSON(w, 409, map[string]string{"error": err.Error()})
			return
		}
		if body.Now {
			if _, err := h.FinishTLSRotation(true); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
		}
		writeJSON(w, 200, h.TLSRotationStatus())
	})
	mux.HandleFunc("GET /admin/status", func(w http.ResponseWriter, r *http.Request) {
		port, _ := h.link.ListenPort()
		eps, o := h.Endpoints(), h.link.Outside()
		writeJSON(w, 200, map[string]any{"hub_key": h.hubPub, "hub_ip": h.state.HubIP,
			"listen_port": port, "endpoints": eps, "devices": len(h.Devices()),
			// Meeting in the middle (punch.go): what the STUN servers saw, and what it means.
			"outside": o.Strings(), "hard": o.Hard, "reach": ReachWords(o, eps)})
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get(HeaderSecret)
		if subtle.ConstantTimeCompare([]byte(got), []byte(h.state.Secret)) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// Serve accepts connections on the hub's tunnel address and blocks until it fails.
// WebSocket upgrades pass through (httputil.ReverseProxy handles them). Once it is
// listening, it reaches out to the devices whose last address it remembered.
func (h *Hub) Serve() error {
	ln, err := h.link.Net.ListenTCPAddrPort(netip.AddrPortFrom(h.link.TunnelIP, TunnelPort))
	if err != nil {
		return err
	}
	h.mu.Lock()
	kick := h.kickKeys
	h.kickKeys = nil
	h.mu.Unlock()
	for _, k := range kick {
		h.link.Kick(k)
	}
	srv := &http.Server{Handler: h.TunnelHandler(), ReadHeaderTimeout: 15 * time.Second}
	return srv.Serve(ln)
}

// ServeAdmin serves the admin API on a local listener (for example 127.0.0.1:7792).
func (h *Hub) ServeAdmin(ln net.Listener) error {
	srv := &http.Server{Handler: h.AdminHandler(), ReadHeaderTimeout: 15 * time.Second}
	return srv.Serve(ln)
}
