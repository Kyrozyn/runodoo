package proxy

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/runodoo/runodoo/internal/config"
	"github.com/runodoo/runodoo/internal/docker"
	"github.com/runodoo/runodoo/internal/models"
	"github.com/runodoo/runodoo/internal/store"
)

type Manager struct {
	cfg    *config.Config
	store  *store.Store
	docker *docker.Client
}

func NewManager(cfg *config.Config, st *store.Store, dc *docker.Client) *Manager {
	return &Manager{cfg: cfg, store: st, docker: dc}
}

// EnsureNginx ensures the managed Nginx reverse proxy container is created, running, and synced.
func (m *Manager) EnsureNginx(ctx context.Context) error {
	if err := m.docker.EnsureNetwork(ctx, m.cfg.DockerNetwork); err != nil {
		return err
	}
	if err := m.writeConfigs(); err != nil {
		return err
	}
	started, err := m.ensureNginxContainer(ctx)
	if err != nil {
		return err
	}
	if started {
		return m.SyncMDNS(ctx)
	}
	if err := m.ReloadNginx(ctx); err != nil {
		return err
	}
	return m.SyncMDNS(ctx)
}

// SyncAll regenerates Nginx configs for the panel and all Odoo instances,
// auto-starts Nginx if any domain is configured, and reloads Nginx.
func (m *Manager) SyncAll(ctx context.Context) error {
	hasAnyDomain, err := m.writeConfigsWithFlag()
	if err != nil {
		return err
	}
	if hasAnyDomain {
		started, err := m.ensureNginxContainer(ctx)
		if err != nil {
			return err
		}
		if started {
			return m.SyncMDNS(ctx)
		}
	}
	if err := m.ReloadNginx(ctx); err != nil {
		return err
	}
	return m.SyncMDNS(ctx)
}

func (m *Manager) ensureNginxContainer(ctx context.Context) (bool, error) {
	if err := m.docker.EnsureNetwork(ctx, m.cfg.DockerNetwork); err != nil {
		return false, err
	}
	insp, err := m.docker.InspectContainer(ctx, m.cfg.NginxContainer)
	if err == nil {
		if !insp.State.Running {
			if err := m.docker.StartContainer(ctx, m.cfg.NginxContainer); err != nil {
				return false, err
			}
			return true, nil
		}
		return false, nil
	}

	image := "nginx:1.30-alpine"
	if !m.docker.ImageExists(ctx, image) {
		if err := m.docker.PullImage(ctx, image); err != nil {
			return false, err
		}
	}

	_, err = m.docker.CreateContainer(ctx, docker.CreateContainerSpec{
		Name:  m.cfg.NginxContainer,
		Image: image,
		Labels: map[string]string{
			"runodoo.managed": "true",
			"runodoo.role":    "proxy",
		},
		Binds: []string{
			fmt.Sprintf("%s:/etc/nginx/conf.d:ro", m.cfg.HostNginxConfDir()),
			fmt.Sprintf("%s:/var/www/certbot:ro", m.cfg.HostCertbotWebroot()),
			fmt.Sprintf("%s:/etc/letsencrypt:ro", m.cfg.HostCertbotConfDir()),
		},
		PortMappings: map[string]string{
			"80/tcp":  "80",
			"443/tcp": "443",
		},
		Network:       m.cfg.DockerNetwork,
		RestartPolicy: "unless-stopped",
	})
	if err != nil {
		return false, err
	}
	if err := m.docker.StartContainer(ctx, m.cfg.NginxContainer); err != nil {
		return false, err
	}
	return true, nil
}

func (m *Manager) writeConfigs() error {
	_, err := m.writeConfigsWithFlag()
	return err
}

