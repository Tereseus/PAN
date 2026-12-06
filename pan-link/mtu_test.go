package link

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tailscale/wireguard-go/conn"
	"github.com/tailscale/wireguard-go/conn/bindtest"
)

// The biggest UDP payload a 1280 byte IPv6 path carries without fragments (1280 - 40 - 8).
const ipv6MinPayload = 1232

// smallPathBind drops every datagram that would need fragments on a 1280 byte IPv6 path, as
// Tailscale's own IPv6 addresses did on the way to the car unit (board 1268, Dec 6).
type smallPathBind struct {
	conn.Bind
	dropped *int
}

func (b smallPathBind) Send(bufs [][]byte, ep conn.Endpoint, offset int) error {
	keep := bufs[:0:0]
	for _, p := range bufs {
		if len(p)-offset > ipv6MinPayload {
			*b.dropped++
			continue
		}
		keep = append(keep, p)
	}
	if len(keep) == 0 {
		return nil
	}
	return b.Bind.Send(keep, ep, offset)
}

func TestMTUFitsSmallestIPv6Path(t *testing.T) {
	// A packet of MTU bytes goes out with WireGuard's 32 bytes on top, inside UDP over IPv6.
	if MTU+32 > ipv6MinPayload {
		t.Fatalf("MTU %d: packets of %d bytes need fragments on a 1280 byte IPv6 path", MTU, MTU+32)
	}
}

// A reply far bigger than one packet (a Claude answer's done event is a few KB) crosses a path
// that loses anything over 1280 bytes, in the hub's direction, as it must in the car.
func TestBigReplyCrossesSmallPath(t *testing.T) { bigAcrossSmallPath(t) }

// The hub at 1200 and a device still at the old 1280 (the car until its next app build): the
// hub's own segments fit, and it advertises an MSS that keeps the device's segments small too.
// Big packets are lost both ways here.
func TestOldDeviceMTUCrossesSmallPath(t *testing.T) {
	spokeMTU = 1280
	t.Cleanup(func() { spokeMTU = MTU })
	bigAcrossSmallPath(t)
}

func bigAcrossSmallPath(t *testing.T) {
	big := strings.Repeat("a reply with its timing and steps, ", 600) // about 21 KB
	upload := strings.Repeat("sound ", 4000)                            // 24 KB the device sends up
	pan := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if len(b) != len(upload) {
			http.Error(w, "upload cut", 400)
			return
		}
		io.WriteString(w, big)
	}))
	t.Cleanup(pan.Close)

	binds := bindtest.NewChannelBinds()
	var dropped int
	th := newTestHub(t, pan.URL, smallPathBind{Bind: binds[0], dropped: &dropped}, "", []string{"127.0.0.1:2"})
	phoneBind := func() conn.Bind { return smallPathBind{Bind: binds[1], dropped: &dropped} }
	info, err := th.hub.StartPairing("Car unit", 0)
	if err != nil {
		t.Fatal(err)
	}
	uri, _ := info.URI()
	st, err := Pair(context.Background(), uri, "", phoneBind)
	if err != nil {
		t.Fatalf("pairing failed: %v", err)
	}
	phone, _, err := Connect(context.Background(), st, phoneBind)
	if err != nil {
		t.Fatalf("connect failed: %v", err)
	}
	defer phone.Close()

	req, _ := http.NewRequest("POST", hubURL(DefaultHubIP, "/api/v1/query/stream"), strings.NewReader(upload))
	resp, err := tunnelClient(phone, 8*time.Second).Do(req)
	if err != nil {
		t.Fatalf("request failed (dropped %d big packets): %v", dropped, err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("reply cut off after %d of %d bytes (dropped %d big packets): %v", len(b), len(big), dropped, err)
	}
	if string(b) != big {
		t.Fatalf("got %d bytes, want %d", len(b), len(big))
	}
	if dropped != 0 {
		t.Fatalf("%d packets were too big for the path", dropped)
	}
}
