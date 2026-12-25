package database

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/runodoo/runodoo/internal/config"
	"github.com/runodoo/runodoo/internal/docker"
	"github.com/runodoo/runodoo/internal/models"
	"github.com/runodoo/runodoo/internal/store"
	"github.com/runodoo/runodoo/internal/system"
)

var validDBName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$`)

type Manager struct {
	cfg    *config.Config
	store  *store.Store
	docker *docker.Client
}

func NewManager(cfg *config.Config, st *store.Store, dc *docker.Client) *Manager {
	return &Manager{cfg: cfg, store: st, docker: dc}
}

// EnsureSharedPostgres makes sure the shared PostgreSQL container is created and running.
func (m *Manager) EnsureSharedPostgres(ctx context.Context) error {
	st := m.store.Get()
	pg := st.SharedPostgres

	if err := m.docker.EnsureNetwork(ctx, m.cfg.DockerNetwork); err != nil {
		return err
	}

	insp, err := m.docker.InspectContainer(ctx, pg.ContainerName)
	if err == nil {
		if !insp.State.Running {
			if err := m.docker.StartContainer(ctx, pg.ContainerName); err != nil {
				return err
			}
			return m.waitPostgresReady(ctx, pg.ContainerName, pg.SuperUser)
		}
		return nil
	}

	if !m.docker.ImageExists(ctx, pg.Image) {
		if err := m.docker.PullImage(ctx, pg.Image); err != nil {
			return err
		}
	}

	sysInfo := system.CollectSystemInfo(m.cfg.DataDir, m.cfg.Port, true, "")
	hostPGData := filepath.Join(m.cfg.HostDataDir, "postgres-shared")

	_, err = m.docker.CreateContainer(ctx, docker.CreateContainerSpec{
		Name:  pg.ContainerName,
		Image: pg.Image,
		Cmd:   []string{"postgres"},
		Env: []string{
			"POSTGRES_USER=" + pg.SuperUser,
			"POSTGRES_PASSWORD=" + pg.SuperPassword,
			"POSTGRES_DB=postgres",
		},
		Labels: map[string]string{
			"runodoo.managed": "true",
			"runodoo.role":    "postgres-shared",
		},
		Binds: []string{
			fmt.Sprintf("%s:/var/lib/postgresql/data", hostPGData),
		},
		Network:       m.cfg.DockerNetwork,
		RestartPolicy: "unless-stopped",
	})
	if err != nil {
		return err
	}
	if err := m.docker.StartContainer(ctx, pg.ContainerName); err != nil {
		return err
	}
	if err := m.waitPostgresReady(ctx, pg.ContainerName, pg.SuperUser); err != nil {
		return err
	}
	return m.applyInitialTuning(ctx, pg.ContainerName, pg.SuperUser, pg.SuperPassword, sysInfo.TotalRAMMB)
}

// EnsureSharedRole creates an isolated non-superuser role with CREATEDB privilege on the shared PostgreSQL.
func (m *Manager) EnsureSharedRole(ctx context.Context, username, password string) error {
	if err := m.EnsureSharedPostgres(ctx); err != nil {
		return err
	}
	st := m.store.Get()
	pg := st.SharedPostgres

	sql := fmt.Sprintf(`DO $$
BEGIN
   IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '%s') THEN
      CREATE ROLE "%s" WITH LOGIN CREATEDB PASSWORD '%s';
   ELSE
      ALTER ROLE "%s" WITH LOGIN CREATEDB PASSWORD '%s';
   END IF;
