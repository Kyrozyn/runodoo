package pgadmin

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/mail"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/runodoo/runodoo/internal/config"
	"github.com/runodoo/runodoo/internal/database"
	"github.com/runodoo/runodoo/internal/docker"
	"github.com/runodoo/runodoo/internal/models"
	"github.com/runodoo/runodoo/internal/proxy"
	"github.com/runodoo/runodoo/internal/store"
)

const PGAdminImage = "dpage/pgadmin4:latest"

type Manager struct {
	cfg      *config.Config
	store    *store.Store
	docker   *docker.Client
	db       *database.Manager
	proxy    *proxy.Manager
	installs *models.InstallTracker
}

func NewManager(cfg *config.Config, st *store.Store, dc *docker.Client, db *database.Manager, px *proxy.Manager) *Manager {
	return &Manager{cfg: cfg, store: st, docker: dc, db: db, proxy: px, installs: models.NewInstallTracker()}
}

type PGAdminStatus struct {
	Shared           bool                 `json:"shared"`
	Config           models.PGAdminConfig `json:"config"`
	ContainerStatus  string               `json:"containerStatus"`
	Ready            bool                 `json:"ready"`
	PrimaryURL       string               `json:"primaryUrl"`
	RootSubdomainURL string               `json:"rootSubdomainUrl"`
	DBHost           string               `json:"dbHost"`
	DBUser           string               `json:"dbUser"`
}

type InstallRequest struct {
	ExposePort       bool                  `json:"exposePort"`
	HTTPPort         int                   `json:"httpPort"`
	UseRootSubdomain bool                  `json:"useRootSubdomain"`
	Domains          []models.DomainConfig `json:"domains"`
	Email            string                `json:"email"`
	Password         string                `json:"password"`
}

type UpdateConfigRequest struct {
	ExposePort              *bool                  `json:"exposePort,omitempty"`
	HTTPPort                *int                   `json:"httpPort,omitempty"`
	UseRootSubdomain        *bool                  `json:"useRootSubdomain,omitempty"`
	RootSubdomainSSL        *bool                  `json:"rootSubdomainSsl,omitempty"`
	RootSubdomainForceHTTPS *bool                  `json:"rootSubdomainForceHttps,omitempty"`
	Domains                 *[]models.DomainConfig `json:"domains,omitempty"`
}

func isSharedMode(inst models.OdooInstance) bool {
	return inst.DBMode == models.DBModeShared
}

func containerNameFor(inst models.OdooInstance) string {
	if isSharedMode(inst) {
		return "runodoo-pgadmin-shared"
	}
	if inst.PGAdmin.ContainerName != "" {
		return inst.PGAdmin.ContainerName
	}
	return "runodoo-pgadmin-" + inst.Name
}

func rootSubdomainFor(inst models.OdooInstance, rootDomain string) string {
	norm := proxy.NormalizeDomain(rootDomain)
	if norm == "" {
		return ""
	}
	if isSharedMode(inst) {
		return "pgadmin." + norm
	}
	return "pgadmin." + inst.Name + "." + norm
}

func (m *Manager) getConfig(inst models.OdooInstance) models.PGAdminConfig {
	if isSharedMode(inst) {
		return m.store.Get().SharedPGAdmin
	}
	return inst.PGAdmin
}

func (m *Manager) instPGAdminDir(inst models.OdooInstance) string {
	if isSharedMode(inst) {
		return filepath.Join(m.cfg.DataDir, "pgadmin-shared")
	}
	return filepath.Join(m.cfg.InstancesDir(), inst.Name, "pgadmin")
}

func (m *Manager) hostInstPGAdminDir(inst models.OdooInstance) string {
	if isSharedMode(inst) {
		return filepath.Join(m.cfg.HostDataDir, "pgadmin-shared")
	}
	return filepath.Join(m.cfg.HostInstancesDir(), inst.Name, "pgadmin")
}

func (m *Manager) nextPGAdminPort() int {
	st := m.store.Get()
	used := map[int]bool{}
	if st.SharedPGAdmin.HTTPPort > 0 {
		used[st.SharedPGAdmin.HTTPPort] = true
	}
	for _, i := range st.Instances {
		used[i.HTTPPort] = true
		used[i.LongpollingPort] = true
		if i.Monitoring.HTTPPort > 0 {
			used[i.Monitoring.HTTPPort] = true
		}
		if i.PGAdmin.HTTPPort > 0 {
			used[i.PGAdmin.HTTPPort] = true
		}
	}
	port := 5050
	for used[port] {
		port++
	}
	return port
}

