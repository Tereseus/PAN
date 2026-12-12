package link

// Preshared keys (Dec 2026). WireGuard's handshake rests on Curve25519, which a large
// enough quantum computer could break; someone who records the tunnel today could then
// read it later. WireGuard mixes an optional 32 byte preshared key into every handshake,
// and with one in place a recording stays sealed even if Curve25519 falls. Every device
// gets its own.
//
// New pairings: the hub makes a random seed for each pairing code and puts it only in
// the QR (field p), never on the network. The device asks for a preshared key when it
// finishes pairing; the hub answers with a random nonce through the tunnel, and both
// sides make the key from the two (derivePSK). A photo of the QR alone lacks the nonce,
// and a recording of the network lacks the seed.
//
// Devices paired before: they upgrade over the working tunnel (PSKKeeper, on the device):
//  1. POST /.pan-link/psk: the hub makes a key, keeps it as the device's NextPSK, sends it.
//  2. The device saves it beside its old one and POSTs /.pan-link/psk/switch with a check
//     of the key. The hub answers, then a moment later (pskSwitchDelay) uses the new key.
//  3. The device switches too and makes a new handshake. No handshake within 20 s: it goes
//     back to the old key. The hub, with no new handshake within PSKTrial, goes back too.
//  4. Until a handshake well after the switch (pskSettle) shows which key both sides kept,
//     the device keeps both and, when the hub stops answering, tries the other one. So a
//     lost answer or a restart in the middle never leaves a device unable to reach the hub.
// An older app never asks and keeps working without a key; an older hub answers 403 and
// the device asks again later.
//
// The key sent in step 1 crosses a tunnel that has no preshared key yet, so it is only as
// safe as that one exchange; pairing again with a QR gives the full guarantee.

import (
	"bytes"
	"context"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

// pskVersion is what a device sends in "psk" when it finishes pairing.
const pskVersion = "v1"

var (
	// PSKTrial is how long the hub gives a device's new preshared key to show a handshake
	// before going back to the old one.
	PSKTrial = 60 * time.Second
	// pskSwitchDelay lets the answer to /.pan-link/psk/switch reach the device on the
	// current session before the hub's side changes.
	pskSwitchDelay = 1500 * time.Millisecond
	// pskSettle: a handshake this long after the device asked to switch is past the hub's
	// trial, so the key it used is the one both sides keep.
	pskSettle = 90 * time.Second
	// pskConfirm is how long the device waits for a handshake on a new key before going back.
	pskConfirm = 20 * time.Second
	// pskStale: no handshake for this long while two keys are possible, try the other one.
	// A working link makes a new handshake within about 2.5 minutes (WireGuard rekeys after
	// 2 minutes on the next packet, and drops a session after 3).
	pskStale = 200 * time.Second
	// pskRetry is how long a device waits before asking again after an upgrade did not happen.
	pskRetry = 6 * time.Hour
	// FriendKeyAge: a friend's hub may ask for a new key once its key is this old (the owner,
	// 2026-12-12: friends' keys change every week). The friend side asks after a week
	// (runFriends); the hub allows it a day early, so two clocks that differ do not matter.
	FriendKeyAge = 6 * 24 * time.Hour
)

// newPSK is 32 random bytes, base64.
func newPSK() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.StdEncoding.EncodeToString(b)
}

// derivePSK makes a new pairing's preshared key from the QR's seed and the hub's nonce,
// tied to the device's permanent public key. All base64; the key is base64 too.
func derivePSK(seed, nonce, devicePub string) (string, error) {
	s, err := keyBytes(seed)
	if err != nil {
		return "", fmt.Errorf("seed: %w", err)
	}
	n, err := keyBytes(nonce)
	if err != nil {
		return "", fmt.Errorf("nonce: %w", err)
	}
	pub, err := keyBytes(devicePub)
	if err != nil {
		return "", fmt.Errorf("device key: %w", err)
	}
	k, err := hkdf.Key(sha256.New, append(s, n...), pub, "pan-link psk "+pskVersion, 32)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(k), nil
}

// pskCheck shows the hub which key the device holds without sending it again.
func pskCheck(psk string) string {
	sum := sha256.Sum256([]byte("pan-link psk check " + psk))
	return hex.EncodeToString(sum[:16])
}