END
$$;`, escapeSQL(username), username, escapeSQL(password), username, escapeSQL(password))

	out, code, err := m.docker.Exec(ctx, pg.ContainerName, []string{
		"psql", "-U", pg.SuperUser, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql,
	}, []string{"PGPASSWORD=" + pg.SuperPassword})
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("failed to create postgres role %s: %s", username, strings.TrimSpace(out))
	}
	return nil
}

// CreateDedicatedPostgres provisions a dedicated PostgreSQL container for an Odoo instance.
func (m *Manager) CreateDedicatedPostgres(ctx context.Context, inst models.OdooInstance) error {
	if err := m.docker.EnsureNetwork(ctx, m.cfg.DockerNetwork); err != nil {
		return err
	}

	image := strings.TrimSpace(inst.DBImage)
	if image == "" {
		image = "postgres:16-alpine"
	}
	if !m.docker.ImageExists(ctx, image) {
		if err := m.docker.PullImage(ctx, image); err != nil {
			return err
		}
	}

	pgDataDir := filepath.Join(m.cfg.InstancesDir(), inst.Name, "pgdata")
	if err := os.MkdirAll(pgDataDir, 0o755); err != nil {
		return err
	}
	hostPGData := filepath.Join(m.cfg.HostInstancesDir(), inst.Name, "pgdata")
	sysInfo := system.CollectSystemInfo(m.cfg.DataDir, m.cfg.Port, true, "")
	diskDev := strings.TrimSpace(inst.Resources.DiskDevice)
	if diskDev == "" {
		diskDev = sysInfo.BlockDevice
	}

	spec := docker.CreateContainerSpec{
		Name:  inst.DBContainerName,
		Image: image,
		Cmd:   []string{"postgres"},
		Env: []string{
			"POSTGRES_USER=" + inst.DBUser,
			"POSTGRES_PASSWORD=" + inst.DBPassword,
			"POSTGRES_DB=postgres",
		},
		Labels: map[string]string{
			"runodoo.managed":  "true",
			"runodoo.role":     "postgres-dedicated",
			"runodoo.instance": inst.Name,
		},
		Binds: []string{
			fmt.Sprintf("%s:/var/lib/postgresql/data", hostPGData),
		},
		Network:       m.cfg.DockerNetwork,
		RestartPolicy: "unless-stopped",
	}
	dl := inst.Resources.DBLimits
	docker.ApplyContainerLimits(&spec, dl.CPUCores, dl.MemoryMB, dl.DiskReadIOPS, dl.DiskWriteIOPS, dl.DiskReadMBps, dl.DiskWriteMBps, diskDev)

	// Remove existing container if redeploying (pgdata volume on host is preserved).
	// Give PostgreSQL up to 60s to flush checkpoints and shut down cleanly.
	_ = m.docker.StopContainer(ctx, inst.DBContainerName, 60)
	_ = m.docker.RemoveContainer(ctx, inst.DBContainerName, true)

	_, err := m.docker.CreateContainer(ctx, spec)
	if err != nil {
		return err
	}
	if err := m.docker.StartContainer(ctx, inst.DBContainerName); err != nil {
		return err
	}
	if err := m.waitPostgresReady(ctx, inst.DBContainerName, inst.DBUser); err != nil {
		return err
	}
	return m.applyInitialTuning(ctx, inst.DBContainerName, inst.DBUser, inst.DBPassword, sysInfo.TotalRAMMB)
}

// RecreateDedicatedPostgresWithImage stops/removes the dedicated PostgreSQL container,
// wipes its pgdata directory, updates DBImage, and recreates it with targetImage.
func (m *Manager) RecreateDedicatedPostgresWithImage(ctx context.Context, inst models.OdooInstance, targetImage string, onLog func(string)) error {
	if inst.DBMode != models.DBModeDedicated {
		return fmt.Errorf("PostgreSQL version upgrade is only supported for dedicated PostgreSQL containers")
	}
	targetImage = strings.TrimSpace(targetImage)
	if targetImage == "" {
		return fmt.Errorf("target PostgreSQL image is required")
	}

	_ = m.docker.StopContainer(ctx, inst.DBContainerName, 60)
	_ = m.docker.RemoveContainer(ctx, inst.DBContainerName, true)

	pgDataDir := filepath.Join(m.cfg.InstancesDir(), inst.Name, "pgdata")
	if err := os.RemoveAll(pgDataDir); err != nil {
		return fmt.Errorf("failed wiping pgdata directory: %w", err)
	}
	if err := os.MkdirAll(pgDataDir, 0o755); err != nil {
		return fmt.Errorf("failed recreating pgdata directory: %w", err)
	}

	if !m.docker.ImageExists(ctx, targetImage) {
		if onLog != nil {
			onLog("Pulling " + targetImage + "...")
			if err := m.docker.PullImageWithProgress(ctx, targetImage, onLog); err != nil {
				return fmt.Errorf("failed pulling %s: %w", targetImage, err)
			}
		} else {
			if err := m.docker.PullImage(ctx, targetImage); err != nil {
				return fmt.Errorf("failed pulling %s: %w", targetImage, err)
			}
		}
	}

	if err := m.store.Update(func(s *models.State) error {
		for i := range s.Instances {
			if s.Instances[i].ID == inst.ID {
				s.Instances[i].DBImage = targetImage
				s.Instances[i].UpdatedAt = time.Now()
				break
			}
		}
		return nil
	}); err != nil {
		return err
	}
	inst.DBImage = targetImage
	return m.CreateDedicatedPostgres(ctx, inst)
}

// ListInstanceDatabases lists all user databases owned by or belonging to an Odoo instance.
func (m *Manager) ListInstanceDatabases(ctx context.Context, inst models.OdooInstance) ([]models.DatabaseInfo, error) {
	if inst.DBMode == models.DBModeNone || inst.DBContainerName == "" {
		return []models.DatabaseInfo{}, nil
	}
	pgUser, pgPass := m.adminCredsForInstance(inst)
	query := `SELECT d.datname, pg_catalog.pg_get_userbyid(d.datdba), pg_database_size(d.datname), pg_size_pretty(pg_database_size(d.datname))
