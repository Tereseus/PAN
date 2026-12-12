package link

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tailscale/wireguard-go/conn"
	"github.com/tailscale/wireguard-go/conn/bindtest"
)

// A friend's hub reaches the letter box with one kind of request, and never PAN.
func TestFriendOnlySendsLetters(t *testing.T) {
	var panHits atomic.Int32
	pan := fakePAN(t, &panHits)
	var got atomic.Value
	box := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got.Store(r.Header.Get(HeaderFriend) + "|" + r.Header.Get(HeaderFriendName) + "|" + r.Header.Get(HeaderLetterSecret) + "|" + r.Header.Get(HeaderSecret) + "|" + r.Header.Get("Cookie") + "|" + string(b))
		w.Write([]byte(`{"ok":true}`))
	}))
	defer box.Close()
	binds := bindtest.NewChannelBinds()
	path := filepath.Join(t.TempDir(), "link.json")
	th := newTestHub(t, pan.URL, binds[0], path, []string{"127.0.0.1:2"})
	friendBind := func() conn.Bind { return binds[1] }

	info, err := th.hub.StartPairingFriend("Sam", 0)
	if err != nil {
		t.Fatal(err)
	}
	uri, _ := info.URI()
	st, err := Pair(context.Background(), uri, "", friendBind)
	if err != nil {
		t.Fatalf("pairing: %v", err)
	}
	fl, _, err := Connect(context.Background(), st, friendBind)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer fl.Close()
	// The first request waits for the first handshake (the test's in-memory network can drop it otherwise).
	fl.Rehandshake(st.HubKey)
	if err := waitHandshake(context.Background(), fl, st.HubKey, time.Time{}, 5*time.Second); err != nil {
		t.Fatal("no handshake")
	}
	client := tunnelClient(fl, 6*time.Second)
	send := func(method, p, body string, hdr map[string]string) (int, string) {
		req, _ := http.NewRequest(method, hubURL(DefaultHubIP, p), strings.NewReader(body))
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, p, err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}

	// No letter box yet: refused, and PAN is not asked.
	if code, _ := send("POST", LetterPath, `{"text":"hi"}`, nil); code != http.StatusServiceUnavailable {
		t.Fatalf("no box: %d", code)
	}
	if err := th.hub.SetLetterBox(box.URL, "letter-secret-0123456789"); err != nil {
		t.Fatal(err)
	}
	code, body := send("POST", LetterPath, `{"text":"hi"}`, map[string]string{HeaderSecret: "forged", HeaderFriend: "dforged", "Cookie": "a=b", "Content-Type": "application/json"})
	if code != 200 || body != `{"ok":true}` {
		t.Fatalf("letter: %d %q", code, body)
	}
	if g := got.Load().(string); g != st.DeviceID+"|Sam|letter-secret-0123456789|||"+`{"text":"hi"}` {
		t.Fatalf("the letter box got %q", g)
	}
	for _, r := range [][2]string{
		{"GET", "/health"}, {"GET", "/api/v1/memory"}, {"POST", "/mcp/pan"}, {"GET", LetterPath},
		{"POST", "/letter/../api/v1/memory"}, {"POST", LetterPath + "?x=1"}, {"GET", "/ws/client"},
	} {
		if code, _ := send(r[0], r[1], "{}", nil); code != http.StatusForbidden {
			t.Errorf("%s %s: %d", r[0], r[1], code)
		}
	}
	if code, _ := send("POST", "/.pan-link/tls-key", "{}", nil); code != http.StatusForbidden {
		t.Errorf("tls-key: %d", code)
	}
	if code, _ := send("GET", "/.pan-link/ping", "", nil); code != 200 {
		t.Errorf("ping: %d", code)
	}
	if code, _ := send("POST", LetterPath, strings.Repeat("x", maxLetterBytes+1), nil); code != http.StatusRequestEntityTooLarge {
		t.Errorf("long letter: %d", code)
	}
	if panHits.Load() != 0 {
		t.Fatalf("PAN was reached %d times by a friend's hub", panHits.Load())
	}

	// It stays a friend after a restart, and its limit cannot be lifted.
	saved, err := LoadOrCreateHubState(path, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(saved.Devices) != 1 || saved.Devices[0].Kind != KindFriend {
		t.Fatalf("saved: %+v", saved.Devices)
	}
	if _, err := th.hub.SetAllow(st.DeviceID, nil); err == nil {
		t.Fatal("a friend's limit was lifted")
	}
}

func TestAdminPairFriend(t *testing.T) {
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := bindtest.NewChannelBinds()
	th := newTestHub(t, pan.URL, binds[0], filepath.Join(t.TempDir(), "link.json"), []string{"127.0.0.1:2"})
	pair := func(body string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/admin/pair", strings.NewReader(body))
		req.Header.Set(HeaderSecret, th.state.Secret)
		th.hub.AdminHandler().ServeHTTP(rec, req)
		return rec.Code
	}
	if c := pair(`{"name":"Sam","kind":"friend"}`); c != 200 {
		t.Fatalf("friend code: %d", c)
	}
	if c := pair(`{"name":"x","kind":"friend","allow":["GET /health"]}`); c != 400 {
		t.Fatalf("friend with allow: %d", c)
	}
	if c := pair(`{"name":"x","kind":"admin"}`); c != 400 {
		t.Fatalf("unknown kind: %d", c)
	}
}