func (m *Manager) dbCredsForPGAdmin(inst models.OdooInstance) (host, user, pass, maintDB, serverName string) {
	if isSharedMode(inst) {
		st := m.store.Get()
		host = st.SharedPostgres.ContainerName
		if host == "" {
			host = inst.DBContainerName
		}
		return host, st.SharedPostgres.SuperUser, st.SharedPostgres.SuperPassword, "postgres", "Shared PostgreSQL"
	}
	host = inst.DBContainerName
	if host == "" {
		host = inst.DBHost
	}
	user, pass = m.db.AdminCredsForInstance(inst)
	return host, user, pass, "postgres", inst.Name + " PostgreSQL"
}

func (m *Manager) Status(ctx context.Context, inst models.OdooInstance) PGAdminStatus {
	st := m.store.Get()
	cfg := m.getConfig(inst)
	cfg.ContainerName = containerNameFor(inst)
	if cfg.Domains == nil {
		cfg.Domains = []models.DomainConfig{}
	}
	if cfg.HTTPPort == 0 {
		cfg.HTTPPort = m.nextPGAdminPort()
	}
	if cfg.Email == "" {
		cfg.Email = "admin@runodoo.com"
	}

	cStatus := "not_found"
	ready := false
	if insp, err := m.docker.InspectContainer(ctx, cfg.ContainerName); err == nil {
		cStatus = insp.State.Status
		if !cfg.Installed {
			cfg.Installed = true
			if binds, ok := insp.HostConfig.PortBindings["80/tcp"]; ok && len(binds) > 0 && binds[0].HostPort != "" {
				if p, pErr := strconv.Atoi(binds[0].HostPort); pErr == nil && p > 0 {
					cfg.ExposePort = true
					cfg.HTTPPort = p
				}
			}
			for _, envLine := range insp.Config.Env {
				if strings.HasPrefix(envLine, "PGADMIN_DEFAULT_EMAIL=") && cfg.Email == "" {
					cfg.Email = strings.TrimPrefix(envLine, "PGADMIN_DEFAULT_EMAIL=")
				} else if strings.HasPrefix(envLine, "PGADMIN_DEFAULT_PASSWORD=") && cfg.Password == "" {
					cfg.Password = strings.TrimPrefix(envLine, "PGADMIN_DEFAULT_PASSWORD=")
				}
			}
			_ = m.savePGAdminConfig(inst, cfg)
		}
		if cStatus == "running" {
			ready = probePGAdminReady(ctx, cfg.ContainerName)
		}
	}

	dbHost, dbUser, _, _, _ := m.dbCredsForPGAdmin(inst)
	res := PGAdminStatus{
		Shared:          isSharedMode(inst),
		Config:          cfg,
		ContainerStatus: cStatus,
		Ready:           ready,
		DBHost:          dbHost,
		DBUser:          dbUser,
	}

	if cfg.UseRootSubdomain && st.Settings.RootDomain != "" {
		scheme := "http"
		if cfg.RootSubdomainSSL {
			scheme = "https"
		}
		sub := rootSubdomainFor(inst, st.Settings.RootDomain)
		res.RootSubdomainURL = fmt.Sprintf("%s://%s", scheme, sub)
		res.PrimaryURL = res.RootSubdomainURL
	}
	for _, d := range cfg.Domains {
		if norm := proxy.NormalizeDomain(d.Domain); norm != "" {
			scheme := "http"
			if d.HasSSL {
				scheme = "https"
			}
			res.PrimaryURL = fmt.Sprintf("%s://%s", scheme, norm)
			break
		}
	}
	if res.PrimaryURL == "" && cfg.ExposePort && cfg.HTTPPort > 0 {
		res.PrimaryURL = fmt.Sprintf(":%d", cfg.HTTPPort)
	}
	return res
}

func probePGAdminReady(ctx context.Context, containerName string) bool {
	if strings.TrimSpace(containerName) == "" {
		return false
	}
	probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, fmt.Sprintf("http://%s:80/misc/ping", containerName), nil)
	if err != nil {
		return false
	}
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	_ = resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 400
}