FROM pg_database d
WHERE d.datistemplate = false AND d.datname <> 'postgres'`
	if inst.DBMode == models.DBModeShared {
		query += fmt.Sprintf(" AND pg_catalog.pg_get_userbyid(d.datdba) = '%s'", escapeSQL(inst.DBUser))
	}
	query += " ORDER BY d.datname;"

	out, code, err := m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", "postgres", "-At", "-F", "|", "-c", query,
	}, []string{"PGPASSWORD=" + pgPass})
	if err != nil {
		return nil, err
	}
	if code != 0 {
		return nil, fmt.Errorf("psql list failed: %s", strings.TrimSpace(out))
	}

	var dbs []models.DatabaseInfo
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "|")
		if len(parts) < 4 {
			continue
		}
		sz, _ := strconv.ParseInt(parts[2], 10, 64)
		dbs = append(dbs, models.DatabaseInfo{
			Name:          parts[0],
			Owner:         parts[1],
			SizeBytes:     sz,
			SizePretty:    parts[3],
			InstanceID:    inst.ID,
			InstanceName:  inst.Name,
			ContainerName: inst.DBContainerName,
		})
	}
	return dbs, nil
}

// CreateOdooDatabaseRequest mirrors Odoo's /web/database/create form fields.
type CreateOdooDatabaseRequest struct {
	Name        string `json:"name"`
	Login       string `json:"login"`
	Password    string `json:"password"`
	Phone       string `json:"phone"`
	Lang        string `json:"lang"`
	CountryCode string `json:"countryCode"`
	Demo        bool   `json:"demo"`
	Neutralize  bool   `json:"neutralize"`
}

var reAlertDanger = regexp.MustCompile(`(?s)alert-danger[^>]*>(.*?)</div>`)
var reHTMLTags = regexp.MustCompile(`<[^>]+>`)

// ValidateCreateOdooDatabaseRequest normalizes and validates fields before queuing DB creation.
func (m *Manager) ValidateCreateOdooDatabaseRequest(req CreateOdooDatabaseRequest) (CreateOdooDatabaseRequest, error) {
	req.Name = strings.TrimSpace(req.Name)
	req.Login = strings.TrimSpace(req.Login)
	if !validDBName.MatchString(req.Name) {
		return req, fmt.Errorf("invalid database name '%s' (use letters, numbers, underscores, hyphens)", req.Name)
	}
	if req.Login == "" {
		return req, fmt.Errorf("admin email/login is required")
	}
	if req.Password == "" {
		return req, fmt.Errorf("admin password is required")
	}
	if req.Lang == "" {
		req.Lang = "en_US"
	}
	return req, nil
}

// CreateOdooDatabase initializes a full Odoo database via the running Odoo container's /web/database/create endpoint.
func (m *Manager) CreateOdooDatabase(ctx context.Context, inst models.OdooInstance, req CreateOdooDatabaseRequest) error {
	var err error
	req, err = m.ValidateCreateOdooDatabaseRequest(req)
	if err != nil {
		return err
	}

	form := url.Values{}
	form.Set("master_pwd", inst.AdminPassword)
	form.Set("name", req.Name)
	form.Set("login", req.Login)
	form.Set("password", req.Password)
	form.Set("phone", strings.TrimSpace(req.Phone))
	form.Set("lang", req.Lang)
	form.Set("country_code", strings.TrimSpace(strings.ToLower(req.CountryCode)))
	if req.Demo {
		form.Set("demo", "true")
	}

	endpoint := fmt.Sprintf("http://%s:8069/web/database/create", inst.ContainerName)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	client := &http.Client{
		Timeout: 10 * time.Minute,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	resp, err := client.Do(httpReq)
	if err != nil {
		return fmt.Errorf("could not reach Odoo container '%s' (make sure it is running): %w", inst.ContainerName, err)
	}
	defer resp.Body.Close()

	// Odoo redirects (303/302) to /web or /odoo on successful database creation
	if resp.StatusCode == http.StatusSeeOther || resp.StatusCode == http.StatusFound {
		if req.Neutralize {
			if err := m.NeutralizeDatabase(ctx, inst, req.Name); err != nil {
				return fmt.Errorf("database '%s' was created, but neutralization failed: %w", req.Name, err)
			}
		}
		return nil
	}

	bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	bodyStr := string(bodyBytes)
	if m := reAlertDanger.FindStringSubmatch(bodyStr); len(m) > 1 {
		msg := strings.TrimSpace(reHTMLTags.ReplaceAllString(m[1], " "))
		msg = strings.Join(strings.Fields(msg), " ")
		if msg != "" {
			return fmt.Errorf("Odoo error: %s", msg)
		}
	}

	if resp.StatusCode >= 400 {
		return fmt.Errorf("Odoo returned HTTP %d while creating database", resp.StatusCode)
	}
	return fmt.Errorf("Odoo did not confirm database creation (check master password or container logs)")
}

// FindInstalledModules checks every database of an Odoo instance and returns a map of
// dbName -> list of technical module names that are currently installed (or pending upgrade/removal).
func (m *Manager) FindInstalledModules(ctx context.Context, inst models.OdooInstance, moduleNames []string) (map[string][]string, error) {
	result := map[string][]string{}
	if len(moduleNames) == 0 {
		return result, nil
	}

	dbs, err := m.ListInstanceDatabases(ctx, inst)
	if err != nil {
		return result, err
	}
	if len(dbs) == 0 {
		return result, nil
	}

	quoted := make([]string, 0, len(moduleNames))
	for _, mod := range moduleNames {
		mod = strings.TrimSpace(mod)
		if mod != "" {
			quoted = append(quoted, "'"+escapeSQL(mod)+"'")
		}
	}
	if len(quoted) == 0 {
		return result, nil
	}

	query := fmt.Sprintf(
		`SELECT name FROM ir_module_module WHERE state IN ('installed', 'to upgrade', 'to remove') AND name IN (%s) ORDER BY name;`,
		strings.Join(quoted, ","),
	)

	pgUser, pgPass := m.adminCredsForInstance(inst)
	for _, db := range dbs {
		out, code, execErr := m.docker.Exec(ctx, inst.DBContainerName, []string{
			"psql", "-U", pgUser, "-d", db.Name, "-At", "-c", query,
		}, []string{"PGPASSWORD=" + pgPass})
		if execErr != nil || code != 0 {
			// Skip databases that don't have ir_module_module (uninitialized DBs)
			continue
		}
		var installed []string
		for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
			line = strings.TrimSpace(line)
			if line != "" {
				installed = append(installed, line)
			}
		}
		if len(installed) > 0 {
			result[db.Name] = installed
		}
	}
	return result, nil
}

// CreateDatabase creates a new empty PostgreSQL database owned by the instance's user (used for restore).
func (m *Manager) CreateDatabase(ctx context.Context, inst models.OdooInstance, dbName string) error {
	if !validDBName.MatchString(dbName) {
		return fmt.Errorf("invalid database name '%s' (use letters, numbers, underscores, hyphens)", dbName)
	}
	pgUser, pgPass := m.adminCredsForInstance(inst)
	sql := fmt.Sprintf(`CREATE DATABASE "%s" OWNER "%s" ENCODING 'UTF8' TEMPLATE template0;`, dbName, inst.DBUser)
	out, code, err := m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql,
	}, []string{"PGPASSWORD=" + pgPass})
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("create database failed: %s", strings.TrimSpace(out))
	}
	return nil
}

// DuplicateDatabase clones an existing database and its Odoo filestore.
func (m *Manager) DuplicateDatabase(ctx context.Context, inst models.OdooInstance, srcDB, dstDB string) error {
	return m.DuplicateDatabaseWithStep(ctx, inst, srcDB, dstDB, nil)
}

// DuplicateDatabaseWithStep clones an existing database and its Odoo filestore while reporting progress steps.
func (m *Manager) DuplicateDatabaseWithStep(ctx context.Context, inst models.OdooInstance, srcDB, dstDB string, onStep func(string)) error {
	srcDB = strings.TrimSpace(srcDB)
	dstDB = strings.TrimSpace(dstDB)
	if !validDBName.MatchString(srcDB) || !validDBName.MatchString(dstDB) {
		return fmt.Errorf("invalid database name")
	}
	if srcDB == dstDB {
		return fmt.Errorf("target database name must be different from source database")
	}
	step := func(msg string) {
		if onStep != nil {
			onStep(msg)
		}
	}
	pgUser, pgPass := m.adminCredsForInstance(inst)

	// Terminate active connections on source DB so WITH TEMPLATE succeeds
	step(fmt.Sprintf("Terminating active connections on '%s'...", srcDB))
	termSQL := fmt.Sprintf(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '%s' AND pid <> pg_backend_pid();`, escapeSQL(srcDB))
	_, _, _ = m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", "postgres", "-c", termSQL,
	}, []string{"PGPASSWORD=" + pgPass})

	step(fmt.Sprintf("Cloning database '%s' to '%s'...", srcDB, dstDB))
	dupSQL := fmt.Sprintf(`CREATE DATABASE "%s" WITH TEMPLATE "%s" OWNER "%s";`, dstDB, srcDB, inst.DBUser)
	out, code, err := m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", dupSQL,
	}, []string{"PGPASSWORD=" + pgPass})
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("duplicate database failed: %s", strings.TrimSpace(out))
	}

	// Copy Odoo filestore if present
	srcFS := filepath.Join(m.cfg.InstancesDir(), inst.Name, "data", "filestore", srcDB)
	dstFS := filepath.Join(m.cfg.InstancesDir(), inst.Name, "data", "filestore", dstDB)
	if _, err := os.Stat(srcFS); err == nil {
		step("Copying Odoo filestore...")
		if err := copyDir(srcFS, dstFS); err != nil {
			return fmt.Errorf("database cloned, but copying filestore failed: %w", err)
		}
	}
	return nil
}