// A friend's key changes every week (the owner, 2026-12-12): the friend side asks once its key is
// a week old, the hub hands a friend a new key once the old one is six days old, and never early.
// An owner's device keeps its key, as before.
func TestFriendKeyChangesWeekly(t *testing.T) {
	pskTimes(t, 200*time.Millisecond, 10*time.Second, 7*time.Second, time.Hour)
	var hits atomic.Int32
	pan := fakePAN(t, &hits)
	binds := func() conn.Bind { return NewAddrBind(loopback) }
	th := newTestHub(t, pan.URL, NewAddrBind(loopback), filepath.Join(t.TempDir(), "link.json"), nil)
	th.hub.pskTrial = 9 * time.Second
	info, err := th.hub.StartPairingFriend("Sam", 0)
	if err != nil {
		t.Fatal(err)
	}
	uri, _ := info.URI()
	st, err := Pair(context.Background(), uri, "", binds)
	if err != nil || st.PSK == "" {
		t.Fatalf("pairing: %v (key %v)", err, st != nil && st.PSK != "")
	}
	first := st.PSK
	r := newKeeper(t, st, binds)
	r.k.RotateEvery = 7 * 24 * time.Hour
	r.l.Rehandshake(st.HubKey)
	if waitHandshake(context.Background(), r.l, st.HubKey, time.Time{}, 5*time.Second) != nil {
		t.Fatal("no first handshake")
	}

	// A new key: nothing to change yet, and the hub would refuse if asked.
	r.k.Tick(true)
	if !r.idle() || st.PSKSince == 0 {
		t.Fatal("a fresh key started a change, or its age was not noted")
	}
	c := tunnelClient(r.l, 6*time.Second)
	if code, _ := postJSON(context.Background(), c, hubURL(st.HubIP, "/.pan-link/psk"), struct{}{}, nil); code != 409 {
		t.Fatalf("the hub offered a key to a friend whose key is new: %d", code)
	}

	// A week later on both sides.
	r.mu.Lock()
	st.PSKSince = time.Now().Add(-8 * 24 * time.Hour).Unix()
	r.mu.Unlock()
	th.hub.mu.Lock()
	d, _ := th.hub.deviceByID(st.DeviceID)
	d.PSKSince = time.Now().Add(-8 * 24 * time.Hour).Unix()
	th.hub.devices[d.TunnelIP] = d
	th.hub.mu.Unlock()
	r.k.Tick(true)
	r.waitFor(t, "change", 15*time.Second, func() bool {
		psk, alts := r.state()
		return r.idle() && psk != first && len(alts) == 1
	})
	time.Sleep(th.hub.pskTrial + 500*time.Millisecond)
	r.l.Rehandshake(st.HubKey)
	r.waitFor(t, "settle", 5*time.Second, func() bool { _, alts := r.state(); return len(alts) == 0 })
	if hd := hubDevice(th.hub, st.DeviceID); hd.PSK != st.PSK || hd.PSK == first || time.Since(time.Unix(hd.PSKSince, 0)) > time.Minute {
		t.Fatal("the hub is not on the new key, or its age did not restart")
	}
	if time.Since(time.Unix(st.PSKSince, 0)) > time.Minute {
		t.Fatal("the friend side did not restart the key's age")
	}
	old := *st
	old.PSK = first
	if !reaches(t, st, binds, 5*time.Second) || reaches(t, &old, binds, 3*time.Second) {
		t.Fatal("after the change the new key should work and the old one should not")
	}

	// An owner's device with an old key is not offered another.
	own := pairOld(t, th, binds)
	ro := newKeeper(t, own, binds)
	ro.l.Rehandshake(own.HubKey)
	waitHandshake(context.Background(), ro.l, own.HubKey, time.Time{}, 5*time.Second)
	ro.k.Tick(true)
	ro.waitFor(t, "owner upgrade", 15*time.Second, func() bool { psk, _ := ro.state(); return ro.idle() && psk != "" })
	th.hub.mu.Lock()
	od, _ := th.hub.deviceByID(own.DeviceID)
	od.PSKSince = time.Now().Add(-30 * 24 * time.Hour).Unix()
	th.hub.devices[od.TunnelIP] = od
	th.hub.mu.Unlock()
	oc := tunnelClient(ro.l, 6*time.Second)
	if code, _ := postJSON(context.Background(), oc, hubURL(own.HubIP, "/.pan-link/psk"), struct{}{}, nil); code != 409 {
		t.Fatalf("an owner's device was offered a second key: %d", code)
	}
}
