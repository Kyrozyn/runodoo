//go:build linux

package mdns

import (
	"fmt"
	"net"
	"syscall"
)

const soReusePort = 15

func reuseControl(_, _ string, c syscall.RawConn) error {
	var ctrlErr error
	if err := c.Control(func(fd uintptr) {
		if err := syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_REUSEADDR, 1); err != nil {
			ctrlErr = fmt.Errorf("SO_REUSEADDR: %w", err)
			return
		}
		if err := syscall.SetsockoptInt(int(fd), syscall.SOL_SOCKET, soReusePort, 1); err != nil {
			ctrlErr = fmt.Errorf("SO_REUSEPORT: %w", err)
			return
		}
	}); err != nil {
		return err
	}
	return ctrlErr
}

func joinMulticastIPv4(pc net.PacketConn, ifIP net.IP) error {
	ip4 := ifIP.To4()
	if ip4 == nil {
		return nil
	}
	uc, ok := pc.(*net.UDPConn)
	if !ok {
		return nil
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return err
	}
	mreq := &syscall.IPMreq{
		Multiaddr: [4]byte{224, 0, 0, 251},
		Interface: [4]byte{ip4[0], ip4[1], ip4[2], ip4[3]},
	}
	var sockErr error
	if err := raw.Control(func(fd uintptr) {
		sockErr = syscall.SetsockoptIPMreq(int(fd), syscall.IPPROTO_IP, syscall.IP_ADD_MEMBERSHIP, mreq)
	}); err != nil {
		return err
	}
	return sockErr
}