// EnsureOdooRunning verifies that the instance's Odoo container exists and is currently running.
func (m *Manager) EnsureOdooRunning(ctx context.Context, inst models.OdooInstance) error {
	insp, err := m.docker.InspectContainer(ctx, inst.ContainerName)
	if err != nil || !insp.State.Running {
		return fmt.Errorf("Odoo container '%s' is not running (start the instance first)", inst.ContainerName)
	}
	return nil
}

// NeutralizeDatabase runs `odoo neutralize` on dbName so it is safe for dev/staging environments
// (disables crons, mail servers, payment providers, and enables the neutralized banner).
func (m *Manager) NeutralizeDatabase(ctx context.Context, inst models.OdooInstance, dbName string) error {
	dbName = strings.TrimSpace(dbName)
	if !validDBName.MatchString(dbName) {
		return fmt.Errorf("invalid database name '%s'", dbName)
	}
	if err := m.EnsureOdooRunning(ctx, inst); err != nil {
		return fmt.Errorf("cannot neutralize database '%s': %w", dbName, err)
	}
	out, code, err := m.docker.Exec(ctx, inst.ContainerName, []string{
		"odoo", "neutralize", "-c", "/etc/odoo/odoo.conf", "-d", dbName,
	}, nil)
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("odoo neutralize failed (exit %d): %s", code, strings.TrimSpace(out))
	}
	return nil
}

