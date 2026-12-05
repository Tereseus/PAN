package link

// Hub certificate rotation for the HTTPS link (board 1247). Devices trust the hub only by
// its certificate's pin, so a new certificate must reach them before it is used, or every
// phone would need a new pairing code.
//
//  1. RotateTLS makes the next certificate. The hub keeps showing the current one, and from
//     now on tells devices the next pin: in GET /.pan-link/tls-info (over HTTPS, or through
//     the WireGuard tunnel for a phone on WireGuard), in the tls-key answer, and in the
//     address record (record.go, sealed and signed like the addresses).
//  2. A device keeps both pins, and says which it holds (tls-info ?have=PIN,PIN).
//  3. FinishTLSRotation (every minute, from the program) switches once every device with an
//     HTTPS key holds the next pin, or when TLSOverlap has passed, whichever comes first.
//     The old certificate is gone after that.
//
// A device that was away for the whole overlap still has a way back: its next connection
// fails on the pin, it reads the address record (signed with the hub's record key, which it
// got when it paired), and takes the pin from there.

import (
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
)

// TLSOverlap is the longest a new hub certificate is announced before it is used.
var TLSOverlap = 7 * 24 * time.Hour

// RotateTLS makes the hub's next certificate, if no rotation is under way, and returns its
// pin. The current certificate stays in use until FinishTLSRotation.
func (h *Hub) RotateTLS() (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.tlsCert == nil {
		return "", errors.New("the https link is off on this hub")
	}
	if h.state.TLSNextCert != "" {
		return h.tlsNextPin, nil
	}
	c, k, err := NewTLSCert("pan-link hub")
	if err != nil {
		return "", err
	}
	h.state.TLSNextCert, h.state.TLSNextKey, h.state.TLSNextAt = c, k, h.now()
	if err := h.loadTLSLocked(); err != nil {
		h.state.TLSNextCert, h.state.TLSNextKey, h.state.TLSNextAt = "", "", time.Time{}
		return "", err
	}
	return h.tlsNextPin, h.save()
}

// TLSRotation is how a rotation stands, for the admin API.
type TLSRotation struct {
	Pin      string    `json:"pin"`
	Next     string    `json:"next,omitempty"`
	Since    time.Time `json:"since,omitzero"`
	SwitchBy time.Time `json:"switch_by,omitzero"`
	Holding  []string  `json:"holding,omitempty"` // devices with an HTTPS key that hold the next pin
	Waiting  []string  `json:"waiting,omitempty"` // devices with an HTTPS key that don't yet
}

// TLSRotationStatus says which pin is in use, which is next and who holds it.
func (h *Hub) TLSRotationStatus() TLSRotation {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := TLSRotation{Pin: h.tlsPin, Next: h.tlsNextPin}
	if r.Next == "" {
		return r
	}
	r.Since, r.SwitchBy = h.state.TLSNextAt, h.state.TLSNextAt.Add(TLSOverlap)
	for _, d := range h.devices {
		switch {
		case d.TLSPin == "":
		case d.TLSHubPin == r.Next:
			r.Holding = append(r.Holding, d.Name+" ("+d.ID+")")
		default:
			r.Waiting = append(r.Waiting, d.Name+" ("+d.ID+")")
		}
	}
	slices.Sort(r.Holding)
	slices.Sort(r.Waiting)
	return r
}

// FinishTLSRotation switches to the next certificate when every device with an HTTPS key
// holds its pin, when TLSOverlap has passed, or at once with force. True when it switched.
func (h *Hub) FinishTLSRotation(force bool) (bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.state.TLSNextCert == "" {
		return false, nil
	}
	ready := force || h.now().Sub(h.state.TLSNextAt) >= TLSOverlap
	if !ready {
		ready = true
		for _, d := range h.devices {
			if d.TLSPin != "" && d.TLSHubPin != h.tlsNextPin {
				ready = false
				break
			}
		}
	}
	if !ready {
		return false, nil
	}
	oldCert, oldKey := h.state.TLSCert, h.state.TLSKey
	h.state.TLSCert, h.state.TLSKey = h.state.TLSNextCert, h.state.TLSNextKey
	h.state.TLSNextCert, h.state.TLSNextKey, h.state.TLSNextAt = "", "", time.Time{}
	if err := h.loadTLSLocked(); err != nil {
		h.state.TLSNextCert, h.state.TLSNextKey = h.state.TLSCert, h.state.TLSKey
		h.state.TLSCert, h.state.TLSKey = oldCert, oldKey
		h.loadTLSLocked()
		return false, err
	}
	return true, h.save()
}

// noteHubPins records that a device holds the next hub pin (it named it in ?have=).
func (h *Hub) noteHubPins(dev Device, have []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.tlsNextPin == "" || !slices.Contains(have, h.tlsNextPin) {
		return
	}
	for ip, d := range h.devices {
		if d.ID == dev.ID && d.TLSHubPin != h.tlsNextPin {
			d.TLSHubPin = h.tlsNextPin
			h.devices[ip] = d
			h.save()
		}
	}
}

// tlsInfo is what a paired device needs to keep its HTTPS link working: the hub's addresses
// (newest list), port, current and next pins, name and address record keys.
func (h *Hub) tlsInfo() map[string]any {
	var eps []string
	if h.Endpoints != nil {
		eps = h.Endpoints()
	}
	h.mu.Lock()
	pin, next, port, name := h.tlsPin, h.tlsNextPin, h.TLSPort, h.state.Name
	h.mu.Unlock()
	out := map[string]any{"hub_pin": pin, "port": port, "endpoints": eps, "hub_name": name, "record": h.RecordInfo()}
	if next != "" {
		out["hub_pin_next"] = next
	}
	return out
}

// serveTLSInfo is GET /.pan-link/tls-info, on the HTTPS link and in the tunnel. The device
// lists the hub pins it holds in ?have=, so the hub knows who is ready for a rotation.
func (h *Hub) serveTLSInfo(w http.ResponseWriter, r *http.Request, dev Device) {
	if h.TLSPin() == "" {
		writeJSON(w, 404, map[string]string{"error": "the https link is off on this hub"})
		return
	}
	if have := r.URL.Query().Get("have"); have != "" {
		h.noteHubPins(dev, strings.Split(have, ","))
	}
	info := h.tlsInfo()
	info["your_pin"] = dev.TLSPin // which key the hub knows this device by (after a lost answer to tls-key)
	writeJSON(w, 200, info)
}
