package link

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tailscale/wireguard-go/conn"
)

// reaches says whether a device with this state gets a handshake from the hub within wait.
func reaches(t *testing.T, st *ClientState, binds BindFactory, wait time.Duration) bool {
	t.Helper()
	l, err := Open(context.Background(), st, binds)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	l.Rehandshake(st.HubKey)
	return waitHandshake(context.Background(), l, st.HubKey, time.Time{}, wait) == nil
}

// pskTimes makes the upgrade's waits short for a test and puts them back afterwards.
func pskTimes(t *testing.T, switchDelay, settle, confirm, stale time.Duration) {
	t.Helper()
	a, b, c, d := pskSwitchDelay, pskSettle, pskConfirm, pskStale
	pskSwitchDelay, pskSettle, pskConfirm, pskStale = switchDelay, settle, confirm, stale
	t.Cleanup(func() { pskSwitchDelay, pskSettle, pskConfirm, pskStale = a, b, c, d })
}

func hubDevice(h *Hub, id string) Device {
	h.mu.Lock()
	defer h.mu.Unlock()
	d, _ := h.deviceByID(id)
	return d
}

// pairOld pairs the way an app from before preshared keys does: the QR's seed is ignored.
func pairOld(t *testing.T, th *testHub, binds BindFactory) *ClientState {
	t.Helper()
	info, err := th.hub.StartPairing("Old phone", 0)
	if err != nil {
		t.Fatal(err)
	}
	info.PSKSeed = ""
	uri, _ := info.URI()
	st, err := Pair(context.Background(), uri, "", binds)
	if err != nil {
		t.Fatal(err)
	}
	if st.PSK != "" || hubDevice(th.hub, st.DeviceID).PSK != "" {
		t.Fatal("an old style pairing got a preshared key")
	}
	return st
}

func TestDerivePSK(t *testing.T) {
	seed, nonce := newPSK(), newPSK()
	_, pub, _ := GenerateKey()
	_, pub2, _ := GenerateKey()
	a, err := derivePSK(seed, nonce, pub)
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := derivePSK(seed, nonce, pub); a != b {
		t.Fatal("not repeatable")
	}
	if _, err := keyBytes(a); err != nil {
		t.Fatalf("not a 32 byte key: %v", err)
	}
	for _, other := range [][3]string{{newPSK(), nonce, pub}, {seed, newPSK(), pub}, {seed, nonce, pub2}} {
		if b, _ := derivePSK(other[0], other[1], other[2]); b == a {
			t.Fatal("a different input made the same key")
		}
	}
	if _, err := derivePSK("short", nonce, pub); err == nil {
		t.Fatal("bad seed accepted")
	}
}

func TestPairURICarriesSeed(t *testing.T) {
	_, hubPub, _ := GenerateKey()
	once, _, _ := GenerateKey()
	in := PairInfo{HubKey: hubPub, HubIP: DefaultHubIP, OneTime: once, DeviceIP: DefaultHubIP.Next(),
		Endpoints: []string{"192.0.2.1:41700"}, Expires: time.Unix(1800000000, 0), PSKSeed: newPSK()}
	uri, err := in.URI()
	if err != nil {
		t.Fatal(err)
	}
	if len(uri) > 400 {
		t.Fatalf("QR text too long: %d", len(uri))
	}
	out, err := ParsePairURI(uri)
	if err != nil || out.PSKSeed != in.PSKSeed {
		t.Fatalf("seed lost: %v", err)
	}
	if _, err := ParsePairURI(uri + "x"); err == nil {
		t.Fatal("a damaged seed was accepted")
	}
}