// servePSKOffer answers POST /.pan-link/psk: a new key for a device that has none. The
// same key until the device switches, so asking twice is harmless.
func (h *Hub) servePSKOffer(w http.ResponseWriter, dev Device) {
	h.mu.Lock()
	d, ok := h.devices[dev.TunnelIP]
	if !ok || d.ID != dev.ID {
		h.mu.Unlock()
		writeJSON(w, 403, map[string]string{"error": "unknown device"})
		return
	}
	if d.PSK != "" && !(d.Kind == KindFriend && time.Since(d.pskSince()) >= FriendKeyAge) {
		h.mu.Unlock()
		writeJSON(w, 409, map[string]string{"error": "this device already has a preshared key"})
		return
	}
	if d.NextPSK == "" {
		d.NextPSK = newPSK()
		h.devices[d.TunnelIP] = d
		if err := h.save(); err != nil {
			d.NextPSK = ""
			h.devices[d.TunnelIP] = d
			h.mu.Unlock()
			writeJSON(w, 500, map[string]string{"error": "could not save the key"})
			return
		}
	}
	psk := d.NextPSK
	h.mu.Unlock()
	writeJSON(w, 200, map[string]string{"psk": psk})
}

// servePSKSwitch answers POST /.pan-link/psk/switch {"check"}: the device holds the
// offered key. The hub switches just after answering and puts the key on trial.
func (h *Hub) servePSKSwitch(w http.ResponseWriter, r *http.Request, dev Device) {
	var body struct {
		Check string `json:"check"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body); err != nil {
		writeJSON(w, 400, map[string]string{"error": "bad request"})
		return
	}
	h.mu.Lock()
	d, ok := h.devices[dev.TunnelIP]
	match := ok && d.ID == dev.ID && d.NextPSK != "" &&
		subtle.ConstantTimeCompare([]byte(body.Check), []byte(pskCheck(d.NextPSK))) == 1
	h.mu.Unlock()
	if !match {
		writeJSON(w, 409, map[string]string{"error": "no such key offered to this device; ask again"})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "after_ms": pskSwitchDelay.Milliseconds()})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	go func() {
		time.Sleep(pskSwitchDelay)
		h.switchPSK(dev.ID, body.Check)
	}()
}

func (h *Hub) deviceByID(id string) (Device, bool) {
	for _, d := range h.devices {
		if d.ID == id {
			return d, true
		}
	}
	return Device{}, false
}

func (h *Hub) notePSK(d Device, format string, args ...any) {
	if h.OnPSK != nil {
		h.OnPSK(d.public(), fmt.Sprintf(format, args...))
	}
}

// switchPSK puts the device's offered key in use and starts its trial.
func (h *Hub) switchPSK(id, check string) {
	h.mu.Lock()
	d, ok := h.deviceByID(id)
	if !ok || d.NextPSK == "" || pskCheck(d.NextPSK) != check {
		h.mu.Unlock()
		return
	}
	prev, tried, prevSince := d.PSK, d.NextPSK, d.PSKSince
	if err := h.link.AddPeer(Peer{PublicKey: d.PublicKey, TunnelIP: d.TunnelIP, PresharedKey: tried}); err != nil {
		h.mu.Unlock()
		h.notePSK(d, "could not set the new preshared key: %v", err)
		return
	}
	at := time.Now()
	d.PSK, d.NextPSK, d.PSKSince = tried, "", at.Unix()
	h.devices[d.TunnelIP] = d
	err := h.save()
	h.pskSwitch[id] = at
	trial := h.pskTrial
	h.mu.Unlock()
	if err != nil {
		h.notePSK(d, "saving the new preshared key: %v", err)
	}
	h.notePSK(d, "switched to a preshared key; on trial for %s", trial)
	time.AfterFunc(trial, func() { h.endPSKTrial(id, prev, tried, prevSince, at) })
}

// pskSince is when the device's key came into use: the switch, or else its pairing.
func (d Device) pskSince() time.Time {
	if d.PSKSince > 0 {
		return time.Unix(d.PSKSince, 0)
	}
	return d.Added
}

// endPSKTrial keeps the new key when the device has made a handshake with it since the
// switch, and otherwise goes back to the old key (keeping the new one on offer).
func (h *Hub) endPSKTrial(id, prev, tried string, prevSince int64, at time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.pskSwitch[id].Equal(at) {
		return // removed, or a later switch
	}
	delete(h.pskSwitch, id)
	d, ok := h.deviceByID(id)
	if !ok || d.PSK != tried {
		return
	}
	if hs, err := h.link.LastHandshake(d.PublicKey); err == nil && hs.After(at) {
		h.notePSK(d, "preshared key in use")
		return
	}
	if err := h.link.AddPeer(Peer{PublicKey: d.PublicKey, TunnelIP: d.TunnelIP, PresharedKey: prev}); err != nil {
		h.notePSK(d, "could not go back to the old key: %v", err)
		return
	}
	d.PSK, d.NextPSK, d.PSKSince = prev, tried, prevSince
	h.devices[d.TunnelIP] = d
	if err := h.save(); err != nil {
		h.notePSK(d, "saving the old key: %v", err)
	}
	h.notePSK(d, "no handshake with the new preshared key within %s; back to the old key", h.pskTrial)
}

// PSKKeeper runs on a paired device beside its link: it upgrades a device paired before
// preshared keys, and settles which key is in use after an upgrade (see the top of this
// file). Call Tick every few seconds.
type PSKKeeper struct {
	Link *Link
	Mu   sync.Locker  // guards St, shared with the program's other uses of it
	St   *ClientState // the device's state; PSK, PSKAlts and PSKAsked change here
	Save func()       // writes St; called with Mu held
	Log  func(string) // optional
	// RotateEvery: when above zero, a key this old is changed for a new one, as a device with
	// no key gets one (a friend's hub, weekly). Zero: a key is kept, as before.
	RotateEvery time.Duration

	busy    bool // an upgrade is running (guarded by Mu)
	lastTry time.Time
	flipped time.Time // when the key last changed here, or when the keeper started
	oldHub  bool      // the hub has no preshared keys; said once
}

func (k *PSKKeeper) log(format string, args ...any) {
	if k.Log != nil {
		k.Log("preshared key: " + fmt.Sprintf(format, args...))
	}
}

// Tick settles a pending upgrade, or starts one when the device is connected and has no
// key. It never blocks for long: an upgrade runs on its own.
func (k *PSKKeeper) Tick(connected bool) {
	now := time.Now()
	k.Mu.Lock()
	if k.busy {
		k.Mu.Unlock()
		return
	}
	if k.flipped.IsZero() {
		k.flipped = now
	}
	if len(k.St.PSKAlts) > 0 {
		k.Mu.Unlock()
		k.settle(now)
		return
	}
	if k.St.PSK != "" && k.RotateEvery > 0 && k.St.PSKSince == 0 {
		k.St.PSKSince = now.Unix() // a key from before this was counted: its week starts now
		k.Save()
	}
	due := k.St.PSK == "" || (k.RotateEvery > 0 && now.Sub(time.Unix(k.St.PSKSince, 0)) >= k.RotateEvery)
	if !due || !connected || (!k.lastTry.IsZero() && now.Sub(k.lastTry) < k.retry()) {
		k.Mu.Unlock()
		return
	}
	k.lastTry, k.busy = now, true
	k.Mu.Unlock()
	go func() {
		k.upgrade()
		k.Mu.Lock()
		k.busy = false
		k.Mu.Unlock()
	}()
}

// retry: how long to wait after an upgrade that did not happen. A weekly change tries again
// within the hour, so a hub that was off does not leave a friend on an old key for long.
func (k *PSKKeeper) retry() time.Duration {
	if k.RotateEvery > 0 && k.St.PSK != "" {
		return time.Hour
	}
	return pskRetry
}

// settle: a handshake made well after the switch, on the key in use now, shows the hub
// keeps that key; then the others are dropped. While the hub does not answer, the device
// tries the next key now and then.
func (k *PSKKeeper) settle(now time.Time) {
	k.Mu.Lock()
	hubKey, asked, flipped := k.St.HubKey, time.Unix(k.St.PSKAsked, 0), k.flipped
	k.Mu.Unlock()
	hs, _ := k.Link.LastHandshake(hubKey)
	if !hs.IsZero() && hs.After(asked.Add(pskSettle)) && hs.After(flipped) {
		k.Mu.Lock()
		kept := k.St.PSK != ""
		k.St.PSKAlts, k.St.PSKAsked = nil, 0
		if kept {
			k.St.PSKSince = now.Unix()
		}
		k.Save()
		k.Mu.Unlock()
		if kept {
			k.log("in use")
		} else {
			k.log("the hub kept no key; trying again later")
		}
		return
	}
	last := flipped
	if hs.After(last) {
		last = hs
	}
	if now.Sub(last) >= pskStale {
		k.flip()
		k.log("no handshake for %s; trying the other key", now.Sub(last).Round(time.Second))
	}
}

// flip moves to the next possible key and starts a handshake with it.
func (k *PSKKeeper) flip() {
	k.Mu.Lock()
	if len(k.St.PSKAlts) == 0 {
		k.Mu.Unlock()
		return
	}
	cur := k.St.PSK
	k.St.PSK = k.St.PSKAlts[0]
	k.St.PSKAlts = append(append([]string(nil), k.St.PSKAlts[1:]...), cur)
	hubKey, hubIP, psk := k.St.HubKey, k.St.HubIP, k.St.PSK
	k.flipped = time.Now()
	k.Save()
	k.Mu.Unlock()
	if err := k.Link.AddPeer(Peer{PublicKey: hubKey, TunnelIP: hubIP, PresharedKey: psk}); err != nil {
		k.log("setting the key: %v", err)
		return
	}
	k.Link.Rehandshake(hubKey)
}

func postJSON(ctx context.Context, c *http.Client, url string, body, out any) (int, error) {
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(b))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if out != nil {
		json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(out)
	}
	return resp.StatusCode, nil
}

var errNoHandshake = errors.New("no handshake on the new key")

// upgrade asks the hub for a key and switches to it (steps 1 to 3 at the top of the file).
func (k *PSKKeeper) upgrade() {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	k.Mu.Lock()
	hubIP, hubKey := k.St.HubIP, k.St.HubKey
	k.Mu.Unlock()
	c := tunnelClient(k.Link, 10*time.Second)
	var offer struct {
		PSK   string `json:"psk"`
		Error string `json:"error"`
	}
	code, err := postJSON(ctx, c, hubURL(hubIP, "/.pan-link/psk"), struct{}{}, &offer)
	switch {
	case err != nil:
		k.log("asking the hub: %v", err)
		return
	case code == http.StatusForbidden || code == http.StatusNotFound:
		if !k.oldHub {
			k.oldHub = true
			k.log("the hub's pan-link has no preshared keys yet; asking again later")
		}
		return
	case code != 200:
		k.log("the hub said %d: %s", code, offer.Error)
		return
	}
	if _, err := keyBytes(offer.PSK); err != nil {
		k.log("the hub sent a bad key")
		return
	}
	k.Mu.Lock()
	k.St.PSKAlts, k.St.PSKAsked = []string{offer.PSK}, time.Now().Unix()
	k.Save()
	k.Mu.Unlock()
	var sw struct {
		AfterMS int64  `json:"after_ms"`
		Error   string `json:"error"`
	}
	code, err = postJSON(ctx, c, hubURL(hubIP, "/.pan-link/psk/switch"), map[string]string{"check": pskCheck(offer.PSK)}, &sw)
	if err != nil {
		// The hub may have switched all the same: settle finds out which key works.
		k.log("no answer to the switch (%v); keeping both keys until one shows", err)
		return
	}
	if code != 200 {
		k.Mu.Lock()
		k.St.PSKAlts, k.St.PSKAsked = nil, 0
		k.Save()
		k.Mu.Unlock()
		k.log("the hub did not switch (%d: %s)", code, sw.Error)
		return
	}
	time.Sleep(time.Duration(sw.AfterMS)*time.Millisecond + 500*time.Millisecond)
	k.flip()
	k.Mu.Lock()
	at := k.flipped
	k.Mu.Unlock()
	if err := waitHandshake(ctx, k.Link, hubKey, at, pskConfirm); err == nil {
		k.log("handshake on the new key; it is kept once the hub's trial is over")
		return
	}
	k.flip()
	k.log("no handshake on the new key within %s; back to the old one", pskConfirm)
}

// waitHandshake waits for a handshake with the hub after at.
func waitHandshake(ctx context.Context, l *Link, hubKey string, at time.Time, limit time.Duration) error {
	end := time.Now().Add(limit)
	for time.Now().Before(end) {
		if hs, err := l.LastHandshake(hubKey); err == nil && hs.After(at) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
	return errNoHandshake
}
