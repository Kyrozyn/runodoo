package store

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/runodoo/runodoo/internal/models"
	"golang.org/x/crypto/bcrypt"
)

// Store manages thread-safe persistence of RunOdoo state in a JSON file.
type Store struct {
	mu       sync.RWMutex
	filePath string
	state    models.State
	fresh    bool
}

// New initializes the store from disk or creates a fresh default state.
func New(filePath, defaultPassword, sharedPGContainer string) (*Store, error) {
	s := &Store{filePath: filePath}

	if err := os.MkdirAll(filepath.Dir(filePath), 0o755); err != nil {
		return nil, err
	}

	data, err := os.ReadFile(filePath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		if err := s.initDefault(defaultPassword, sharedPGContainer); err != nil {
			return nil, err
		}
		s.fresh = true
		return s, nil
	}

	var ps persistedState
	if err := json.Unmarshal(data, &ps); err != nil {
		// State file is corrupt (e.g. NUL bytes after an unclean shutdown).
		rec, src, rerr := recoverState(filePath)
		quarantine := fmt.Sprintf("%s.corrupt-%d", filePath, time.Now().Unix())
		if rerr != nil {
			// No usable backup: keep the broken file aside and start from a default
			// state so the panel can boot. Callers can rebuild instances from Docker
			// via the recovery scanner (see Store.IsFresh).
			log.Printf("WARNING: state file %s is corrupt (%v) and no valid backup exists; moved to %s and starting with a fresh state (default password!). Existing containers will be re-imported by auto-scan.", filePath, err, quarantine)
			_ = os.Rename(filePath, quarantine)
			if err := s.initDefault(defaultPassword, sharedPGContainer); err != nil {
				return nil, err
			}
			s.fresh = true
			return s, nil
		}
		log.Printf("WARNING: state file %s is corrupt (%v); recovered from %s", filePath, err, src)
		_ = os.Rename(filePath, quarantine)
		ps = rec
		defer func() { s.mu.Lock(); _ = s.saveLocked(); s.mu.Unlock() }()
	}
	s.state = models.State{
		Settings: models.PanelSettings{
			RootDomain:            ps.Settings.RootDomain,
			PanelSubdomain:        ps.Settings.PanelSubdomain,
			PanelHasSSL:           ps.Settings.PanelHasSSL,
			PanelForceHTTPS:       ps.Settings.PanelForceHTTPS,
			DisableDirectPort:     ps.Settings.DisableDirectPort,
			MDNSEnabled:           ps.Settings.MDNSEnabled,
			LetsEncryptEmail:      ps.Settings.LetsEncryptEmail,
			PasswordHash:          ps.Settings.PasswordHash,
			PasswordChanged:       ps.Settings.PasswordChanged,
			JWTSecret:             ps.Settings.JWTSecret,
			TokenVersion:          ps.Settings.TokenVersion,
			TOTPEnabled:           ps.Settings.TOTPEnabled,
			TOTPSecret:            ps.Settings.TOTPSecret,
			LoginRateLimitEnabled: ps.Settings.LoginRateLimitEnabled,
			LoginMaxAttempts:      ps.Settings.LoginMaxAttempts,
			LoginLockoutMinutes:   ps.Settings.LoginLockoutMinutes,
		},
		SharedPostgres:  ps.SharedPostgres,
		DiskBenchmark:   ps.DiskBenchmark,
		Instances:       ps.Instances,
		AddonRepos:      ps.AddonRepos,
		Backups:         ps.Backups,
		BackupSchedules: ps.BackupSchedules,
		BackupJobs:      ps.BackupJobs,
	}
	if s.state.Instances == nil {
		s.state.Instances = []models.OdooInstance{}
	}
	if s.state.AddonRepos == nil {
		s.state.AddonRepos = []models.AddonRepo{}
	}
	if s.state.Backups == nil {
		s.state.Backups = []models.BackupRecord{}
	}
	if s.state.BackupSchedules == nil {
		s.state.BackupSchedules = []models.BackupSchedule{}
	}
	if s.state.BackupJobs == nil {
		s.state.BackupJobs = []models.BackupJob{}
	}

	// Ensure required secrets exist even if state file was hand-edited.
	changed := false
	if s.state.Settings.JWTSecret == "" {
		s.state.Settings.JWTSecret = randomHex(32)
		changed = true
	}
	if s.state.Settings.PanelSubdomain == "" {
		s.state.Settings.PanelSubdomain = "panel"
		changed = true
	}
	if s.state.Settings.TokenVersion == 0 {
		s.state.Settings.TokenVersion = 1
		changed = true
	}
	if s.state.Settings.LoginMaxAttempts <= 0 {
		s.state.Settings.LoginMaxAttempts = 5
		changed = true
	}
	if s.state.Settings.LoginLockoutMinutes <= 0 {
		s.state.Settings.LoginLockoutMinutes = 10
		changed = true
	}
	if s.state.Settings.PasswordHash == "" {
		hash, err := bcrypt.GenerateFromPassword([]byte(defaultPassword), bcrypt.DefaultCost)
		if err != nil {
			return nil, err
		}
		s.state.Settings.PasswordHash = string(hash)
		changed = true
	}
	if s.state.SharedPostgres.ContainerName == "" {
		s.state.SharedPostgres = models.SharedPostgresConfig{
			ContainerName: sharedPGContainer,
			Image:         "postgres:16-alpine",
			SuperUser:     "runodoo_admin",
			SuperPassword: randomHex(16),
			Port:          5432,
		}
		changed = true
	}
	if changed {
		if err := s.saveLocked(); err != nil {
			return nil, err
		}
	}

	return s, nil
}