// A new pairing gets a preshared key on both sides; it is kept on disk, hidden from the
// lists, and the link needs it.
func TestPairingGivesPSK(t *testing.T) {
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	statePath := filepath.Join(t.TempDir(), "link.json")
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), statePath, nil)

	info, _ := th.hub.StartPairing("Pixel", 0)
	uri, _ := info.URI()
	if !strings.Contains(uri, "&p=") {
		t.Fatalf("no seed in the QR: %s", uri)
	}
	st, err := Pair(context.Background(), uri, "", binds)
	if err != nil {
		t.Fatal(err)
	}
	d := hubDevice(th.hub, st.DeviceID)
	if st.PSK == "" || d.PSK != st.PSK {
		t.Fatal("the two sides do not hold the same preshared key")
	}
	if st.PSK == info.PSKSeed {
		t.Fatal("the key is the QR's seed")
	}
	phone, _, err := Connect(context.Background(), st, binds)
	if err != nil {
		t.Fatalf("connect with the key: %v", err)
	}
	if body, err := get(t, phone, "/x", nil); err != nil || !strings.HasPrefix(body, st.DeviceID) {
		t.Fatalf("PAN saw %q %v", body, err)
	}
	phone.Close()

	// Kept on disk with the device; never in the device list or the admin API.
	b, _ := os.ReadFile(statePath)
	if !strings.Contains(string(b), st.PSK) {
		t.Fatal("the key is not saved")
	}
	for _, dev := range th.hub.Devices() {
		if dev.PSK != "" || dev.NextPSK != "" {
			t.Fatal("Devices shows the key")
		}
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/admin/devices", nil)
	req.Header.Set(HeaderSecret, th.state.Secret)
	th.hub.AdminHandler().ServeHTTP(rec, req)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), st.PSK) || strings.Contains(rec.Body.String(), `"psk"`) {
		t.Fatalf("admin list shows the key: %d %s", rec.Code, rec.Body.String())
	}

	// The key is needed: none, or a wrong one, gets no handshake.
	none, wrong := *st, *st
	none.PSK, wrong.PSK = "", newPSK()
	if reaches(t, &none, binds, 3*time.Second) || reaches(t, &wrong, binds, 3*time.Second) {
		t.Fatal("the hub answered without the right preshared key")
	}

	// After a restart the hub loads the key again.
	th.link.Close()
	th2 := newTestHub(t, pan.URL, NewAddrBind(loopback), statePath, nil)
	st.Endpoints = th2.hub.Endpoints()
	if !reaches(t, st, binds, 5*time.Second) {
		t.Fatal("the key does not work after the hub restarted")
	}
}

// An app from before preshared keys pairs and works as before; so does a new app with a
// hub from before them (it answers without a nonce).
func TestOlderSidesPairWithoutPSK(t *testing.T) {
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), "", nil)

	st := pairOld(t, th, binds)
	if !reaches(t, st, binds, 5*time.Second) {
		t.Fatal("an old app's pairing does not work")
	}

	info, _ := th.hub.StartPairing("New phone", 0)
	th.hub.mu.Lock()
	p := th.hub.pending[info.DeviceIP]
	p.pskSeed = "" // what an older hub keeps
	th.hub.pending[info.DeviceIP] = p
	th.hub.mu.Unlock()
	uri, _ := info.URI()
	st2, err := Pair(context.Background(), uri, "", binds)
	if err != nil {
		t.Fatal(err)
	}
	if st2.PSK != "" || hubDevice(th.hub, st2.DeviceID).PSK != "" {
		t.Fatal("a key was made with an older hub")
	}
	if !reaches(t, st2, binds, 5*time.Second) {
		t.Fatal("a new app with an older hub does not work")
	}
}

// keeperFor runs a device's link with a PSKKeeper, as the phone and the PC client do.
type keeperRun struct {
	l    *Link
	mu   sync.Mutex
	st   *ClientState
	k    *PSKKeeper
	logs []string
}

func newKeeper(t *testing.T, st *ClientState, binds BindFactory) *keeperRun {
	t.Helper()
	l, err := Open(context.Background(), st, binds)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(l.Close)
	r := &keeperRun{l: l, st: st}
	r.k = &PSKKeeper{Link: l, Mu: &r.mu, St: st, Save: func() {},
		Log: func(s string) { r.logs = append(r.logs, s); t.Log(s) }}
	return r
}

func (r *keeperRun) state() (psk string, alts []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.st.PSK, append([]string(nil), r.st.PSKAlts...)
}

func (r *keeperRun) idle() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return !r.k.busy
}

