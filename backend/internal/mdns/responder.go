package mdns

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	mdnsPort   = 5353
	mdnsGroup  = "224.0.0.251"
	defaultTTL = 120
	typeA      = 1
	typeANY    = 255
	classIN    = 1
	classANY   = 255
)

type question struct {
	name    string
	qtype   uint16
	qclass  uint16
	unicast bool
}

type aRecord struct {
	name string
	ip   net.IP
}

type ifaceAddr struct {
	ip    net.IP
	ipNet *net.IPNet
}

// Run starts a lightweight mDNS responder that answers A queries for the hostnames
// listed in hostsFile (one hostname per line) with the host's LAN IPv4 address.
func Run(ctx context.Context, hostsFile string) error {
	lc := net.ListenConfig{Control: reuseControl}
	pc, err := lc.ListenPacket(ctx, "udp4", fmt.Sprintf(":%d", mdnsPort))
	if err != nil {
		return fmt.Errorf("listen udp4 :%d: %w", mdnsPort, err)
	}
	defer pc.Close()

	go func() {
		<-ctx.Done()
		_ = pc.Close()
	}()

	joinAllInterfaces(pc, true)

	var (
		mu      sync.RWMutex
		hosts   = loadHostsFile(hostsFile)
		lastKey = hostsKey(hosts)
	)
	displayKey := lastKey
	if displayKey == "" {
		displayKey = "(none yet — waiting for .local domains)"
	}
	log.Printf("runodoo-mdns listening on udp4:%d for %d host(s): %s", mdnsPort, len(hosts), displayKey)

	if len(hosts) > 0 {
		go announceAll(ctx, pc, hosts)
	}

	go func() {
		reloadTicker := time.NewTicker(2 * time.Second)
		joinTicker := time.NewTicker(30 * time.Second)
		defer reloadTicker.Stop()
		defer joinTicker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-reloadTicker.C:
				next := loadHostsFile(hostsFile)
				nextKey := hostsKey(next)
				mu.RLock()
				changed := nextKey != lastKey
				mu.RUnlock()
				if changed {
					mu.Lock()
					hosts = next
					lastKey = nextKey
					mu.Unlock()
					updKey := nextKey
					if updKey == "" {
						updKey = "(none yet — waiting for .local domains)"
					}
					log.Printf("runodoo-mdns hosts updated (%d): %s", len(next), updKey)
					if len(next) > 0 {
						go announceAll(ctx, pc, next)
					}
				}
			case <-joinTicker.C:
				joinAllInterfaces(pc, false)
			}
		}
	}()

	mcastDst := &net.UDPAddr{IP: net.ParseIP(mdnsGroup).To4(), Port: mdnsPort}
	buf := make([]byte, 4096)

	for {
		n, srcAddr, err := pc.ReadFrom(buf)
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return nil
			}
			return fmt.Errorf("read mdns packet: %w", err)
		}
		if n < 12 {
			continue
		}
		pkt := buf[:n]
		// Ignore responses (QR bit set)
		if pkt[2]&0x80 != 0 {
			continue
		}

		questions := parseQuestions(pkt)
		if len(questions) == 0 {
			continue
		}

		queryID := binary.BigEndian.Uint16(pkt[0:2])
		addrs := eligibleLANIPs()

		var mcAnswers, ucAnswers []aRecord
		seenMC := make(map[string]struct{})
		seenUC := make(map[string]struct{})

		mu.RLock()
		for _, q := range questions {
			if (q.qtype != typeA && q.qtype != typeANY) || (q.qclass != classIN && q.qclass != classANY) {
				continue
			}
			key := strings.ToLower(strings.TrimSuffix(q.name, "."))
			if _, ok := hosts[key]; !ok {
				continue
			}
			ip := pickIPForPeer(srcAddr, addrs)
			if ip == nil {
				continue
			}
			if q.unicast {
				if _, dup := seenUC[key]; !dup {
					seenUC[key] = struct{}{}
					ucAnswers = append(ucAnswers, aRecord{name: key, ip: ip})
				}
			} else {
				if _, dup := seenMC[key]; !dup {
					seenMC[key] = struct{}{}
					mcAnswers = append(mcAnswers, aRecord{name: key, ip: ip})
				}
			}
		}
		mu.RUnlock()

		if len(mcAnswers) > 0 {
			resp := buildAResponse(0, false, mcAnswers)
			_, _ = pc.WriteTo(resp, mcastDst)
		}
		if len(ucAnswers) > 0 && srcAddr != nil {
			resp := buildAResponse(queryID, true, ucAnswers)
			_, _ = pc.WriteTo(resp, srcAddr)
		}
	}
}

func joinAllInterfaces(pc net.PacketConn, verbose bool) {
	addrs := eligibleLANIPs()
	joined := make([]string, 0, len(addrs))
	for _, a := range addrs {
		if err := joinMulticastIPv4(pc, a.ip); err == nil {
			joined = append(joined, a.ip.String())
		}
	}
	if verbose {
		if len(joined) == 0 {
			log.Printf("runodoo-mdns warning: no eligible LAN IPv4 interfaces found for multicast 224.0.0.251")
		} else {
			log.Printf("runodoo-mdns joined multicast 224.0.0.251 on LAN IPv4: %s", strings.Join(joined, ", "))
		}
	}
}

