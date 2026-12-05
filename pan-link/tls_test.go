package link

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tailscale/wireguard-go/conn"
	"github.com/tailscale/wireguard-go/conn/bindtest"
)

// tlsHub is a test hub with the HTTPS link on a real loopback TCP port.
func tlsHub(t *testing.T, pan string) (*testHub, []conn.Bind) {
	t.Helper()
	binds := bindtest.NewChannelBinds()
	th := newTestHub(t, pan, binds[0], "", []string{"127.0.0.1:2"})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	if err := th.hub.EnableTLS(PortOf(ln.Addr().String())); err != nil {
		t.Fatal(err)
	}
	go th.hub.ServeTLS(ln)
	return th, []conn.Bind{binds[0], binds[1]}
}

// localProxy runs a device's local port over the HTTPS link and returns its address.
func localProxy(t *testing.T, st *ClientState) string {
	t.Helper()
	cfg, err := ClientTLSConfig(st.TLSCert, st.TLSKey, st.HubTLSPin)
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	p := &TLSProxy{Addrs: func() []string { return TLSAddrs(st.Endpoints, st.TLSPort) }, Config: cfg}
	go p.Serve(ln)
	return ln.Addr().String()
}

func getVia(t *testing.T, local, path string, hdr map[string]string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest("GET", "http://"+local+path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func TestPairCodeCarriesTLS(t *testing.T) {
	var hits atomic.Int32
	th, _ := tlsHub(t, fakePAN(t, &hits).URL)
	info, err := th.hub.StartPairing("Phone", 0)
	if err != nil {
		t.Fatal(err)
	}
	uri, _ := info.URI()
	if !strings.Contains(uri, "tc=") || !strings.Contains(uri, "tp=") {
		t.Fatalf("no https link in %s", uri)
	}
	back, err := ParsePairURI(uri)
	if err != nil || back.TLSPin != th.hub.TLSPin() || back.TLSPort != th.hub.TLSPort {
		t.Fatalf("round trip: %+v %v", back, err)
	}
	// A broken pin or port is refused, not ignored.
	for _, bad := range []string{strings.Replace(uri, "tc=", "tc=xx", 1), strings.Replace(uri, "tp=", "tp=9", 1) + "999999"} {
		if _, err := ParsePairURI(bad); err == nil && strings.Contains(bad, "tc=xx") {
			t.Fatalf("bad pin accepted: %s", bad)
		}
	}
	// A hub with the link off says nothing about it.
	th.hub.tlsPin, th.hub.TLSPort = "", 0
	info, _ = th.hub.StartPairing("Phone 2", 0)
	uri, _ = info.URI()
	if strings.Contains(uri, "tc=") {
		t.Fatal("a hub without the https link put it in the code")
	}
}

func TestHTTPSPairAndUse(t *testing.T) {
	var hits atomic.Int32
	th, _ := tlsHub(t, fakePAN(t, &hits).URL)
	info, _ := th.hub.StartPairing("China phone", 0)
	uri, _ := info.URI()
	st, err := PairTLS(context.Background(), uri, "")
	if err != nil {
		t.Fatalf("pairing over https: %v", err)
	}
	if st.Mode != ModeHTTPS || st.DeviceID == "" || st.Name != "China phone" || st.HubTLSPin != th.hub.TLSPin() {
		t.Fatalf("bad state: %+v", st)
	}
	// PAN sees the device the hub paired, whatever headers the device forged.
	local := localProxy(t, st)
	code, body := getVia(t, local, "/health", map[string]string{HeaderDevice: "owner-laptop", HeaderSecret: "guess"})
	if want := st.DeviceID + "|China phone|s3cret|/health"; code != 200 || body != want {
		t.Fatalf("PAN saw %d %q, want %q", code, body, want)
	}
	// The same code again (a photo of the QR) pairs nothing.
	before := hits.Load()
	if _, err := PairTLS(context.Background(), uri, "thief"); err == nil {
		t.Fatal("a used code worked twice")
	}
	if hits.Load() != before || len(th.hub.Devices()) != 1 {
		t.Fatal("the refused pairing reached PAN or added a device")
	}
	// The hub keeps it in its saved state.
	if d := hubDevice(th.hub, st.DeviceID); d.TLSPin == "" {
		t.Fatal("device has no https key on the hub")
	}
}

func TestHTTPSStrangersGetNothing(t *testing.T) {
	var hits atomic.Int32
	th, _ := tlsHub(t, fakePAN(t, &hits).URL)
	info, _ := th.hub.StartPairing("Phone", 0)
	uri, _ := info.URI()
	st, err := PairTLS(context.Background(), uri, "")
	if err != nil {
		t.Fatal(err)
	}
	// A certificate the hub never paired: PAN is not reached.
	c, k, _ := NewTLSCert("stranger")
	stranger := *st
	stranger.TLSCert, stranger.TLSKey = c, k
	code, _ := getVia(t, localProxy(t, &stranger), "/health", nil)
	if code != 403 || hits.Load() != 0 {
		t.Fatalf("stranger got %d, PAN hit %d times", code, hits.Load())
	}
	// A hub that is not the paired one (another pin): the device refuses to talk to it.
	fake := *st
	fake.HubTLSPin = strings.Repeat("A", 43)
	cfg, _ := ClientTLSConfig(fake.TLSCert, fake.TLSKey, fake.HubTLSPin)
	if _, _, err := DialFirst(context.Background(), TLSAddrs(st.Endpoints, st.TLSPort), cfg, 3*time.Second); err == nil {
		t.Fatal("connected to a hub with the wrong certificate")
	}
	// Only TLS 1.3, and a client must show a certificate.
	cfg, _ = ClientTLSConfig(st.TLSCert, st.TLSKey, st.HubTLSPin)
	cfg.Certificates = nil
	conn, _, err := DialFirst(context.Background(), TLSAddrs(st.Endpoints, st.TLSPort), cfg, 3*time.Second)
	if err == nil {
		// TLS 1.3 reports a missing client certificate on the first read, not in the handshake.
		conn.Write([]byte("GET /health HTTP/1.1\r\nHost: x\r\n\r\n"))
		if n, _ := conn.Read(make([]byte, 64)); n > 0 {
			t.Fatal("a connection with no certificate got an answer")
		}
		conn.Close()
	}
	if hits.Load() != 0 {
		t.Fatal("PAN was reached without a device certificate")
	}
}

func TestWireGuardDeviceAddsHTTPS(t *testing.T) {
	var hits atomic.Int32
	th, binds := tlsHub(t, fakePAN(t, &hits).URL)
	phoneBind := func() conn.Bind { return binds[1] }
	info, _ := th.hub.StartPairing("Pixel", 0)
	uri, _ := info.URI()
	st, err := Pair(context.Background(), uri, "", phoneBind)
	if err != nil {
		t.Fatal(err)
	}
	phone, _, err := Connect(context.Background(), st, phoneBind)
	if err != nil {
		t.Fatal(err)
	}
	defer phone.Close()
	c, k, _ := NewTLSCert("pan-link device")
	pin, _ := pinOfPEM(c)
	body, _ := json.Marshal(map[string]string{"pin": pin})
	req, _ := http.NewRequest("POST", hubURL(st.HubIP, "/.pan-link/tls-key"), bytes.NewReader(body))
	resp, err := tunnelClient(phone, 10*time.Second).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var out struct {
		HubPin string `json:"hub_pin"`
		Port   int    `json:"port"`
	}
	json.NewDecoder(resp.Body).Decode(&out)
	resp.Body.Close()
	if resp.StatusCode != 200 || out.HubPin != th.hub.TLSPin() || out.Port != th.hub.TLSPort {
		t.Fatalf("tls-key answered %d %+v", resp.StatusCode, out)
	}
	// Now the same device works over HTTPS too, as itself.
	st.TLSCert, st.TLSKey, st.HubTLSPin, st.TLSPort = c, k, out.HubPin, out.Port
	code, got := getVia(t, localProxy(t, st), "/x", nil)
	if want := st.DeviceID + "|Pixel|s3cret|/x"; code != 200 || got != want {
		t.Fatalf("over https PAN saw %d %q, want %q", code, got, want)
	}
	// Another device can't take the same key.
	if _, err := th.hub.SetTLSPin("dother", pin); err == nil {
		t.Fatal("a second device took the key")
	}
}

func TestTLSAddrsIPv6First(t *testing.T) {
	got := TLSAddrs([]string{"198.51.100.5:41720", "[2001:db8::5]:41720", "203.0.113.1:41720", "198.51.100.5:41720"}, 41721)
	want := []string{"[2001:db8::5]:41721", "198.51.100.5:41721", "203.0.113.1:41721"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("got %v", got)
	}
}

// The China edition's app has no WireGuard: it pairs with the code's secret itself and no
// WireGuard key, then rotates its own key over HTTPS.
func TestHTTPSPairWithSecretAndRotate(t *testing.T) {
	var hits atomic.Int32
	th, _ := tlsHub(t, fakePAN(t, &hits).URL)
	info, _ := th.hub.StartPairing("No WireGuard", 0)
	uri, _ := info.URI()
	code, _ := ParsePairURI(uri)
	c, k, _ := NewTLSCert("pan-link device")
	cfg, _ := ClientTLSConfig(c, k, code.TLSPin)
	addrs := TLSAddrs(code.Endpoints, code.TLSPort)
	post := func(cfg *tls.Config, path string, body any) (int, map[string]any) {
		conn, addr, err := DialFirst(context.Background(), addrs, cfg, 5*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		tr := &http.Transport{DialTLSContext: func(context.Context, string, string) (net.Conn, error) { return conn, nil }}
		defer tr.CloseIdleConnections()
		b, _ := json.Marshal(body)
		resp, err := (&http.Client{Transport: tr}).Post("https://"+addr+path, "application/json", bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out := map[string]any{}
		json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	secret := strings.Split(strings.Split(uri, "k=")[1], "&")[0]
	status, out := post(cfg, "/.pan-link/tls-finish", map[string]string{"one_time_secret": secret, "name": "Phone"})
	if status != 200 || out["device_id"] == "" {
		t.Fatalf("pairing with the secret: %d %v", status, out)
	}
	id := out["device_id"].(string)
	pin, _ := pinOfPEM(c)
	if d := hubDevice(th.hub, id); d.TLSPin != pin || d.PublicKey == "" {
		t.Fatalf("device after pairing: %+v", d)
	}
	// Rotation: a new key, sent over the old one. The old one stops working.
	c2, k2, _ := NewTLSCert("pan-link device")
	pin2, _ := pinOfPEM(c2)
	status, out = post(cfg, "/.pan-link/tls-key", map[string]string{"pin": pin2})
	if status != 200 || out["hub_pin"] != code.TLSPin {
		t.Fatalf("rotation: %d %v", status, out)
	}
	if eps, _ := out["endpoints"].([]any); len(eps) == 0 {
		t.Fatalf("tls-key gave no addresses: %v", out)
	}
	st := &ClientState{TLSCert: c, TLSKey: k, HubTLSPin: code.TLSPin, TLSPort: code.TLSPort, Endpoints: code.Endpoints}
	if status, _ := getVia(t, localProxy(t, st), "/x", nil); status != 403 {
		t.Fatalf("the old key still works: %d", status)
	}
	st.TLSCert, st.TLSKey = c2, k2
	if status, body := getVia(t, localProxy(t, st), "/x", nil); status != 200 || !strings.HasPrefix(body, id+"|") {
		t.Fatalf("the new key: %d %q", status, body)
	}
}