// DropDatabase terminates connections, drops the database, and cleans up its filestore.
func (m *Manager) DropDatabase(ctx context.Context, inst models.OdooInstance, dbName string) error {
	if !validDBName.MatchString(dbName) {
		return fmt.Errorf("invalid database name")
	}
	pgUser, pgPass := m.adminCredsForInstance(inst)

	termSQL := fmt.Sprintf(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '%s' AND pid <> pg_backend_pid();`, escapeSQL(dbName))
	_, _, _ = m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", "postgres", "-c", termSQL,
	}, []string{"PGPASSWORD=" + pgPass})

	dropSQL := fmt.Sprintf(`DROP DATABASE IF EXISTS "%s";`, dbName)
	out, code, err := m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", dropSQL,
	}, []string{"PGPASSWORD=" + pgPass})
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("drop database failed: %s", strings.TrimSpace(out))
	}

	fsPath := filepath.Join(m.cfg.InstancesDir(), inst.Name, "data", "filestore", dbName)
	_ = os.RemoveAll(fsPath)
	return nil
}

// DropInstanceDatabasesAndRole drops every PostgreSQL database belonging to inst
// and then drops inst.DBUser role (used when deleting a shared-DB instance).
// It does NOT remove filestore directories on disk.
func (m *Manager) DropInstanceDatabasesAndRole(ctx context.Context, inst models.OdooInstance) error {
	if inst.DBMode == models.DBModeNone || inst.DBContainerName == "" {
		return nil
	}
	dbs, err := m.ListInstanceDatabases(ctx, inst)
	if err != nil {
		return fmt.Errorf("failed listing databases to drop: %w", err)
	}
	pgUser, pgPass := m.adminCredsForInstance(inst)
	env := []string{"PGPASSWORD=" + pgPass}

	for _, d := range dbs {
		if !validDBName.MatchString(d.Name) {
			continue
		}
		termSQL := fmt.Sprintf(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '%s' AND pid <> pg_backend_pid();`, escapeSQL(d.Name))
		_, _, _ = m.docker.Exec(ctx, inst.DBContainerName, []string{
			"psql", "-U", pgUser, "-d", "postgres", "-c", termSQL,
		}, env)

		dropSQL := fmt.Sprintf(`DROP DATABASE IF EXISTS "%s";`, d.Name)
		out, code, dErr := m.docker.Exec(ctx, inst.DBContainerName, []string{
			"psql", "-U", pgUser, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", dropSQL,
		}, env)
		if dErr != nil {
			return fmt.Errorf("failed dropping database %q: %w", d.Name, dErr)
		}
		if code != 0 {
			return fmt.Errorf("failed dropping database %q: %s", d.Name, strings.TrimSpace(out))
		}
	}

	role := strings.TrimSpace(inst.DBUser)
	if role != "" && validDBName.MatchString(role) && !strings.EqualFold(role, "postgres") && !strings.EqualFold(role, pgUser) {
		termRoleSQL := fmt.Sprintf(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '%s' AND pid <> pg_backend_pid();`, escapeSQL(role))
		_, _, _ = m.docker.Exec(ctx, inst.DBContainerName, []string{
			"psql", "-U", pgUser, "-d", "postgres", "-c", termRoleSQL,
		}, env)
		dropRoleSQL := fmt.Sprintf(`DROP ROLE IF EXISTS "%s";`, role)
		_, _, _ = m.docker.Exec(ctx, inst.DBContainerName, []string{
			"psql", "-U", pgUser, "-d", "postgres", "-c", dropRoleSQL,
		}, env)
	}
	return nil
}

// TerminateDatabaseConnections terminates active PostgreSQL backend connections on dbName.
func (m *Manager) TerminateDatabaseConnections(ctx context.Context, inst models.OdooInstance, dbName string) {
	if !validDBName.MatchString(dbName) {
		return
	}
	pgUser, pgPass := m.adminCredsForInstance(inst)
	termSQL := fmt.Sprintf(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '%s' AND pid <> pg_backend_pid();`, escapeSQL(dbName))
	_, _, _ = m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", "postgres", "-c", termSQL,
	}, []string{"PGPASSWORD=" + pgPass})
}

// AdminCredsForInstance returns the Postgres superuser/admin credentials for executing DDL/pg_dump.
func (m *Manager) AdminCredsForInstance(inst models.OdooInstance) (string, string) {
	return m.adminCredsForInstance(inst)
}

func (m *Manager) adminCredsForInstance(inst models.OdooInstance) (string, string) {
	if inst.DBMode == models.DBModeShared {
		st := m.store.Get()
		return st.SharedPostgres.SuperUser, st.SharedPostgres.SuperPassword
	}
	return inst.DBUser, inst.DBPassword
}

