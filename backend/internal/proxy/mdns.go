package proxy

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/runodoo/runodoo/internal/docker"
	"github.com/runodoo/runodoo/internal/models"
)

// IsLocalDomain returns true if the normalized domain ends with ".local".
func IsLocalDomain(d string) bool {
	return strings.HasSuffix(NormalizeDomain(d), ".local")
}

// ValidateDomain validates a hostname, enforcing single-label rules for .local mDNS domains.
func ValidateDomain(d string) error {
	d = NormalizeDomain(d)
	if d == "" {
		return nil
	}
	if !isSafeHostname(d) {
		return fmt.Errorf("invalid domain name: %q", d)
	}
	if strings.HasSuffix(d, ".local") {
		label := strings.TrimSuffix(d, ".local")
		if label == "" || strings.Contains(label, ".") || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return fmt.Errorf("mDNS .local domain must be a single label without subdomains (e.g. odoo.local)")
		}
		if len(label) > 63 {
			return fmt.Errorf("mDNS .local label must be 63 characters or fewer")
		}
	}
	return nil
}

// ValidateDomains normalizes, validates, and forces HTTP-only on .local entries.
func ValidateDomains(domains []models.DomainConfig) ([]models.DomainConfig, error) {
	cleaned := make([]models.DomainConfig, 0, len(domains))
	for _, d := range domains {
		host := NormalizeDomain(d.Domain)
		if host == "" {
			continue
		}
		if err := ValidateDomain(host); err != nil {
			return nil, err
		}
		d.Domain = host
		if IsLocalDomain(host) {
			d.HasSSL = false
			d.ForceHTTPS = false
		}
		cleaned = append(cleaned, d)
	}
	return cleaned, nil
}

// CollectMDNSHosts gathers all unique, valid single-label .local domains configured across RunOdoo.
func (m *Manager) CollectMDNSHosts() []string {
	st := m.store.Get()
	seen := make(map[string]struct{})
	add := func(raw string) {
		d := NormalizeDomain(raw)
		if IsLocalDomain(d) && ValidateDomain(d) == nil {
			seen[d] = struct{}{}
		}
	}

	if panelHost := PanelDomain(st.Settings.RootDomain, st.Settings.PanelSubdomain); panelHost != "" {
		add(panelHost)
	}
	for _, inst := range st.Instances {
		for _, d := range inst.Domains {
			add(d.Domain)
		}
		if inst.Monitoring.Installed {
			for _, d := range inst.Monitoring.Domains {
				add(d.Domain)
			}
		}
		if inst.DBMode != models.DBModeShared && inst.PGAdmin.Installed {
			for _, d := range inst.PGAdmin.Domains {
				add(d.Domain)
			}
		}
	}
	if st.SharedPGAdmin.Installed {
		for _, d := range st.SharedPGAdmin.Domains {
			add(d.Domain)
		}
	}

	hosts := make([]string, 0, len(seen))
	for h := range seen {
		hosts = append(hosts, h)
	}
	sort.Strings(hosts)
	return hosts
}

// IsMDNSRunning reports whether the managed runodoo-mdns container is currently running.
func (m *Manager) IsMDNSRunning(ctx context.Context) bool {
	insp, err := m.docker.InspectContainer(ctx, m.cfg.MDNSContainer)
	return err == nil && insp.State.Running
}

func (m *Manager) resolveSelfImage(ctx context.Context) string {
	if host, err := os.Hostname(); err == nil && host != "" {
		if info, err := m.docker.InspectContainer(ctx, host); err == nil && info.Config.Image != "" {
			return info.Config.Image
		}
	}
	if info, err := m.docker.InspectContainer(ctx, "runodoo"); err == nil && info.Config.Image != "" {
		return info.Config.Image
	}
	return "runodoo:latest"
}

