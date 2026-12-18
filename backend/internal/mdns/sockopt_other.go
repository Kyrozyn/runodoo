//go:build !linux

package mdns

import (
	"net"
	"syscall"
)

func reuseControl(_, _ string, _ syscall.RawConn) error {
	return nil
}

func joinMulticastIPv4(_ net.PacketConn, _ net.IP) error {
	return nil
}
