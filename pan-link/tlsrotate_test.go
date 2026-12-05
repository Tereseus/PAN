package link

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// tlsGet is one GET over the HTTPS link with the given device key, trusting pins.
func tlsGet(t *testing.T, addrs []string, cert, key string, path string, pins ...string) (int, map[string]any, error) {
	t.Helper()
	cfg, err := ClientTLSConfigPins(cert, key, pins...)
	if err != nil {
		t.Fatal(err)
	}
	conn, addr, err := DialFirst(context.Background(), addrs, cfg, 5*time.Second)
	if err != nil {
		return 0, nil, err
	}
	tr := &http.Transport{DialTLSContext: func(context.Context, string, string) (net.Conn, error) { return conn, nil }}
	defer tr.CloseIdleConnections()
	resp, err := (&http.Client{Transport: tr}).Get("https://" + addr + path)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	out := map[string]any{}
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out, nil
}

func TestHubCertificateRotation(t *testing.T) {
	var hits atomic.Int32
	th, _ := tlsHub(t, fakePAN(t, &hits).URL)
	h := th.hub
	info, _ := h.StartPairing("Phone", 0)
	uri, _ := info.URI()
	st, err := PairTLS(context.Background(), uri, "")
	if err != nil {
		t.Fatal(err)
	}
	addrs := TLSAddrs(st.Endpoints, st.TLSPort)
	old := h.TLSPin()

	// Before a rotation tls-info has no next pin, and gives the addresses and record keys.
	code, out, err := tlsGet(t, addrs, st.TLSCert, st.TLSKey, "/.pan-link/tls-info", old)
	if err != nil || code != 200 || out["hub_pin"] != old || out["hub_pin_next"] != nil || out["endpoints"] == nil || out["record"] == nil {
		t.Fatalf("tls-info: %d %v %v", code, out, err)
	}
	next, err := h.RotateTLS()
	if err != nil || next == "" || next == old {
		t.Fatalf("rotate: %q %v", next, err)
	}
	if again, _ := h.RotateTLS(); again != next {
		t.Fatal("a second rotate made another certificate")
	}
	// The hub still shows the old certificate: a device with only the old pin works.
	if code, _, err := tlsGet(t, addrs, st.TLSCert, st.TLSKey, "/.pan-link/ping", old); err != nil || code != 200 {
		t.Fatalf("old pin during the overlap: %d %v", code, err)
	}
	// The device learns the next pin; it has not said it holds it, so no switch yet.
	_, out, _ = tlsGet(t, addrs, st.TLSCert, st.TLSKey, "/.pan-link/tls-info", old)
	if out["hub_pin_next"] != next {
		t.Fatalf("tls-info gave no next pin: %v", out)
	}
	if ok, _ := h.FinishTLSRotation(false); ok {
		t.Fatal("switched before the device held the next pin")
	}
	if r := h.TLSRotationStatus(); len(r.Waiting) != 1 || len(r.Holding) != 0 {
		t.Fatalf("status: %+v", r)
	}
	// It says it holds both: every device with a key is ready, so the hub switches.
	tlsGet(t, addrs, st.TLSCert, st.TLSKey, "/.pan-link/tls-info?have="+old+","+next, old, next)
	if r := h.TLSRotationStatus(); len(r.Holding) != 1 {
		t.Fatalf("status after have: %+v", r)
	}
	if ok, err := h.FinishTLSRotation(false); !ok || err != nil {
		t.Fatalf("finish: %v %v", ok, err)
	}
	if h.TLSPin() != next || h.TLSRotationStatus().Next != "" {
		t.Fatal("the hub did not move to the next certificate")
	}
	// Now the old pin alone is refused (not the paired hub), the new one works, no restart.
	if _, _, err := tlsGet(t, addrs, st.TLSCert, st.TLSKey, "/.pan-link/ping", old); err == nil {
		t.Fatal("the retired certificate is still shown")
	}
	if code, out, err := tlsGet(t, addrs, st.TLSCert, st.TLSKey, "/.pan-link/ping", next); err != nil || code != 200 || out["paired"] != true {
		t.Fatalf("new pin: %d %v %v", code, out, err)
	}
	// It survives a restart: the state holds the new certificate and no rotation.
	if h.state.TLSNextCert != "" || h.state.TLSCert == "" {
		t.Fatal("state after the switch")
	}
	if p, _ := pinOfPEM(h.state.TLSCert); p != next {
		t.Fatal("saved certificate is not the new one")
	}
}

func TestRotationWaitsThenSwitches(t *testing.T) {
	var hits atomic.Int32
	th, _ := tlsHub(t, fakePAN(t, &hits).URL)
	h := th.hub
	info, _ := h.StartPairing("Away phone", 0)
	uri, _ := info.URI()
	if _, err := PairTLS(context.Background(), uri, ""); err != nil {
		t.Fatal(err)
	}
	next, _ := h.RotateTLS()
	if ok, _ := h.FinishTLSRotation(false); ok {
		t.Fatal("switched with a device not holding the pin")
	}
	h.now = func() time.Time { return time.Now().Add(TLSOverlap + time.Minute) }
	if ok, err := h.FinishTLSRotation(false); !ok || err != nil || h.TLSPin() != next {
		t.Fatalf("after the overlap: %v %v", ok, err)
	}
	// With nobody holding an HTTPS key, a rotation switches on the next check.
	th2, _ := tlsHub(t, fakePAN(t, &hits).URL)
	n2, _ := th2.hub.RotateTLS()
	if ok, _ := th2.hub.FinishTLSRotation(false); !ok || th2.hub.TLSPin() != n2 {
		t.Fatal("a hub with no HTTPS devices kept waiting")
	}
}

