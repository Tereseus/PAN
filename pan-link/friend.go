package link

import (
	"errors"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

// Friends' hubs (the owner, 2026-12-12; docs/PEOPLE-PLAN.md rule 5, board 1398). A friend's
// hub pairs with this hub like a device, with its own key made for this friendship, but it
// is never a device: whatever it sends, only one request gets past the link, a letter
// (POST /letter), and that goes to the letter box, a small program of its own beside PAN
// with no memory and nothing it can run. PAN itself is never reached, and the link secret
// that tells PAN which device is calling never goes with a letter.

const (
	KindFriend = "friend"

	// LetterPath is the one request a friend's hub may send.
	LetterPath = "/letter"

	// HeaderFriend and HeaderFriendName say which friend a letter is from; HeaderLetterSecret
	// proves to the letter box that pan-link sent it (its own secret, not PAN's).
	HeaderFriend       = "X-PAN-Friend"
	HeaderFriendName   = "X-PAN-Friend-Name"
	HeaderLetterSecret = "X-PAN-Letter-Secret"

	maxLetterBytes = 64 << 10
)

// friendLinkPaths are the link's own calls a friend's hub keeps: finding the hub when it
// moves, and its preshared key. Not the HTTPS link, which is for phones.
var friendLinkPaths = map[string]bool{
	"/.pan-link/ping":       true,
	"/.pan-link/record":     true,
	"/.pan-link/outside":    true,
	"/.pan-link/psk":        true,
	"/.pan-link/psk/switch": true,
}

// SetLetterBox says where friends' letters go (the letter box on this computer) and the
// secret it checks. Until it is set, letters are refused.
func (h *Hub) SetLetterBox(backend, secret string) error {
	u, err := url.Parse(backend)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("letter box: want an http address")
	}
	if len(secret) < 16 {
		return errors.New("letter box: the secret is too short")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.letterURL, h.letterSecret = u, secret
	return nil
}

// StartPairingFriend makes a one time code for a friend's hub. The code works once, and
// the hub it pairs can only ever send letters.
func (h *Hub) StartPairingFriend(name string, ttl time.Duration) (PairInfo, error) {
	return h.startPairing(name, ttl, nil, KindFriend)
}

// serveFriend is everything a friend's hub sends that is not one of friendLinkPaths.
func (h *Hub) serveFriend(w http.ResponseWriter, r *http.Request, dev Device) {
	if r.Method != http.MethodPost || r.URL.Path != LetterPath || r.URL.RawPath != "" || r.URL.RawQuery != "" {
		h.noteRefused(dev, r)
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "a friend's hub may only send letters"})
		return
	}
	h.mu.Lock()
	box, secret := h.letterURL, h.letterSecret
	h.mu.Unlock()
	if box == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "this hub takes no letters now"})
		return
	}
	if r.ContentLength > maxLetterBytes {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "letter too long"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxLetterBytes)
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(box)
			pr.Out.URL.Path = LetterPath
			pr.Out.Host = box.Host
			// Only what a letter needs goes on: no cookie, no header it chose itself.
			ct := pr.In.Header.Get("Content-Type")
			pr.Out.Header = http.Header{}
			if ct != "" {
				pr.Out.Header.Set("Content-Type", ct)
			}
			pr.Out.Header.Set(HeaderFriend, dev.ID)
			pr.Out.Header.Set(HeaderFriendName, dev.Name)
			pr.Out.Header.Set(HeaderLetterSecret, secret)
		},
		ModifyResponse: func(resp *http.Response) error {
			// The letter box's answer is short; nothing more than that goes back.
			resp.Body = struct {
				io.Reader
				io.Closer
			}{io.LimitReader(resp.Body, 4096), resp.Body}
			resp.Header.Del("Set-Cookie")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			if strings.Contains(err.Error(), "request body too large") {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "letter too long"})
				return
			}
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "the letter box did not answer"})
		},
	}
	proxy.ServeHTTP(w, r)
}