func (m *Manager) writeConfigsWithFlag() (bool, error) {
	confDir := m.cfg.NginxConfDir()
	if err := os.MkdirAll(confDir, 0o755); err != nil {
		return false, err
	}

	// Clean previously generated runodoo-*.conf files
	entries, _ := os.ReadDir(confDir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "runodoo-") && strings.HasSuffix(e.Name(), ".conf") {
			_ = os.Remove(filepath.Join(confDir, e.Name()))
		}
	}

	st := m.store.Get()
	hasAnyDomain := false

	// 1. Default catch-all server for ACME challenges & unknown hosts
	defaultConf := `server {
    listen 80 default_server;
    server_name _;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
        allow all;
    }

    location / {
        return 404 "RunOdoo: No application configured for this domain.\n";
    }
}
`
	if err := os.WriteFile(filepath.Join(confDir, "runodoo-00-default.conf"), []byte(defaultConf), 0o644); err != nil {
		return false, err
	}

	// 2. Panel domain config (e.g., panel.runodoo.example.com -> runodoo:3000)
	if panelHost := PanelDomain(st.Settings.RootDomain, st.Settings.PanelSubdomain); panelHost != "" {
		hasAnyDomain = true
		panelConf := m.renderPanelVhost(panelHost, st.Settings.PanelHasSSL, st.Settings.PanelForceHTTPS, m.store.ProxyToken())
		if err := os.WriteFile(filepath.Join(confDir, "runodoo-01-panel.conf"), []byte(panelConf), 0o644); err != nil {
			return false, err
		}
	}

	// 3. Per-instance Odoo vhosts
	for _, inst := range st.Instances {
		var domains []models.DomainConfig
		if inst.UseRootSubdomain && st.Settings.RootDomain != "" && !IsLocalDomain(st.Settings.RootDomain) {
			domains = append(domains, models.DomainConfig{
				Domain:     inst.Name + "." + st.Settings.RootDomain,
				HasSSL:     inst.RootSubdomainSSL,
				ForceHTTPS: inst.RootSubdomainSSL,
			})
		}
		domains = append(domains, inst.Domains...)

		if len(domains) == 0 {
			continue
		}

		var sb strings.Builder
		for _, d := range domains {
			if strings.TrimSpace(d.Domain) == "" {
				continue
			}
			hasAnyDomain = true
			sb.WriteString(m.renderOdooVhost(inst.ContainerName, d))
			sb.WriteString("\n")
		}
		if sb.Len() > 0 {
			fileName := fmt.Sprintf("runodoo-app-%s.conf", inst.Name)
			if err := os.WriteFile(filepath.Join(confDir, fileName), []byte(sb.String()), 0o644); err != nil {
				return false, err
			}
		}
	}

	// 4. Per-instance Grafana monitoring vhosts
	for _, inst := range st.Instances {
		if !inst.Monitoring.Installed {
			continue
		}
		var gDomains []models.DomainConfig
		if inst.Monitoring.UseRootSubdomain && st.Settings.RootDomain != "" && !IsLocalDomain(st.Settings.RootDomain) {
			gDomains = append(gDomains, models.DomainConfig{
				Domain:     "grafana." + inst.Name + "." + NormalizeDomain(st.Settings.RootDomain),
				HasSSL:     inst.Monitoring.RootSubdomainSSL,
				ForceHTTPS: inst.Monitoring.RootSubdomainForceHTTPS || inst.Monitoring.RootSubdomainSSL,
			})
		}
		gDomains = append(gDomains, inst.Monitoring.Domains...)

		grafanaContainer := inst.Monitoring.GrafanaContainer
		if grafanaContainer == "" {
			grafanaContainer = "runodoo-grafana-" + inst.Name
		}

		var sb strings.Builder
		for _, d := range gDomains {
			if strings.TrimSpace(d.Domain) == "" {
				continue
			}
			hasAnyDomain = true
			sb.WriteString(m.renderGrafanaVhost(grafanaContainer, d))
			sb.WriteString("\n")
		}
		if sb.Len() > 0 {
			fileName := fmt.Sprintf("runodoo-grafana-%s.conf", inst.Name)
			if err := os.WriteFile(filepath.Join(confDir, fileName), []byte(sb.String()), 0o644); err != nil {
				return false, err
			}
		}
	}

	// 5. Shared pgAdmin vhost (for instances using Shared PostgreSQL)
	if st.SharedPGAdmin.Installed {
		var spDomains []models.DomainConfig
		if st.SharedPGAdmin.UseRootSubdomain && st.Settings.RootDomain != "" && !IsLocalDomain(st.Settings.RootDomain) {
			spDomains = append(spDomains, models.DomainConfig{
				Domain:     "pgadmin." + NormalizeDomain(st.Settings.RootDomain),
				HasSSL:     st.SharedPGAdmin.RootSubdomainSSL,
				ForceHTTPS: st.SharedPGAdmin.RootSubdomainForceHTTPS || st.SharedPGAdmin.RootSubdomainSSL,
			})
		}
		spDomains = append(spDomains, st.SharedPGAdmin.Domains...)
		pgadminContainer := st.SharedPGAdmin.ContainerName
		if pgadminContainer == "" {
			pgadminContainer = "runodoo-pgadmin-shared"
		}
		var sb strings.Builder
		for _, d := range spDomains {
			if strings.TrimSpace(d.Domain) == "" {
				continue
			}
			hasAnyDomain = true
			sb.WriteString(m.renderServiceVhost(pgadminContainer+":80", "pgadmin_shared_upstream", d))
			sb.WriteString("\n")
		}
		if sb.Len() > 0 {
			if err := os.WriteFile(filepath.Join(confDir, "runodoo-pgadmin-shared.conf"), []byte(sb.String()), 0o644); err != nil {
				return false, err
			}
		}
	}

	// 6. Per-instance pgAdmin vhosts (dedicated PostgreSQL only)
	for _, inst := range st.Instances {
		if inst.DBMode == models.DBModeShared || !inst.PGAdmin.Installed {
			continue
		}
		var pDomains []models.DomainConfig
		if inst.PGAdmin.UseRootSubdomain && st.Settings.RootDomain != "" && !IsLocalDomain(st.Settings.RootDomain) {
			pDomains = append(pDomains, models.DomainConfig{
				Domain:     "pgadmin." + inst.Name + "." + NormalizeDomain(st.Settings.RootDomain),
				HasSSL:     inst.PGAdmin.RootSubdomainSSL,
				ForceHTTPS: inst.PGAdmin.RootSubdomainForceHTTPS || inst.PGAdmin.RootSubdomainSSL,
			})
		}
		pDomains = append(pDomains, inst.PGAdmin.Domains...)

		pgadminContainer := inst.PGAdmin.ContainerName
		if pgadminContainer == "" {
			pgadminContainer = "runodoo-pgadmin-" + inst.Name
		}

		var sb strings.Builder
		for _, d := range pDomains {
			if strings.TrimSpace(d.Domain) == "" {
				continue
			}
			hasAnyDomain = true
			sb.WriteString(m.renderServiceVhost(pgadminContainer+":80", "pgadmin_upstream", d))
			sb.WriteString("\n")
		}
		if sb.Len() > 0 {
			fileName := fmt.Sprintf("runodoo-pgadmin-%s.conf", inst.Name)
			if err := os.WriteFile(filepath.Join(confDir, fileName), []byte(sb.String()), 0o644); err != nil {
				return false, err
			}
		}
	}

	return hasAnyDomain, nil
}