// waitFor ticks the keeper until ok or the time runs out.
func (r *keeperRun) waitFor(t *testing.T, what string, limit time.Duration, ok func() bool) {
	t.Helper()
	end := time.Now().Add(limit)
	for time.Now().Before(end) {
		r.k.Tick(true)
		if ok() {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	psk, alts := r.state()
	t.Fatalf("%s: not within %s (psk set %v, %d other keys, log %q)", what, limit, psk != "", len(alts), r.logs)
}

// A device paired before preshared keys gets one over the tunnel; the hub keeps it after
// its trial and the device settles on it.
func TestUpgradeToPSK(t *testing.T) {
	// Settle after the hub's trial, as in real use (90 s against 60 s).
	// WireGuard makes at most one handshake per 5 s, so the device's wait is longer than that.
	pskTimes(t, 200*time.Millisecond, 10*time.Second, 7*time.Second, time.Hour)
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), filepath.Join(t.TempDir(), "link.json"), nil)
	th.hub.pskTrial = 9 * time.Second
	var notes []string
	var nmu sync.Mutex
	th.hub.OnPSK = func(d Device, s string) { nmu.Lock(); notes = append(notes, s); nmu.Unlock() }
	st := pairOld(t, th, binds)

	r := newKeeper(t, st, binds)
	r.l.Rehandshake(st.HubKey)
	if waitHandshake(context.Background(), r.l, st.HubKey, time.Time{}, 5*time.Second) != nil {
		t.Fatal("no first handshake")
	}
	r.k.Tick(true) // starts the upgrade
	r.waitFor(t, "upgrade", 15*time.Second, func() bool {
		psk, alts := r.state()
		return r.idle() && psk != "" && len(alts) == 1
	})
	psk, _ := r.state()
	if d := hubDevice(th.hub, st.DeviceID); d.PSK != psk || d.NextPSK != "" {
		t.Fatal("the hub is not on the device's new key")
	}
	time.Sleep(th.hub.pskTrial + 500*time.Millisecond)
	if d := hubDevice(th.hub, st.DeviceID); d.PSK != psk {
		t.Fatal("the hub went back although the device made a handshake")
	}
	r.l.Rehandshake(st.HubKey) // what WireGuard's rekey does every 2 minutes
	r.waitFor(t, "settle", 5*time.Second, func() bool { _, alts := r.state(); return len(alts) == 0 })
	nmu.Lock()
	if len(notes) < 2 || notes[len(notes)-1] != "preshared key in use" {
		t.Fatalf("hub notes %q", notes)
	}
	for _, n := range notes {
		if strings.Contains(n, psk) {
			t.Fatal("the key is in the log")
		}
	}
	nmu.Unlock()
	for _, s := range r.logs {
		if strings.Contains(s, psk) {
			t.Fatal("the key is in the device log")
		}
	}
	// Only the new key works now.
	old := *st
	old.PSK = ""
	if !reaches(t, st, binds, 5*time.Second) || reaches(t, &old, binds, 3*time.Second) {
		t.Fatal("after the upgrade the new key should work and no key should not")
	}
	// Settled: no new upgrade.
	r.k.Tick(true)
	if !r.idle() {
		t.Fatal("a settled device started another upgrade")
	}
}