func announceAll(ctx context.Context, pc net.PacketConn, hosts map[string]struct{}) {
	addrs := eligibleLANIPs()
	if len(addrs) == 0 || len(hosts) == 0 {
		return
	}
	ip := addrs[0].ip
	records := make([]aRecord, 0, len(hosts))
	for h := range hosts {
		records = append(records, aRecord{name: h, ip: ip})
	}
	sort.Slice(records, func(i, j int) bool { return records[i].name < records[j].name })

	resp := buildAResponse(0, false, records)
	mcastDst := &net.UDPAddr{IP: net.ParseIP(mdnsGroup).To4(), Port: mdnsPort}
	_, _ = pc.WriteTo(resp, mcastDst)
	log.Printf("runodoo-mdns announced %d host(s) -> %s", len(records), ip.String())

	select {
	case <-ctx.Done():
		return
	case <-time.After(1 * time.Second):
	}
	_, _ = pc.WriteTo(resp, mcastDst)
}

func loadHostsFile(path string) map[string]struct{} {
	out := make(map[string]struct{})
	data, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	for _, rawLine := range strings.Split(string(data), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.ToLower(strings.TrimSuffix(line, "."))
		if line != "" {
			out[line] = struct{}{}
		}
	}
	return out
}

func hostsKey(hosts map[string]struct{}) string {
	if len(hosts) == 0 {
		return ""
	}
	keys := make([]string, 0, len(hosts))
	for k := range hosts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}

func eligibleLANIPs() []ifaceAddr {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	skipPrefixes := []string{"docker", "br-", "veth", "virbr", "cni", "flannel", "kube", "lo"}
	var primary, fallback []ifaceAddr

	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		name := strings.ToLower(iface.Name)
		isVirtual := false
		for _, p := range skipPrefixes {
			if strings.HasPrefix(name, p) {
				isVirtual = true
				break
			}
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
				continue
			}
			entry := ifaceAddr{ip: ip4, ipNet: ipNet}
			fallback = append(fallback, entry)
			if !isVirtual && iface.Flags&net.FlagMulticast != 0 {
				primary = append(primary, entry)
			}
		}
	}
	if len(primary) > 0 {
		return primary
	}
	return fallback
}

func pickIPForPeer(peer net.Addr, addrs []ifaceAddr) net.IP {
	if len(addrs) == 0 {
		return nil
	}
	if udpAddr, ok := peer.(*net.UDPAddr); ok && udpAddr != nil {
		if peerIP := udpAddr.IP.To4(); peerIP != nil {
			for _, a := range addrs {
				if a.ipNet != nil && a.ipNet.Contains(peerIP) {
					return a.ip
				}
			}
		}
	}
	return addrs[0].ip
}

func parseQuestions(pkt []byte) []question {
	if len(pkt) < 12 {
		return nil
	}
	if pkt[2]&0x80 != 0 {
		return nil
	}
	qdCount := int(binary.BigEndian.Uint16(pkt[4:6]))
	if qdCount == 0 {
		return nil
	}

	offset := 12
	questions := make([]question, 0, qdCount)
	for i := 0; i < qdCount; i++ {
		name, next, ok := decodeName(pkt, offset)
		if !ok || next+4 > len(pkt) {
			break
		}
		qtype := binary.BigEndian.Uint16(pkt[next : next+2])
		rawClass := binary.BigEndian.Uint16(pkt[next+2 : next+4])
		offset = next + 4
		questions = append(questions, question{
			name:    name,
			qtype:   qtype,
			qclass:  rawClass & 0x7FFF,
			unicast: rawClass&0x8000 != 0,
		})
	}
	return questions
}

func decodeName(pkt []byte, offset int) (string, int, bool) {
	var labels []string
	cur := offset
	nextOffset := 0
	jumped := false

	for jumps := 0; jumps < 16; jumps++ {
		if cur >= len(pkt) {
			return "", 0, false
		}
		length := int(pkt[cur])
		if length == 0 {
			if !jumped {
				nextOffset = cur + 1
			}
			return strings.Join(labels, "."), nextOffset, true
		}
		if length&0xC0 == 0xC0 {
			if cur+1 >= len(pkt) {
				return "", 0, false
			}
			ptr := int(binary.BigEndian.Uint16(pkt[cur:cur+2]) & 0x3FFF)
			if !jumped {
				nextOffset = cur + 2
				jumped = true
			}
			cur = ptr
			continue
		}
		if length > 63 || cur+1+length > len(pkt) {
			return "", 0, false
		}
		labels = append(labels, string(pkt[cur+1:cur+1+length]))
		cur += 1 + length
	}
	return "", 0, false
}

func encodeName(name string) []byte {
	name = strings.Trim(name, ".")
	if name == "" {
		return []byte{0}
	}
	parts := strings.Split(name, ".")
	buf := make([]byte, 0, len(name)+2)
	for _, p := range parts {
		if len(p) > 63 {
			p = p[:63]
		}
		buf = append(buf, byte(len(p)))
		buf = append(buf, p...)
	}
	buf = append(buf, 0)
	return buf
}

func buildAResponse(id uint16, unicast bool, records []aRecord) []byte {
	buf := make([]byte, 12, 12+len(records)*48)
	binary.BigEndian.PutUint16(buf[0:2], id)
	binary.BigEndian.PutUint16(buf[2:4], 0x8400) // QR=1, AA=1
	binary.BigEndian.PutUint16(buf[6:8], uint16(len(records)))

	classVal := uint16(classIN)
	if !unicast {
		classVal |= 0x8000 // cache-flush bit
	}

	for _, rec := range records {
		ip4 := rec.ip.To4()
		if ip4 == nil {
			continue
		}
		buf = append(buf, encodeName(rec.name)...)
		var tail [10]byte
		binary.BigEndian.PutUint16(tail[0:2], typeA)
		binary.BigEndian.PutUint16(tail[2:4], classVal)
		binary.BigEndian.PutUint32(tail[4:8], defaultTTL)
		binary.BigEndian.PutUint16(tail[8:10], 4)
		buf = append(buf, tail[:]...)
		buf = append(buf, ip4...)
	}
	return buf
}