// ReloadNginx tests and reloads Nginx if the container is currently running.
func (m *Manager) ReloadNginx(ctx context.Context) error {
	insp, err := m.docker.InspectContainer(ctx, m.cfg.NginxContainer)
	if err != nil || !insp.State.Running {
		return nil
	}
	out, code, err := m.docker.Exec(ctx, m.cfg.NginxContainer, []string{"sh", "-c", "nginx -t && nginx -s reload"}, nil)
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("nginx reload failed: %s", strings.TrimSpace(out))
	}
	return nil
}

// IssueSSL runs Certbot via webroot to obtain a Let's Encrypt certificate for the given domain.
func (m *Manager) IssueSSL(ctx context.Context, domain, email string) (string, error) {
	domain = NormalizeDomain(domain)
	if domain == "" {
		return "", fmt.Errorf("domain is required")
	}
	if IsLocalDomain(domain) {
		return "", fmt.Errorf("SSL via Let's Encrypt is not supported for .local mDNS domains (use HTTP only)")
	}
	if email == "" {
		st := m.store.Get()
		email = st.Settings.LetsEncryptEmail
	}
	if email == "" {
		return "", fmt.Errorf("Let's Encrypt email is required (configure in Settings first)")
	}

	// Ensure certbot webroot & .well-known/acme-challenge are world-readable (0755)
	// so the nginx worker user (UID 101 in nginx:alpine) never hits 403 Forbidden.
	for _, dir := range []string{
		filepath.Join(m.cfg.DataDir, "certbot"),
		m.cfg.CertbotWebroot(),
		filepath.Join(m.cfg.CertbotWebroot(), ".well-known"),
		filepath.Join(m.cfg.CertbotWebroot(), ".well-known", "acme-challenge"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return "", fmt.Errorf("failed preparing certbot webroot %s: %w", dir, err)
		}
		_ = os.Chmod(dir, 0o755)
	}

	// Ensure Nginx is running and serving /.well-known/acme-challenge/
	if err := m.EnsureNginx(ctx); err != nil {
		return "", fmt.Errorf("failed to start nginx before SSL issuance: %w", err)
	}

	logs, code, err := m.docker.RunOneShot(ctx, docker.CreateContainerSpec{
		Name:  "runodoo-certbot-" + strings.ReplaceAll(domain, ".", "-"),
		Image: "certbot/certbot:latest",
		Cmd: []string{
			"certonly", "--webroot",
			"-w", "/var/www/certbot",
			"-d", domain,
			"--email", email,
			"--agree-tos",
			"--non-interactive",
			"--keep-until-expiring",
		},
		Binds: []string{
			fmt.Sprintf("%s:/var/www/certbot", m.cfg.HostCertbotWebroot()),
			fmt.Sprintf("%s:/etc/letsencrypt", m.cfg.HostCertbotConfDir()),
		},
		Network: m.cfg.DockerNetwork,
	})
	if err != nil {
		return logs, err
	}
	if code != 0 {
		return logs, fmt.Errorf("certbot exited with code %d: %s", code, strings.TrimSpace(logs))
	}
	return logs, nil
}

