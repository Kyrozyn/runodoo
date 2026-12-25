package models

import "time"

// OdooVersion represents supported Odoo Community versions.
type OdooVersion string

const (
	Odoo17 OdooVersion = "17"
	Odoo18 OdooVersion = "18"
	Odoo19 OdooVersion = "19"
	Odoo20 OdooVersion = "20"
)

// SupportedOdooVersions lists all officially supported Community versions and default Docker images.
var SupportedOdooVersions = []OdooVersionInfo{
	{Version: Odoo17, Label: "Odoo 17 Community (LTS)", DefaultImage: "odoo:17.0", Status: "stable"},
	{Version: Odoo18, Label: "Odoo 18 Community", DefaultImage: "odoo:18.0", Status: "stable"},
	{Version: Odoo19, Label: "Odoo 19 Community", DefaultImage: "odoo:19.0", Status: "stable"},
	{Version: Odoo20, Label: "Odoo 20 Community", DefaultImage: "odoo:20.0", Status: "latest"},
}

type OdooVersionInfo struct {
	Version      OdooVersion `json:"version"`
	Label        string      `json:"label"`
	DefaultImage string      `json:"defaultImage"`
	Status       string      `json:"status"`
}

// DBMode defines whether an Odoo instance uses the shared PostgreSQL or a dedicated container.
type DBMode string

const (
	DBModeShared    DBMode = "shared"
	DBModeDedicated DBMode = "dedicated"
	DBModeNone      DBMode = "none"
)

// DomainConfig describes a custom domain attached to an Odoo instance.
type DomainConfig struct {
	Domain     string `json:"domain"`
	HasSSL     bool   `json:"hasSsl"`
	ForceHTTPS bool   `json:"forceHttps"`
}

// ContainerLimits defines Docker cgroup resource limits for a container (0 = unlimited).
type ContainerLimits struct {
	CPUCores      float64 `json:"cpuCores"`
	MemoryMB      int64   `json:"memoryMb"`
	DiskReadIOPS  int64   `json:"diskReadIops"`
	DiskWriteIOPS int64   `json:"diskWriteIops"`
	DiskReadMBps  int64   `json:"diskReadMbps"`
	DiskWriteMBps int64   `json:"diskWriteMbps"`
}

// ResourceConfig holds Odoo worker, memory, and Docker container resource limits.
type ResourceConfig struct {
	Workers         int             `json:"workers"`
	LimitMemorySoft int64           `json:"limitMemorySoft"`
	LimitMemoryHard int64           `json:"limitMemoryHard"`
	LimitTimeCPU    int             `json:"limitTimeCpu"`
	LimitTimeReal   int             `json:"limitTimeReal"`
	MaxCronThreads  int             `json:"maxCronThreads"`
	OdooLimits      ContainerLimits `json:"odooLimits"`
	DBLimits        ContainerLimits `json:"dbLimits"`
	DiskDevice      string          `json:"diskDevice,omitempty"`
}

// OdooInstance represents a managed Odoo deployment.
type OdooInstance struct {
	ID              string            `json:"id"`
	Name            string            `json:"name"`
	Version         OdooVersion       `json:"version"`
	Image           string            `json:"image"`
	ContainerName   string            `json:"containerName"`
	HTTPPort        int               `json:"httpPort"`
	LongpollingPort int               `json:"longpollingPort"`
	ExposePort      bool              `json:"exposePort"`
	Domains         []DomainConfig    `json:"domains"`
	UseRootSubdomain bool             `json:"useRootSubdomain"`
	RootSubdomainSSL bool             `json:"rootSubdomainSsl"`
	DBMode          DBMode            `json:"dbMode"`
	DBContainerName string            `json:"dbContainerName"`
	DBImage         string            `json:"dbImage,omitempty"`
	DBHost          string            `json:"dbHost"`
	DBPort          int               `json:"dbPort"`
	DBUser          string            `json:"dbUser"`
	DBPassword      string            `json:"dbPassword"`
	DefaultDBName     string            `json:"defaultDbName"`
	AdminPassword     string            `json:"adminPassword"`
	AddonRepoIDs      []string          `json:"addonRepoIds"`
	EnvVars           map[string]string `json:"envVars"`
	ConfOptions       map[string]string `json:"confOptions"`
	CustomConf        string            `json:"customConf"`
	Resources         ResourceConfig    `json:"resources"`
	Monitoring        MonitoringConfig  `json:"monitoring"`
	PGAdmin           PGAdminConfig     `json:"pgadmin"`
	CreatedAt         time.Time         `json:"createdAt"`
	UpdatedAt         time.Time         `json:"updatedAt"`
}

