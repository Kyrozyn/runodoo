package mdns

import (
	"encoding/binary"
	"net"
	"os"
	"path/filepath"
	"testing"
)

func buildQueryPacket(id uint16, names []string, unicast bool) []byte {
	pkt := make([]byte, 12)
	binary.BigEndian.PutUint16(pkt[0:2], id)
	binary.BigEndian.PutUint16(pkt[4:6], uint16(len(names)))
	classVal := uint16(classIN)
	if unicast {
		classVal |= 0x8000
	}
	for _, n := range names {
		pkt = append(pkt, encodeName(n)...)
		var tail [4]byte
		binary.BigEndian.PutUint16(tail[0:2], typeA)
		binary.BigEndian.PutUint16(tail[2:4], classVal)
		pkt = append(pkt, tail[:]...)
	}
	return pkt
}

func TestParseQuestions(t *testing.T) {
	pkt := buildQueryPacket(0x1234, []string{"panel.local", "odoo.local"}, true)
	qs := parseQuestions(pkt)
	if len(qs) != 2 {
		t.Fatalf("expected 2 questions, got %d", len(qs))
	}
	if qs[0].name != "panel.local" || !qs[0].unicast || qs[0].qtype != typeA || qs[0].qclass != classIN {
		t.Fatalf("unexpected q[0]: %+v", qs[0])
	}
	if qs[1].name != "odoo.local" {
		t.Fatalf("unexpected q[1]: %+v", qs[1])
	}

	// Compressed second QNAME pointing to offset 12
	comp := buildQueryPacket(0x0001, []string{"erp.local"}, false)
	binary.BigEndian.PutUint16(comp[4:6], 2)
	comp = append(comp, 0xC0, 12, 0x00, typeA, 0x00, classIN)
	qsComp := parseQuestions(comp)
	if len(qsComp) != 2 || qsComp[1].name != "erp.local" {
		t.Fatalf("expected compressed name erp.local, got %+v", qsComp)
	}

	// Response packet (QR=1) must be ignored
	resp := buildAResponse(0, false, []aRecord{{name: "panel.local", ip: net.IPv4(192, 168, 1, 10)}})
	if qsResp := parseQuestions(resp); len(qsResp) != 0 {
		t.Fatalf("expected 0 questions for response packet, got %d", len(qsResp))
	}
}

func TestBuildAResponse(t *testing.T) {
	ip := net.IPv4(192, 168, 1, 50)

	mc := buildAResponse(0, false, []aRecord{{name: "panel.local", ip: ip}})
	if id := binary.BigEndian.Uint16(mc[0:2]); id != 0 {
		t.Fatalf("expected id 0, got %d", id)
	}
	if flags := binary.BigEndian.Uint16(mc[2:4]); flags != 0x8400 {
		t.Fatalf("expected flags 0x8400, got 0x%04x", flags)
	}
	if an := binary.BigEndian.Uint16(mc[6:8]); an != 1 {
		t.Fatalf("expected 1 answer, got %d", an)
	}
	name, off, ok := decodeName(mc, 12)
	if !ok || name != "panel.local" {
		t.Fatalf("failed decoding answer name: ok=%v name=%q", ok, name)
	}
	if cls := binary.BigEndian.Uint16(mc[off+2 : off+4]); cls != 0x8001 {
		t.Fatalf("expected cache-flush class 0x8001, got 0x%04x", cls)
	}
	if ttl := binary.BigEndian.Uint32(mc[off+4 : off+8]); ttl != defaultTTL {
		t.Fatalf("expected ttl %d, got %d", defaultTTL, ttl)
	}
	if !net.IP(mc[off+10 : off+14]).Equal(ip) {
		t.Fatalf("unexpected IP bytes: %v", mc[off+10:off+14])
	}

	uc := buildAResponse(0x4321, true, []aRecord{{name: "panel.local", ip: ip}})
	if id := binary.BigEndian.Uint16(uc[0:2]); id != 0x4321 {
		t.Fatalf("expected id 0x4321, got 0x%04x", id)
	}
	_, uOff, _ := decodeName(uc, 12)
	if cls := binary.BigEndian.Uint16(uc[uOff+2 : uOff+4]); cls != 0x0001 {
		t.Fatalf("expected unicast class 0x0001, got 0x%04x", cls)
	}
}

func TestLoadHostsFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "hosts.txt")
	content := "# comment\n\n  Panel.Local. \nodoo.local\n"
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	hosts := loadHostsFile(p)
	if len(hosts) != 2 {
		t.Fatalf("expected 2 hosts, got %d", len(hosts))
	}
	if _, ok := hosts["panel.local"]; !ok {
		t.Fatalf("missing panel.local")
	}
	if _, ok := hosts["odoo.local"]; !ok {
		t.Fatalf("missing odoo.local")
	}
}

func TestPickIPForPeer(t *testing.T) {
	_, netA, _ := net.ParseCIDR("10.0.0.0/24")
	_, netB, _ := net.ParseCIDR("192.168.1.0/24")
	addrs := []ifaceAddr{
		{ip: net.IPv4(10, 0, 0, 10), ipNet: netA},
		{ip: net.IPv4(192, 168, 1, 20), ipNet: netB},
	}

	gotB := pickIPForPeer(&net.UDPAddr{IP: net.IPv4(192, 168, 1, 99), Port: 5353}, addrs)
	if !gotB.Equal(net.IPv4(192, 168, 1, 20)) {
		t.Fatalf("expected 192.168.1.20, got %v", gotB)
	}

	gotFallback := pickIPForPeer(&net.UDPAddr{IP: net.IPv4(172, 16, 0, 5), Port: 5353}, addrs)
	if !gotFallback.Equal(net.IPv4(10, 0, 0, 10)) {
		t.Fatalf("expected fallback 10.0.0.10, got %v", gotFallback)
	}
}
