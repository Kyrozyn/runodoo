export type OdooVersion = '17' | '18' | '19' | '20'

export interface OdooVersionInfo {
  version: OdooVersion
  label: string
  defaultImage: string
  status: string
}

export type DBMode = 'shared' | 'dedicated' | 'none'

export interface DomainConfig {
  domain: string
  hasSsl: boolean
  forceHttps: boolean
}

export interface ContainerLimits {
  cpuCores: number
  memoryMb: number
  diskReadIops: number
  diskWriteIops: number
  diskReadMbps: number
  diskWriteMbps: number
}

export interface ResourceConfig {
  workers: number
  limitMemorySoft: number
  limitMemoryHard: number
  limitTimeCpu: number
  limitTimeReal: number
  maxCronThreads: number
  odooLimits?: ContainerLimits
  dbLimits?: ContainerLimits
  diskDevice?: string
}

export interface OdooInstance {
  id: string
  name: string
  version: OdooVersion
  image: string
  containerName: string
  httpPort: number
  longpollingPort: number
  exposePort: boolean
  domains: DomainConfig[]
  useRootSubdomain: boolean
  rootSubdomainSsl: boolean
  dbMode: DBMode
  dbContainerName: string
  dbHost: string
  dbPort: number
  dbUser: string
  dbPassword: string
  defaultDbName: string
  adminPassword: string
  addonRepoIds: string[]
  envVars: Record<string, string>
  customConf: string
  resources: ResourceConfig
  createdAt: string
  updatedAt: string
  status: string
  stateText: string
  dbStatus: string
  containerId: string
  primaryUrl: string
}

export interface AddonModule {
  technicalName: string
  name: string
  version: string
  summary: string
  author: string
  depends: string[]
  relPath: string
}

export interface AddonRepo {
  id: string
  name: string
  sourceType: 'git' | 'zip' | 'local'
  gitUrl?: string
  gitBranch?: string
  localPath: string
  modules: AddonModule[]
  updatedAt: string
  createdAt: string
}

export interface DatabaseInfo {
  name: string
  owner: string
  sizeBytes: number
  sizePretty: string
  instanceId?: string
  instanceName?: string
  containerName: string
}

export interface PostgresMetrics {
  containerName: string
  dbMode: DBMode
  postgresVersion: string
  cpuPercent: number
  memoryUsageMb: number
  memoryLimitMb: number
  memoryPercent: number
  activeConnections: number
  idleConnections: number
  totalConnections: number
  maxConnections: number
  cacheHitRatio: number
  totalSizeBytes: number
  totalSizePretty: string
  databaseCount: number
  uptime: string
}

export interface PostgresSetting {
  name: string
  setting: string
  unit: string
  shortDesc: string
  context: string
  pendingRestart: boolean
  source: string
}

export interface MonitoringConfig {
  installed: boolean
  prometheusContainer: string
  grafanaContainer: string
  pgExporterContainer: string
  lokiContainer: string
  exposePort: boolean
  httpPort: number
  useRootSubdomain: boolean
  rootSubdomainSsl: boolean
  rootSubdomainForceHttps: boolean
  domains: DomainConfig[]
  grafanaUser: string
  grafanaPassword: string
  allowAnonymous: boolean
}

export interface PGAdminConfig {
  installed: boolean
  containerName: string
  exposePort: boolean
  httpPort: number
  useRootSubdomain: boolean
  rootSubdomainSsl: boolean
  rootSubdomainForceHttps: boolean
  domains: DomainConfig[]
  email: string
  password: string
}

export interface PGAdminStatus {
  shared?: boolean
  config: PGAdminConfig
  containerStatus: string
  ready?: boolean
  primaryUrl: string
  rootSubdomainUrl: string
  dbHost: string
  dbUser: string
}

export interface ScrapeTarget {
  job: string
  instance: string
  health: string
  lastError?: string
  scrapeUrl: string
}

export interface MonitoringStatus {
  config: MonitoringConfig
  prometheusStatus: string
  grafanaStatus: string
  pgExporterStatus: string
  lokiStatus: string
  primaryUrl: string
  rootSubdomainUrl: string
  targets: ScrapeTarget[]
}

export interface BackupRecord {
  id: string
  instanceId: string
  instanceName: string
  dbName: string
  fileName: string
  sizeBytes: number
  hasFilestore: boolean
  hasAddons?: boolean
  addonNames?: string[]
  backupMode?: string
  source: string
  createdAt: string
}

export interface BackupSchedule {
  id: string
  instanceId: string
  dbName: string
  cronExpression: string
  retentionCount: number
  includeAddons?: boolean
  enabled: boolean
  lastRunAt?: string
  lastStatus?: string
  createdAt: string
}