// InstanceWithStatus augments OdooInstance with live Docker container status.
type InstanceWithStatus struct {
	OdooInstance
	Status        string `json:"status"`        // running, exited, restarting, not_found
	StateText     string `json:"stateText"`
	DBStatus      string `json:"dbStatus"`
	ContainerID   string `json:"containerId"`
	PrimaryURL    string `json:"primaryUrl"`
}

// AddonModule represents a single Odoo module discovered via __manifest__.py.
type AddonModule struct {
	TechnicalName string   `json:"technicalName"`
	Name          string   `json:"name"`
	Version       string   `json:"version"`
	Summary       string   `json:"summary"`
	Author        string   `json:"author"`
	Depends       []string `json:"depends"`
	RelPath       string   `json:"relPath"`
}

// AddonRepo represents an installed addons source (git repository, uploaded zip, or local directory).
type AddonRepo struct {
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	SourceType  string        `json:"sourceType"` // git, zip, local
	GitURL      string        `json:"gitUrl,omitempty"`
	GitBranch   string        `json:"gitBranch,omitempty"`
	LocalPath   string        `json:"localPath"`
	Modules     []AddonModule `json:"modules"`
	UpdatedAt   time.Time     `json:"updatedAt"`
	CreatedAt   time.Time     `json:"createdAt"`
}

// DatabaseInfo represents a PostgreSQL database inside a managed Postgres container.
type DatabaseInfo struct {
	Name          string `json:"name"`
	Owner         string `json:"owner"`
	SizeBytes     int64  `json:"sizeBytes"`
	SizePretty    string `json:"sizePretty"`
	InstanceID    string `json:"instanceId,omitempty"`
	InstanceName  string `json:"instanceName,omitempty"`
	ContainerName string `json:"containerName"`
}

// BackupRecord tracks a saved backup archive (DB dump + filestore).
type BackupRecord struct {
	ID           string    `json:"id"`
	InstanceID   string    `json:"instanceId"`
	InstanceName string    `json:"instanceName"`
	DBName       string    `json:"dbName"`
	FileName     string    `json:"fileName"`
	FilePath     string    `json:"filePath"`
	SizeBytes    int64     `json:"sizeBytes"`
	HasFilestore bool      `json:"hasFilestore"`
	HasAddons    bool      `json:"hasAddons,omitempty"`
	AddonNames   []string  `json:"addonNames,omitempty"`
	BackupMode   string    `json:"backupMode,omitempty"` // standard, full
	Source       string    `json:"source"`               // manual, scheduled, uploaded
	CreatedAt    time.Time `json:"createdAt"`
}