// The switch's answer is lost: the hub switched but the device still uses no key. The
// device tries the other key once the hub stops answering, and settles on it.
func TestUpgradeSwitchAnswerLost(t *testing.T) {
	pskTimes(t, 200*time.Millisecond, 0, 5*time.Second, 2*time.Second)
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), "", nil)
	th.hub.pskTrial = 30 * time.Second
	st := pairOld(t, th, binds)

	// Steps 1 and 2 by hand, as the device would, then the device "crashes".
	l, err := Open(context.Background(), st, binds)
	if err != nil {
		t.Fatal(err)
	}
	c := tunnelClient(l, 6*time.Second)
	var offer struct{ PSK string }
	if code, err := postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk"), struct{}{}, &offer); err != nil || code != 200 {
		t.Fatalf("offer: %d %v", code, err)
	}
	var again struct{ PSK string }
	postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk"), struct{}{}, &again)
	if again.PSK != offer.PSK {
		t.Fatal("asking twice gave two keys")
	}
	if code, _ := postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk/switch"), map[string]string{"check": pskCheck(newPSK())}, nil); code != 409 {
		t.Fatalf("a wrong check switched (%d)", code)
	}
	st.PSKAlts, st.PSKAsked = []string{offer.PSK}, time.Now().Unix()
	if code, err := postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk/switch"), map[string]string{"check": pskCheck(offer.PSK)}, nil); err != nil || code != 200 {
		t.Fatalf("switch: %d %v", code, err)
	}
	l.Close()
	time.Sleep(pskSwitchDelay + 300*time.Millisecond)
	if hubDevice(th.hub, st.DeviceID).PSK != offer.PSK {
		t.Fatal("the hub did not switch")
	}

	// The device starts again with no key in use and the offered one beside it.
	r := newKeeper(t, st, binds)
	r.l.Rehandshake(st.HubKey)
	r.waitFor(t, "heal", 20*time.Second, func() bool {
		psk, alts := r.state()
		return psk == offer.PSK && len(alts) == 0
	})
	if hubDevice(th.hub, st.DeviceID).PSK != offer.PSK {
		t.Fatal("hub left the key")
	}
}

// The device never makes a handshake with the new key: the hub goes back to the old one
// after its trial, and keeps the new one on offer.
func TestHubGoesBackWithoutHandshake(t *testing.T) {
	pskTimes(t, 100*time.Millisecond, 0, 5*time.Second, time.Hour)
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), "", nil)
	th.hub.pskTrial = time.Second
	var notes []string
	var nmu sync.Mutex
	th.hub.OnPSK = func(d Device, s string) { nmu.Lock(); notes = append(notes, s); nmu.Unlock() }
	st := pairOld(t, th, binds)

	l, err := Open(context.Background(), st, binds)
	if err != nil {
		t.Fatal(err)
	}
	c := tunnelClient(l, 6*time.Second)
	var offer struct{ PSK string }
	postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk"), struct{}{}, &offer)
	if code, _ := postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk/switch"), map[string]string{"check": pskCheck(offer.PSK)}, nil); code != 200 {
		t.Fatalf("switch %d", code)
	}
	l.Close()
	time.Sleep(pskSwitchDelay + th.hub.pskTrial + 500*time.Millisecond)
	d := hubDevice(th.hub, st.DeviceID)
	if d.PSK != "" || d.NextPSK != offer.PSK {
		t.Fatal("the hub did not go back to no key with the new one still on offer")
	}
	if !reaches(t, st, binds, 5*time.Second) {
		t.Fatal("the device cannot reach the hub after the hub went back")
	}
	nmu.Lock()
	defer nmu.Unlock()
	if len(notes) == 0 || !strings.Contains(notes[len(notes)-1], "back to the old key") {
		t.Fatalf("hub notes %q", notes)
	}
}

// A device that already has a key is not given another, and a device the hub never
// offered a key cannot make it switch.
func TestPSKOfferRules(t *testing.T) {
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), "", nil)
	info, _ := th.hub.StartPairing("Pixel", 0)
	uri, _ := info.URI()
	st, err := Pair(context.Background(), uri, "", binds)
	if err != nil {
		t.Fatal(err)
	}
	l, _, err := Connect(context.Background(), st, binds)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	c := tunnelClient(l, 6*time.Second)
	if code, _ := postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk"), struct{}{}, nil); code != 409 {
		t.Fatalf("a device with a key was offered another (%d)", code)
	}
	if code, _ := postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk/switch"), map[string]string{"check": pskCheck(st.PSK)}, nil); code != 409 {
		t.Fatalf("switch with nothing on offer answered %d", code)
	}
	// Not through the tunnel at all: the tunnel handler refuses an unknown address.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/.pan-link/psk", strings.NewReader("{}"))
	req.RemoteAddr = "192.0.2.200:1234"
	th.hub.TunnelHandler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("unknown address got %d", rec.Code)
	}
}