export interface BackupInspectionAddon {
  name: string
  sourceType?: string
  gitUrl?: string
  gitBranch?: string
  fileCount: number
  sizeBytes: number
  hasGit: boolean
  alreadyExist: boolean
}

export interface BackupInspection {
  token?: string
  backupId?: string
  fileName: string
  sizeBytes: number
  dbName?: string
  odooVersion?: string
  backupMode: 'standard' | 'full' | 'addons_only' | 'filestore_only' | 'unknown'
  hasDb: boolean
  dbDumpSize: number
  hasFilestore: boolean
  filestoreFiles: number
  filestoreSize: number
  hasAddons: boolean
  addons: BackupInspectionAddon[]
  addonsFiles: number
  addonsSize: number
  createdAt?: string
  createdBy?: string
}

export interface BackupJob {
  id: string
  type: 'backup' | 'restore' | 'duplicate' | 'neutralize' | 'create'
  source: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'awaiting_action'
  instanceId: string
  instanceName: string
  dbName: string
  sourceDb?: string
  backupId?: string
  fileName?: string
  step?: string
  error?: string
  totalBytes?: number
  processedBytes?: number
  progressPct?: number
  speedBytesPerSec?: number
  etaSeconds?: number
  logs?: string[]
  scheduleId?: string
  neutralize?: boolean
  includeAddons?: boolean
  restoreDb?: boolean
  restoreFilestore?: boolean
  restoreAddons?: boolean
  addonConflictMode?: string
  skipIndexes?: boolean
  skipUniqueIndexes?: boolean
  parallelJobs?: number
  parallelSql?: boolean
  mismatchAction?: string
  dumpFormatVer?: string
  currentDbImage?: string
  targetDbImage?: string
  canUpgradeDb?: boolean
  createdAt: string
  startedAt?: string
  finishedAt?: string
}

export interface StackInstallProgress {
  key: string
  status: 'idle' | 'deploying' | 'done' | 'failed'
  logs: string
  error?: string
  startedAt?: string
  finishedAt?: string
}

export interface PanelSettings {
  rootDomain: string
  panelSubdomain: string
  panelHasSsl: boolean
  panelForceHttps: boolean
  disableDirectPort: boolean
  letsEncryptEmail: string
  panelPort?: string
  mdnsEnabled?: boolean
  mdnsRunning?: boolean
  mdnsHosts?: string[]
  passwordChanged: boolean
  tokenVersion?: number
  totpEnabled: boolean
  loginRateLimitEnabled: boolean
  loginMaxAttempts: number
  loginLockoutMinutes: number
}

export interface MDNSStatus {
  enabled: boolean
  running: boolean
  state: string
  error?: string
  containerName: string
  hosts: string[]
}

export interface FilestoreDBSummary {
  name: string
  exists: boolean
  hasDb: boolean
  sizeBytes: number
  fileCount: number
}

export interface FilestoreEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  modTime: string
}

export interface FilestoreInspectResult {
  stagingId: string
  fileName: string
  archiveFormat: 'zip' | 'tar.gz'
  detectedPath: string
  detectedDbName: string
  isOdooFilestore: boolean
  hexBuckets: number
  fileCount: number
  totalSize: number
  sampleFiles: string[]
}

export interface FilestoreRestoreResult {
  targetDb: string
  mode: 'merge' | 'replace'
  detectedPath: string
  restoredFiles: number
  restoredBytes: number
  targetDir: string
}
export interface SystemInfo {
  hostname: string
  osPretty: string
  isCos: boolean
  arch: string
  cpuCores: number
  totalRamMb: number
  availableRamMb: number
  diskTotalGb: number
  diskFreeGb: number
  dockerConnected: boolean
  dockerVersion: string
  panelPort: string
  blockDevice?: string
  cpuLimitOk?: boolean
  memoryLimitOk?: boolean
  diskIoLimitOk?: boolean
  limitNotes?: string
}

export interface DiskBenchmark {
  readIops: number
  writeIops: number
  readMbps: number
  writeMbps: number
  blockDevice: string
  benchmarkedAt: string
}

export interface ContainerSummary {
  Id: string
  Names: string[]
  Image: string
  State: string
  Status: string
  Created: number
  Labels: Record<string, string>
  Ports: { IP?: string; PrivatePort: number; PublicPort?: number; Type: string }[]
}

export interface ContainerStats {
  cpuPercent: number
  memoryUsageMb: number
  memoryLimitMb: number
  memoryPercent: number
}

export interface DeployProgress {
  instanceId: string
  status: 'idle' | 'deploying' | 'running' | 'failed'
  step: string
  percent: number
  logs: string[]
  error?: string
  startedAt?: string
  finishedAt?: string
}

export interface StackInstallProgress {
  key: string
  status: 'idle' | 'deploying' | 'done' | 'failed'
  logs: string
  error?: string
  startedAt?: string
  finishedAt?: string
}
