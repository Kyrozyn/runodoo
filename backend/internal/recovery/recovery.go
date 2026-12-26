// Package recovery rebuilds RunOdoo panel state from resources that already
// exist on the host (Docker containers, odoo.conf files, addon repos and nginx
// configs). It is used when state.json was lost/corrupted, or on demand via the
// "Scan & Import" button.
package recovery

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/runodoo/runodoo/internal/addons"
	"github.com/runodoo/runodoo/internal/config"
	"github.com/runodoo/runodoo/internal/docker"
	"github.com/runodoo/runodoo/internal/models"
	"github.com/runodoo/runodoo/internal/odoo"
	"github.com/runodoo/runodoo/internal/store"
)

const appContainerPrefix = "runodoo-app-"

var (
	validName      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,40}$`)
	serverNameRe   = regexp.MustCompile(`server_name\s+([^;]+);`)
	imageVersionRe = regexp.MustCompile(`(\d+)(?:\.\d+)?`)
)

// Result summarises a scan run.
type Result struct {
	Imported   []string `json:"imported"`
	Skipped    []string `json:"skipped"`
	Warnings   []string `json:"warnings"`
	AddonRepos []string `json:"addonRepos"`
	SharedPG   bool     `json:"sharedPostgres"`
}

// RemoteApp identifies the remote app node an Odoo container was discovered on.
type RemoteApp struct{ ID, Name string }

// RemoteDBResolver maps an Odoo container's DB endpoint (host/port) to a
// registered remote server. It returns true when it fully resolved the DB mode.
// Only wired in editions that support remote DB servers.
type RemoteDBResolver func(ctx context.Context, st models.State, inst *models.OdooInstance, host string, port int) bool

// ExtraScanner lets an edition add extra discovery steps (e.g. remote app nodes).
type ExtraScanner func(ctx context.Context, s *Scanner, res *Result) ([]models.OdooInstance, error)

// Scanner discovers existing RunOdoo resources and imports them into the store.
type Scanner struct {
	cfg    *config.Config
	store  *store.Store
	docker *docker.Client

	ResolveRemoteDB RemoteDBResolver
	// SetAppServer records the remote app node on an instance (multi-node edition only).
	SetAppServer func(inst *models.OdooInstance, serverID, serverName string)
	Extra        []ExtraScanner

	mu       sync.Mutex
	reserved map[int]bool
}

// NewScanner creates a Scanner.
func NewScanner(cfg *config.Config, st *store.Store, dc *docker.Client) *Scanner {
	return &Scanner{cfg: cfg, store: st, docker: dc}
}

// Scan discovers resources missing from the state and imports them.
// Existing instances are never modified.
func (s *Scanner) Scan(ctx context.Context) (*Result, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.reserved = map[int]bool{}
	res := &Result{Imported: []string{}, Skipped: []string{}, Warnings: []string{}, AddonRepos: []string{}}
	if err := s.docker.Ping(ctx); err != nil {
		return res, fmt.Errorf("docker daemon not reachable: %w", err)
	}

	st := s.store.Get()

	// 1. Shared PostgreSQL credentials (container is the source of truth).
	var sharedPG *models.SharedPostgresConfig
	if pg, ok := s.discoverSharedPG(ctx, st); ok {
		sharedPG = &pg
	}

	// 2. Addon repositories already cloned on disk.
	repos := s.discoverAddonRepos(st, res)
	allRepos := append(append([]models.AddonRepo{}, st.AddonRepos...), repos...)

	// 3. Odoo containers.
	list, err := s.docker.ListContainers(ctx, true, "")
	if err != nil {
		return res, err
	}
	sharedName := st.SharedPostgres.ContainerName
	if sharedPG != nil {
		sharedName = sharedPG.ContainerName
	}
	var found []models.OdooInstance
	for _, c := range list {
		cname := ""
		if len(c.Names) > 0 {
			cname = strings.TrimPrefix(c.Names[0], "/")
		}
		isOdoo := c.Labels["runodoo.role"] == "odoo" || (c.Labels["runodoo.managed"] != "true" && strings.HasPrefix(cname, appContainerPrefix))
		if !isOdoo || cname == "" {
			continue
		}
		name := c.Labels["runodoo.instance"]
		if name == "" {
			name = strings.TrimPrefix(cname, appContainerPrefix)
		}
		if exists(st, name, cname) {
			res.Skipped = append(res.Skipped, name)
			continue
		}
		if !validName.MatchString(name) {
			res.Warnings = append(res.Warnings, fmt.Sprintf("%s: invalid instance name, skipped", cname))
			continue
		}
		insp, err := s.docker.InspectContainer(ctx, cname)
		if err != nil {
			res.Warnings = append(res.Warnings, fmt.Sprintf("%s: inspect failed: %v", cname, err))
			continue
		}
		conf := readConf(filepath.Join(s.cfg.InstancesDir(), name, "config", "odoo.conf"))
		inst, warns := s.buildInstance(ctx, st, name, cname, c.Labels, insp, conf, sharedName, allRepos, nil)
		res.Warnings = append(res.Warnings, warns...)
		if inst == nil {
			continue
		}
		found = append(found, *inst)
	}

	// 4. Edition-specific scanners (remote app nodes, ...).
	for _, ex := range s.Extra {
		more, err := ex(ctx, s, res)
		if err != nil {
			res.Warnings = append(res.Warnings, err.Error())
		}
		for _, inst := range more {
			if exists(st, inst.Name, inst.ContainerName) {
				res.Skipped = append(res.Skipped, inst.Name)
				continue
			}
			found = append(found, inst)
		}
	}

	// 5. Persist.
	err = s.store.Update(func(cur *models.State) error {
		if sharedPG != nil {
			cur.SharedPostgres = *sharedPG
			res.SharedPG = true
		}
		for _, r := range repos {
			dup := false
			for _, e := range cur.AddonRepos {
				if e.Name == r.Name {
					dup = true
					break
				}
			}
			if !dup {
				cur.AddonRepos = append(cur.AddonRepos, r)
				res.AddonRepos = append(res.AddonRepos, r.Name)
			}
		}
		for _, inst := range found {
			dup := false
			for _, e := range cur.Instances {
				if e.Name == inst.Name || e.ContainerName == inst.ContainerName {
					dup = true
					break
				}
			}
			if dup {
				continue
			}
			cur.Instances = append(cur.Instances, inst)
			res.Imported = append(res.Imported, inst.Name)
		}
		return nil
	})
	return res, err
}

func exists(st models.State, name, container string) bool {
	for _, i := range st.Instances {
		if i.Name == name || i.ContainerName == container {
			return true
		}
	}
	return false
}

func envMap(env []string) map[string]string {
	m := make(map[string]string, len(env))
	for _, e := range env {
		if k, v, ok := strings.Cut(e, "="); ok {
			m[k] = v
		}
	}
	return m
}

func (s *Scanner) discoverSharedPG(ctx context.Context, st models.State) (models.SharedPostgresConfig, bool) {
	list, err := s.docker.ListContainers(ctx, true, "runodoo.role=postgres-shared")
	name := st.SharedPostgres.ContainerName
	if err == nil && len(list) > 0 && len(list[0].Names) > 0 {
		name = strings.TrimPrefix(list[0].Names[0], "/")
	}
	if name == "" {
		name = s.cfg.SharedPGName
	}
	insp, err := s.docker.InspectContainer(ctx, name)
	if err != nil {
		return models.SharedPostgresConfig{}, false
	}
	env := envMap(insp.Config.Env)
	pg := st.SharedPostgres
	pg.ContainerName = name
	pg.Image = insp.Config.Image
	if v := env["POSTGRES_USER"]; v != "" {
		pg.SuperUser = v
	}
	if v := env["POSTGRES_PASSWORD"]; v != "" {
		pg.SuperPassword = v
	}
	if pg.Port == 0 {
		pg.Port = 5432
	}
	if pg == st.SharedPostgres {
		return pg, false
	}
	return pg, true
}

func (s *Scanner) discoverAddonRepos(st models.State, res *Result) []models.AddonRepo {
	entries, err := os.ReadDir(s.cfg.AddonsDir())
	if err != nil {
		return nil
	}
	known := map[string]bool{}
	for _, r := range st.AddonRepos {
		known[r.Name] = true
	}
	var out []models.AddonRepo
	for _, e := range entries {
		if !e.IsDir() || known[e.Name()] || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		dir := filepath.Join(s.cfg.AddonsDir(), e.Name())
		repo := models.AddonRepo{
			ID:         randomHex(8),
			Name:       e.Name(),
			SourceType: "zip",
			LocalPath:  dir,
			CreatedAt:  time.Now(),
			UpdatedAt:  time.Now(),
		}
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			repo.SourceType = "git"
			repo.GitURL = gitOut(dir, "config", "--get", "remote.origin.url")
			repo.GitBranch = gitOut(dir, "rev-parse", "--abbrev-ref", "HEAD")
		}
		repo.Modules = addons.ScanModules(dir)
		out = append(out, repo)
	}
	return out
}

func gitOut(dir string, args ...string) string {
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	b, err := cmd.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// BuildFromInspect is exposed for edition-specific scanners.
func (s *Scanner) BuildFromInspect(ctx context.Context, st models.State, name, cname string, labels map[string]string, insp *docker.ContainerInspect, conf ParsedConf, sharedName string, appSrv *RemoteApp) (*models.OdooInstance, []string) {
	repos := st.AddonRepos
	return s.buildInstance(ctx, st, name, cname, labels, insp, conf, sharedName, repos, appSrv)
}

func (s *Scanner) buildInstance(ctx context.Context, st models.State, name, cname string, labels map[string]string, insp *docker.ContainerInspect, conf ParsedConf, sharedName string, repos []models.AddonRepo, appSrv *RemoteApp) (*models.OdooInstance, []string) {
	var warns []string
	env := envMap(insp.Config.Env)

	ver := detectVersion(labels["runodoo.version"], insp.Config.Image)
	if ver == "" {
		return nil, []string{fmt.Sprintf("%s: cannot detect Odoo version from image '%s', skipped", cname, insp.Config.Image)}
	}

	inst := models.OdooInstance{
		ID:            randomHex(8),
		Name:          name,
		Version:       ver,
		Image:         insp.Config.Image,
		ContainerName: cname,
		CreatedAt:     time.Now(),
		UpdatedAt:     time.Now(),
		AddonRepoIDs:  []string{},
		EnvVars:       map[string]string{},
	}

	if appSrv != nil {
		if s.SetAppServer != nil {
			s.SetAppServer(&inst, appSrv.ID, appSrv.Name)
		}
	}

	// Ports.
	if b := insp.HostConfig.PortBindings["8069/tcp"]; len(b) > 0 {
		if p, err := strconv.Atoi(b[0].HostPort); err == nil && p > 0 {
			inst.HTTPPort = p
			inst.ExposePort = true
		}
	}
	if inst.HTTPPort == 0 {
		inst.HTTPPort = s.nextPort(st)
	}
	inst.LongpollingPort = inst.HTTPPort + 1000

	// Admin password & Odoo tuning from odoo.conf.
	inst.AdminPassword = conf.Options["admin_passwd"]
	if inst.AdminPassword == "" {
		inst.AdminPassword = randomHex(10)
		warns = append(warns, fmt.Sprintf("%s: odoo.conf not found/readable, generated a new master password", name))
	}
	inst.Resources = models.ResourceConfig{
		Workers:         atoi(conf.Options["workers"], 0),
		LimitMemorySoft: atoi64(conf.Options["limit_memory_soft"]),
		LimitMemoryHard: atoi64(conf.Options["limit_memory_hard"]),
		LimitTimeCPU:    atoi(conf.Options["limit_time_cpu"], 0),
		LimitTimeReal:   atoi(conf.Options["limit_time_real"], 0),
		MaxCronThreads:  atoi(conf.Options["max_cron_threads"], 0),
	}
	l := docker.ExtractLimits(insp)
	inst.Resources.OdooLimits = toLimits(l)
	inst.Resources.DiskDevice = l.DiskDevice
	known := map[string]bool{}
	for _, k := range odoo.StandardOdooConfKeys {
		known[k] = true
	}
	for k, v := range conf.Options {
		if !known[k] {
			if inst.ConfOptions == nil {
				inst.ConfOptions = map[string]string{}
			}
			inst.ConfOptions[k] = v
		}
	}
	inst.CustomConf = conf.Custom

	// Database.
	host := env["HOST"]
	port := atoi(env["PORT"], 5432)
	inst.DBUser = env["USER"]
	inst.DBPassword = env["PASSWORD"]
	inst.DBHost = host
	inst.DBPort = port
	switch {
	case host == "":
		inst.DBMode = models.DBModeNone
		inst.DBPort = 0
	case host == sharedName:
		inst.DBMode = models.DBModeShared
		inst.DBContainerName = sharedName
	case host == "runodoo-pg-"+name && appSrv == nil:
		inst.DBMode = models.DBModeDedicated
		inst.DBContainerName = host
		if pg, err := s.docker.InspectContainer(ctx, host); err == nil {
			inst.DBImage = pg.Config.Image
			inst.Resources.DBLimits = toLimits(docker.ExtractLimits(pg))
			penv := envMap(pg.Config.Env)
			if penv["POSTGRES_USER"] != "" {
				inst.DBUser = penv["POSTGRES_USER"]
			}
			if penv["POSTGRES_PASSWORD"] != "" {
				inst.DBPassword = penv["POSTGRES_PASSWORD"]
			}
		} else {
			warns = append(warns, fmt.Sprintf("%s: dedicated PostgreSQL container %s not found", name, host))
		}
	default:
		if s.ResolveRemoteDB == nil || !s.ResolveRemoteDB(ctx, st, &inst, host, port) {
			return nil, append(warns, fmt.Sprintf("%s: database host '%s:%d' does not match any known PostgreSQL (register the remote server first, then scan again), skipped", name, host, port))
		}
	}

	// Addon repos from bind mounts: <host>/addons/<repo>:/mnt/extra-addons/<repo>:ro
	for _, b := range insp.HostConfig.Binds {
		parts := strings.Split(b, ":")
		if len(parts) < 2 || !strings.HasPrefix(parts[1], "/mnt/extra-addons/") {
			continue
		}
		repoName := strings.TrimPrefix(parts[1], "/mnt/extra-addons/")
		for _, r := range repos {
			if r.Name == repoName {
				inst.AddonRepoIDs = append(inst.AddonRepoIDs, r.ID)
				break
			}
		}
	}

	// Domains from the existing nginx config (it is regenerated at startup).
	inst.Domains = s.parseDomains(name)
	if inst.Domains == nil {
		inst.Domains = []models.DomainConfig{}
	}
	return &inst, warns
}

func (s *Scanner) nextPort(st models.State) int {
	used := s.reserved
	if used == nil {
		used = map[int]bool{}
		s.reserved = used
	}
	for _, i := range st.Instances {
		used[i.HTTPPort] = true
		used[i.LongpollingPort] = true
	}
	for p := 8069; ; p++ {
		if !used[p] && !used[p+1000] {
			// reserve: the instance is only added to state at the end of the scan
			used[p] = true
			used[p+1000] = true
			return p
		}
	}
}

func (s *Scanner) parseDomains(name string) []models.DomainConfig {
	b, err := os.ReadFile(filepath.Join(s.cfg.NginxConfDir(), "runodoo-app-"+name+".conf"))
	if err != nil {
		return nil
	}
	content := string(b)
	hasSSL := strings.Contains(content, "ssl_certificate")
	force := strings.Contains(content, "return 301 https")
	seen := map[string]bool{}
	var out []models.DomainConfig
	for _, m := range serverNameRe.FindAllStringSubmatch(content, -1) {
		for _, d := range strings.Fields(m[1]) {
			if d == "_" || seen[d] {
				continue
			}
			seen[d] = true
			out = append(out, models.DomainConfig{Domain: d, HasSSL: hasSSL, ForceHTTPS: force && hasSSL})
		}
	}
	return out
}

// ParsedConf is a parsed odoo.conf.
type ParsedConf struct {
	Options map[string]string
	Custom  string
}

// ParseConf parses odoo.conf content generated by RunOdoo.
func ParseConf(content string) ParsedConf {
	pc := ParsedConf{Options: map[string]string{}}
	var custom []string
	inCustom := false
	for _, line := range strings.Split(content, "\n") {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "# Additional custom directives") {
			inCustom = true
			continue
		}
		if inCustom {
			if t != "" {
				custom = append(custom, t)
			}
			continue
		}
		if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "[") {
			continue
		}
		if k, v, ok := strings.Cut(t, "="); ok {
			pc.Options[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	pc.Custom = strings.Join(custom, "\n")
	return pc
}

func readConf(path string) ParsedConf {
	b, err := os.ReadFile(path)
	if err != nil {
		return ParsedConf{Options: map[string]string{}}
	}
	return ParseConf(string(b))
}

func detectVersion(label, image string) models.OdooVersion {
	valid := func(v string) models.OdooVersion {
		switch v {
		case "17", "18", "19", "20":
			return models.OdooVersion(v)
		}
		return ""
	}
	if v := valid(strings.TrimSpace(label)); v != "" {
		return v
	}
	tag := image
	if i := strings.LastIndex(image, ":"); i >= 0 {
		tag = image[i+1:]
	}
	if m := imageVersionRe.FindStringSubmatch(tag); m != nil {
		return valid(m[1])
	}
	return ""
}

func toLimits(l docker.LiveLimits) models.ContainerLimits {
	return models.ContainerLimits{
		CPUCores:      l.CPUCores,
		MemoryMB:      l.MemoryMB,
		DiskReadIOPS:  l.DiskReadIOPS,
		DiskWriteIOPS: l.DiskWriteIOPS,
		DiskReadMBps:  l.DiskReadMBps,
		DiskWriteMBps: l.DiskWriteMBps,
	}
}

func atoi(s string, def int) int {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil {
		return def
	}
	return n
}

func atoi64(s string) int64 {
	n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil {
		return 0
	}
	return n
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