func (s *Store) initDefault(defaultPassword, sharedPGContainer string) error {
	hash, err := bcrypt.GenerateFromPassword([]byte(defaultPassword), bcrypt.DefaultCost)
	if err != nil {
		return err
	}

	s.state = models.State{
		Settings: models.PanelSettings{
			PanelSubdomain:  "panel",
			PasswordHash:    string(hash),
			PasswordChanged: false,
			JWTSecret:       randomHex(32),
		},
		SharedPostgres: models.SharedPostgresConfig{
			ContainerName: sharedPGContainer,
			Image:         "postgres:16-alpine",
			SuperUser:     "runodoo_admin",
			SuperPassword: randomHex(16),
			Port:          5432,
		},
		Instances:       []models.OdooInstance{},
		AddonRepos:      []models.AddonRepo{},
		Backups:         []models.BackupRecord{},
		BackupSchedules: []models.BackupSchedule{},
	}

	return s.saveLocked()
}

// IsFresh reports whether the store started from a brand-new default state
// (no state file, or an unrecoverable corrupt one).
func (s *Store) IsFresh() bool { return s.fresh }

// Get returns a deep copy of the current state for safe reading, always with non-nil slices.
func (s *Store) Get() models.State {
	s.mu.RLock()
	defer s.mu.RUnlock()

	cp := s.state
	cp.Instances = make([]models.OdooInstance, len(s.state.Instances))
	copy(cp.Instances, s.state.Instances)

	cp.AddonRepos = make([]models.AddonRepo, len(s.state.AddonRepos))
	copy(cp.AddonRepos, s.state.AddonRepos)

	cp.Backups = make([]models.BackupRecord, len(s.state.Backups))
	copy(cp.Backups, s.state.Backups)

	cp.BackupSchedules = make([]models.BackupSchedule, len(s.state.BackupSchedules))
	copy(cp.BackupSchedules, s.state.BackupSchedules)
	return cp
}

// Update atomically mutates state and persists it to disk.
func (s *Store) Update(fn func(st *models.State) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := fn(&s.state); err != nil {
		return err
	}
	return s.saveLocked()
}

// FindInstance returns an instance by ID or name.
func (s *Store) FindInstance(idOrName string) (models.OdooInstance, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	for _, inst := range s.state.Instances {
		if inst.ID == idOrName || inst.Name == idOrName {
			return inst, true
		}
	}
	return models.OdooInstance{}, false
}

// NextAvailablePort finds the next unused HTTP port starting from startPort.
func (s *Store) NextAvailablePort(startPort int) int {
	s.mu.RLock()
	defer s.mu.RUnlock()

	used := make(map[int]bool)
	for _, inst := range s.state.Instances {
		used[inst.HTTPPort] = true
		used[inst.LongpollingPort] = true
	}
	port := startPort
	for used[port] {
		port++
	}
	return port
}

// persistedState mirrors models.State but includes private auth fields for disk serialization.
type persistedSettings struct {
	RootDomain            string `json:"rootDomain"`
	PanelSubdomain        string `json:"panelSubdomain"`
	PanelHasSSL           bool   `json:"panelHasSsl"`
	PanelForceHTTPS       bool   `json:"panelForceHttps"`
	DisableDirectPort     bool   `json:"disableDirectPort"`
	MDNSEnabled           bool   `json:"mdnsEnabled"`
	LetsEncryptEmail      string `json:"letsEncryptEmail"`
	PasswordHash          string `json:"passwordHash"`
	PasswordChanged       bool   `json:"passwordChanged"`
	JWTSecret             string `json:"jwtSecret"`
	TokenVersion          int    `json:"tokenVersion"`
	TOTPEnabled           bool   `json:"totpEnabled"`
	TOTPSecret            string `json:"totpSecret"`
	LoginRateLimitEnabled bool   `json:"loginRateLimitEnabled"`
	LoginMaxAttempts      int    `json:"loginMaxAttempts"`
	LoginLockoutMinutes   int    `json:"loginLockoutMinutes"`
}