func (m *Manager) waitPostgresReady(ctx context.Context, containerName, user string) error {
	deadline := time.Now().Add(5 * time.Minute)
	for time.Now().Before(deadline) {
		_, code, err := m.docker.Exec(ctx, containerName, []string{"pg_isready", "-U", user}, nil)
		if err == nil && code == 0 {
			return nil
		}
		if insp, iErr := m.docker.InspectContainer(ctx, containerName); iErr == nil {
			if !insp.State.Running && insp.State.Status != "created" {
				logs, _ := m.docker.ContainerLogs(ctx, containerName, 30)
				return fmt.Errorf("postgres container %s stopped (status=%s, exit=%d): %s", containerName, insp.State.Status, insp.State.ExitCode, strings.TrimSpace(logs))
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(1 * time.Second):
		}
	}
	logs, _ := m.docker.ContainerLogs(ctx, containerName, 30)
	if strings.TrimSpace(logs) != "" {
		return fmt.Errorf("timed out waiting for postgres container %s to become ready: %s", containerName, strings.TrimSpace(logs))
	}
	return fmt.Errorf("timed out waiting for postgres container %s to become ready", containerName)
}

func escapeSQL(s string) string {
	return strings.ReplaceAll(s, "'", "''")
}

func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, info.Mode())
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, info.Mode())
	})
}

// PostgresMetrics summarizes container and PostgreSQL runtime telemetry for an instance's DB container.
type PostgresMetrics struct {
	ContainerName     string        `json:"containerName"`
	DBMode            models.DBMode `json:"dbMode"`
	PostgresVersion   string        `json:"postgresVersion"`
	CPUPercent        float64       `json:"cpuPercent"`
	MemoryUsageMB     float64       `json:"memoryUsageMb"`
	MemoryLimitMB     float64       `json:"memoryLimitMb"`
	MemoryPercent     float64       `json:"memoryPercent"`
	ActiveConnections int           `json:"activeConnections"`
	IdleConnections   int           `json:"idleConnections"`
	TotalConnections  int           `json:"totalConnections"`
	MaxConnections    int           `json:"maxConnections"`
	CacheHitRatio     float64       `json:"cacheHitRatio"`
	TotalSizeBytes    int64         `json:"totalSizeBytes"`
	TotalSizePretty   string        `json:"totalSizePretty"`
	DatabaseCount     int           `json:"databaseCount"`
	Uptime            string        `json:"uptime"`
}

// PostgresSetting represents a single tunable PostgreSQL GUC setting.
type PostgresSetting struct {
	Name           string `json:"name"`
	Setting        string `json:"setting"`
	Unit           string `json:"unit"`
	ShortDesc      string `json:"shortDesc"`
	Context        string `json:"context"`
	PendingRestart bool   `json:"pendingRestart"`
	Source         string `json:"source"`
}

var tunablePostgresParams = []string{
	"max_connections",
	"shared_buffers",
	"effective_cache_size",
	"work_mem",
	"maintenance_work_mem",
	"wal_buffers",
	"checkpoint_completion_target",
	"random_page_cost",
	"effective_io_concurrency",
	"max_worker_processes",
	"max_parallel_workers_per_gather",
	"max_parallel_workers",
	"log_min_duration_statement",
	"idle_in_transaction_session_timeout",
	"statement_timeout",
	"lock_timeout",
}

var validPGSettingValue = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)

func (m *Manager) execPSQL(ctx context.Context, inst models.OdooInstance, dbName, query string) (string, error) {
	pgUser, pgPass := m.adminCredsForInstance(inst)
	if dbName == "" {
		dbName = "postgres"
	}
	out, code, err := m.docker.Exec(ctx, inst.DBContainerName, []string{
		"psql", "-U", pgUser, "-d", dbName, "-At", "-F", "|", "-c", query,
	}, []string{"PGPASSWORD=" + pgPass})
	if err != nil {
		return "", err
	}
	if code != 0 {
		return "", fmt.Errorf("psql error: %s", strings.TrimSpace(out))
	}
	return strings.TrimSpace(out), nil
}

// GetPostgresMetrics collects Docker container stats and PostgreSQL runtime metrics for an instance.
func (m *Manager) GetPostgresMetrics(ctx context.Context, inst models.OdooInstance) (*PostgresMetrics, error) {
	res := &PostgresMetrics{
		ContainerName: inst.DBContainerName,
		DBMode:        inst.DBMode,
	}

	if stats, err := m.docker.ContainerStats(ctx, inst.DBContainerName); err == nil {
		res.CPUPercent = stats.CPUPercent
		res.MemoryUsageMB = stats.MemoryUsageMB
		res.MemoryLimitMB = stats.MemoryLimitMB
		res.MemoryPercent = stats.MemoryPercent
	}

	dbs, err := m.ListInstanceDatabases(ctx, inst)
	if err == nil {
		res.DatabaseCount = len(dbs)
		for _, d := range dbs {
			res.TotalSizeBytes += d.SizeBytes
		}
		res.TotalSizePretty = formatSizeBytes(res.TotalSizeBytes)
	}

	query := `SELECT
		split_part(version(), ' ', 2),
		(SELECT count(*) FROM pg_stat_activity WHERE state = 'active'),
		(SELECT count(*) FROM pg_stat_activity WHERE state = 'idle'),
		(SELECT count(*) FROM pg_stat_activity),
		current_setting('max_connections')::int,
		COALESCE((SELECT round(sum(blks_hit)*100.0/NULLIF(sum(blks_hit+blks_read),0), 2) FROM pg_stat_database), 100),
		COALESCE(date_trunc('second', now() - pg_postmaster_start_time())::text, '');`
	out, err := m.execPSQL(ctx, inst, "postgres", query)
	if err != nil {
		return nil, err
	}
	parts := strings.Split(out, "|")
	if len(parts) >= 7 {
		res.PostgresVersion = parts[0]
		res.ActiveConnections, _ = strconv.Atoi(parts[1])
		res.IdleConnections, _ = strconv.Atoi(parts[2])
		res.TotalConnections, _ = strconv.Atoi(parts[3])
		res.MaxConnections, _ = strconv.Atoi(parts[4])
		res.CacheHitRatio, _ = strconv.ParseFloat(parts[5], 64)
		res.Uptime = parts[6]
	}
	return res, nil
}