func (m *Manager) writePGAdminFiles(inst models.OdooInstance, cfg models.PGAdminConfig) error {
	baseDir := m.instPGAdminDir(inst)
	dataDir := filepath.Join(baseDir, "data")
	if err := os.MkdirAll(dataDir, 0o777); err != nil {
		return err
	}
	_ = os.Chown(dataDir, 5050, 5050)

	dbHost, dbUser, dbPass, maintDB, serverName := m.dbCredsForPGAdmin(inst)

	serversDoc := map[string]any{
		"Servers": map[string]any{
			"1": map[string]any{
				"Name":          serverName,
				"Group":         "Servers",
				"Host":          dbHost,
				"Port":          5432,
				"MaintenanceDB": maintDB,
				"Username":      dbUser,
				"SSLMode":       "prefer",
				"PassFile":      "pgpass",
			},
		},
	}
	serversBytes, err := json.MarshalIndent(serversDoc, "", "  ")
	if err != nil {
		return err
	}
	serversPath := filepath.Join(baseDir, "servers.json")
	if err := os.WriteFile(serversPath, serversBytes, 0o644); err != nil {
		return err
	}

	pgpassLine := fmt.Sprintf("*:5432:*:%s:%s\n", dbUser, dbPass)
	pgpassPath := filepath.Join(baseDir, "pgpass")
	if err := os.WriteFile(pgpassPath, []byte(pgpassLine), 0o600); err != nil {
		return err
	}
	_ = os.Chown(pgpassPath, 5050, 5050)

	// pgAdmin Server Mode resolves relative PassFile ("pgpass") inside /var/lib/pgadmin/storage/<email_with_@_as_underscore>/
	if cfg.Email != "" {
		sanitizedEmail := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(cfg.Email)), "@", "_")
		if sanitizedEmail != "" && sanitizedEmail != "." && sanitizedEmail != ".." && !strings.ContainsAny(sanitizedEmail, "/\\") && !strings.Contains(sanitizedEmail, "..") {
			storageRoot := filepath.Join(dataDir, "storage")
			storageDir := filepath.Join(storageRoot, filepath.Base(sanitizedEmail))
			if rel, err := filepath.Rel(storageRoot, storageDir); err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !strings.HasPrefix(rel, "../") && !filepath.IsAbs(rel) {
				if err := os.MkdirAll(storageDir, 0o700); err == nil {
					_ = os.Chown(storageRoot, 5050, 5050)
					_ = os.Chown(storageDir, 5050, 5050)
					storagePgpass := filepath.Join(storageDir, "pgpass")
					if err := os.WriteFile(storagePgpass, []byte(pgpassLine), 0o600); err == nil {
						_ = os.Chown(storagePgpass, 5050, 5050)
					}
				}
			}
		}
	}
	return nil
}

func (m *Manager) deployContainer(ctx context.Context, inst models.OdooInstance, cfg models.PGAdminConfig, onLog func(string)) error {
	logf := func(format string, args ...any) {
		if onLog != nil {
			onLog(fmt.Sprintf(format+"\n", args...))
		}
	}

	if err := m.docker.EnsureNetwork(ctx, m.cfg.DockerNetwork); err != nil {
		return err
	}
	if err := m.writePGAdminFiles(inst, cfg); err != nil {
		return err
	}

	if !m.docker.ImageExists(ctx, PGAdminImage) {
		logf("Pulling %s...", PGAdminImage)
		if err := m.docker.PullImageWithProgress(ctx, PGAdminImage, func(line string) {
			if onLog != nil {
				onLog(line + "\n")
			}
		}); err != nil {
			return err
		}
	}

	cName := cfg.ContainerName
	logf("Deploying container %s...", cName)
	_ = m.docker.StopContainer(ctx, cName, 10)
	_ = m.docker.RemoveContainer(ctx, cName, true)

	hostDir := m.hostInstPGAdminDir(inst)
	ports := map[string]string{}
	if cfg.ExposePort && cfg.HTTPPort > 0 {
		ports["80/tcp"] = strconv.Itoa(cfg.HTTPPort)
	}

	spec := docker.CreateContainerSpec{
		Name:          cName,
		Image:         PGAdminImage,
		Network:       m.cfg.DockerNetwork,
		RestartPolicy: "unless-stopped",
		PortMappings:  ports,
		Env: []string{
			"PGADMIN_DEFAULT_EMAIL=" + cfg.Email,
			"PGADMIN_DEFAULT_PASSWORD=" + cfg.Password,
			"PGADMIN_SERVER_JSON_FILE=/pgadmin4/servers.json",
			"PGPASSFILE=/pgadmin4/pgpass",
			"PGADMIN_CONFIG_ENHANCED_COOKIE_PROTECTION=False",
			"PGADMIN_CONFIG_WTF_CSRF_CHECK_DEFAULT=False",
			"PGADMIN_CONFIG_ALLOW_SPECIAL_EMAIL_DOMAINS=['local']",
		},
		Binds: []string{
			filepath.Join(hostDir, "data") + ":/var/lib/pgadmin",
			filepath.Join(hostDir, "servers.json") + ":/pgadmin4/servers.json:ro",
			filepath.Join(hostDir, "pgpass") + ":/pgadmin4/pgpass:ro",
		},
		Labels: map[string]string{
			"runodoo.managed":  "true",
			"runodoo.role":     "pgadmin",
			"runodoo.instance": inst.Name,
		},
	}

	id, err := m.docker.CreateContainer(ctx, spec)
	if err != nil {
		return err
	}
	if err := m.docker.StartContainer(ctx, id); err != nil {
		return err
	}
	logf("pgAdmin container started (%s).", cName)
	return nil
}