// NormalizeDomain strips scheme, path, port, and surrounding whitespace/dots from a domain string.
func NormalizeDomain(d string) string {
	d = strings.TrimSpace(strings.ToLower(d))
	d = strings.TrimPrefix(d, "https://")
	d = strings.TrimPrefix(d, "http://")
	if idx := strings.IndexByte(d, '/'); idx != -1 {
		d = d[:idx]
	}
	if idx := strings.IndexByte(d, ':'); idx != -1 {
		d = d[:idx]
	}
	return strings.Trim(d, ".")
}

// PanelDomain computes the full panel hostname from rootDomain and panelSubdomain.
func PanelDomain(rootDomain, panelSubdomain string) string {
	root := NormalizeDomain(rootDomain)
	if root == "" {
		return ""
	}
	sub := strings.Trim(strings.TrimSpace(strings.ToLower(panelSubdomain)), ".")
	if sub == "" || sub == "@" {
		return root
	}
	return sub + "." + root
}

// CertExists checks whether Let's Encrypt cert files exist on disk for a domain.
func (m *Manager) CertExists(domain string) bool {
	domain = NormalizeDomain(domain)
	if !isSafeHostname(domain) {
		return false
	}
	absLiveDir, err := filepath.Abs(filepath.Join(m.cfg.CertbotConfDir(), "live"))
	if err != nil {
		return false
	}
	absDomainDir, err := filepath.Abs(filepath.Join(absLiveDir, domain))
	if err != nil || !strings.HasPrefix(absDomainDir, absLiveDir+string(os.PathSeparator)) {
		return false
	}
	fullchain := filepath.Join(absDomainDir, "fullchain.pem")
	privkey := filepath.Join(absDomainDir, "privkey.pem")
	if _, err := os.Stat(fullchain); err != nil {
		return false
	}
	if _, err := os.Stat(privkey); err != nil {
		return false
	}
	return true
}

func isSafeHostname(domain string) bool {
	if domain == "" || strings.Contains(domain, "..") {
		return false
	}
	for i := 0; i < len(domain); i++ {
		c := domain[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '.') {
			return false
		}
	}
	return true
}

