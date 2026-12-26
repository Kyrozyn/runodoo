import type {
  AddonModule,
  AddonRepo,
  BackupInspection,
  BackupJob,
  BackupRecord,
  BackupSchedule,
  ContainerStats,
  ContainerSummary,
  ContainerLimits,
  DBMode,
  DatabaseInfo,
  DeployProgress,
  DiskBenchmark,
  FilestoreDBSummary,
  FilestoreEntry,
  FilestoreInspectResult,
  FilestoreRestoreResult,
  MDNSStatus,
  OdooInstance,
  OdooVersionInfo,
  PGAdminConfig,
  PGAdminStatus,
  PanelSettings,
  PostgresMetrics,
  PostgresSetting,
  MonitoringConfig,
  MonitoringStatus,
  StackInstallProgress,
  SystemInfo,
} from '../types'

const TOKEN_KEY = 'runodoo_token'

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY)
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken()
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }

  const res = await fetch(path, { ...options, headers })
  if (res.status === 401) {
    clearToken()
    window.dispatchEvent(new Event('runodoo:unauthorized'))
    throw new Error('Unauthorized')
  }

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`)
  }
  return data as T
}

export interface UploadProgress {
  loaded: number
  total: number
  pct: number
  speedBps: number
  etaSeconds: number
}

function uploadFormDataWithProgress<T>(
  path: string,
  fd: FormData,
  onProgress?: (p: UploadProgress) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', path)
    const token = getToken()
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    }

    const startedAt = Date.now()
    xhr.upload.onprogress = (ev) => {
      if (!onProgress || !ev.lengthComputable || ev.total <= 0) return
      const elapsed = (Date.now() - startedAt) / 1000
      const speedBps = elapsed > 0.1 ? ev.loaded / elapsed : 0
      const pct = Math.min(100, (ev.loaded * 100) / ev.total)
      const etaSeconds = speedBps > 0 ? Math.max(0, Math.round((ev.total - ev.loaded) / speedBps)) : 0
      onProgress({ loaded: ev.loaded, total: ev.total, pct, speedBps, etaSeconds })
    }

    xhr.onload = () => {
      if (xhr.status === 401) {
        clearToken()
        window.dispatchEvent(new Event('runodoo:unauthorized'))
        reject(new Error('Unauthorized'))
        return
      }
      let data: Record<string, unknown> = {}
      try {
        data = JSON.parse(xhr.responseText || '{}')
      } catch {
        data = {}
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as unknown as T)
      } else {
        reject(new Error((typeof data.error === 'string' && data.error) || `Request failed (${xhr.status})`))
      }
    }
    xhr.onerror = () => reject(new Error('Network error during upload'))
    xhr.send(fd)
  })
}

async function streamExecRequest(
  path: string,
  body: unknown,
  onChunk: (text: string) => void,
  options?: { signal?: AbortSignal; onPwd?: (pwd: string) => void }
): Promise<number> {
  const token = getToken()
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
  const res = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: options?.signal,
  })
  if (res.status === 401) {
    clearToken()
    window.dispatchEvent(new Event('runodoo:unauthorized'))
    throw new Error('Unauthorized')
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.error || `Request failed (${res.status})`)
  }
  if (!res.body) {
    throw new Error('Streaming not supported by browser')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let full = ''
  let emittedLen = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    full += decoder.decode(value, { stream: true })
    const markerIdx = full.search(/\n__RUNODOO_(EXIT|ERROR|PWD)__:/)
    const visibleEnd = markerIdx >= 0 ? markerIdx : full.length
    if (visibleEnd > emittedLen) {
      onChunk(full.slice(emittedLen, visibleEnd))
      emittedLen = visibleEnd
    }
  }
  full += decoder.decode()
  const pwdMatch = full.match(/\n__RUNODOO_PWD__:([^\n]*)/)
  if (pwdMatch && options?.onPwd) {
    options.onPwd(pwdMatch[1])
  }
  const errMatch = full.match(/\n__RUNODOO_ERROR__:([^\n]*)/)
  if (errMatch) {
    throw new Error(errMatch[1] || 'Command execution failed')
  }
  const exitMatch = full.match(/\n__RUNODOO_EXIT__:(-?\d+)/)
  return exitMatch ? parseInt(exitMatch[1], 10) : 0
}

export type CleanMissingMode = 'all' | 'custom' | 'stalled'

export interface StalledModuleInfo {
  name: string
  state: string
  onDisk: boolean
}

export interface CleanMissingDBResult {
  dbName: string
  status: string
  message?: string
  mode?: CleanMissingMode
  totalOnDisk: number
  totalInDb: number
  detectedMissing: string[]
  removed: string[]
  skippedInstalled: string[]
  stalledModules: StalledModuleInfo[]
}

export interface PythonPackageInfo {
  name: string
  version: string
  location?: string
  isCustom: boolean
}

export interface PythonEnvInfo {
  pythonVersion: string
  pipAvailable: boolean
  pipVersion?: string
  userSite: string
  packages: PythonPackageInfo[]
}

export interface ScanImportResult {
  imported: string[]
  skipped: string[]
  warnings: string[]
  addonRepos: string[]
  sharedPostgres: boolean
}

export const api = {
  // Auth
  login: (password: string, totpCode?: string) =>
    request<{ token?: string; passwordChanged?: boolean; totpEnabled?: boolean; requiresTotp?: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password, totpCode: totpCode || '' }),
    }),
  me: () => request<{ user: string; passwordChanged: boolean; totpEnabled: boolean; rootDomain: string }>('/api/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  setup2FA: () => request<{ secret: string; otpauthUri: string; qrDataUrl: string }>('/api/auth/2fa/setup', { method: 'POST' }),
  enable2FA: (secret: string, code: string) =>
    request<{ ok: boolean; totpEnabled: boolean }>('/api/auth/2fa/enable', {
      method: 'POST',
      body: JSON.stringify({ secret, code }),
    }),
  disable2FA: (password: string, code: string) =>
    request<{ ok: boolean; totpEnabled: boolean; token?: string }>('/api/auth/2fa/disable', {
      method: 'POST',
      body: JSON.stringify({ password, code }),
    }),
  revokeSessions: () =>
    request<{ ok: boolean; token?: string }>('/api/auth/revoke-sessions', { method: 'POST' }),

  // System & Settings
  systemInfo: () => request<SystemInfo>('/api/system/info'),
  getBenchmark: () => request<{ benchmark: DiskBenchmark | null }>('/api/system/benchmark'),
  runBenchmark: () => request<{ benchmark: DiskBenchmark }>('/api/system/benchmark', { method: 'POST' }),
  versions: () => request<OdooVersionInfo[]>('/api/system/versions'),
  getSettings: () => request<PanelSettings>('/api/settings'),
  updateSettings: (payload: Partial<PanelSettings>) =>
    request<PanelSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  changePanelPort: (port: number) =>
    request<{ ok: boolean; port: string; recreating: boolean }>('/api/settings/port', {
      method: 'POST',
      body: JSON.stringify({ port }),
    }),
  enablePanelSsl: () => request<{ ok: boolean; domain: string; logs: string }>('/api/settings/enable-ssl', { method: 'POST' }),
  scanImport: () => request<ScanImportResult>('/api/system/scan-import', { method: 'POST' }),
  syncProxy: () => request<{ ok: boolean }>('/api/proxy/sync', { method: 'POST' }),
  mdnsStatus: () => request<MDNSStatus>('/api/mdns/status'),
  mdnsAction: (action: 'start' | 'stop' | 'restart' | 'sync') =>
    request<MDNSStatus>('/api/mdns/action', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  mdnsLogs: (tail = 150) => request<{ logs: string }>(`/api/mdns/logs?tail=${tail}`),

  // Instances
  listInstances: () => request<OdooInstance[]>('/api/instances'),
  getInstance: (id: string) => request<OdooInstance>(`/api/instances/${id}`),
  createInstance: (payload: Record<string, unknown>) =>
    request<OdooInstance>('/api/instances', { method: 'POST', body: JSON.stringify(payload) }),
  redeployInstance: (id: string, redeployDb = false) =>
    request<OdooInstance>(`/api/instances/${id}/redeploy`, {
      method: 'POST',
      body: JSON.stringify({ redeployDb }),
    }),
  updateInstance: (id: string, payload: Record<string, unknown>) =>
    request<OdooInstance>(`/api/instances/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteInstance: (id: string, deleteData: boolean, deleteDb = false) =>
    request<{ ok: boolean }>(`/api/instances/${id}?deleteData=${deleteData}&deleteDb=${deleteDb}`, { method: 'DELETE' }),
  startInstance: (id: string) => request<{ ok: boolean }>(`/api/instances/${id}/start`, { method: 'POST' }),
  stopInstance: (id: string) => request<{ ok: boolean }>(`/api/instances/${id}/stop`, { method: 'POST' }),
  restartInstance: (id: string) => request<{ ok: boolean }>(`/api/instances/${id}/restart`, { method: 'POST' }),
  instanceLogs: (id: string, tail = 200) => request<{ logs: string }>(`/api/instances/${id}/logs?tail=${tail}`),
  deployStatus: (id: string) => request<DeployProgress>(`/api/instances/${id}/deploy-status`),
  instanceStats: (id: string) => request<ContainerStats>(`/api/instances/${id}/stats`),
  instanceConf: (id: string) =>
    request<{
      generatedConf: string
      customConf: string
      confOptions: Record<string, string>
      orderedKeys: string[]
      envVars: Record<string, string>
    }>(`/api/instances/${id}/conf`),
  updateInstanceLimits: (
    id: string,
    payload: { odooLimits: ContainerLimits; dbLimits: ContainerLimits; diskDevice: string }
  ) =>
    request<OdooInstance>(`/api/instances/${id}/limits`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  issueInstanceSsl: (id: string, domain: string, email?: string) =>
    request<{ ok: boolean; logs: string }>(`/api/instances/${id}/ssl`, {
      method: 'POST',
      body: JSON.stringify({ domain, email }),
    }),
  updateAppsList: (id: string) =>
    request<{ ok: boolean; updated: string[]; output: string }>(`/api/instances/${id}/update-apps-list`, {
      method: 'POST',
    }),
  cleanMissingModules: (id: string, mode: CleanMissingMode = 'custom') =>
    request<{
      ok: boolean
      mode: CleanMissingMode
      results: CleanMissingDBResult[]
      output: string
    }>(`/api/instances/${id}/clean-missing-modules`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  upgradeModules: (id: string, dbName: string, modules: string[]) =>
    request<{ ok: boolean; output: string }>(`/api/instances/${id}/upgrade-modules`, {
      method: 'POST',
      body: JSON.stringify({ dbName, modules }),
    }),
  upgradeModulesStream: async (
    id: string,
    dbName: string,
    modules: string[],
    onChunk: (text: string) => void
  ): Promise<number> => {
    const exitCode = await streamExecRequest(
      `/api/instances/${id}/upgrade-modules/stream`,
      { dbName, modules },
      onChunk
    )
    if (exitCode !== 0) {
      throw new Error(`Module upgrade failed (exit ${exitCode})`)
    }
    return exitCode
  },
  execStream: (
    id: string,
    command: string,
    cwd: string,
    onChunk: (text: string) => void,
    options?: { signal?: AbortSignal; onPwd?: (pwd: string) => void }
  ) => streamExecRequest(`/api/instances/${id}/exec/stream`, { command, cwd }, onChunk, options),
  listPythonPackages: (id: string) =>
    request<PythonEnvInfo>(`/api/instances/${id}/python-packages`),
  installPythonPackages: (
    id: string,
    payload: { packages?: string[]; requirements?: string; upgrade?: boolean }
  ) =>
    request<{ ok: boolean; output: string }>(`/api/instances/${id}/python-packages/install`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  uninstallPythonPackages: (id: string, packages: string[]) =>
    request<{ ok: boolean; output: string }>(`/api/instances/${id}/python-packages/uninstall`, {
      method: 'POST',
      body: JSON.stringify({ packages }),
    }),

  // Databases
  listAllDatabases: () => request<DatabaseInfo[]>('/api/databases'),
  listInstanceDatabases: (id: string) => request<DatabaseInfo[]>(`/api/instances/${id}/databases`),
  createDatabase: (
    instanceId: string,
    payload: {
      name: string
      login: string
      password: string
      phone?: string
      lang?: string
      countryCode?: string
      demo?: boolean
      neutralize?: boolean
    }
  ) =>
    request<BackupJob>(`/api/instances/${instanceId}/databases`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  duplicateDatabase: (instanceId: string, sourceName: string, targetName: string) =>
    request<BackupJob>(`/api/instances/${instanceId}/databases/duplicate`, {
      method: 'POST',
      body: JSON.stringify({ sourceName, targetName }),
    }),
  dropDatabase: (instanceId: string, dbName: string) =>
    request<{ ok: boolean }>(`/api/instances/${instanceId}/databases/${encodeURIComponent(dbName)}`, {
      method: 'DELETE',
    }),
  neutralizeDatabase: (instanceId: string, dbName: string) =>
    request<BackupJob>(`/api/instances/${instanceId}/databases/${encodeURIComponent(dbName)}/neutralize`, {
      method: 'POST',
    }),
  getPostgresMetrics: (instanceId: string) =>
    request<PostgresMetrics>(`/api/instances/${instanceId}/postgres/metrics`),
  getPostgresConfig: (instanceId: string) =>
    request<PostgresSetting[]>(`/api/instances/${instanceId}/postgres/config`),
  updatePostgresConfig: (instanceId: string, updates: Record<string, string>) =>
    request<PostgresSetting[]>(`/api/instances/${instanceId}/postgres/config`, {
      method: 'PUT',
      body: JSON.stringify({ updates }),
    }),
  restartPostgres: (instanceId: string) =>
    request<{ ok: boolean }>(`/api/instances/${instanceId}/postgres/restart`, {
      method: 'POST',
    }),
  runPostgresMaintenance: (
    instanceId: string,
    action: 'vacuum_analyze' | 'terminate_idle',
    dbName?: string
  ) =>
    request<{ ok: boolean; message: string }>(`/api/instances/${instanceId}/postgres/maintenance`, {
      method: 'POST',
      body: JSON.stringify({ action, dbName: dbName || '' }),
    }),

  // Addons
  listAddons: () => request<AddonRepo[]>('/api/addons'),
  cloneAddon: (payload: { name: string; gitUrl: string; branch?: string; token?: string }) =>
    request<AddonRepo>('/api/addons/git', { method: 'POST', body: JSON.stringify(payload) }),
  uploadAddonZip: (name: string, file: File, onProgress?: (p: UploadProgress) => void) => {
    const fd = new FormData()
    fd.append('name', name)
    fd.append('file', file)
    return uploadFormDataWithProgress<AddonRepo>('/api/addons/upload', fd, onProgress)
  },
  pullAddon: (id: string) => request<AddonRepo>(`/api/addons/${id}/pull`, { method: 'POST' }),
  rescanAddon: (id: string) => request<AddonRepo>(`/api/addons/${id}/rescan`, { method: 'POST' }),
  deleteAddon: (id: string) => request<{ ok: boolean }>(`/api/addons/${id}`, { method: 'DELETE' }),

  // Backups
  listBackups: () => request<BackupRecord[]>('/api/backups'),
  createBackup: (instanceId: string, dbName: string, includeAddons = false) =>
    request<BackupJob>('/api/backups', { method: 'POST', body: JSON.stringify({ instanceId, dbName, includeAddons }) }),
  inspectBackup: (id: string) => request<BackupInspection>(`/api/backups/${encodeURIComponent(id)}/inspect`),
  uploadInspectBackup: (file: File, onProgress?: (p: UploadProgress) => void) => {
    const fd = new FormData()
    fd.append('file', file)
    return uploadFormDataWithProgress<BackupInspection>('/api/backups/upload-inspect', fd, onProgress)
  },
  discardInspectedUpload: (token: string) =>
    request<{ ok: boolean }>(`/api/backups/upload-inspect/${encodeURIComponent(token)}`, { method: 'DELETE' }),
  restoreUploadedBackup: (payload: {
    token: string
    instanceId: string
    targetDbName: string
    neutralize?: boolean
    skipIndexes?: boolean
    skipUniqueIndexes?: boolean
    parallelJobs?: number
    parallelSql?: boolean
    restoreDb?: boolean
    restoreFilestore?: boolean
    restoreAddons?: boolean
    addonConflictMode?: 'overwrite' | 'skip' | 'copy'
  }) =>
    request<BackupJob>('/api/backups/restore-uploaded', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listBackupJobs: () => request<BackupJob[]>('/api/backup-jobs'),
  getBackupJob: (id: string) => request<BackupJob>(`/api/backup-jobs/${encodeURIComponent(id)}`),
  cancelBackupJob: (id: string) =>
    request<BackupJob>(`/api/backup-jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  resolveBackupJobMismatch: (id: string, action: 'convert' | 'upgrade', confirmInstanceName = '') =>
    request<BackupJob>(`/api/backup-jobs/${encodeURIComponent(id)}/resolve-mismatch`, {
      method: 'POST',
      body: JSON.stringify({ action, confirmInstanceName }),
    }),
  clearBackupJobs: (instanceId?: string) =>
    request<{ ok: boolean }>(
      instanceId ? `/api/backup-jobs?instanceId=${encodeURIComponent(instanceId)}` : '/api/backup-jobs',
      { method: 'DELETE' }
    ),
  deleteBackupJob: (id: string) =>
    request<{ ok: boolean }>(`/api/backup-jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearBackupJobLogs: (id: string) =>
    request<BackupJob>(`/api/backup-jobs/${encodeURIComponent(id)}/logs`, { method: 'DELETE' }),

  // Filestore File Manager & Auto-Detect Restore
  filestoreDatabases: (instanceId: string) =>
    request<FilestoreDBSummary[]>(`/api/instances/${encodeURIComponent(instanceId)}/filestore/databases`),
  filestoreList: (instanceId: string, db: string, path = '') =>
    request<{ db: string; path: string; entries: FilestoreEntry[] }>(
      `/api/instances/${encodeURIComponent(instanceId)}/filestore/list?db=${encodeURIComponent(db)}&path=${encodeURIComponent(path)}`
    ),
  filestoreMkdir: (instanceId: string, db: string, path: string, name: string) =>
    request<{ ok: boolean; path: string }>(`/api/instances/${encodeURIComponent(instanceId)}/filestore/mkdir`, {
      method: 'POST',
      body: JSON.stringify({ db, path, name }),
    }),
  filestoreUpload: (
    instanceId: string,
    db: string,
    path: string,
    files: File[],
    onProgress?: (p: UploadProgress) => void
  ) => {
    const fd = new FormData()
    fd.append('db', db)
    fd.append('path', path)
    files.forEach((f) => fd.append('files', f))
    return uploadFormDataWithProgress<{ ok: boolean; uploaded: number; totalBytes: number }>(
      `/api/instances/${encodeURIComponent(instanceId)}/filestore/upload`,
      fd,
      onProgress
    )
  },
  filestoreDownloadUrl: (instanceId: string, db: string, path = '') =>
    `/api/instances/${encodeURIComponent(instanceId)}/filestore/download?db=${encodeURIComponent(db)}&path=${encodeURIComponent(path)}&token=${encodeURIComponent(getToken() || '')}`,
  filestoreDelete: (instanceId: string, db: string, path = '') =>
    request<{ ok: boolean }>(
      `/api/instances/${encodeURIComponent(instanceId)}/filestore/entry?db=${encodeURIComponent(db)}&path=${encodeURIComponent(path)}`,
      { method: 'DELETE' }
    ),
  filestoreInspect: (
    instanceId: string,
    file: File,
    onProgress?: (p: UploadProgress) => void
  ) => {
    const fd = new FormData()
    fd.append('file', file)
    return uploadFormDataWithProgress<FilestoreInspectResult>(
      `/api/instances/${encodeURIComponent(instanceId)}/filestore/inspect`,
      fd,
      onProgress
    )
  },
  filestoreRestoreApply: (instanceId: string, stagingId: string, targetDb: string, mode: 'merge' | 'replace') =>
    request<FilestoreRestoreResult>(`/api/instances/${encodeURIComponent(instanceId)}/filestore/restore-apply`, {
      method: 'POST',
      body: JSON.stringify({ stagingId, targetDb, mode }),
    }),
  filestoreDiscardStaging: (instanceId: string, stagingId: string) =>
    request<{ ok: boolean }>(
      `/api/instances/${encodeURIComponent(instanceId)}/filestore/staging/${encodeURIComponent(stagingId)}`,
      { method: 'DELETE' }
    ),
  filestoreFixPermissions: (instanceId: string, db = '') =>
    request<{ ok: boolean; dirsFixed: number; filesFixed: number }>(
      `/api/instances/${encodeURIComponent(instanceId)}/filestore/fix-permissions`,
      {
        method: 'POST',
        body: JSON.stringify({ db }),
      }
    ),
  downloadBackupUrl: (id: string) => `/api/backups/${id}/download?token=${encodeURIComponent(getToken() || '')}`,
  restoreBackup: (
    id: string,
    instanceId: string,
    targetDbName: string,
    neutralize = false,
    options?: {
      skipIndexes?: boolean
      skipUniqueIndexes?: boolean
      parallelJobs?: number
      parallelSql?: boolean
      restoreDb?: boolean
      restoreFilestore?: boolean
      restoreAddons?: boolean
      addonConflictMode?: 'overwrite' | 'skip' | 'copy'
    }
  ) =>
    request<BackupJob>(`/api/backups/${id}/restore`, {
      method: 'POST',
      body: JSON.stringify({
        instanceId,
        targetDbName,
        neutralize,
        skipIndexes: !!options?.skipIndexes,
        skipUniqueIndexes: !!options?.skipUniqueIndexes,
        parallelJobs: options?.parallelJobs || 0,
        parallelSql: !!options?.parallelSql,
        restoreDb: options?.restoreDb ?? true,
        restoreFilestore: options?.restoreFilestore ?? true,
        restoreAddons: options?.restoreAddons ?? false,
        addonConflictMode: options?.addonConflictMode || 'overwrite',
      }),
    }),
  uploadRestoreBackup: (
    instanceId: string,
    targetDbName: string,
    file: File,
    onProgress?: (p: UploadProgress) => void,
    neutralize = false,
    options?: { skipIndexes?: boolean; skipUniqueIndexes?: boolean; parallelJobs?: number; parallelSql?: boolean }
  ) => {
    const fd = new FormData()
    fd.append('instanceId', instanceId)
    fd.append('targetDbName', targetDbName)
    fd.append('neutralize', neutralize ? 'true' : 'false')
    fd.append('skipIndexes', options?.skipIndexes ? 'true' : 'false')
    fd.append('skipUniqueIndexes', options?.skipUniqueIndexes ? 'true' : 'false')
    if (options?.parallelJobs && options.parallelJobs > 0) {
      fd.append('parallelJobs', String(options.parallelJobs))
    }
    if (options?.parallelSql) {
      fd.append('parallelSql', 'true')
    }
    fd.append('file', file)
    return uploadFormDataWithProgress<BackupJob>('/api/backups/upload-restore', fd, onProgress)
  },
  deleteBackup: (id: string) => request<{ ok: boolean }>(`/api/backups/${id}`, { method: 'DELETE' }),
  listSchedules: () => request<BackupSchedule[]>('/api/backup-schedules'),
  createSchedule: (payload: { instanceId: string; dbName: string; cronExpression: string; retentionCount: number; includeAddons?: boolean }) =>
    request<BackupSchedule>('/api/backup-schedules', { method: 'POST', body: JSON.stringify(payload) }),
  deleteSchedule: (id: string) => request<{ ok: boolean }>(`/api/backup-schedules/${id}`, { method: 'DELETE' }),

  // Containers
  listContainers: (managed = false) => request<ContainerSummary[]>(`/api/containers?managed=${managed}`),
  startContainer: (id: string) => request<{ ok: boolean }>(`/api/containers/${id}/start`, { method: 'POST' }),
  stopContainer: (id: string) => request<{ ok: boolean }>(`/api/containers/${id}/stop`, { method: 'POST' }),
  restartContainer: (id: string) => request<{ ok: boolean }>(`/api/containers/${id}/restart`, { method: 'POST' }),
  containerLogs: (id: string, tail = 200) => request<{ logs: string }>(`/api/containers/${id}/logs?tail=${tail}`),
  containerStats: (id: string) => request<ContainerStats>(`/api/containers/${id}/stats`),

  // Monitoring (Per-instance Prometheus & Grafana)
  monitoringStatus: (instanceId: string) =>
    request<MonitoringStatus>(`/api/instances/${instanceId}/monitoring/status`),
  monitoringInstall: (
    instanceId: string,
    payload: {
      exposePort: boolean
      httpPort: number
      useRootSubdomain: boolean
      domains: { domain: string; hasSsl: boolean; forceHttps: boolean }[]
      grafanaUser: string
      grafanaPassword: string
      allowAnonymous: boolean
    }
  ) =>
    request<MonitoringStatus>(`/api/instances/${instanceId}/monitoring/install`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  monitoringInstallStream: (
    instanceId: string,
    payload: {
      exposePort: boolean
      httpPort: number
      useRootSubdomain: boolean
      domains: { domain: string; hasSsl: boolean; forceHttps: boolean }[]
      grafanaUser: string
      grafanaPassword: string
      allowAnonymous: boolean
    },
    onChunk: (text: string) => void
  ) => streamExecRequest(`/api/instances/${instanceId}/monitoring/install/stream`, payload, onChunk),
  monitoringInstallAsync: (
    instanceId: string,
    payload: {
      exposePort: boolean
      httpPort: number
      useRootSubdomain: boolean
      domains: { domain: string; hasSsl: boolean; forceHttps: boolean }[]
      grafanaUser: string
      grafanaPassword: string
      allowAnonymous: boolean
    }
  ) =>
    request<StackInstallProgress>(`/api/instances/${instanceId}/monitoring/install/async`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  monitoringInstallStatus: (instanceId: string) =>
    request<StackInstallProgress>(`/api/instances/${instanceId}/monitoring/install-status`),
  monitoringUpdateConfig: (instanceId: string, payload: Partial<MonitoringConfig>) =>
    request<MonitoringStatus>(`/api/instances/${instanceId}/monitoring/config`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  monitoringUpdateAccount: (instanceId: string, username: string, password: string) =>
    request<MonitoringStatus>(`/api/instances/${instanceId}/monitoring/account`, {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  monitoringIssueSSL: (instanceId: string, domain: string) =>
    request<MonitoringStatus>(`/api/instances/${instanceId}/monitoring/ssl`, {
      method: 'POST',
      body: JSON.stringify({ domain }),
    }),
  monitoringControl: (
    instanceId: string,
    target: 'prometheus' | 'grafana' | 'pg_exporter' | 'loki' | 'all',
    action: 'start' | 'stop' | 'restart'
  ) =>
    request<MonitoringStatus>(`/api/instances/${instanceId}/monitoring/control`, {
      method: 'POST',
      body: JSON.stringify({ target, action }),
    }),
  monitoringResync: (instanceId: string) =>
    request<MonitoringStatus>(`/api/instances/${instanceId}/monitoring/resync`, {
      method: 'POST',
    }),
  monitoringUninstall: (instanceId: string, removeData = true) =>
    request<MonitoringStatus>(
      `/api/instances/${instanceId}/monitoring?removeData=${removeData ? 'true' : 'false'}`,
      { method: 'DELETE' }
    ),

  // Database Manager (Per-instance pgAdmin 4)
  pgadminStatus: (instanceId: string) =>
    request<PGAdminStatus>(`/api/instances/${instanceId}/pgadmin/status`),
  pgadminInstallStream: (
    instanceId: string,
    payload: {
      exposePort: boolean
      httpPort: number
      useRootSubdomain: boolean
      domains: { domain: string; hasSsl: boolean; forceHttps: boolean }[]
      email: string
      password: string
    },
    onChunk: (text: string) => void
  ) => streamExecRequest(`/api/instances/${instanceId}/pgadmin/install/stream`, payload, onChunk),
  pgadminInstallAsync: (
    instanceId: string,
    payload: {
      exposePort: boolean
      httpPort: number
      useRootSubdomain: boolean
      domains: { domain: string; hasSsl: boolean; forceHttps: boolean }[]
      email: string
      password: string
    }
  ) =>
    request<StackInstallProgress>(`/api/instances/${instanceId}/pgadmin/install`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pgadminInstallStatus: (instanceId: string) =>
    request<StackInstallProgress>(`/api/instances/${instanceId}/pgadmin/install-status`),
  pgadminUpdateConfig: (instanceId: string, payload: Partial<PGAdminConfig>) =>
    request<PGAdminStatus>(`/api/instances/${instanceId}/pgadmin/config`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  pgadminUpdateAccount: (instanceId: string, email: string, password: string) =>
    request<PGAdminStatus>(`/api/instances/${instanceId}/pgadmin/account`, {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  pgadminIssueSSL: (instanceId: string, domain: string) =>
    request<PGAdminStatus>(`/api/instances/${instanceId}/pgadmin/ssl`, {
      method: 'POST',
      body: JSON.stringify({ domain }),
    }),
  pgadminControl: (instanceId: string, action: 'start' | 'stop' | 'restart') =>
    request<PGAdminStatus>(`/api/instances/${instanceId}/pgadmin/control`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  pgadminResync: (instanceId: string) =>
    request<PGAdminStatus>(`/api/instances/${instanceId}/pgadmin/resync`, {
      method: 'POST',
    }),
  pgadminUninstall: (instanceId: string, removeData = true) =>
    request<PGAdminStatus>(
      `/api/instances/${instanceId}/pgadmin?removeData=${removeData ? 'true' : 'false'}`,
      { method: 'DELETE' }
    ),
  configureDatabaseServer: (instanceId: string, payload: { targetMode: DBMode }) =>
    request<OdooInstance>(`/api/instances/${instanceId}/configure-db`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
}