// GetPostgresConfig returns the current tunable PostgreSQL settings for an instance's DB container.
func (m *Manager) GetPostgresConfig(ctx context.Context, inst models.OdooInstance) ([]PostgresSetting, error) {
	quoted := make([]string, len(tunablePostgresParams))
	for i, p := range tunablePostgresParams {
		quoted[i] = "'" + p + "'"
	}
	query := fmt.Sprintf(`SELECT name, setting, COALESCE(unit, ''), COALESCE(short_desc, ''), context, pending_restart::text, source
FROM pg_settings
WHERE name IN (%s)
ORDER BY array_position(ARRAY[%s]::text[], name);`, strings.Join(quoted, ","), strings.Join(quoted, ","))

	out, err := m.execPSQL(ctx, inst, "postgres", query)
	if err != nil {
		return nil, err
	}
	var settings []PostgresSetting
	for _, line := range strings.Split(out, "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, "|")
		if len(parts) < 7 {
			continue
		}
		settings = append(settings, PostgresSetting{
			Name:           parts[0],
			Setting:        parts[1],
			Unit:           parts[2],
			ShortDesc:      parts[3],
			Context:        parts[4],
			PendingRestart: parts[5] == "true" || parts[5] == "t",
			Source:         parts[6],
		})
	}
	return settings, nil
}

// UpdatePostgresConfig applies ALTER SYSTEM SET / RESET for allowlisted parameters and reloads PostgreSQL.
func (m *Manager) UpdatePostgresConfig(ctx context.Context, inst models.OdooInstance, updates map[string]string) ([]PostgresSetting, error) {
	allowed := make(map[string]bool, len(tunablePostgresParams))
	for _, p := range tunablePostgresParams {
		allowed[p] = true
	}

	var stmts []string
	for k, v := range updates {
		if !allowed[k] {
			return nil, fmt.Errorf("parameter '%s' is not in the tunable allowlist", k)
		}
		val := strings.TrimSpace(v)
		if val == "" || strings.EqualFold(val, "RESET") {
			stmts = append(stmts, fmt.Sprintf("ALTER SYSTEM RESET %s;", k))
			continue
		}
		if !validPGSettingValue.MatchString(val) {
			return nil, fmt.Errorf("invalid value '%s' for parameter '%s'", val, k)
		}
		stmts = append(stmts, fmt.Sprintf("ALTER SYSTEM SET %s = '%s';", k, escapeSQL(val)))
	}
	if len(stmts) > 0 {
		for _, stmt := range stmts {
			if _, err := m.execPSQL(ctx, inst, "postgres", stmt); err != nil {
				return nil, err
			}
		}
		if _, err := m.execPSQL(ctx, inst, "postgres", "SELECT pg_reload_conf();"); err != nil {
			return nil, err
		}
	}
	return m.GetPostgresConfig(ctx, inst)
}

// applyInitialTuning writes recommended RAM-based tuning via ALTER SYSTEM so it can later be overridden in UI.
func (m *Manager) applyInitialTuning(ctx context.Context, containerName, user, pass string, totalRAMMB int64) error {
	tuning := system.RecommendedPostgresTuningMap(totalRAMMB)
	for k, v := range tuning {
		stmt := fmt.Sprintf("ALTER SYSTEM SET %s = '%s';", k, escapeSQL(v))
		_, _, _ = m.docker.Exec(ctx, containerName, []string{
			"psql", "-U", user, "-d", "postgres", "-c", stmt,
		}, []string{"PGPASSWORD=" + pass})
	}
	if err := m.docker.RestartContainer(ctx, containerName, 15); err != nil {
		return err
	}
	return m.waitPostgresReady(ctx, containerName, user)
}