func (m *Manager) renderPanelVhost(domain string, hasSSL, forceHTTPS bool, proxyToken string) string {
	useSSL := m.CertExists(domain)
	if IsLocalDomain(domain) {
		useSSL = false
		forceHTTPS = false
	}
	upstream := fmt.Sprintf("runodoo:%s", m.cfg.Port)

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf(`server {
    listen 80;
    server_name %s;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
        allow all;
    }
`, domain))

	if useSSL && forceHTTPS {
		sb.WriteString(`
    location / {
        return 301 https://$host$request_uri;
    }
}
`)
	} else {
		redirectBlock := ""
		if forceHTTPS {
			redirectBlock = `
    if ($http_x_forwarded_proto = "http") {
        return 301 https://$host$request_uri;
    }
`
		}
		sb.WriteString(fmt.Sprintf(`%s
    resolver 127.0.0.11 valid=10s ipv6=off;
    set $panel_upstream http://%s;
    client_max_body_size 512m;
    location / {
        proxy_pass $panel_upstream;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-RunOdoo-Proxy %s;
        proxy_read_timeout 3600s;
    }
}
`, redirectBlock, upstream, proxyToken))
	}

	if useSSL {
		sb.WriteString(fmt.Sprintf(`
server {
    listen 443 ssl;
    http2 on;
    server_name %s;

    ssl_certificate /etc/letsencrypt/live/%s/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/%s/privkey.pem;
    resolver 127.0.0.11 valid=10s ipv6=off;
    set $panel_upstream http://%s;
    client_max_body_size 512m;

    location / {
        proxy_pass $panel_upstream;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-RunOdoo-Proxy %s;
        proxy_read_timeout 3600s;
    }
}
`, domain, domain, domain, upstream, proxyToken))
	}
	return sb.String()
}

func (m *Manager) renderGrafanaVhost(grafanaContainer string, d models.DomainConfig) string {
	return m.renderServiceVhost(grafanaContainer+":3000", "grafana_upstream", d)
}

func (m *Manager) renderServiceVhost(upstream, varName string, d models.DomainConfig) string {
	domain := NormalizeDomain(d.Domain)
	useSSL := d.HasSSL && !IsLocalDomain(domain) && m.CertExists(domain)

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf(`server {
    listen 80;
    server_name %s;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
        allow all;
    }
`, domain))

	if useSSL && d.ForceHTTPS {
		sb.WriteString(`
    location / {
        return 301 https://$host$request_uri;
    }
}
`)
	} else {
		sb.WriteString(fmt.Sprintf(`
    resolver 127.0.0.11 valid=10s ipv6=off;
    set $%s %s;

    location / {
        proxy_pass http://$%s;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
    }
}
`, varName, upstream, varName))
	}

	if useSSL {
		sb.WriteString(fmt.Sprintf(`
server {
    listen 443 ssl;
    http2 on;
    server_name %s;

    ssl_certificate /etc/letsencrypt/live/%s/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/%s/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;

    resolver 127.0.0.11 valid=10s ipv6=off;
    set $%s %s;

    location / {
        proxy_pass http://$%s;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $http_host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 300s;
    }
}
`, domain, domain, domain, varName, upstream, varName))
	}

	return sb.String()
}

func (m *Manager) renderOdooVhost(containerName string, d models.DomainConfig) string {
	domain := strings.TrimSpace(strings.ToLower(d.Domain))
	domain = strings.TrimPrefix(domain, "https://")
	domain = strings.TrimPrefix(domain, "http://")
	if idx := strings.IndexByte(domain, '/'); idx != -1 {
		domain = domain[:idx]
	}
	useSSL := d.HasSSL && !IsLocalDomain(domain) && m.CertExists(domain)

	odooLocations := fmt.Sprintf(`    resolver 127.0.0.11 valid=10s ipv6=off;
    set $odoo_http http://%s:8069;
    set $odoo_ws http://%s:8072;

    client_max_body_size 512m;
    proxy_read_timeout 720s;
    proxy_connect_timeout 720s;
    proxy_send_timeout 720s;
    proxy_buffers 16 64k;
    proxy_buffer_size 128k;

    location /websocket {
        proxy_pass $odoo_ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /longpolling {
        proxy_pass $odoo_ws;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        proxy_pass $odoo_http;
        proxy_redirect off;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    gzip on;
    gzip_types text/css text/scss text/plain text/xml application/xml application/json application/javascript;
`, containerName, containerName)

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf(`server {
    listen 80;
    server_name %s;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
        allow all;
    }
`, domain))

	if useSSL && d.ForceHTTPS {
		sb.WriteString(`
    location / {
        return 301 https://$host$request_uri;
    }
}
`)
	} else {
		sb.WriteString("\n" + odooLocations + "}\n")
	}

	if useSSL {
		sb.WriteString(fmt.Sprintf(`
server {
    listen 443 ssl;
    http2 on;
    server_name %s;

    ssl_certificate /etc/letsencrypt/live/%s/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/%s/privkey.pem;

%s}
`, domain, domain, domain, odooLocations))
	}
	return sb.String()
}