func isValidPGAdminEmail(email string) bool {
	email = strings.TrimSpace(email)
	if email == "" || strings.ContainsAny(email, "/\\") || strings.Contains(email, "..") {
		return false
	}
	addr, err := mail.ParseAddress(email)
	return err == nil && addr.Address == email && strings.Contains(addr.Address, "@")
}

func installKeyFor(inst models.OdooInstance) string {
	if isSharedMode(inst) {
		return "shared"
	}
	return inst.ID
}

// StartInstall runs pgAdmin deployment in the background so progress and logs
// survive page/tab navigation.
func (m *Manager) StartInstall(inst models.OdooInstance, req InstallRequest) (models.StackInstallProgress, error) {
	key := installKeyFor(inst)
	prog, started := m.installs.Start(key, fmt.Sprintf("$ runodoo pgadmin install --instance %s\n", inst.Name))
	if !started {
		return prog, fmt.Errorf("pgAdmin deployment is already in progress")
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer cancel()
		_, err := m.InstallWithLog(ctx, inst, req, func(line string) {
			m.installs.AppendLog(key, line)
		})
		m.installs.Finish(key, err)
	}()
	return prog, nil
}

// GetInstallProgress returns the current background deployment progress for pgAdmin.
func (m *Manager) GetInstallProgress(inst models.OdooInstance) models.StackInstallProgress {
	return m.installs.Get(installKeyFor(inst))
}

func (m *Manager) InstallWithLog(ctx context.Context, inst models.OdooInstance, req InstallRequest, onLog func(string)) (PGAdminStatus, error) {
	email := strings.TrimSpace(req.Email)
	if email == "" {
		email = "admin@runodoo.com"
	}
	if !isValidPGAdminEmail(email) {
		return PGAdminStatus{}, fmt.Errorf("valid email address is required for pgAdmin login")
	}
	password := strings.TrimSpace(req.Password)
	if password == "" {
		password = randomPassword()
	}
	port := req.HTTPPort
	if port <= 0 {
		port = m.nextPGAdminPort()
	}

	if req.UseRootSubdomain && proxy.IsLocalDomain(m.store.Get().Settings.RootDomain) {
		return PGAdminStatus{}, fmt.Errorf("root subdomain cannot be used with .local mDNS domains; add a single-label custom domain (e.g. pgadmin.local) instead")
	}
	cleanedDomains, err := proxy.ValidateDomains(req.Domains)
	if err != nil {
		return PGAdminStatus{}, err
	}
	cfg := models.PGAdminConfig{
		Installed:        true,
		ContainerName:    containerNameFor(inst),
		ExposePort:       req.ExposePort,
		HTTPPort:         port,
		UseRootSubdomain: req.UseRootSubdomain,
		Domains:          cleanedDomains,
		Email:            email,
		Password:         password,
	}

	if err := m.deployContainer(ctx, inst, cfg, onLog); err != nil {
		return PGAdminStatus{}, err
	}

	if err := m.savePGAdminConfig(inst, cfg); err != nil {
		return PGAdminStatus{}, err
	}
	_ = m.proxy.SyncAll(ctx)

	updated, _ := m.store.FindInstance(inst.ID)
	return m.Status(ctx, updated), nil
}