// BackupSchedule defines a recurring cron backup job.
type BackupSchedule struct {
	ID             string     `json:"id"`
	InstanceID     string     `json:"instanceId"`
	DBName         string     `json:"dbName"`
	CronExpression string     `json:"cronExpression"` // e.g., "0 2 * * *"
	RetentionCount int        `json:"retentionCount"`
	IncludeAddons  bool       `json:"includeAddons,omitempty"`
	Enabled        bool       `json:"enabled"`
	LastRunAt      *time.Time `json:"lastRunAt,omitempty"`
	LastStatus     string     `json:"lastStatus,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
}

// BackupInspectionAddon summarizes one addon repo discovered inside a backup archive.
type BackupInspectionAddon struct {
	Name         string `json:"name"`
	SourceType   string `json:"sourceType,omitempty"`
	GitURL       string `json:"gitUrl,omitempty"`
	GitBranch    string `json:"gitBranch,omitempty"`
	FileCount    int    `json:"fileCount"`
	SizeBytes    int64  `json:"sizeBytes"`
	HasGit       bool   `json:"hasGit"`
	AlreadyExist bool   `json:"alreadyExist"`
}

// BackupInspection describes the analyzed contents of a backup archive before restoring.
type BackupInspection struct {
	Token          string                  `json:"token,omitempty"`
	BackupID       string                  `json:"backupId,omitempty"`
	FileName       string                  `json:"fileName"`
	SizeBytes      int64                   `json:"sizeBytes"`
	DBName         string                  `json:"dbName,omitempty"`
	OdooVersion    string                  `json:"odooVersion,omitempty"`
	BackupMode     string                  `json:"backupMode"` // standard, full, addons_only, filestore_only, unknown
	HasDB          bool                    `json:"hasDb"`
	DBDumpSize     int64                   `json:"dbDumpSize"`
	HasFilestore   bool                    `json:"hasFilestore"`
	FilestoreFiles int                     `json:"filestoreFiles"`
	FilestoreSize  int64                   `json:"filestoreSize"`
	HasAddons      bool                    `json:"hasAddons"`
	Addons         []BackupInspectionAddon `json:"addons"`
	AddonsFiles    int                     `json:"addonsFiles"`
	AddonsSize     int64                   `json:"addonsSize"`
	CreatedAt      string                  `json:"createdAt,omitempty"`
	CreatedBy      string                  `json:"createdBy,omitempty"`
}

type BackupJobType string

const (
	BackupJobCreate     BackupJobType = "backup"
	BackupJobRestore    BackupJobType = "restore"
	BackupJobDuplicate  BackupJobType = "duplicate"
	BackupJobNeutralize BackupJobType = "neutralize"
	BackupJobCreateDB   BackupJobType = "create"
)

type BackupJobStatus string

const (
	BackupJobQueued    BackupJobStatus = "queued"
	BackupJobRunning   BackupJobStatus = "running"
	BackupJobCompleted BackupJobStatus = "completed"
	BackupJobFailed         BackupJobStatus = "failed"
	BackupJobCancelled      BackupJobStatus = "cancelled"
	BackupJobAwaitingAction BackupJobStatus = "awaiting_action"
)

// BackupJob tracks an asynchronous backup or restore task in the FIFO queue.
type BackupJob struct {
	ID           string          `json:"id"`
	Type         BackupJobType   `json:"type"`
	Source       string          `json:"source"` // manual, scheduled, restore, upload-restore
	Status       BackupJobStatus `json:"status"`
	InstanceID   string          `json:"instanceId"`
	InstanceName string          `json:"instanceName"`
	DBName       string          `json:"dbName"`
	SourceDB     string          `json:"sourceDb,omitempty"`
	BackupID     string          `json:"backupId,omitempty"`
	FileName     string          `json:"fileName,omitempty"`
	Step             string          `json:"step,omitempty"`
	Error            string          `json:"error,omitempty"`
	TotalBytes       int64           `json:"totalBytes,omitempty"`
	ProcessedBytes   int64           `json:"processedBytes,omitempty"`
	ProgressPct      float64         `json:"progressPct,omitempty"`
	SpeedBytesPerSec float64         `json:"speedBytesPerSec,omitempty"`
	EtaSeconds       int64           `json:"etaSeconds,omitempty"`
	Logs             []string        `json:"logs,omitempty"`
	ScheduleID       string          `json:"scheduleId,omitempty"`
	Retention         int             `json:"retention,omitempty"`
	Neutralize        bool            `json:"neutralize,omitempty"`
	IncludeAddons     bool            `json:"includeAddons,omitempty"`
	RestoreDB         *bool           `json:"restoreDb,omitempty"`
	RestoreFilestore  *bool           `json:"restoreFilestore,omitempty"`
	RestoreAddons     *bool           `json:"restoreAddons,omitempty"`
	AddonConflictMode string          `json:"addonConflictMode,omitempty"` // overwrite, skip, copy
	SkipIndexes       bool            `json:"skipIndexes,omitempty"`
	SkipUniqueIndexes bool            `json:"skipUniqueIndexes,omitempty"`
	ParallelJobs      int             `json:"parallelJobs,omitempty"`
	ParallelSQL       bool            `json:"parallelSql,omitempty"`
	MismatchAction    string          `json:"mismatchAction,omitempty"` // "", "convert", "upgrade"
	DumpFormatVer     string          `json:"dumpFormatVer,omitempty"`  // e.g. "1.16"
	CurrentDBImage    string          `json:"currentDbImage,omitempty"` // e.g. "postgres:16-alpine"
	TargetDBImage     string          `json:"targetDbImage,omitempty"`  // e.g. "postgres:17-alpine"
	CanUpgradeDB      bool            `json:"canUpgradeDb,omitempty"`
	ZipPath           string          `json:"-"`
	CleanupZip   bool            `json:"-"`
	CreatedAt    time.Time       `json:"createdAt"`
	StartedAt    *time.Time      `json:"startedAt,omitempty"`
	FinishedAt   *time.Time      `json:"finishedAt,omitempty"`
}

// SharedPostgresConfig stores credentials for the shared PostgreSQL container.
type SharedPostgresConfig struct {
	ContainerName string `json:"containerName"`
	Image         string `json:"image"`
	SuperUser     string `json:"superUser"`
	SuperPassword string `json:"superPassword"`
	Port          int    `json:"port"`
}

// PanelSettings stores root domain, SSL, and auth configuration.
type PanelSettings struct {
	RootDomain            string `json:"rootDomain"`       // e.g., "runodoo.example.com" -> panel at panel.runodoo.example.com
	PanelSubdomain        string `json:"panelSubdomain"`   // default: "panel"
	PanelHasSSL           bool   `json:"panelHasSsl"`
	PanelForceHTTPS       bool   `json:"panelForceHttps"`
	DisableDirectPort     bool   `json:"disableDirectPort"`
	LetsEncryptEmail      string `json:"letsEncryptEmail"`
	PanelPort             string   `json:"panelPort,omitempty"`
	MDNSEnabled           bool     `json:"mdnsEnabled"`
	MDNSRunning           bool     `json:"mdnsRunning,omitempty"`
	MDNSHosts             []string `json:"mdnsHosts,omitempty"`
	PasswordHash          string `json:"-"` // never exposed in API JSON
	PasswordChanged       bool   `json:"passwordChanged"`
	JWTSecret             string `json:"-"`
	TokenVersion          int    `json:"tokenVersion"`
	TOTPEnabled           bool   `json:"totpEnabled"`
	TOTPSecret            string `json:"-"`
	LoginRateLimitEnabled bool   `json:"loginRateLimitEnabled"` // default false
	LoginMaxAttempts      int    `json:"loginMaxAttempts"`      // default 5
	LoginLockoutMinutes   int    `json:"loginLockoutMinutes"`   // default 10
}

// MonitoringConfig stores global Prometheus + Grafana + Postgres Exporter configuration.
type MonitoringConfig struct {
	Installed               bool           `json:"installed"`
	PrometheusContainer     string         `json:"prometheusContainer"`
	GrafanaContainer        string         `json:"grafanaContainer"`
	PGExporterContainer     string         `json:"pgExporterContainer"`
	LokiContainer           string         `json:"lokiContainer"`
	ExposePort              bool           `json:"exposePort"`
	HTTPPort                int            `json:"httpPort"`
	UseRootSubdomain        bool           `json:"useRootSubdomain"`
	RootSubdomainSSL        bool           `json:"rootSubdomainSsl"`
	RootSubdomainForceHTTPS bool           `json:"rootSubdomainForceHttps"`
	Domains                 []DomainConfig `json:"domains"`
	GrafanaUser             string         `json:"grafanaUser"`
	GrafanaPassword         string         `json:"grafanaPassword"`
	AllowAnonymous          bool           `json:"allowAnonymous"`
}

// PGAdminConfig stores per-instance pgAdmin 4 deployment configuration.
type PGAdminConfig struct {
	Installed               bool           `json:"installed"`
	ContainerName           string         `json:"containerName"`
	ExposePort              bool           `json:"exposePort"`
	HTTPPort                int            `json:"httpPort"`
	UseRootSubdomain        bool           `json:"useRootSubdomain"`
	RootSubdomainSSL        bool           `json:"rootSubdomainSsl"`
	RootSubdomainForceHTTPS bool           `json:"rootSubdomainForceHttps"`
	Domains                 []DomainConfig `json:"domains"`
	Email                   string         `json:"email"`
	Password                string         `json:"password"`
}

// DiskBenchmark stores measured host disk throughput and IOPS for percentage limit templates.
type DiskBenchmark struct {
	ReadIOPS      int64     `json:"readIops"`
	WriteIOPS     int64     `json:"writeIops"`
	ReadMBps      int64     `json:"readMbps"`
	WriteMBps     int64     `json:"writeMbps"`
	BlockDevice   string    `json:"blockDevice"`
	BenchmarkedAt time.Time `json:"benchmarkedAt"`
}

// State is the root persistent JSON document.
type State struct {
	Settings        PanelSettings        `json:"settings"`
	SharedPostgres  SharedPostgresConfig `json:"sharedPostgres"`
	SharedPGAdmin   PGAdminConfig        `json:"sharedPgadmin"`
	DiskBenchmark   *DiskBenchmark       `json:"diskBenchmark,omitempty"`
	Instances       []OdooInstance       `json:"instances"`
	AddonRepos      []AddonRepo          `json:"addonRepos"`
	Backups         []BackupRecord       `json:"backups"`
	BackupSchedules []BackupSchedule     `json:"backupSchedules"`
	BackupJobs      []BackupJob          `json:"backupJobs"`
}

// SystemInfo summarizes host OS, CPU, RAM, disk, and Docker status.
type SystemInfo struct {
	Hostname        string  `json:"hostname"`
	OSPretty        string  `json:"osPretty"`
	IsCOS           bool    `json:"isCos"`
	Arch            string  `json:"arch"`
	CPUCores        int     `json:"cpuCores"`
	TotalRAMMB      int64   `json:"totalRamMb"`
	AvailableRAMMB  int64   `json:"availableRamMb"`
	DiskTotalGB     float64 `json:"diskTotalGb"`
	DiskFreeGB      float64 `json:"diskFreeGb"`
	DockerConnected bool    `json:"dockerConnected"`
	DockerVersion   string  `json:"dockerVersion"`
	PanelPort       string  `json:"panelPort"`
	BlockDevice     string  `json:"blockDevice,omitempty"`
	CPULimitOK      bool    `json:"cpuLimitOk"`
	MemoryLimitOK   bool    `json:"memoryLimitOk"`
	DiskIOLimitOK   bool    `json:"diskIoLimitOk"`
	LimitNotes      string  `json:"limitNotes,omitempty"`
}