// RestartPostgres restarts the PostgreSQL container for an instance and waits until it is ready.
// If the container was created with legacy `-c` CLI flags (which override postgresql.auto.conf),
// it recreates the container without `-c` flags while preserving its data volume.
func (m *Manager) RestartPostgres(ctx context.Context, inst models.OdooInstance) error {
	insp, err := m.docker.InspectContainer(ctx, inst.DBContainerName)
	if err == nil && len(insp.Config.Cmd) > 1 {
		_ = m.docker.StopContainer(ctx, inst.DBContainerName, 15)
		if err := m.docker.RemoveContainer(ctx, inst.DBContainerName, true); err != nil {
			return err
		}
		rp := insp.HostConfig.RestartPolicy.Name
		if rp == "" {
			rp = "unless-stopped"
		}
		if _, err := m.docker.CreateContainer(ctx, docker.CreateContainerSpec{
			Name:          inst.DBContainerName,
			Image:         insp.Config.Image,
			Cmd:           []string{"postgres"},
			Env:           insp.Config.Env,
			Labels:        insp.Config.Labels,
			Binds:         insp.HostConfig.Binds,
			Network:       m.cfg.DockerNetwork,
			RestartPolicy: rp,
		}); err != nil {
			return err
		}
		if err := m.docker.StartContainer(ctx, inst.DBContainerName); err != nil {
			return err
		}
	} else {
		if err := m.docker.RestartContainer(ctx, inst.DBContainerName, 15); err != nil {
			return err
		}
	}
	pgUser, _ := m.adminCredsForInstance(inst)
	return m.waitPostgresReady(ctx, inst.DBContainerName, pgUser)
}

// ApplyDedicatedLimits updates CPU/RAM live or recreates a dedicated PostgreSQL container when disk I/O limits change.
func (m *Manager) ApplyDedicatedLimits(ctx context.Context, inst models.OdooInstance, recreateForIO bool) error {
	if inst.DBMode != models.DBModeDedicated {
		return nil
	}
	dl := inst.Resources.DBLimits
	if !recreateForIO {
		return m.docker.UpdateContainerResources(ctx, inst.DBContainerName, int64(dl.CPUCores*1e9), dl.MemoryMB*1024*1024)
	}
	insp, err := m.docker.InspectContainer(ctx, inst.DBContainerName)
	if err != nil {
		return nil
	}
	_ = m.docker.StopContainer(ctx, inst.DBContainerName, 15)
	if err := m.docker.RemoveContainer(ctx, inst.DBContainerName, true); err != nil {
		return err
	}
	diskDev := strings.TrimSpace(inst.Resources.DiskDevice)
	if diskDev == "" {
		diskDev = system.DetectBlockDevice(m.cfg.DataDir)
	}
	spec := docker.CreateContainerSpec{
		Name:          inst.DBContainerName,
		Image:         insp.Config.Image,
		Cmd:           []string{"postgres"},
		Env:           insp.Config.Env,
		Labels:        insp.Config.Labels,
		Binds:         insp.HostConfig.Binds,
		Network:       m.cfg.DockerNetwork,
		RestartPolicy: "unless-stopped",
	}
	docker.ApplyContainerLimits(&spec, dl.CPUCores, dl.MemoryMB, dl.DiskReadIOPS, dl.DiskWriteIOPS, dl.DiskReadMBps, dl.DiskWriteMBps, diskDev)
	if _, err := m.docker.CreateContainer(ctx, spec); err != nil {
		return err
	}
	if err := m.docker.StartContainer(ctx, inst.DBContainerName); err != nil {
		return err
	}
	pgUser, _ := m.adminCredsForInstance(inst)
	return m.waitPostgresReady(ctx, inst.DBContainerName, pgUser)
}

// RunMaintenance executes PostgreSQL maintenance actions ("vacuum_analyze" or "terminate_idle").
func (m *Manager) RunMaintenance(ctx context.Context, inst models.OdooInstance, action, dbName string) (string, error) {
	dbName = strings.TrimSpace(dbName)
	if dbName != "" && !validDBName.MatchString(dbName) {
		return "", fmt.Errorf("invalid database name '%s'", dbName)
	}

	switch action {
	case "vacuum_analyze":
		var targets []string
		if dbName != "" {
			targets = []string{dbName}
		} else {
			dbs, err := m.ListInstanceDatabases(ctx, inst)
			if err != nil {
				return "", err
			}
			for _, d := range dbs {
				targets = append(targets, d.Name)
			}
		}
		if len(targets) == 0 {
			return "No databases to vacuum.", nil
		}
		for _, t := range targets {
			if _, err := m.execPSQL(ctx, inst, t, "VACUUM (ANALYZE);"); err != nil {
				return "", fmt.Errorf("vacuum %s failed: %w", t, err)
			}
		}
		return fmt.Sprintf("VACUUM (ANALYZE) completed on %d database(s): %s", len(targets), strings.Join(targets, ", ")), nil

	case "terminate_idle":
		filter := "datname <> 'postgres'"
		if dbName != "" {
			filter = fmt.Sprintf("datname = '%s'", escapeSQL(dbName))
		} else if inst.DBMode == models.DBModeShared {
			filter = fmt.Sprintf("usename = '%s' AND datname <> 'postgres'", escapeSQL(inst.DBUser))
		}
		query := fmt.Sprintf("SELECT count(*) FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND state = 'idle' AND %s) t;", filter)
		out, err := m.execPSQL(ctx, inst, "postgres", query)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("Terminated %s idle connection(s).", strings.TrimSpace(out)), nil

	default:
		return "", fmt.Errorf("unknown maintenance action '%s'", action)
	}
}

func formatSizeBytes(b int64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	div, exp := int64(unit), 0
	for n := b / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(b)/float64(div), "KMGTPE"[exp])
}