func (m *Manager) UpdateConfig(ctx context.Context, inst models.OdooInstance, req UpdateConfigRequest) (PGAdminStatus, error) {
	cfg := m.getConfig(inst)
	cfg.ContainerName = containerNameFor(inst)

	needRecreate := false
	if req.ExposePort != nil && *req.ExposePort != cfg.ExposePort {
		cfg.ExposePort = *req.ExposePort
		needRecreate = true
	}
	if req.HTTPPort != nil && *req.HTTPPort > 0 && *req.HTTPPort != cfg.HTTPPort {
		cfg.HTTPPort = *req.HTTPPort
		needRecreate = true
	}
	if req.UseRootSubdomain != nil {
		if *req.UseRootSubdomain && proxy.IsLocalDomain(m.store.Get().Settings.RootDomain) {
			return PGAdminStatus{}, fmt.Errorf("root subdomain cannot be used with .local mDNS domains; add a single-label custom domain (e.g. pgadmin.local) instead")
		}
		cfg.UseRootSubdomain = *req.UseRootSubdomain
	}
	if req.RootSubdomainSSL != nil {
		cfg.RootSubdomainSSL = *req.RootSubdomainSSL
	}
	if req.RootSubdomainForceHTTPS != nil {
		cfg.RootSubdomainForceHTTPS = *req.RootSubdomainForceHTTPS
	}
	if req.Domains != nil {
		cleanedDomains, err := proxy.ValidateDomains(*req.Domains)
		if err != nil {
			return PGAdminStatus{}, err
		}
		cfg.Domains = cleanedDomains
	}

	if cfg.Installed && needRecreate {
		if err := m.deployContainer(ctx, inst, cfg, nil); err != nil {
			return PGAdminStatus{}, err
		}
	}

	if err := m.savePGAdminConfig(inst, cfg); err != nil {
		return PGAdminStatus{}, err
	}
	if err := m.proxy.SyncAll(ctx); err != nil {
		return PGAdminStatus{}, err
	}

	updated, _ := m.store.FindInstance(inst.ID)
	return m.Status(ctx, updated), nil
}

func (m *Manager) UpdateAccount(ctx context.Context, inst models.OdooInstance, email, password string) (PGAdminStatus, error) {
	email = strings.TrimSpace(email)
	password = strings.TrimSpace(password)
	if !isValidPGAdminEmail(email) {
		return PGAdminStatus{}, fmt.Errorf("valid email address is required")
	}
	if len(password) < 6 {
		return PGAdminStatus{}, fmt.Errorf("password must be at least 6 characters")
	}

	cfg := m.getConfig(inst)
	cfg.ContainerName = containerNameFor(inst)
	cfg.Email = email
	cfg.Password = password

	if cfg.Installed {
		// Remove old pgadmin4.db so new PGADMIN_DEFAULT_EMAIL/PASSWORD take effect cleanly
		_ = os.Remove(filepath.Join(m.instPGAdminDir(inst), "data", "pgadmin4.db"))
		if err := m.deployContainer(ctx, inst, cfg, nil); err != nil {
			return PGAdminStatus{}, err
		}
	}

	if err := m.savePGAdminConfig(inst, cfg); err != nil {
		return PGAdminStatus{}, err
	}
	updated, _ := m.store.FindInstance(inst.ID)
	return m.Status(ctx, updated), nil
}