func TestRecordCarriesTLSPart(t *testing.T) {
	priv, secret := testKeys(t)
	pub := priv.Public().(ed25519.PublicKey)
	addrs := []string{"192.0.2.50:41720", "[2001:db8::7]:41720"}
	pin := base64.RawURLEncoding.EncodeToString(randomBytes(32))
	next := base64.RawURLEncoding.EncodeToString(randomBytes(32))
	pkt, n, err := sealRecord(secret, addrs, "41721,"+pin+","+next)
	if err != nil || n != 2 {
		t.Fatalf("seal: %d %v", n, err)
	}
	if strings.Contains(string(pkt), pin) {
		t.Fatal("pin readable in the record")
	}
	_, v, err := verifyRecord(pub, signRecord(priv, 7, pkt))
	if err != nil {
		t.Fatal(err)
	}
	// A device from before the HTTPS part reads the addresses as it always did.
	if got, err := openAddresses(secret, v); err != nil || strings.Join(got, ",") != strings.Join(addrs, ",") {
		t.Fatalf("addresses: %v %v", got, err)
	}
	port, pins := openTLSPart(secret, v)
	if port != 41721 || len(pins) != 2 || pins[0] != pin || pins[1] != next {
		t.Fatalf("tls part: %d %v", port, pins)
	}
	// Another secret reads nothing; a record without the part says 0.
	_, other := testKeys(t)
	if p, _ := openTLSPart(other, v); p != 0 {
		t.Fatal("tls part opened with another secret")
	}
	plain, _, _ := sealAddresses(secret, addrs)
	if p, _ := openTLSPart(secret, plain); p != 0 {
		t.Fatal("tls part found in a record without one")
	}
	// Many addresses: the HTTPS part still goes in, addresses are cut.
	var many []string
	for i := range 40 {
		many = append(many, "[2001:db8:aaaa:bbbb:cccc:dddd:eeee:"+hex.EncodeToString([]byte{byte(i)})+"]:41720")
	}
	pkt, n, err = sealRecord(secret, many, "41721,"+pin)
	if err != nil || n == 0 || n >= len(many) || len(pkt) > maxSignedValue {
		t.Fatalf("cut: n=%d len=%d %v", n, len(pkt), err)
	}
	if p, pins := openTLSPart(secret, pkt); p != 41721 || len(pins) != 1 {
		t.Fatal("tls part dropped for addresses")
	}
}

func TestHubPublishesTLSPart(t *testing.T) {
	var hits atomic.Int32
	th, _ := tlsHub(t, fakePAN(t, &hits).URL)
	h := th.hub
	relay := newFakeRelay(t)
	h.Relays = []string{relay.URL}
	info, _ := h.StartPairing("Phone", 0)
	uri, _ := info.URI()
	st, err := PairTLS(context.Background(), uri, "")
	if err != nil {
		t.Fatal(err)
	}
	ri := h.RecordInfo()
	st.RecordKey, st.RecordSecret = ri.Key, ri.Secret
	if ok, err := h.PublishAddresses(context.Background()); !ok || err != nil {
		t.Fatalf("publish: %v %v", ok, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	f, err := FindHubFull(ctx, st, []string{relay.URL}, nil)
	if err != nil || f.TLSPort != h.TLSPort || len(f.TLSPins) != 1 || f.TLSPins[0] != h.TLSPin() {
		t.Fatalf("found %+v %v", f, err)
	}
	// A rotation changes the record: it goes out again with the next pin.
	next, _ := h.RotateTLS()
	if ok, err := h.PublishAddresses(context.Background()); !ok || err != nil {
		t.Fatalf("publish after rotate: %v %v", ok, err)
	}
	f, _ = FindHubFull(ctx, st, []string{relay.URL}, nil)
	if len(f.TLSPins) != 2 || f.TLSPins[1] != next {
		t.Fatalf("record after rotate: %+v", f)
	}
}

// TestWriteKotlinVector writes a signed, sealed record for the app's HubRecordTest when
// PAN_RECORD_VECTOR names a file. Off otherwise.
func TestWriteKotlinVector(t *testing.T) {
	path := os.Getenv("PAN_RECORD_VECTOR")
	if path == "" {
		t.Skip("PAN_RECORD_VECTOR not set")
	}
	priv, secret := testKeys(t)
	pin := base64.RawURLEncoding.EncodeToString(randomBytes(32))
	pkt, _, err := sealRecord(secret, []string{"[2001:db8::7]:41720", "192.0.2.20:41720"}, "41721,"+pin)
	if err != nil {
		t.Fatal(err)
	}
	body := signRecord(priv, 1733400000000000, pkt)
	out, _ := json.MarshalIndent(map[string]any{
		"key": base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey)), "secret": base64.StdEncoding.EncodeToString(secret),
		"z": zbase32(priv.Public().(ed25519.PublicKey)), "body_b64": base64.StdEncoding.EncodeToString(body), "pin": pin,
	}, "", "  ")
	os.WriteFile(path, out, 0o644)
}