// An older hub answers 403 on /.pan-link/psk; the keeper says so once, keeps working
// without a key, and waits before asking again.
func TestKeeperWithOlderHub(t *testing.T) {
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	priv, _, _ := GenerateKey()
	hst := &HubState{PrivateKey: priv, HubIP: DefaultHubIP, Secret: "s3cret"}
	hl, err := Start(Config{PrivateKey: priv, TunnelIP: hst.HubIP, Bind: NewAddrBind(loopback)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(hl.Close)
	h, err := NewHub(hl, pan.URL, hst, "")
	if err != nil {
		t.Fatal(err)
	}
	port, _ := hl.ListenPort()
	h.Endpoints = func() []string { return []string{netip.AddrPortFrom(loopback, uint16(port)).String()} }
	// What a hub from before preshared keys answers: anything under /.pan-link/ it does
	// not know is 403.
	inner := h.TunnelHandler()
	ln, err := hl.Net.ListenTCPAddrPort(netip.AddrPortFrom(hst.HubIP, TunnelPort))
	if err != nil {
		t.Fatal(err)
	}
	go (&http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if strings.HasPrefix(req.URL.Path, "/.pan-link/psk") {
			http.Error(w, "not allowed", http.StatusForbidden)
			return
		}
		inner.ServeHTTP(w, req)
	})}).Serve(ln)

	st := pairOld(t, &testHub{hub: h, link: hl, state: hst}, binds)
	r := newKeeper(t, st, binds)
	r.l.Rehandshake(st.HubKey)
	r.k.Tick(true)
	r.waitFor(t, "first try", 10*time.Second, func() bool { return r.idle() && len(r.logs) > 0 })
	r.k.Tick(true)
	r.k.Tick(true)
	if !r.idle() || len(r.logs) != 1 || !strings.Contains(r.logs[0], "no preshared keys yet") {
		t.Fatalf("log %q", r.logs)
	}
	if psk, alts := r.state(); psk != "" || len(alts) != 0 {
		t.Fatal("the device changed its key with an older hub")
	}
	if body, err := get(t, r.l, "/still", nil); err != nil || !strings.HasPrefix(body, st.DeviceID) {
		t.Fatalf("link broken: %q %v", body, err)
	}
}

// The new key does not work (here the hub's side is spoiled right after the switch): the
// device goes back after its wait, the hub after its trial, and the link keeps working
// with no key. The device asks again only after pskRetry.
func TestBothGoBackWhenTheNewKeyFails(t *testing.T) {
	pskTimes(t, 200*time.Millisecond, 10*time.Second, 7*time.Second, time.Hour)
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), "", nil)
	th.hub.pskTrial = 3 * time.Second
	st := pairOld(t, th, binds)
	th.hub.OnPSK = func(d Device, s string) {
		t.Log("hub: " + s)
		if strings.HasPrefix(s, "switched") {
			th.link.AddPeer(Peer{PublicKey: d.PublicKey, TunnelIP: d.TunnelIP, PresharedKey: newPSK()})
		}
	}
	r := newKeeper(t, st, binds)
	r.l.Rehandshake(st.HubKey)
	if waitHandshake(context.Background(), r.l, st.HubKey, time.Time{}, 5*time.Second) != nil {
		t.Fatal("no first handshake")
	}
	r.k.Tick(true)
	r.waitFor(t, "going back", 15*time.Second, func() bool {
		psk, alts := r.state()
		return r.idle() && psk == "" && len(alts) == 1
	})
	d := hubDevice(th.hub, st.DeviceID)
	if d.PSK != "" || d.NextPSK == "" {
		t.Fatal("the hub did not go back")
	}
	if body, err := get(t, r.l, "/after", nil); err != nil || !strings.HasPrefix(body, st.DeviceID) {
		t.Fatalf("link broken after going back: %q %v", body, err)
	}
	time.Sleep(3 * time.Second)
	r.l.Rehandshake(st.HubKey)
	r.waitFor(t, "settle on no key", 8*time.Second, func() bool { _, alts := r.state(); return len(alts) == 0 })
	r.k.Tick(true)
	if !r.idle() {
		t.Fatal("asked again at once")
	}
	if !reaches(t, st, binds, 5*time.Second) {
		t.Fatal("no key does not work any more")
	}
}