// SyncMDNS writes the active .local host list and ensures the runodoo-mdns sidecar
// container (network_mode=host) is running when MDNSEnabled is true and hosts exist,
// or stopped and removed otherwise.
func (m *Manager) SyncMDNS(ctx context.Context) error {
	st := m.store.Get()
	hosts := m.CollectMDNSHosts()

	if err := os.MkdirAll(m.cfg.MDNSDir(), 0o755); err != nil {
		return err
	}
	content := ""
	if len(hosts) > 0 {
		content = strings.Join(hosts, "\n") + "\n"
	}
	if err := os.WriteFile(filepath.Join(m.cfg.MDNSDir(), "hosts.txt"), []byte(content), 0o644); err != nil {
		return err
	}

	name := m.cfg.MDNSContainer
	insp, inspectErr := m.docker.InspectContainer(ctx, name)

	if !st.Settings.MDNSEnabled {
		if inspectErr == nil {
			_ = m.docker.StopContainer(ctx, name, 5)
			_ = m.docker.RemoveContainer(ctx, name, true)
		}
		return nil
	}

	if inspectErr == nil {
		if insp.State.Running {
			return nil
		}
		return m.docker.StartContainer(ctx, name)
	}

	_, err := m.docker.CreateContainer(ctx, docker.CreateContainerSpec{
		Name:  name,
		Image: m.resolveSelfImage(ctx),
		Env: []string{
			"RUNODOO_MDNS_HOSTS=/mdns/hosts.txt",
		},
		Labels: map[string]string{
			"runodoo.managed": "true",
			"runodoo.role":    "mdns",
		},
		Binds: []string{
			fmt.Sprintf("%s:/mdns:ro", m.cfg.HostMDNSDir()),
		},
		NetworkMode:   "host",
		RestartPolicy: "unless-stopped",
	})
	if err != nil {
		return err
	}
	if err := m.docker.StartContainer(ctx, name); err != nil {
		return err
	}
	return nil
}

// MDNSStatusInfo describes the current mDNS sidecar container state and active hosts.
type MDNSStatusInfo struct {
	Enabled       bool     `json:"enabled"`
	Running       bool     `json:"running"`
	State         string   `json:"state"`
	Error         string   `json:"error,omitempty"`
	ContainerName string   `json:"containerName"`
	Hosts         []string `json:"hosts"`
}

// MDNSStatus returns the current status of the managed runodoo-mdns sidecar.
func (m *Manager) MDNSStatus(ctx context.Context) MDNSStatusInfo {
	st := m.store.Get()
	hosts := m.CollectMDNSHosts()
	info := MDNSStatusInfo{
		Enabled:       st.Settings.MDNSEnabled,
		State:         "not_created",
		ContainerName: m.cfg.MDNSContainer,
		Hosts:         hosts,
	}
	insp, err := m.docker.InspectContainer(ctx, m.cfg.MDNSContainer)
	if err != nil {
		return info
	}
	info.Running = insp.State.Running
	if insp.State.Status != "" {
		info.State = insp.State.Status
	}
	info.Error = strings.TrimSpace(insp.State.Error)
	if !insp.State.Running && insp.State.ExitCode != 0 && info.Error == "" {
		info.Error = fmt.Sprintf("container exited with code %d", insp.State.ExitCode)
	}
	return info
}

// ControlMDNS performs start, stop, restart, or sync on the managed mDNS responder.
func (m *Manager) ControlMDNS(ctx context.Context, action string) error {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "start", "sync":
		if err := m.store.Update(func(s *models.State) error {
			s.Settings.MDNSEnabled = true
			return nil
		}); err != nil {
			return err
		}
		return m.SyncMDNS(ctx)
	case "stop":
		if err := m.store.Update(func(s *models.State) error {
			s.Settings.MDNSEnabled = false
			return nil
		}); err != nil {
			return err
		}
		return m.SyncMDNS(ctx)
	case "restart":
		if err := m.store.Update(func(s *models.State) error {
			s.Settings.MDNSEnabled = true
			return nil
		}); err != nil {
			return err
		}
		if err := m.SyncMDNS(ctx); err != nil {
			return err
		}
		return m.docker.RestartContainer(ctx, m.cfg.MDNSContainer, 5)
	default:
		return fmt.Errorf("unsupported mDNS action: %q", action)
	}
}

// MDNSLogs returns recent stdout+stderr logs from the managed runodoo-mdns container.
func (m *Manager) MDNSLogs(ctx context.Context, tail int) (string, error) {
	if tail <= 0 || tail > 1000 {
		tail = 150
	}
	if _, err := m.docker.InspectContainer(ctx, m.cfg.MDNSContainer); err != nil {
		return "Container runodoo-mdns belum berjalan. Aktifkan atau klik Start untuk memulai.", nil
	}
	return m.docker.ContainerLogs(ctx, m.cfg.MDNSContainer, tail)
}