type persistedState struct {
	Settings        persistedSettings           `json:"settings"`
	SharedPostgres  models.SharedPostgresConfig `json:"sharedPostgres"`
	DiskBenchmark   *models.DiskBenchmark       `json:"diskBenchmark,omitempty"`
	Instances       []models.OdooInstance       `json:"instances"`
	AddonRepos      []models.AddonRepo          `json:"addonRepos"`
	Backups         []models.BackupRecord       `json:"backups"`
	BackupSchedules []models.BackupSchedule     `json:"backupSchedules"`
	BackupJobs      []models.BackupJob          `json:"backupJobs"`
}

func (s *Store) saveLocked() error {
	ps := persistedState{
		Settings: persistedSettings{
			RootDomain:            s.state.Settings.RootDomain,
			PanelSubdomain:        s.state.Settings.PanelSubdomain,
			PanelHasSSL:           s.state.Settings.PanelHasSSL,
			PanelForceHTTPS:       s.state.Settings.PanelForceHTTPS,
			DisableDirectPort:     s.state.Settings.DisableDirectPort,
			MDNSEnabled:           s.state.Settings.MDNSEnabled,
			LetsEncryptEmail:      s.state.Settings.LetsEncryptEmail,
			PasswordHash:          s.state.Settings.PasswordHash,
			PasswordChanged:       s.state.Settings.PasswordChanged,
			JWTSecret:             s.state.Settings.JWTSecret,
			TokenVersion:          s.state.Settings.TokenVersion,
			TOTPEnabled:           s.state.Settings.TOTPEnabled,
			TOTPSecret:            s.state.Settings.TOTPSecret,
			LoginRateLimitEnabled: s.state.Settings.LoginRateLimitEnabled,
			LoginMaxAttempts:      s.state.Settings.LoginMaxAttempts,
			LoginLockoutMinutes:   s.state.Settings.LoginLockoutMinutes,
		},
		SharedPostgres:  s.state.SharedPostgres,
		DiskBenchmark:   s.state.DiskBenchmark,
		Instances:       s.state.Instances,
		AddonRepos:      s.state.AddonRepos,
		Backups:         s.state.Backups,
		BackupSchedules: s.state.BackupSchedules,
		BackupJobs:      s.state.BackupJobs,
	}

	raw, err := json.MarshalIndent(ps, "", "  ")
	if err != nil {
		return err
	}

	tmp := s.filePath + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(raw); err != nil {
		f.Close()
		return err
	}
	// fsync so data hits disk before rename; prevents zero-filled files on power loss.
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}

	// Keep the last known-good state as a backup.
	if prev, rerr := os.ReadFile(s.filePath); rerr == nil && json.Valid(prev) {
		_ = writeFileSync(s.filePath+".bak", prev)
	}

	if err := os.Rename(tmp, s.filePath); err != nil {
		return err
	}
	if d, derr := os.Open(filepath.Dir(s.filePath)); derr == nil {
		_ = d.Sync()
		d.Close()
	}
	return nil
}

func writeFileSync(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// recoverState tries the backup and temp files for a valid state.
func recoverState(filePath string) (persistedState, string, error) {
	var lastErr error = errors.New("no backup files found")
	for _, cand := range []string{filePath + ".bak", filePath + ".tmp"} {
		data, err := os.ReadFile(cand)
		if err != nil {
			continue
		}
		var ps persistedState
		if err := json.Unmarshal(data, &ps); err != nil {
			lastErr = err
			continue
		}
		return ps, cand, nil
	}
	return persistedState{}, "", lastErr
}

// UnmarshalJSON for loading persistedState cleanly on startup.
func init() {}

// ProxyToken returns a deterministic internal secret derived from JWTSecret
// used by managed Nginx to authenticate proxied requests to the control panel.
func (s *Store) ProxyToken() string {
	s.mu.RLock()
	secret := s.state.Settings.JWTSecret
	s.mu.RUnlock()
	sum := sha256.Sum256([]byte("runodoo-proxy:" + secret))
	return hex.EncodeToString(sum[:])
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