func (m *Manager) IssueDomainSSL(ctx context.Context, inst models.OdooInstance, domain string) (PGAdminStatus, error) {
	domain = proxy.NormalizeDomain(domain)
	if domain == "" {
		return PGAdminStatus{}, fmt.Errorf("domain is required")
	}
	st := m.store.Get()
	if st.Settings.LetsEncryptEmail == "" {
		return PGAdminStatus{}, fmt.Errorf("set Let's Encrypt Email in Settings first")
	}
	if _, err := m.proxy.IssueSSL(ctx, domain, st.Settings.LetsEncryptEmail); err != nil {
		return PGAdminStatus{}, err
	}

	cfg := m.getConfig(inst)
	rootSub := rootSubdomainFor(inst, st.Settings.RootDomain)
	if rootSub != "" && domain == rootSub {
		cfg.RootSubdomainSSL = true
		cfg.RootSubdomainForceHTTPS = true
	} else {
		found := false
		for i := range cfg.Domains {
			if proxy.NormalizeDomain(cfg.Domains[i].Domain) == domain {
				cfg.Domains[i].HasSSL = true
				cfg.Domains[i].ForceHTTPS = true
				found = true
				break
			}
		}
		if !found {
			cfg.Domains = append(cfg.Domains, models.DomainConfig{
				Domain:     domain,
				HasSSL:     true,
				ForceHTTPS: true,
			})
		}
	}

	if err := m.savePGAdminConfig(inst, cfg); err != nil {
		return PGAdminStatus{}, err
	}
	if err := m.proxy.SyncAll(ctx); err != nil {
		return PGAdminStatus{}, err
	}
	updated, _ := m.store.FindInstance(inst.ID)
	return m.Status(ctx, updated), nil
}

func (m *Manager) Control(ctx context.Context, inst models.OdooInstance, action string) error {
	cName := containerNameFor(inst)
	switch action {
	case "start":
		return m.docker.StartContainer(ctx, cName)
	case "stop":
		return m.docker.StopContainer(ctx, cName, 10)
	case "restart":
		return m.docker.RestartContainer(ctx, cName, 10)
	default:
		return fmt.Errorf("invalid action %q", action)
	}
}

// Resync re-writes pgAdmin servers.json/pgpass, recreates the container with latest config/env, and syncs Nginx.
func (m *Manager) Resync(ctx context.Context, inst models.OdooInstance) (PGAdminStatus, error) {
	cfg := m.getConfig(inst)
	if !cfg.Installed {
		return PGAdminStatus{}, fmt.Errorf("pgAdmin is not installed for this instance")
	}
	cfg.ContainerName = containerNameFor(inst)
	if cfg.HTTPPort == 0 {
		cfg.HTTPPort = m.nextPGAdminPort()
	}
	if cfg.Email == "" {
		cfg.Email = "admin@runodoo.com"
	}
	if cfg.Password == "" {
		cfg.Password = randomPassword()
	}

	// Reset pgadmin4.db so updated servers.json / PGPASSFILE / credentials apply cleanly
	_ = os.Remove(filepath.Join(m.instPGAdminDir(inst), "data", "pgadmin4.db"))
	if err := m.deployContainer(ctx, inst, cfg, nil); err != nil {
		return PGAdminStatus{}, err
	}
	if err := m.savePGAdminConfig(inst, cfg); err != nil {
		return PGAdminStatus{}, err
	}
	if err := m.proxy.SyncAll(ctx); err != nil {
		return PGAdminStatus{}, err
	}
	updated, _ := m.store.FindInstance(inst.ID)
	return m.Status(ctx, updated), nil
}

func (m *Manager) Uninstall(ctx context.Context, inst models.OdooInstance, removeData bool) (PGAdminStatus, error) {
	cName := containerNameFor(inst)
	_ = m.docker.StopContainer(ctx, cName, 10)
	_ = m.docker.RemoveContainer(ctx, cName, true)
	if removeData {
		_ = os.RemoveAll(m.instPGAdminDir(inst))
	}

	cfg := models.PGAdminConfig{}
	if err := m.savePGAdminConfig(inst, cfg); err != nil {
		return PGAdminStatus{}, err
	}
	_ = m.proxy.SyncAll(ctx)
	m.installs.Clear(installKeyFor(inst))
	updated, _ := m.store.FindInstance(inst.ID)
	return m.Status(ctx, updated), nil
}

func (m *Manager) savePGAdminConfig(inst models.OdooInstance, cfg models.PGAdminConfig) error {
	return m.store.Update(func(s *models.State) error {
		if isSharedMode(inst) {
			s.SharedPGAdmin = cfg
			return nil
		}
		for i := range s.Instances {
			if s.Instances[i].ID == inst.ID {
				s.Instances[i].PGAdmin = cfg
				return nil
			}
		}
		return fmt.Errorf("instance not found")
	})
}

func randomPassword() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
