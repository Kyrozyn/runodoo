import React, { useEffect, useRef, useState } from 'react'
import { useAutoRefresh } from '../hooks/useAutoRefresh'
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  FileCode,
  FolderOpen,
  Globe,
  Loader2,
  Package,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react'
import { api, type CleanMissingDBResult, type CleanMissingMode, type PythonEnvInfo } from '../api/client'
import type { AddonModule, AddonRepo, BackupJob, ContainerStats, DBMode, DatabaseInfo, DeployProgress, DomainConfig, OdooInstance, PanelSettings } from '../types'
import { formatBytes, Modal, StatusBadge } from '../components/UI'
import { formatEta } from './BackupJobDetail'
import { CreateDatabaseModal } from '../components/CreateDatabaseModal'
import { RestoreIndexOptions, RestoreParallelOptions, type IndexSkipState } from '../components/RestoreIndexOptions'
import { ContainerTerminal } from '../components/ContainerTerminal'
import { MonitoringTab } from '../components/MonitoringTab'
import { DatabaseManagerTab } from '../components/DatabaseManagerTab'
import { FilestoreTab } from '../components/FilestoreTab'
import { ContainerLimitsCard } from '../components/ContainerLimitsCard'
import { copyToClipboard } from '../utils/clipboard'

type Tab = 'overview' | 'domains' | 'databases' | 'filestore' | 'addons' | 'python' | 'config' | 'limits' | 'monitoring' | 'logs' | 'terminal'

export function InstanceDetail({
  instanceId,
  onBack,
  onOpenJob,
  notify,
}: {
  instanceId: string
  onBack: () => void
  onOpenJob?: (jobId: string) => void
  notify: (msg: string, type?: 'success' | 'error') => void
}) {
  const [inst, setInst] = useState<OdooInstance | null>(null)
  const [settings, setSettings] = useState<PanelSettings | null>(null)
  const [stats, setStats] = useState<ContainerStats | null>(null)
  const [tab, setTab] = useState<Tab>('overview')
  const [dbSubTab, setDbSubTab] = useState<'list' | 'manager'>('list')
  const [dbs, setDbs] = useState<DatabaseInfo[]>([])
  const [allAddons, setAllAddons] = useState<AddonRepo[]>([])
  const [addonSearch, setAddonSearch] = useState('')
  const [addonPage, setAddonPage] = useState(1)
  const [addonPageSize, setAddonPageSize] = useState(10)
  const [logs, setLogs] = useState('')
  const [logAutoRefresh, setLogAutoRefresh] = useState(true)
  const logPreRef = useRef<HTMLPreElement | null>(null)
  const [confRows, setConfRows] = useState<{ key: string; value: string }[]>([])
  const [bulkConfMode, setBulkConfMode] = useState(false)
  const [bulkConfText, setBulkConfText] = useState('')
  const [newDomain, setNewDomain] = useState('')
  const [showCreateDb, setShowCreateDb] = useState(false)
  const [showRestoreDb, setShowRestoreDb] = useState(false)
  const [installDbMode, setInstallDbMode] = useState<DBMode>('shared')
  const [restoreDbName, setRestoreDbName] = useState('')
  const [restoreFile, setRestoreFile] = useState<File | null>(null)
  const [restoreIndexOpts, setRestoreIndexOpts] = useState<IndexSkipState>({ skipIndexes: false, skipUniqueIndexes: false })
  const [restoreParallelJobs, setRestoreParallelJobs] = useState(0)
  const [restoreParallelSql, setRestoreParallelSql] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{
    loaded: number
    total: number
    pct: number
    speedBps: number
    etaSeconds: number
  } | null>(null)
  const [restoreJob, setRestoreJob] = useState<BackupJob | null>(null)
  const [restoreJobs, setRestoreJobs] = useState<BackupJob[]>([])
  const [upgradeDb, setUpgradeDb] = useState('')
  const [upgradeMods, setUpgradeMods] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const busy = busyAction !== null
  const [deploy, setDeploy] = useState<DeployProgress | null>(null)
  const [hideDeployCard, setHideDeployCard] = useState(false)
  const [showRedeployConfirm, setShowRedeployConfirm] = useState(false)
  const [redeployDb, setRedeployDb] = useState(false)
  const [showCleanModal, setShowCleanModal] = useState(false)
  const [cleanMode, setCleanMode] = useState<CleanMissingMode>('custom')
  const [cleanResult, setCleanResult] = useState<{
    ranAt: string
    mode: CleanMissingMode
    results: CleanMissingDBResult[]
    output: string
  } | null>(null)
  const [pyEnv, setPyEnv] = useState<PythonEnvInfo | null>(null)
  const [pyLoading, setPyLoading] = useState(false)
  const [pyError, setPyError] = useState<string | null>(null)
  const [pyInput, setPyInput] = useState('')
  const [pyUpgrade, setPyUpgrade] = useState(false)
  const [pySearch, setPySearch] = useState('')
  const [pyFilter, setPyFilter] = useState<'all' | 'custom'>('all')
  const [pyOutput, setPyOutput] = useState<{
    action: string
    output: string
    ok: boolean
    ranAt: string
  } | null>(null)
  const deployLogEndRef = useRef<HTMLDivElement | null>(null)
  const [upgradeLog, setUpgradeLog] = useState('')
  const [upgradeStatus, setUpgradeStatus] = useState<'idle' | 'running' | 'success' | 'error'>('idle')
  const upgradeLogRef = useRef<HTMLPreElement | null>(null)

  useEffect(() => {
    if (upgradeLogRef.current) {
      upgradeLogRef.current.scrollTop = upgradeLogRef.current.scrollHeight
    }
  }, [upgradeLog])

  useEffect(() => {
    if (!restoreJob || (restoreJob.status !== 'queued' && restoreJob.status !== 'running' && restoreJob.status !== 'awaiting_action')) return
    const timer = setInterval(async () => {
      try {
        const jobs = await api.listBackupJobs()
        const updated = Array.isArray(jobs) ? jobs.find((j) => j.id === restoreJob.id) : undefined
        if (!updated) return
        setRestoreJob(updated)
        if (updated.status === 'completed') {
          notify(
            updated.type === 'create'
              ? `Database "${updated.dbName}" initialized successfully!`
              : `Database "${updated.dbName}" restored successfully!`
          )
          api.listInstanceDatabases(instanceId).then((list) => setDbs(Array.isArray(list) ? list : [])).catch(() => {})
          loadRestoreJobs(instanceId)
        } else if (updated.status === 'failed') {
          notify(updated.error || (updated.type === 'create' ? 'Database creation failed' : 'Database restore failed'), 'error')
          loadRestoreJobs(instanceId)
        } else if (updated.status === 'cancelled') {
          notify('Database job cancelled', 'error')
          loadRestoreJobs(instanceId)
        } else {
          setRestoreJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)))
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [restoreJob, instanceId])

  const loadInstance = async () => {
    try {
      const data = await api.getInstance(instanceId)
      setInst(data)
      if (data.status === 'running') {
        api.instanceStats(instanceId).then(setStats).catch(() => {})
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed loading instance', 'error')
    }
  }

  const refreshDeployStatus = async () => {
    try {
      const d = await api.deployStatus(instanceId)
      setDeploy(d)
      if (d.status === 'deploying') {
        setHideDeployCard(false)
      }
      return d
    } catch {
      return null
    }
  }

  useEffect(() => {
    setHideDeployCard(false)
    setCleanResult(null)
    setPyEnv(null)
    setPyOutput(null)
    setPyError(null)
    loadInstance()
    refreshDeployStatus()
    api.getSettings().then(setSettings).catch(() => {})
  }, [instanceId])

  useAutoRefresh(
    async () => {
      const s = await api.instanceStats(instanceId)
      setStats(s)
    },
    5000,
    inst?.status === 'running'
  )

  useAutoRefresh(
    async () => {
      if (!inst?.id) return
      const r = await api.instanceLogs(inst.id, 300)
      setLogs(r.logs)
    },
    2000,
    tab === 'logs' && logAutoRefresh && !!inst?.id
  )

  useEffect(() => {
    if (tab === 'logs' && logAutoRefresh && logPreRef.current) {
      logPreRef.current.scrollTop = logPreRef.current.scrollHeight
    }
  }, [logs, tab, logAutoRefresh])

  useEffect(() => {
    if (!deploy || deploy.status !== 'deploying') return
    const timer = setInterval(async () => {
      const d = await refreshDeployStatus()
      if (d && d.status !== 'deploying') {
        loadInstance()
        if (d.status === 'running') {
          notify('Deployment complete — Odoo is running!')
        } else if (d.status === 'failed') {
          notify(`Deployment failed: ${d.error || 'check logs'}`, 'error')
        }
      }
    }, 1500)
    return () => clearInterval(timer)
  }, [deploy?.status, instanceId])

  useEffect(() => {
    deployLogEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [deploy?.logs?.length])

  const loadPythonPackages = async (id: string) => {
    setPyLoading(true)
    setPyError(null)
    try {
      const info = await api.listPythonPackages(id)
      setPyEnv(info)
    } catch (err) {
      setPyError(err instanceof Error ? err.message : 'Failed loading Python packages')
    } finally {
      setPyLoading(false)
    }
  }

  const loadRestoreJobs = async (id: string) => {
    try {
      const jobs = await api.listBackupJobs()
      const filtered = Array.isArray(jobs)
        ? jobs.filter((j) => j.instanceId === id && (j.type === 'restore' || j.type === 'create'))
        : []
      setRestoreJobs(filtered)
      const active = filtered.find((j) => j.status === 'queued' || j.status === 'running' || j.status === 'awaiting_action')
      if (active) {
        setRestoreJob(active)
      }
    } catch {
      // Ignore transient errors
    }
  }

  useEffect(() => {
    if (!inst) return
    if (tab === 'domains') {
      api.getSettings().then(setSettings).catch(() => {})
    } else if (tab === 'databases') {
      api.getSettings().then(setSettings).catch(() => {})
      api.listInstanceDatabases(inst.id).then(setDbs).catch(() => setDbs([]))
      loadRestoreJobs(inst.id)
    } else if (tab === 'addons') {
      api.listAddons().then(setAllAddons).catch(() => {})
      api.listInstanceDatabases(inst.id).then((list) => {
        setDbs(list)
        if (list.length > 0 && !upgradeDb) setUpgradeDb(list[0].name)
      }).catch(() => {})
    } else if (tab === 'python') {
      loadPythonPackages(inst.id)
    } else if (tab === 'config') {
      loadConf(inst.id)
    } else if (tab === 'logs') {
      api.instanceLogs(inst.id, 300).then((r) => setLogs(r.logs)).catch((e) => setLogs(e.message))
    }
  }, [tab, inst?.id])

  if (!inst) {
    return <div className="p-8 text-sm text-slate-500">Loading instance...</div>
  }

  const runAction = async (action: 'start' | 'stop' | 'restart') => {
    setBusyAction(action)
    try {
      if (action === 'start') await api.startInstance(inst.id)
      if (action === 'stop') await api.stopInstance(inst.id)
      if (action === 'restart') await api.restartInstance(inst.id)
      notify(`Container ${action} completed`)
      await loadInstance()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Action failed', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = newDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
    if (!clean) return
    const nextDomains: DomainConfig[] = [...(inst.domains || []), { domain: clean, hasSsl: false, forceHttps: false }]
    setBusyAction('add-domain')
    try {
      await api.updateInstance(inst.id, { domains: nextDomains, redeploy: false })
      setNewDomain('')
      notify(`Domain ${clean} attached and Nginx synced`)
      await loadInstance()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed adding domain', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRemoveDomain = async (domain: string) => {
    const nextDomains = (inst.domains || []).filter((d) => d.domain !== domain)
    setBusyAction(`rm-domain:${domain}`)
    try {
      await api.updateInstance(inst.id, { domains: nextDomains, redeploy: false })
      notify(`Domain ${domain} removed`)
      await loadInstance()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed removing domain', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleIssueSsl = async (domain: string) => {
    setBusyAction(`ssl:${domain}`)
    try {
      await api.issueInstanceSsl(inst.id, domain)
      notify(`Let's Encrypt SSL enabled for ${domain}!`)
      loadInstance()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'SSL issuance failed', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const hasDomain =
    (inst.domains && inst.domains.length > 0) ||
    (Boolean(inst.primaryUrl) && !inst.primaryUrl.startsWith(':'))

  const handleToggleExposePort = async (nextExpose: boolean) => {
    if (
      !nextExpose &&
      !hasDomain &&
      !confirm('No domain is attached to this instance yet. If Direct HTTP Port is disabled now, Odoo will be unreachable externally until a domain is added. Continue?')
    ) {
      return
    }
    setBusyAction('toggle-port')
    try {
      await api.updateInstance(inst.id, { exposePort: nextExpose, redeploy: true })
      notify(
        nextExpose
          ? 'Direct HTTP port enabled — redeploying container...'
          : 'Direct HTTP port disabled (domain only) — redeploying container...'
      )
      setHideDeployCard(false)
      await refreshDeployStatus()
      await loadInstance()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed updating port exposure', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const rootDomain = (settings?.rootDomain || '').trim().toLowerCase()
  const rootSubdomain = rootDomain ? `${inst.name}.${rootDomain}` : ''

  const handleToggleRootSubdomain = async (nextUse: boolean) => {
    const hasCustomDomains = Boolean(inst.domains && inst.domains.length > 0)
    if (
      !nextUse &&
      !inst.exposePort &&
      !hasCustomDomains &&
      !confirm('Direct HTTP Port is currently disabled and there are no other custom domains. If Root Subdomain is removed now, Odoo will be unreachable externally. Continue?')
    ) {
      return
    }
    setBusyAction('toggle-root-subdomain')
    try {
      await api.updateInstance(inst.id, { useRootSubdomain: nextUse, redeploy: false })
      notify(nextUse ? 'Root subdomain attached and Nginx synced' : 'Root subdomain detached and Nginx synced')
      await loadInstance()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed updating root subdomain', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleToggleAddon = async (repoId: string) => {
    const current = inst.addonRepoIds || []
    const next = current.includes(repoId) ? current.filter((x) => x !== repoId) : [...current, repoId]
    setBusyAction(`addon:${repoId}`)
    try {
      await api.updateInstance(inst.id, { addonRepoIds: next, redeploy: true })
      notify('Redeployment started...')
      setHideDeployCard(false)
      await refreshDeployStatus()
      loadInstance()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed updating addons', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleUpgradeModules = async (e: React.FormEvent) => {
    e.preventDefault()
    const mods = upgradeMods.split(',').map((s) => s.trim()).filter(Boolean)
    if (!upgradeDb || mods.length === 0) return
    setBusyAction('upgrade')
    setUpgradeLog('')
    setUpgradeStatus('running')
    try {
      await api.upgradeModulesStream(inst.id, upgradeDb, mods, (chunk) => {
        setUpgradeLog((prev) => prev + chunk)
      })
      setUpgradeStatus('success')
      notify(`Upgraded modules (${mods.join(', ')}) on ${upgradeDb}!`)
      setUpgradeMods('')
    } catch (err) {
      setUpgradeStatus('error')
      notify(err instanceof Error ? err.message : 'Module upgrade failed', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const rowsToBulkText = (rows: { key: string; value: string }[]) =>
    rows
      .filter((r) => r.key.trim() !== '')
      .map((r) => `${r.key.trim()} = ${r.value}`)
      .join('\n')

  const bulkTextToRows = (text: string): { key: string; value: string }[] => {
    const out: { key: string; value: string }[] = []
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith(';') || line === '[options]') continue
      const eq = line.indexOf('=')
      if (eq === -1) continue
      const k = line.slice(0, eq).trim()
      const v = line.slice(eq + 1).trim()
      if (k) out.push({ key: k, value: v })
    }
    return out
  }

  const loadConf = async (id: string) => {
    try {
      const c = await api.instanceConf(id)
      const opts = c.confOptions || {}
      const ordered = Array.isArray(c.orderedKeys) ? c.orderedKeys : []
      const seen = new Set<string>()
      const rows: { key: string; value: string }[] = []
      for (const k of ordered) {
        if (k in opts) {
          rows.push({ key: k, value: opts[k] })
          seen.add(k)
        }
      }
      for (const k of Object.keys(opts).sort()) {
        if (!seen.has(k)) rows.push({ key: k, value: opts[k] })
      }
      setConfRows(rows)
      setBulkConfText(rowsToBulkText(rows))
    } catch {
      // ignore
    }
  }

  const toggleBulkMode = (checked: boolean) => {
    if (checked) {
      setBulkConfText(rowsToBulkText(confRows))
    } else {
      setConfRows(bulkTextToRows(bulkConfText))
    }
    setBulkConfMode(checked)
  }

  const buildLiveConfPreview = () => {
    const rows = bulkConfMode ? bulkTextToRows(bulkConfText) : confRows
    const lines = ['[options]', ...rows.filter((r) => r.key.trim()).map((r) => `${r.key.trim()} = ${r.value}`)]
    return lines.join('\n')
  }

  const handleSaveConfig = async (redeploy: boolean) => {
    setBusyAction(redeploy ? 'save-conf-redeploy' : 'save-conf')
    try {
      const rows = bulkConfMode ? bulkTextToRows(bulkConfText) : confRows
      const confOptions: Record<string, string> = {}
      for (const r of rows) {
        const k = r.key.trim()
        if (k) confOptions[k] = r.value.trim()
      }
      await api.updateInstance(inst.id, {
        confOptions,
        redeploy,
      })
      notify(redeploy ? 'Config saved & redeployment started...' : 'odoo.conf saved!')
      if (redeploy) {
        setHideDeployCard(false)
        await refreshDeployStatus()
      }
      await loadInstance()
      await loadConf(inst.id)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed saving config', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleResetConf = async () => {
    setBusyAction('reset-conf')
    try {
      await api.updateInstance(inst.id, {
        resetConfOptions: true,
        redeploy: false,
      })
      notify('odoo.conf options reset to defaults!')
      await loadConf(inst.id)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed resetting config', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const copyText = async (txt: string, label: string) => {
    const ok = await copyToClipboard(txt)
    if (ok) {
      notify(`${label} copied`)
    } else {
      notify(`Failed to copy ${label}`, 'error')
    }
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'Overview', icon: <RefreshCw className="h-4 w-4" /> },
    { id: 'domains', label: 'HTTP & Domains', icon: <Globe className="h-4 w-4" /> },
    { id: 'databases', label: 'Databases', icon: <Database className="h-4 w-4" /> },
    { id: 'filestore', label: 'Filestore', icon: <FolderOpen className="h-4 w-4" /> },
    { id: 'addons', label: 'Addons', icon: <Puzzle className="h-4 w-4" /> },
    { id: 'python', label: 'Python Libs', icon: <Package className="h-4 w-4" /> },
    { id: 'config', label: 'odoo.conf', icon: <FileCode className="h-4 w-4" /> },
    { id: 'limits', label: 'Resource Limits', icon: <Cpu className="h-4 w-4" /> },
    { id: 'monitoring', label: 'Monitoring', icon: <Activity className="h-4 w-4" /> },
    { id: 'logs', label: 'Logs', icon: <Terminal className="h-4 w-4" /> },
    { id: 'terminal', label: 'Terminal', icon: <Terminal className="h-4 w-4" /> },
  ]

  const handleInstallPython = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inst || !pyInput.trim()) return
    setBusyAction('py-install')
    try {
      const res = await api.installPythonPackages(inst.id, {
        requirements: pyInput,
        upgrade: pyUpgrade,
      })
      setPyOutput({
        action: pyUpgrade ? 'pip install --upgrade' : 'pip install',
        output: res.output || 'Installed successfully.',
        ok: true,
        ranAt: new Date().toLocaleTimeString(),
      })
      setPyInput('')
      notify('Python libraries installed. Restart Odoo if new modules need to be loaded.')
      await loadPythonPackages(inst.id)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'pip install failed'
      setPyOutput({
        action: pyUpgrade ? 'pip install --upgrade' : 'pip install',
        output: msg,
        ok: false,
        ranAt: new Date().toLocaleTimeString(),
      })
      notify(msg, 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleUpgradeSinglePkg = async (pkgName: string) => {
    if (!inst) return
    setBusyAction(`py-upgrade:${pkgName}`)
    try {
      const res = await api.installPythonPackages(inst.id, {
        packages: [pkgName],
        upgrade: true,
      })
      setPyOutput({
        action: `pip install --upgrade ${pkgName}`,
        output: res.output || `${pkgName} upgraded.`,
        ok: true,
        ranAt: new Date().toLocaleTimeString(),
      })
      notify(`Upgraded "${pkgName}"`)
      await loadPythonPackages(inst.id)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upgrade failed'
      setPyOutput({
        action: `pip install --upgrade ${pkgName}`,
        output: msg,
        ok: false,
        ranAt: new Date().toLocaleTimeString(),
      })
      notify(msg, 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleUninstallPkg = async (pkgName: string) => {
    if (!inst) return
    if (!window.confirm(`Uninstall Python library "${pkgName}" from container ${inst.containerName}?`)) return
    setBusyAction(`py-uninstall:${pkgName}`)
    try {
      const res = await api.uninstallPythonPackages(inst.id, [pkgName])
      setPyOutput({
        action: `pip uninstall ${pkgName}`,
        output: res.output || `${pkgName} uninstalled.`,
        ok: true,
        ranAt: new Date().toLocaleTimeString(),
      })
      notify(`Uninstalled "${pkgName}"`)
      await loadPythonPackages(inst.id)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Uninstall failed'
      setPyOutput({
        action: `pip uninstall ${pkgName}`,
        output: msg,
        ok: false,
        ranAt: new Date().toLocaleTimeString(),
      })
      notify(msg, 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const runCleanMissingModules = async (mode: CleanMissingMode) => {
    if (!inst) return
    setShowCleanModal(false)
    setBusyAction('clean-missing-modules')
    setCleanResult(null)
    try {
      const res = await api.cleanMissingModules(inst.id, mode)
      const results = Array.isArray(res.results) ? res.results : []
      setCleanResult({
        ranAt: new Date().toLocaleTimeString(),
        mode,
        results,
        output: res.output || '',
      })
      if (results.length === 0) {
        notify('No initialized Odoo databases found to check.')
        return
      }
      const totalStalled = results.reduce((sum, r) => sum + (r.stalledModules?.length || 0), 0)
      const totalSkipped = results.reduce((sum, r) => sum + (r.skippedInstalled?.length || 0), 0)

      if (mode === 'stalled') {
        if (totalStalled > 0 || totalSkipped > 0) {
          notify(
            `Found ${totalStalled} pending/stalled module(s) and ${totalSkipped} missing module(s) still marked installed.`,
            'error'
          )
        } else {
          notify('No stalled (pending state) modules or missing installed modules found on disk.')
        }
        return
      }

      const totalRemoved = results.reduce((sum, r) => sum + (r.removed?.length || 0), 0)
      if (totalRemoved > 0) {
        const summary = results
          .filter((r) => (r.removed?.length || 0) > 0)
          .map((r) => `${r.dbName}: ${r.removed.join(', ')}`)
          .join(' | ')
        const skipNote = totalSkipped > 0 ? ` (${totalSkipped} masih installed, di-skip)` : ''
        const stalledNote = totalStalled > 0 ? ` (${totalStalled} pending/stalled)` : ''
        notify(`Removed ${totalRemoved} missing module(s) from Apps List — ${summary}${skipNote}${stalledNote}`)
      } else if (totalSkipped > 0) {
        notify(
          `${totalSkipped} missing module(s) are still marked installed. Please uninstall them in Odoo first.`,
          'error'
        )
      } else {
        notify('All modules in Apps List are present on disk (no records removed).')
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Clean Missing Apps failed', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold text-slate-900">{inst.name}</h1>
              <span className="rounded-md bg-purple-100 px-2 py-0.5 text-xs font-semibold text-[#714B67]">
                Odoo {inst.version}
              </span>
              <StatusBadge status={inst.status} />
            </div>
            <p className="text-xs text-slate-500">
              Container: {inst.containerName} &bull; PostgreSQL: {inst.dbContainerName} ({inst.dbMode})
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(() => {
            const raw = inst.primaryUrl || (inst.exposePort && inst.httpPort ? `:${inst.httpPort}` : '')
            if (!raw) return null
            const targetUrl = raw.startsWith(':')
              ? `http://${window.location.hostname}${raw}`
              : raw.replace(/^(https?:\/\/)+/i, (m) => (m.toLowerCase().startsWith('https') ? 'https://' : 'http://'))
            return (
              <a
                href={targetUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={targetUrl}
                onClick={(e) => {
                  e.preventDefault()
                  window.open(targetUrl, '_blank', 'noopener,noreferrer')
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                Open Odoo <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )
          })()}
          {deploy?.status !== 'deploying' && (
            <button
              disabled={busy}
              onClick={() => {
                setRedeployDb(false)
                setShowRedeployConfirm(true)
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60 cursor-pointer ${
                inst.status === 'not_found' || deploy?.status === 'failed'
                  ? 'bg-[#714B67] text-white hover:bg-[#5c3c54]'
                  : 'border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
              }`}
            >
              {busyAction === 'redeploy' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Redeploy
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => runAction(inst.status === 'running' ? 'stop' : 'start')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
          >
            {busyAction === 'stop' || busyAction === 'start' ? (
              <Loader2 className="h-4 w-4 animate-spin text-[#714B67]" />
            ) : inst.status === 'running' ? (
              <Square className="h-4 w-4 text-amber-600" />
            ) : (
              <Play className="h-4 w-4 text-emerald-600" />
            )}
            {busyAction === 'stop'
              ? 'Stopping...'
              : busyAction === 'start'
              ? 'Starting...'
              : inst.status === 'running'
              ? 'Stop'
              : 'Start'}
          </button>
          <button
            disabled={busy}
            onClick={() => runAction('restart')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
          >
            {busyAction === 'restart' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RotateCw className="h-4 w-4" />
            )}
            {busyAction === 'restart' ? 'Restarting...' : 'Restart'}
          </button>
        </div>
      </div>

      {/* Live Deployment Progress & Logs Card */}
      {deploy && deploy.status !== 'idle' && !hideDeployCard && (
        <div
          className={`rounded-xl border p-5 shadow-xs space-y-3 ${
            deploy.status === 'failed'
              ? 'border-rose-300 bg-rose-50/70'
              : deploy.status === 'running'
              ? 'border-emerald-300 bg-emerald-50/60'
              : 'border-purple-300 bg-white'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              {deploy.status === 'deploying' && <Loader2 className="h-5 w-5 animate-spin text-[#714B67]" />}
              {deploy.status === 'running' && <CheckCircle2 className="h-5 w-5 text-emerald-600" />}
              {deploy.status === 'failed' && <AlertCircle className="h-5 w-5 text-rose-600" />}
              <div>
                <div className="text-sm font-bold text-slate-900">
                  {deploy.status === 'deploying'
                    ? `Deploying... (${deploy.percent}%)`
                    : deploy.status === 'running'
                    ? 'Deployment Complete!'
                    : 'Deployment Failed'}
                </div>
                <div className="text-xs text-slate-600">{deploy.step}</div>
              </div>
            </div>
            {deploy.status !== 'deploying' && (
              <div className="flex items-center gap-2">
                {deploy.status === 'failed' && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      setRedeployDb(false)
                      setShowRedeployConfirm(true)
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-3 py-1 text-xs font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Redeploy Ulang
                  </button>
                )}
                <button
                  onClick={() => setHideDeployCard(true)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Close
                </button>
              </div>
            )}
          </div>

          {/* Progress bar */}
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className={`h-full transition-all duration-500 ${
                deploy.status === 'failed'
                  ? 'bg-rose-500'
                  : deploy.status === 'running'
                  ? 'bg-emerald-500'
                  : 'bg-[#714B67]'
              }`}
              style={{ width: `${Math.max(5, Math.min(100, deploy.percent || 5))}%` }}
            />
          </div>

          {/* Live deployment logs */}
          <div className="max-h-64 overflow-y-auto rounded-lg bg-slate-950 p-3.5 font-mono text-xs text-emerald-300">
            {(deploy.logs || []).map((line, i) => (
              <div
                key={i}
                className={
                  line.includes('ERROR:') || line.includes('✗')
                    ? 'text-rose-400'
                    : line.includes('==>')
                    ? 'text-sky-300 font-semibold mt-1'
                    : 'text-slate-300'
                }
              >
                {line}
              </div>
            ))}
            <div ref={deployLogEndRef} />
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition cursor-pointer ${
              tab === t.id
                ? 'border-[#714B67] text-[#714B67]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Connection & Credentials</h3>
            <div className="space-y-2 text-sm">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-slate-500">Docker Image</span>
                <span className="font-mono text-xs">{inst.image}</span>
              </div>
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-slate-500">Master Admin Password</span>
                <button
                  onClick={() => copyText(inst.adminPassword, 'Master password')}
                  className="inline-flex items-center gap-1 font-mono text-xs text-[#714B67] hover:underline cursor-pointer"
                >
                  {inst.adminPassword} <Copy className="h-3 w-3" />
                </button>
              </div>
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-slate-500">DB Host / User</span>
                <span className="font-mono text-xs">{inst.dbHost} / {inst.dbUser}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Direct HTTP Port</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs">
                    {inst.exposePort ? `0.0.0.0:${inst.httpPort} -> 8069` : 'Disabled (Domain only)'}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleToggleExposePort(!inst.exposePort)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium disabled:opacity-50 cursor-pointer ${
                      inst.exposePort
                        ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                        : 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100'
                    }`}
                  >
                    {busyAction === 'toggle-port' && <Loader2 className="h-3 w-3 animate-spin" />}
                    {inst.exposePort ? 'Disable Port' : 'Enable Port'}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Live Container Metrics</h3>
            {stats ? (
              <div className="grid grid-cols-2 gap-4 pt-2">
                <div className="rounded-lg bg-slate-50 p-4">
                  <span className="text-xs text-slate-500">CPU Usage</span>
                  <div className="mt-1 text-2xl font-bold text-slate-900">{stats.cpuPercent}%</div>
                </div>
                <div className="rounded-lg bg-slate-50 p-4">
                  <span className="text-xs text-slate-500">Memory Usage</span>
                  <div className="mt-1 text-2xl font-bold text-slate-900">{stats.memoryUsageMb} MB</div>
                  <div className="text-xs text-slate-400">Limit: {stats.memoryLimitMb} MB</div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-500">Start the container to view live CPU &amp; RAM metrics.</p>
            )}
          </div>
        </div>
      )}

      {tab === 'domains' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Direct HTTP Port Access</h3>
                  {inst.exposePort ? (
                    <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-700">
                      Exposed (0.0.0.0:{inst.httpPort} -&gt; 8069)
                    </span>
                  ) : (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                      Domain Only (Port Disabled)
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Disabling the direct HTTP port recreates the container without publishing port <code className="bg-slate-100 px-1 rounded">0.0.0.0:{inst.httpPort}</code>, so Odoo is only accessible via configured domain(s) through Nginx.
                </p>
                {!hasDomain && inst.exposePort && (
                  <p className="mt-1.5 text-xs text-amber-700">
                    Tip: Connect a domain below before disabling the direct port so Odoo remains reachable.
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleToggleExposePort(!inst.exposePort)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold disabled:opacity-60 cursor-pointer ${
                  inst.exposePort
                    ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                    : 'border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100'
                }`}
              >
                {busyAction === 'toggle-port' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {inst.exposePort ? 'Disable Direct Port (Domain Only)' : `Enable Direct Port (:${inst.httpPort})`}
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Attach Root Subdomain</h3>
                  {inst.useRootSubdomain ? (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                      {rootSubdomain ? `Attached (${rootSubdomain})` : 'Enabled (Root Domain Not Set)'}
                    </span>
                  ) : (
                    <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                      Disabled
                    </span>
                  )}
                  {inst.useRootSubdomain && rootSubdomain && inst.rootSubdomainSsl && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">
                      <ShieldCheck className="h-3 w-3" /> SSL Active
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  {rootSubdomain
                    ? <>Automatically routes <code className="bg-slate-100 px-1 rounded">{rootSubdomain}</code> to this Odoo container via Nginx.</>
                    : 'Automatically routes <instance>.<rootDomain> to this Odoo container via Nginx once Root Domain is configured in Settings.'}
                </p>
                {!rootDomain ? (
                  <p className="text-xs text-amber-700">
                    Root Domain is not configured in Settings yet.
                  </p>
                ) : rootDomain.trim().toLowerCase().endsWith('.local') && (
                  <p className="text-xs text-amber-700">
                    Root subdomain is not available for .local domains. Add a single-label custom domain (e.g. myapp.local) below.
                  </p>
                )}
                {inst.useRootSubdomain && rootSubdomain && (() => {
                  const subUrl = `${inst.rootSubdomainSsl ? 'https' : 'http'}://${rootSubdomain}`
                  return (
                    <div className="pt-1">
                      <a
                        href={subUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          e.preventDefault()
                          window.open(subUrl, '_blank', 'noopener,noreferrer')
                        }}
                        className="inline-flex items-center gap-1.5 font-medium text-indigo-600 hover:underline text-sm cursor-pointer"
                      >
                        {subUrl}
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  )
                })()}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {inst.useRootSubdomain && rootSubdomain && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleIssueSsl(rootSubdomain)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-60 cursor-pointer"
                  >
                    {busyAction === `ssl:${rootSubdomain}` && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {busyAction === `ssl:${rootSubdomain}`
                      ? 'Issuing SSL...'
                      : inst.rootSubdomainSsl
                      ? 'Renew SSL'
                      : 'Enable HTTPS (Certbot)'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || (rootDomain.trim().toLowerCase().endsWith('.local') && !inst.useRootSubdomain)}
                  onClick={() => handleToggleRootSubdomain(!inst.useRootSubdomain)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold disabled:opacity-60 cursor-pointer ${
                    inst.useRootSubdomain
                      ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                      : 'border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100'
                  }`}
                >
                  {busyAction === 'toggle-root-subdomain' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {inst.useRootSubdomain ? 'Detach Root Subdomain' : 'Attach Root Subdomain'}
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Custom Domains &amp; Let's Encrypt SSL</h3>
            <p className="text-xs text-slate-500">
              Nginx automatically routes HTTP, HTTPS, and Odoo <code className="bg-slate-100 px-1 rounded">/websocket</code> traffic to this container.
            </p>
          </div>

          <form onSubmit={handleAddDomain} className="flex gap-2">
            <input
              type="text"
              value={newDomain}
              disabled={busy}
              onChange={(e) => setNewDomain(e.target.value)}
              placeholder="erp.clientdomain.com"
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
            />
            <button
              type="submit"
              disabled={busy || !newDomain.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-medium text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'add-domain' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              {busyAction === 'add-domain' ? 'Connecting & Syncing Nginx...' : 'Connect Domain'}
            </button>
          </form>

          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {(inst.domains || []).length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">No custom domains connected yet.</div>
            ) : (
              inst.domains.map((d) => {
                const cleanHost = d.domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
                const domainUrl = `${d.hasSsl ? 'https' : 'http'}://${cleanHost}`
                return (
                <div key={d.domain} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <a
                      href={domainUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        e.preventDefault()
                        window.open(domainUrl, '_blank', 'noopener,noreferrer')
                      }}
                      className="inline-flex items-center gap-1.5 font-medium text-indigo-600 hover:underline text-sm cursor-pointer"
                    >
                      {domainUrl}
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    {d.hasSsl && (
                      <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">
                        <ShieldCheck className="h-3 w-3" /> SSL Active
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      disabled={busy || cleanHost.endsWith('.local')}
                      title={cleanHost.endsWith('.local') ? 'SSL is not supported for .local domains (HTTP only)' : undefined}
                      onClick={() => handleIssueSsl(cleanHost)}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-60 cursor-pointer"
                    >
                      {busyAction === `ssl:${cleanHost}` && <Loader2 className="h-3 w-3 animate-spin" />}
                      {busyAction === `ssl:${cleanHost}` ? 'Issuing SSL...' : cleanHost.endsWith('.local') ? 'HTTP (.local)' : d.hasSsl ? 'Renew SSL' : 'Enable HTTPS (Certbot)'}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => handleRemoveDomain(d.domain)}
                      className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                    >
                      {busyAction === `rm-domain:${d.domain}` ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
                )
              })
            )}
          </div>
          </div>
        </div>
      )}

      {tab === 'databases' && (
        <div className="space-y-4">
        <div className="flex gap-1 border-b border-slate-200">
          <button
            type="button"
            onClick={() => setDbSubTab('list')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-semibold transition cursor-pointer ${
              dbSubTab === 'list'
                ? 'border-[#714B67] text-[#714B67]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            Databases
          </button>
          <button
            type="button"
            onClick={() => setDbSubTab('manager')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2 text-xs font-semibold transition cursor-pointer ${
              dbSubTab === 'manager'
                ? 'border-[#714B67] text-[#714B67]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Manager Database (pgAdmin)
          </button>
        </div>

        {dbSubTab === 'manager' ? (
          <DatabaseManagerTab instance={inst} settings={settings} notify={notify} />
        ) : inst.dbMode === 'none' ? (
        <div className="rounded-xl border border-amber-200 bg-white p-6 space-y-5">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-slate-900">PostgreSQL Not Installed / Connected Yet</h3>
            <p className="text-xs text-slate-500">
              This Odoo instance was created without a database. Choose a PostgreSQL mode below to install &amp; connect it automatically.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label
              className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition ${
                installDbMode === 'shared'
                  ? 'border-[#714B67] bg-purple-50/40'
                  : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              <input
                type="radio"
                name="installDbMode"
                value="shared"
                checked={installDbMode === 'shared'}
                onChange={() => setInstallDbMode('shared')}
                className="mt-0.5 accent-[#714B67]"
              />
              <div>
                <div className="text-sm font-semibold text-slate-900">Shared PostgreSQL</div>
                <div className="text-xs text-slate-500">RAM-efficient, uses the shared PostgreSQL container on the local server.</div>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 rounded-xl border p-4 cursor-pointer transition ${
                installDbMode === 'dedicated'
                  ? 'border-[#714B67] bg-purple-50/40'
                  : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              <input
                type="radio"
                name="installDbMode"
                value="dedicated"
                checked={installDbMode === 'dedicated'}
                onChange={() => setInstallDbMode('dedicated')}
                className="mt-0.5 accent-[#714B67]"
              />
              <div>
                <div className="text-sm font-semibold text-slate-900">Dedicated PostgreSQL</div>
                <div className="text-xs text-slate-500">Isolated PostgreSQL container dedicated to this instance.</div>
              </div>
            </label>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusyAction('configure-db')
                try {
                  await api.configureDatabaseServer(inst.id, { targetMode: installDbMode })
                  notify('PostgreSQL installed and connected to Odoo!')
                  await loadInstance()
                  setDbs(await api.listInstanceDatabases(inst.id))
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Failed installing PostgreSQL', 'error')
                } finally {
                  setBusyAction(null)
                }
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'configure-db' && <Loader2 className="h-4 w-4 animate-spin" />}
              {busyAction === 'configure-db' ? 'Installing & Connecting...' : 'Install & Connect PostgreSQL'}
            </button>
          </div>
        </div>
        ) : (
        <>
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Instance Databases</h3>
              <p className="text-xs text-slate-500">
                Create database langsung menginisialisasi Odoo (Admin user, Language, Country, Demo data).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowRestoreDb(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Upload className="h-4 w-4" /> Restore Database
              </button>
              <button
                type="button"
                onClick={() => setShowCreateDb(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#5c3c54] cursor-pointer"
              >
                <Plus className="h-4 w-4" /> Create Database
              </button>
            </div>
          </div>

          {restoreJob && (
            <div
              className={`space-y-2 rounded-lg border px-4 py-3 text-xs ${
                restoreJob.status === 'failed'
                  ? 'border-rose-200 bg-rose-50 text-rose-800'
                  : restoreJob.status === 'awaiting_action'
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : restoreJob.status === 'cancelled'
                      ? 'border-slate-300 bg-slate-100 text-slate-700'
                      : restoreJob.status === 'completed'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-purple-200 bg-purple-50 text-purple-900'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {(restoreJob.status === 'queued' || restoreJob.status === 'running' || restoreJob.status === 'awaiting_action') && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                  )}
                  {restoreJob.status === 'completed' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                  {restoreJob.status === 'failed' && <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
                  <span>
                    Restore <strong>{restoreJob.dbName}</strong> ({restoreJob.fileName}):{' '}
                    {restoreJob.status === 'failed' ? restoreJob.error || 'Failed' : restoreJob.step || restoreJob.status}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  {(restoreJob.progressPct ?? 0) > 0 && (
                    <span className="font-mono font-semibold">
                      {(restoreJob.progressPct ?? 0).toFixed(1)}%
                      {restoreJob.speedBytesPerSec && restoreJob.speedBytesPerSec > 0
                        ? ` • ${formatBytes(restoreJob.speedBytesPerSec)}/s`
                        : ''}
                      {restoreJob.status === 'running' && restoreJob.etaSeconds
                        ? ` • ETA ${formatEta(restoreJob.etaSeconds)}`
                        : ''}
                    </span>
                  )}
                  {onOpenJob && (
                    <button
                      type="button"
                      onClick={() => onOpenJob(restoreJob.id)}
                      className="font-semibold underline cursor-pointer"
                    >
                      View Details
                    </button>
                  )}
                  {(restoreJob.status === 'queued' || restoreJob.status === 'running' || restoreJob.status === 'awaiting_action') && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!confirm(`Batalkan paksa proses "${restoreJob.dbName}"?`)) return
                        try {
                          const updated = await api.cancelBackupJob(restoreJob.id)
                          setRestoreJob(updated)
                          notify('Job cancelled')
                          loadRestoreJobs(instanceId)
                        } catch (err) {
                          notify(err instanceof Error ? err.message : 'Failed cancelling job', 'error')
                        }
                      }}
                      className="rounded border border-rose-300 bg-rose-50 px-2 py-0.5 font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                    >
                      Batalkan Paksa
                    </button>
                  )}
                  {(restoreJob.status === 'completed' || restoreJob.status === 'failed' || restoreJob.status === 'cancelled') && (
                    <button
                      type="button"
                      onClick={() => setRestoreJob(null)}
                      className="font-medium underline cursor-pointer"
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </div>
              {(restoreJob.status === 'queued' || restoreJob.status === 'running') && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-purple-200/70">
                  <div
                    className="h-full bg-[#714B67] transition-all duration-500"
                    style={{ width: `${Math.min(100, Math.max(2, restoreJob.progressPct ?? 0))}%` }}
                  />
                </div>
              )}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2">Database</th>
                  <th className="py-2">Owner</th>
                  <th className="py-2">Size</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dbs.map((db) => (
                  <tr key={db.name}>
                    <td className="py-2.5 font-medium text-slate-900">{db.name}</td>
                    <td className="py-2.5 font-mono text-xs text-slate-600">{db.owner}</td>
                    <td className="py-2.5 text-xs text-slate-600">{db.sizePretty}</td>
                    <td className="py-2.5 text-right space-x-2">
                      <button
                        disabled={busy}
                        onClick={async () => {
                          setBusyAction(`backup:${db.name}`)
                          try {
                            await api.createBackup(inst.id, db.name)
                            notify(`Backup created for ${db.name}!`)
                          } catch (err) {
                            notify(err instanceof Error ? err.message : 'Backup failed', 'error')
                          } finally {
                            setBusyAction(null)
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                      >
                        {busyAction === `backup:${db.name}` && <Loader2 className="h-3 w-3 animate-spin" />}
                        {busyAction === `backup:${db.name}` ? 'Backing up...' : 'Backup ZIP'}
                      </button>
                      <button
                        disabled={busy}
                        onClick={async () => {
                          if (!confirm(`Neutralize database "${db.name}"? This disables cron jobs, mail servers, and payment providers for dev/staging.`)) return
                          setBusyAction(`neutralize:${db.name}`)
                          try {
                            const job = await api.neutralizeDatabase(inst.id, db.name)
                            notify(`Neutralize queued for "${db.name}" (running in background)`)
                            const timer = setInterval(async () => {
                              try {
                                const j = await api.getBackupJob(job.id)
                                if (j.status === 'completed') {
                                  clearInterval(timer)
                                  notify(`Database "${db.name}" neutralized!`)
                                } else if (j.status === 'failed') {
                                  clearInterval(timer)
                                  notify(j.error || `Neutralize "${db.name}" failed`, 'error')
                                }
                              } catch {
                                clearInterval(timer)
                              }
                            }, 2000)
                          } catch (err) {
                            notify(err instanceof Error ? err.message : 'Neutralize failed', 'error')
                          } finally {
                            setBusyAction(null)
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-60 cursor-pointer"
                      >
                        {busyAction === `neutralize:${db.name}` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <ShieldAlert className="h-3 w-3" />
                        )}
                        {busyAction === `neutralize:${db.name}` ? 'Neutralizing...' : 'Neutralize'}
                      </button>
                      <button
                        disabled={busy}
                        onClick={async () => {
                          if (!confirm(`Drop database "${db.name}" and its filestore?`)) return
                          setBusyAction(`drop:${db.name}`)
                          try {
                            await api.dropDatabase(inst.id, db.name)
                            notify(`Database ${db.name} dropped`)
                            setDbs(await api.listInstanceDatabases(inst.id))
                          } catch (err) {
                            notify(err instanceof Error ? err.message : 'Drop failed', 'error')
                          } finally {
                            setBusyAction(null)
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-60 cursor-pointer"
                      >
                        {busyAction === `drop:${db.name}` && <Loader2 className="h-3 w-3 animate-spin" />}
                        {busyAction === `drop:${db.name}` ? 'Dropping...' : 'Drop'}
                      </button>
                    </td>
                  </tr>
                ))}
                {dbs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-xs text-slate-500">
                      No databases found yet. Create one above or via Odoo's /web/database/manager.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Restore History &amp; Logs</h3>
              <p className="text-xs text-slate-500">
                Restore job history for this instance (completed and failed) with progress details &amp; logs.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {restoreJobs.some((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled') && (
                <button
                  type="button"
                  onClick={async () => {
                    if (!confirm('Delete all completed / failed / cancelled restore history for this instance?')) return
                    try {
                      await api.clearBackupJobs(inst.id)
                      setRestoreJob((prev) =>
                        prev && (prev.status === 'completed' || prev.status === 'failed' || prev.status === 'cancelled')
                          ? null
                          : prev
                      )
                      await loadRestoreJobs(inst.id)
                      notify('Finished/failed restore history cleared.')
                    } catch (err) {
                      notify(err instanceof Error ? err.message : 'Failed clearing restore history', 'error')
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" /> Clear Finished
                </button>
              )}
              <button
                type="button"
                onClick={() => loadRestoreJobs(inst.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {restoreJobs.map((j) => (
              <div key={j.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                    <span>{j.dbName}</span>
                    {j.fileName && <span className="font-mono text-[11px] text-slate-500">({j.fileName})</span>}
                    {j.status === 'queued' && (
                      <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-700">
                        Queued
                      </span>
                    )}
                    {j.status === 'running' && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] text-blue-700">
                        <Loader2 className="h-3 w-3 animate-spin" /> Running {(j.progressPct ?? 0).toFixed(0)}%
                      </span>
                    )}
                    {j.status === 'completed' && (
                      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700">
                        Completed
                      </span>
                    )}
                    {j.status === 'failed' && (
                      <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] text-rose-700">
                        Failed
                      </span>
                    )}
                  </div>
                  <div className="text-slate-500 truncate">
                    {j.status === 'failed' ? (
                      <span className="text-rose-600">{j.error || 'Failed'}</span>
                    ) : (
                      <span>{j.step || j.status}</span>
                    )}
                    <span className="ml-2 text-slate-400">• {new Date(j.createdAt).toLocaleString()}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onOpenJob && (
                    <button
                      type="button"
                      onClick={() => onOpenJob(j.id)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      View Logs &amp; Details
                    </button>
                  )}
                  {(j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled') && (
                    <button
                      type="button"
                      title="Delete this job history"
                      onClick={async () => {
                        if (!confirm(`Delete restore history for "${j.dbName}"?`)) return
                        try {
                          await api.deleteBackupJob(j.id)
                          setRestoreJob((prev) => (prev?.id === j.id ? null : prev))
                          await loadRestoreJobs(inst.id)
                        } catch (err) {
                          notify(err instanceof Error ? err.message : 'Failed deleting history', 'error')
                        }
                      }}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
            {restoreJobs.length === 0 && (
              <div className="py-4 text-center text-xs text-slate-500">
                No database restore history for this instance yet.
              </div>
            )}
          </div>
        </div>
        </>
        )}
        </div>
      )}

      {tab === 'filestore' && (
        <FilestoreTab instanceId={inst.id} instanceName={inst.name} notify={notify} />
      )}

      {tab === 'addons' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Attached Addon Repositories</h3>
                <p className="text-xs text-slate-500">
                  Attach/Detach automatically redeploys the container and runs <strong>Update Apps List</strong> across all Odoo databases.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setShowCleanModal(true)}
                  title="Scan modules on disk and remove missing module records from Odoo Apps List"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-60 cursor-pointer"
                >
                  {busyAction === 'clean-missing-modules' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  {busyAction === 'clean-missing-modules'
                    ? cleanMode === 'stalled'
                      ? 'Checking...'
                      : 'Cleaning...'
                    : 'Clean Missing Apps'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusyAction('update-apps-list')
                    try {
                      const res = await api.updateAppsList(inst.id)
                      if (res.updated && res.updated.length > 0) {
                        notify(`Apps List updated on: ${res.updated.join(', ')}`)
                      } else {
                        notify('No initialized Odoo databases found to update.')
                      }
                    } catch (err) {
                      notify(err instanceof Error ? err.message : 'Update Apps List failed', 'error')
                    } finally {
                      setBusyAction(null)
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  {busyAction === 'update-apps-list' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#714B67]" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 text-[#714B67]" />
                  )}
                  {busyAction === 'update-apps-list' ? 'Updating Apps List...' : 'Update Apps List'}
                </button>
              </div>
            </div>
            {busyAction === 'clean-missing-modules' && (
              <div className="flex items-center gap-2 rounded-lg border border-purple-200 bg-purple-50/60 px-3.5 py-2.5 text-xs text-[#714B67]">
                <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                <span>
                  {cleanMode === 'stalled' ? (
                    <>
                      Checking for modules stuck in pending state (<code className="bg-white/80 px-1 rounded">to install</code>,{' '}
                      <code className="bg-white/80 px-1 rounded">to upgrade</code>,{' '}
                      <code className="bg-white/80 px-1 rounded">to remove</code>) and missing modules still marked{' '}
                      <code className="bg-white/80 px-1 rounded">installed</code>...
                    </>
                  ) : cleanMode === 'custom' ? (
                    <>
                      Checking custom modules in <code className="bg-white/80 px-1 rounded">addons_path</code> and matching against{' '}
                      <code className="bg-white/80 px-1 rounded">ir.module.module</code> (built-in Odoo addons skipped)...
                    </>
                  ) : (
                    <>
                      Checking all modules in <code className="bg-white/80 px-1 rounded">addons_path</code> and matching against{' '}
                      <code className="bg-white/80 px-1 rounded">ir.module.module</code> across all Odoo databases...
                    </>
                  )}
                </span>
              </div>
            )}
            {cleanResult && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      {cleanResult.mode === 'stalled' ? 'Hasil Check Stalled Modules' : 'Hasil Clean Missing Apps'}
                    </span>
                    <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                      {cleanResult.mode === 'all'
                        ? 'All Addons'
                        : cleanResult.mode === 'custom'
                          ? 'Custom Modules Only'
                          : 'Check Stalled Modules Only (Read-Only)'}
                    </span>
                    <span className="text-[11px] text-slate-500">({cleanResult.ranAt})</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCleanResult(null)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    Close
                  </button>
                </div>

                {cleanResult.results.length === 0 ? (
                  <p className="text-xs text-slate-600">No initialized Odoo databases found.</p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <span className="rounded-md bg-white border border-slate-200 px-2 py-1 text-slate-700">
                        DB dicek: <strong>{cleanResult.results.length}</strong>
                      </span>
                      {cleanResult.mode === 'stalled' ? (
                        <>
                          <span className="rounded-md bg-amber-50 border border-amber-200 px-2 py-1 text-amber-800">
                            Stalled (Pending State):{' '}
                            <strong>{cleanResult.results.reduce((s, r) => s + (r.stalledModules?.length || 0), 0)}</strong>
                          </span>
                          <span className="rounded-md bg-rose-50 border border-rose-200 px-2 py-1 text-rose-800">
                            Hilang tapi Installed:{' '}
                            <strong>{cleanResult.results.reduce((s, r) => s + (r.skippedInstalled?.length || 0), 0)}</strong>
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="rounded-md bg-amber-50 border border-amber-200 px-2 py-1 text-amber-800">
                            Terdeteksi Hilang:{' '}
                            <strong>{cleanResult.results.reduce((s, r) => s + (r.detectedMissing?.length || 0), 0)}</strong>
                          </span>
                          <span className="rounded-md bg-emerald-50 border border-emerald-200 px-2 py-1 text-emerald-800">
                            Removed:{' '}
                            <strong>{cleanResult.results.reduce((s, r) => s + (r.removed?.length || 0), 0)}</strong>
                          </span>
                          <span className="rounded-md bg-rose-50 border border-rose-200 px-2 py-1 text-rose-800">
                            Di-skip (Installed):{' '}
                            <strong>{cleanResult.results.reduce((s, r) => s + (r.skippedInstalled?.length || 0), 0)}</strong>
                          </span>
                          {cleanResult.results.reduce((s, r) => s + (r.stalledModules?.length || 0), 0) > 0 && (
                            <span className="rounded-md bg-purple-50 border border-purple-200 px-2 py-1 text-purple-800">
                              Stalled (Pending):{' '}
                              <strong>{cleanResult.results.reduce((s, r) => s + (r.stalledModules?.length || 0), 0)}</strong>
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <div className="space-y-2">
                      {cleanResult.results.map((r) => (
                        <div key={r.dbName} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">Database: {r.dbName}</span>
                            {r.status === 'ok' ? (
                              <span className="text-[11px] text-slate-500">
                                {cleanResult.mode === 'custom'
                                  ? `Custom on disk: ${r.totalOnDisk} modul • Custom di Odoo: ${r.totalInDb} modul`
                                  : `On disk: ${r.totalOnDisk} modul • Di Odoo: ${r.totalInDb} modul`}
                              </span>
                            ) : (
                              <span className="text-[11px] text-amber-700">{r.message}</span>
                            )}
                          </div>

                          {r.status === 'ok' && cleanResult.mode === 'stalled' && (
                            <div className="space-y-1.5">
                              <div>
                                <span className="font-medium text-slate-700">
                                  Stalled / Pending State Modules ({r.stalledModules?.length || 0}):{' '}
                                </span>
                                {!r.stalledModules || r.stalledModules.length === 0 ? (
                                  <span className="text-slate-500">No pending modules</span>
                                ) : (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {r.stalledModules.map((m) => (
                                      <span
                                        key={`${m.name}-${m.state}`}
                                        className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 font-mono text-[11px] text-amber-900"
                                      >
                                        {m.name} <span className="text-amber-700">({m.state})</span>
                                        {!m.onDisk && <span className="ml-1 text-rose-700 font-semibold">[hilang di disk]</span>}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div>
                                <span className="font-medium text-slate-700">
                                  Modul Hilang di Disk tapi Masih Installed ({r.skippedInstalled.length}):{' '}
                                </span>
                                {r.skippedInstalled.length === 0 ? (
                                  <span className="text-slate-500">None</span>
                                ) : (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {r.skippedInstalled.map((m) => (
                                      <span key={m} className="rounded bg-rose-50 border border-rose-200 px-1.5 py-0.5 font-mono text-[11px] text-rose-800">
                                        {m}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          )}

                          {r.status === 'ok' && cleanResult.mode !== 'stalled' && (
                            <div className="space-y-1.5">
                              <div>
                                <span className="font-medium text-slate-700">Terdeteksi Hilang di Disk ({r.detectedMissing.length}): </span>
                                {r.detectedMissing.length === 0 ? (
                                  <span className="text-slate-500">No missing modules</span>
                                ) : (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {r.detectedMissing.map((m) => (
                                      <span key={m} className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 font-mono text-[11px] text-amber-800">
                                        {m}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div>
                                <span className="font-medium text-slate-700">Removed from Apps List ({r.removed.length}): </span>
                                {r.removed.length === 0 ? (
                                  <span className="text-slate-500">Nothing removed</span>
                                ) : (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {r.removed.map((m) => (
                                      <span key={m} className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono text-[11px] text-emerald-800">
                                        {m}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>

                              {r.skippedInstalled.length > 0 && (
                                <div>
                                  <span className="font-medium text-rose-700">
                                    Skipped because still Installed ({r.skippedInstalled.length} — uninstall in Odoo first):{' '}
                                  </span>
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {r.skippedInstalled.map((m) => (
                                      <span key={m} className="rounded bg-rose-50 border border-rose-200 px-1.5 py-0.5 font-mono text-[11px] text-rose-800">
                                        {m}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {(r.stalledModules?.length || 0) > 0 && (
                                <div>
                                  <span className="font-medium text-purple-700">
                                    Pending / Stalled Modules ({r.stalledModules.length}):{' '}
                                  </span>
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {r.stalledModules.map((m) => (
                                      <span
                                        key={`${m.name}-${m.state}`}
                                        className="rounded bg-purple-50 border border-purple-200 px-1.5 py-0.5 font-mono text-[11px] text-purple-800"
                                      >
                                        {m.name} ({m.state})
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {cleanResult.output && (
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium text-slate-600 hover:text-slate-900">
                      View odoo shell log details
                    </summary>
                    <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-slate-200 whitespace-pre-wrap">
                      {cleanResult.output}
                    </pre>
                  </details>
                )}
              </div>
            )}
            {allAddons.length === 0 ? (
              <p className="text-xs text-slate-500">No addon repositories in library yet. Add Git repos or upload ZIPs in the Addons page.</p>
            ) : (() => {
              const q = addonSearch.trim().toLowerCase()
              const filtered = allAddons.filter((repo) => {
                if (!q) return true
                if (repo.name.toLowerCase().includes(q)) return true
                if ((repo.gitUrl || '').toLowerCase().includes(q)) return true
                if (repo.sourceType.toLowerCase().includes(q)) return true
                return repo.modules.some(
                  (m) =>
                    m.technicalName.toLowerCase().includes(q) ||
                    (m.name || '').toLowerCase().includes(q)
                )
              })
              const sorted = [...filtered].sort((a, b) => {
                const aAtt = (inst.addonRepoIds || []).includes(a.id) ? 0 : 1
                const bAtt = (inst.addonRepoIds || []).includes(b.id) ? 0 : 1
                if (aAtt !== bAtt) return aAtt - bAtt
                return a.name.localeCompare(b.name)
              })
              const totalPages = Math.max(1, Math.ceil(sorted.length / addonPageSize))
              const safePage = Math.min(addonPage, totalPages)
              const startIdx = (safePage - 1) * addonPageSize
              const pageRows = sorted.slice(startIdx, startIdx + addonPageSize)
              return (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative w-full sm:w-72">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                      <input
                        type="text"
                        value={addonSearch}
                        onChange={(e) => {
                          setAddonSearch(e.target.value)
                          setAddonPage(1)
                        }}
                        placeholder="Search repo, module, or Git URL..."
                        className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs focus:border-slate-400 focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span>Rows per page:</span>
                      <select
                        value={addonPageSize}
                        onChange={(e) => {
                          setAddonPageSize(Number(e.target.value))
                          setAddonPage(1)
                        }}
                        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
                      >
                        <option value={10}>10</option>
                        <option value={50}>50</option>
                        <option value={100}>100</option>
                      </select>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                        <tr>
                          <th className="px-4 py-2.5">Repository</th>
                          <th className="px-4 py-2.5">Source</th>
                          <th className="px-4 py-2.5">Modules</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pageRows.map((repo) => {
                          const attached = (inst.addonRepoIds || []).includes(repo.id)
                          return (
                            <tr
                              key={repo.id}
                              className={attached ? 'bg-purple-50/40' : 'hover:bg-slate-50'}
                            >
                              <td className="px-4 py-2.5">
                                <div className="font-medium text-slate-900">{repo.name}</div>
                                {repo.gitUrl && (
                                  <div className="font-mono text-[11px] text-slate-400 truncate max-w-xs" title={repo.gitUrl}>
                                    {repo.gitUrl}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-2.5">
                                <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-600">
                                  {repo.sourceType}
                                </span>
                              </td>
                              <td className="px-4 py-2.5 font-mono text-slate-600">
                                {repo.modules.length}
                              </td>
                              <td className="px-4 py-2.5">
                                {attached ? (
                                  <span className="inline-flex items-center rounded-full border border-[#714B67]/40 bg-purple-50 px-2 py-0.5 text-[11px] font-semibold text-[#714B67]">
                                    Attached
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">
                                    Available
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  disabled={busy}
                                  onClick={() => handleToggleAddon(repo.id)}
                                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                                    attached
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
                                      : 'bg-[#714B67] text-white hover:bg-[#5c3c54]'
                                  }`}
                                >
                                  {attached ? 'Detach' : 'Attach & Redeploy'}
                                </button>
                              </td>
                            </tr>
                          )
                        })}
                        {pageRows.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-500">
                              No addon repositories match "{addonSearch}".
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {sorted.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span>
                        Showing {startIdx + 1}–{Math.min(startIdx + addonPageSize, sorted.length)} of {sorted.length}
                        {q ? ` (filtered from ${allAddons.length})` : ''}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={safePage <= 1}
                          onClick={() => setAddonPage((p) => Math.max(1, p - 1))}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                        >
                          Prev
                        </button>
                        <span className="px-1 font-mono text-slate-600">
                          {safePage} / {totalPages}
                        </span>
                        <button
                          type="button"
                          disabled={safePage >= totalPages}
                          onClick={() => setAddonPage((p) => Math.min(totalPages, p + 1))}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })()}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">CLI Module Upgrade (`odoo -u`)</h3>
            <form onSubmit={handleUpgradeModules} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input
                type="text"
                value={upgradeDb}
                onChange={(e) => setUpgradeDb(e.target.value)}
                placeholder="Database name"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="text"
                value={upgradeMods}
                onChange={(e) => setUpgradeMods(e.target.value)}
                placeholder="Modules (comma-separated, e.g. sale,om_theme_lite)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                {busy ? 'Upgrading...' : 'Run Upgrade (-u)'}
              </button>
            </form>

            {(upgradeStatus !== 'idle' || upgradeLog) && (
              <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2 text-xs">
                  <div className="flex items-center gap-2 font-mono text-slate-300">
                    <Terminal className="h-3.5 w-3.5 text-slate-400" />
                    <span>CLI Output</span>
                    {upgradeStatus === 'running' && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] text-amber-300">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Running
                      </span>
                    )}
                    {upgradeStatus === 'success' && (
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[11px] text-emerald-300">
                        Completed (Exit 0)
                      </span>
                    )}
                    {upgradeStatus === 'error' && (
                      <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[11px] text-rose-300">
                        Failed
                      </span>
                    )}
                  </div>
                  {upgradeStatus !== 'running' && (
                    <button
                      type="button"
                      onClick={() => {
                        setUpgradeLog('')
                        setUpgradeStatus('idle')
                      }}
                      className="text-slate-400 hover:text-white cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <pre
                  ref={upgradeLogRef}
                  className="max-h-80 overflow-y-auto p-3 font-mono text-xs leading-relaxed text-slate-100 whitespace-pre-wrap break-words"
                >
                  {upgradeLog || 'Waiting for Odoo CLI output...'}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'python' && (
        <div className="space-y-4">
          {inst.status !== 'running' && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                Container <strong>{inst.containerName}</strong> is not running ({inst.status}). Start the container
                first to manage Python libraries.
              </span>
            </div>
          )}

          {/* Environment Summary */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Python Environment ({inst.containerName})</h3>
                <p className="text-xs text-slate-500">
                  Installed libraries are stored in <code className="rounded bg-slate-100 px-1">/var/lib/odoo/.local</code>{' '}
                  so they persist across container restarts and redeploys.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy || pyLoading}
                  onClick={() => loadPythonPackages(inst.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${pyLoading ? 'animate-spin text-[#714B67]' : ''}`} />
                  Refresh
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runAction('restart')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  {busyAction === 'restart' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#714B67]" />
                  ) : (
                    <RotateCw className="h-3.5 w-3.5 text-[#714B67]" />
                  )}
                  Restart Odoo
                </button>
              </div>
            </div>

            {pyEnv && (
              <div className="flex flex-wrap gap-2 text-[11px]">
                <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700">
                  Python: <strong>{pyEnv.pythonVersion}</strong>
                </span>
                <span
                  className={`rounded-md border px-2.5 py-1 ${
                    pyEnv.pipAvailable
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-rose-200 bg-rose-50 text-rose-800'
                  }`}
                >
                  pip: <strong>{pyEnv.pipAvailable ? pyEnv.pipVersion || 'available' : 'not available'}</strong>
                </span>
                <span className="rounded-md border border-purple-200 bg-purple-50 px-2.5 py-1 text-[#714B67]">
                  Custom Installed: <strong>{pyEnv.packages.filter((p) => p.isCustom).length}</strong>
                </span>
                <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700">
                  Total Packages: <strong>{pyEnv.packages.length}</strong>
                </span>
                {pyEnv.userSite && (
                  <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-slate-600">
                    {pyEnv.userSite}
                  </span>
                )}
              </div>
            )}
            {pyError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {pyError}
              </div>
            )}
          </div>

          {/* Install / Requirements Form */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Install Python Libraries (`pip install --user`)</h3>
              <p className="text-xs text-slate-500">
                Enter one or more package names (separated by spaces or newlines, supports{' '}
                <code className="rounded bg-slate-100 px-1">requirements.txt</code> seperti{' '}
                <code className="rounded bg-slate-100 px-1">openpyxl</code>,{' '}
                <code className="rounded bg-slate-100 px-1">pandas&gt;=2.0</code>,{' '}
                <code className="rounded bg-slate-100 px-1">requests==2.31.0</code>).
              </p>
            </div>
            <form onSubmit={handleInstallPython} className="space-y-3">
              <textarea
                rows={4}
                value={pyInput}
                onChange={(e) => setPyInput(e.target.value)}
                disabled={busy || inst.status !== 'running'}
                placeholder={'openpyxl\nxlsxwriter>=3.0\npython-barcode'}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-[#714B67] focus:outline-none disabled:bg-slate-50"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={pyUpgrade}
                    onChange={(e) => setPyUpgrade(e.target.checked)}
                    disabled={busy}
                    className="accent-[#714B67]"
                  />
                  Upgrade if already installed (<code className="rounded bg-slate-100 px-1">--upgrade</code>)
                </label>
                <button
                  type="submit"
                  disabled={busy || inst.status !== 'running' || !pyInput.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-xs font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
                >
                  {busyAction === 'py-install' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  {busyAction === 'py-install' ? 'Installing...' : 'Install Libraries'}
                </button>
              </div>
            </form>
          </div>

          {/* Pip Command Output */}
          {pyOutput && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs">
                  {pyOutput.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-rose-600" />
                  )}
                  <span className="font-semibold text-slate-900">{pyOutput.action}</span>
                  <span className="text-slate-500">({pyOutput.ranAt})</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPyOutput(null)}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Close
                </button>
              </div>
              <pre className="max-h-56 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-slate-200 whitespace-pre-wrap">
                {pyOutput.output}
              </pre>
            </div>
          )}

          {/* Installed Packages Table */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPyFilter('all')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    pyFilter === 'all'
                      ? 'bg-[#714B67] text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  All ({pyEnv?.packages.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setPyFilter('custom')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    pyFilter === 'custom'
                      ? 'bg-[#714B67] text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Custom Installed ({pyEnv?.packages.filter((p) => p.isCustom).length ?? 0})
                </button>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={pySearch}
                  onChange={(e) => setPySearch(e.target.value)}
                  placeholder="Search packages..."
                  className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-[#714B67] focus:outline-none"
                />
              </div>
            </div>

            {pyLoading && !pyEnv ? (
              <div className="flex items-center gap-2 py-6 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-[#714B67]" />
                <span>Fetching Python library list from container...</span>
              </div>
            ) : !pyEnv ? (
              <p className="py-4 text-xs text-slate-500">No package data yet.</p>
            ) : (
              (() => {
                const q = pySearch.trim().toLowerCase()
                const filtered = pyEnv.packages.filter((p) => {
                  if (pyFilter === 'custom' && !p.isCustom) return false
                  if (q && !p.name.toLowerCase().includes(q) && !p.version.toLowerCase().includes(q)) return false
                  return true
                })
                if (filtered.length === 0) {
                  return (
                    <p className="py-4 text-xs text-slate-500">
                      {pyFilter === 'custom'
                        ? 'No custom libraries installed in this container yet.'
                        : 'No packages match your search.'}
                    </p>
                  )
                }
                return (
                  <div className="max-h-[440px] overflow-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-3.5 py-2.5 font-semibold">Package</th>
                          <th className="px-3.5 py-2.5 font-semibold">Version</th>
                          <th className="px-3.5 py-2.5 font-semibold">Scope</th>
                          <th className="px-3.5 py-2.5 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filtered.map((pkg) => (
                          <tr key={pkg.name} className="hover:bg-slate-50/70">
                            <td className="px-3.5 py-2 font-mono font-medium text-slate-900">{pkg.name}</td>
                            <td className="px-3.5 py-2 font-mono text-slate-600">{pkg.version}</td>
                            <td className="px-3.5 py-2">
                              {pkg.isCustom ? (
                                <span className="rounded-full border border-purple-200 bg-purple-50 px-2 py-0.5 text-[10px] font-semibold text-[#714B67]">
                                  Custom
                                </span>
                              ) : (
                                <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                                  System
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={busy || inst.status !== 'running'}
                                  onClick={() => handleUpgradeSinglePkg(pkg.name)}
                                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                                >
                                  {busyAction === `py-upgrade:${pkg.name}` ? 'Upgrading...' : 'Upgrade'}
                                </button>
                                {pkg.isCustom && (
                                  <button
                                    type="button"
                                    disabled={busy || inst.status !== 'running'}
                                    onClick={() => handleUninstallPkg(pkg.name)}
                                    className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                                  >
                                    {busyAction === `py-uninstall:${pkg.name}` ? 'Removing...' : 'Uninstall'}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              })()
            )}
          </div>
        </div>
      )}

      {tab === 'config' && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
          <div className="xl:col-span-3 space-y-4">
            {/* Standard odoo.conf Editor (Key/Value + Bulk Edit) */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">odoo.conf Options</h3>
                  <p className="text-xs text-slate-500">
                    Edit all <code className="bg-slate-100 px-1 rounded">[options]</code> parameters individually or check <strong>Bulk Edit</strong>.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={bulkConfMode}
                      onChange={(e) => toggleBulkMode(e.target.checked)}
                    />
                    Bulk Edit
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleResetConf}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    {busyAction === 'reset-conf' ? 'Resetting...' : 'Reset Defaults'}
                  </button>
                </div>
              </div>

              {bulkConfMode ? (
                <div className="space-y-1.5">
                  <p className="text-[11px] text-slate-500">
                    Format: <code className="bg-slate-100 px-1 rounded">key = value</code> (one per line). Uncheck <strong>Bulk Edit</strong> to return to key-value mode.
                  </p>
                  <textarea
                    rows={16}
                    value={bulkConfText}
                    onChange={(e) => setBulkConfText(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 p-3 font-mono text-xs focus:border-[#714B67] focus:bg-white focus:outline-none"
                  />
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-12 gap-2 px-1 text-[11px] font-semibold uppercase text-slate-400">
                    <div className="col-span-5">Key</div>
                    <div className="col-span-6">Value</div>
                    <div className="col-span-1" />
                  </div>
                  <div className="max-h-[420px] overflow-y-auto space-y-2 pr-1">
                    {confRows.map((row, idx) => (
                      <div key={idx} className="grid grid-cols-12 items-center gap-2">
                        <input
                          type="text"
                          value={row.key}
                          onChange={(e) => {
                            const val = e.target.value
                            setConfRows((prev) => prev.map((r, i) => (i === idx ? { ...r, key: val } : r)))
                          }}
                          placeholder="option_key"
                          className="col-span-5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-mono text-xs focus:border-[#714B67] focus:bg-white focus:outline-none"
                        />
                        <input
                          type="text"
                          value={row.value}
                          onChange={(e) => {
                            const val = e.target.value
                            setConfRows((prev) => prev.map((r, i) => (i === idx ? { ...r, value: val } : r)))
                          }}
                          placeholder="value"
                          className="col-span-6 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs focus:border-[#714B67] focus:outline-none"
                        />
                        <button
                          type="button"
                          title="Remove option"
                          onClick={() => setConfRows((prev) => prev.filter((_, i) => i !== idx))}
                          className="col-span-1 flex justify-center rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfRows((prev) => [...prev, { key: '', value: '' }])}
                    className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 hover:border-[#714B67] hover:text-[#714B67] cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Option
                  </button>
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleSaveConfig(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  {busyAction === 'save-conf' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {busyAction === 'save-conf' ? 'Saving...' : 'Save Only'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleSaveConfig(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
                >
                  {busyAction === 'save-conf-redeploy' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {busyAction === 'save-conf-redeploy' ? 'Saving & Redeploying...' : 'Save & Redeploy'}
                </button>
              </div>
            </div>
          </div>

          {/* Live Preview */}
          <div className="xl:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-3 h-fit sticky top-6">
            <h3 className="text-sm font-semibold text-slate-900">Live Preview `/etc/odoo/odoo.conf`</h3>
            <pre className="max-h-[560px] overflow-auto rounded-lg bg-slate-900 p-4 font-mono text-xs text-slate-100 whitespace-pre-wrap">
              {buildLiveConfPreview()}
            </pre>
          </div>
        </div>
      )}

      {tab === 'limits' && (
        <ContainerLimitsCard instance={inst} onUpdated={loadInstance} notify={notify} />
      )}

      {tab === 'monitoring' && (
        <MonitoringTab instance={inst} settings={settings} notify={notify} />
      )}

      {tab === 'logs' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">Container Logs (last 300 lines)</h3>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={logAutoRefresh}
                  onChange={(e) => setLogAutoRefresh(e.target.checked)}
                />
                <span>Auto-refresh (2s)</span>
              </label>
              <button
                type="button"
                onClick={() => api.instanceLogs(inst.id, 300).then((r) => setLogs(r.logs)).catch((e) => setLogs(e.message))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh Logs
              </button>
            </div>
          </div>
          <pre
            ref={logPreRef}
            className="max-h-[520px] overflow-auto rounded-lg bg-slate-950 p-4 font-mono text-xs text-emerald-300 whitespace-pre-wrap"
          >
            {logs || 'No logs available.'}
          </pre>
        </div>
      )}

      {tab === 'terminal' && (
        <div className="space-y-4">
          {inst.status !== 'running' && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>
                Container <strong>{inst.containerName}</strong> is not running ({inst.status}). Start the container
                first to open the terminal.
              </span>
            </div>
          )}

          <ContainerTerminal
            instanceId={inst.id}
            containerName={inst.containerName}
            running={inst.status === 'running'}
          />
        </div>
      )}
      <CreateDatabaseModal
        open={showCreateDb}
        onClose={() => setShowCreateDb(false)}
        fixedInstanceId={inst.id}
        onSubmit={async (instanceId, payload) => {
          try {
            const job = await api.createDatabase(instanceId, payload)
            notify(`Database "${payload.name}" queued (initializing in background)`)
            setRestoreJob(job)
            setRestoreJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
          } catch (err) {
            notify(err instanceof Error ? err.message : 'Create DB failed', 'error')
            throw err
          }
        }}
      />
      <Modal
        open={showRestoreDb}
        onClose={() => {
          if (busyAction !== 'restore-db') setShowRestoreDb(false)
        }}
        title="Restore Database"
        maxWidth="max-w-lg"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const target = restoreDbName.trim()
            if (!target || !restoreFile) return
            if (dbs.some((d) => d.name === target)) {
              if (!confirm(`Database "${target}" already exists and will be dropped & recreated. Continue?`)) return
            }
            setBusyAction('restore-db')
            setUploadProgress({ loaded: 0, total: restoreFile.size, pct: 0, speedBps: 0, etaSeconds: 0 })
            try {
              const job = await api.uploadRestoreBackup(inst.id, target, restoreFile, (p) => {
                setUploadProgress(p)
              }, false, { ...restoreIndexOpts, parallelJobs: restoreParallelJobs, parallelSql: restoreParallelSql })
              setRestoreJob(job)
              notify(`Upload complete! Restore queued for "${target}"`)
              setShowRestoreDb(false)
              setRestoreDbName('')
              setRestoreFile(null)
              setRestoreIndexOpts({ skipIndexes: false, skipUniqueIndexes: false })
              setRestoreParallelJobs(0)
              setRestoreParallelSql(false)
              setUploadProgress(null)
              if (onOpenJob) {
                onOpenJob(job.id)
              }
            } catch (err) {
              notify(err instanceof Error ? err.message : 'Failed queueing restore', 'error')
            } finally {
              setBusyAction(null)
              setUploadProgress(null)
            }
          }}
          className="space-y-4"
        >
          <p className="text-xs text-slate-600">
            Upload a backup/dump file to restore to instance <strong>{inst.name}</strong>. Supported formats:{' '}
            <code>.sql</code> (psql), <code>.dump</code> / <code>.backup</code> (pg_restore), or <code>.zip</code>{' '}
            (Odoo backup + filestore).
          </p>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Target Database Name</label>
            <input
              type="text"
              required
              value={restoreDbName}
              onChange={(e) => setRestoreDbName(e.target.value)}
              placeholder="e.g. odoo_prod or existing database name"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            {dbs.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500">Existing:</span>
                {dbs.map((d) => (
                  <button
                    key={d.name}
                    type="button"
                    onClick={() => setRestoreDbName(d.name)}
                    className={`rounded border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                      restoreDbName.trim() === d.name
                        ? 'border-[#714B67] bg-purple-50 text-[#714B67]'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {d.name}
                  </button>
                ))}
              </div>
            )}
            {restoreDbName.trim() && dbs.some((d) => d.name === restoreDbName.trim()) && (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                Database <strong>{restoreDbName.trim()}</strong> already exists — it will be dropped &amp; recreated. For
                files of type <code>.sql</code> / <code>.dump</code>, the old filestore will also be cleared.
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">SQL / Dump / ZIP File</label>
            <input
              type="file"
              required
              disabled={busyAction === 'restore-db'}
              accept=".zip,.sql,.dump,.backup"
              onChange={(e) => setRestoreFile(e.target.files?.[0] || null)}
              className="w-full rounded-lg border border-slate-300 p-2 text-sm disabled:opacity-60"
            />
          </div>

          <RestoreParallelOptions
            fileName={restoreFile?.name}
            value={restoreParallelJobs}
            parallelSql={restoreParallelSql}
            disabled={busyAction === 'restore-db'}
            onChange={setRestoreParallelJobs}
            onChangeParallelSql={setRestoreParallelSql}
          />

          <RestoreIndexOptions
            value={restoreIndexOpts}
            disabled={busyAction === 'restore-db'}
            onChange={setRestoreIndexOpts}
          />

          {uploadProgress && (
            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="flex items-center justify-between font-medium text-slate-700">
                <span>Uploading file...</span>
                <span className="font-mono">{uploadProgress.pct.toFixed(1)}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full bg-[#714B67] transition-all duration-150"
                  style={{ width: `${uploadProgress.pct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
                <span>
                  {formatBytes(uploadProgress.loaded)} / {formatBytes(uploadProgress.total)}
                </span>
                <span>
                  {uploadProgress.speedBps > 0 ? `${formatBytes(uploadProgress.speedBps)}/s` : '—'}
                  {uploadProgress.etaSeconds > 0 ? ` • ETA ${formatEta(uploadProgress.etaSeconds)}` : ''}
                </span>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busyAction === 'restore-db'}
              onClick={() => setShowRestoreDb(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm cursor-pointer disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyAction === 'restore-db' || !restoreDbName.trim() || !restoreFile}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'restore-db' && <Loader2 className="h-4 w-4 animate-spin" />}
              {busyAction === 'restore-db' ? 'Uploading...' : 'Restore Database'}
            </button>
          </div>
        </form>
      </Modal>
      <Modal
        open={showCleanModal}
        onClose={() => setShowCleanModal(false)}
        title="Clean Missing Apps"
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Select scan scope before checking modules in Odoo databases:
          </p>

          <div className="space-y-2.5">
            <label
              className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition ${
                cleanMode === 'custom'
                  ? 'border-[#714B67] bg-purple-50/40'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <input
                type="radio"
                name="clean-missing-mode"
                value="custom"
                checked={cleanMode === 'custom'}
                onChange={() => setCleanMode('custom')}
                className="mt-0.5 accent-[#714B67]"
              />
              <div className="space-y-0.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  <span>Custom Modules Only</span>
                  <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-semibold text-[#714B67]">
                    Recommended
                  </span>
                </div>
                <p className="text-slate-500">
                  Only scan &amp; remove custom/extra module records missing from disk. Built-in Odoo
                  addons (including official/Enterprise module lists) are left untouched.
                </p>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition ${
                cleanMode === 'all'
                  ? 'border-[#714B67] bg-purple-50/40'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <input
                type="radio"
                name="clean-missing-mode"
                value="all"
                checked={cleanMode === 'all'}
                onChange={() => setCleanMode('all')}
                className="mt-0.5 accent-[#714B67]"
              />
              <div className="space-y-0.5 text-xs">
                <div className="font-semibold text-slate-900">All Addons</div>
                <p className="text-slate-500">
                  Scan &amp; remove all <code className="rounded bg-slate-100 px-1">ir.module.module</code> records
                  missing from disk, including built-in Odoo addons.
                </p>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition ${
                cleanMode === 'stalled'
                  ? 'border-[#714B67] bg-purple-50/40'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <input
                type="radio"
                name="clean-missing-mode"
                value="stalled"
                checked={cleanMode === 'stalled'}
                onChange={() => setCleanMode('stalled')}
                className="mt-0.5 accent-[#714B67]"
              />
              <div className="space-y-0.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  <span>Check Stalled Modules Only</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                    Read-Only
                  </span>
                </div>
                <p className="text-slate-500">
                  Deletes nothing. Only checks modules stuck in pending state (
                  <code className="rounded bg-slate-100 px-1">to install</code>,{' '}
                  <code className="rounded bg-slate-100 px-1">to upgrade</code>,{' '}
                  <code className="rounded bg-slate-100 px-1">to remove</code>) and missing modules still marked{' '}
                  <code className="rounded bg-slate-100 px-1">installed</code>.
                </p>
              </div>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setShowCleanModal(false)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => runCleanMissingModules(cleanMode)}
              className="rounded-lg bg-[#714B67] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#5c3c54] cursor-pointer"
            >
              {cleanMode === 'stalled' ? 'Check Stalled Modules' : 'Jalankan Clean Missing Apps'}
            </button>
          </div>
        </div>
      </Modal>
      <Modal
        open={showRedeployConfirm}
        onClose={() => !busy && setShowRedeployConfirm(false)}
        title={`Redeploy "${inst.name}"?`}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 space-y-1">
            <div className="font-semibold text-sm">Peringatan Redeploy</div>
            <p>
              This will recreate the Odoo container (<code className="font-mono">{inst.containerName}</code>),
              rewrite <code className="font-mono">odoo.conf</code>, and restart the service (brief downtime).
              Databases &amp; filestore data remain safe.
            </p>
          </div>
          {inst.dbMode === 'dedicated' ? (
            <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={redeployDb}
                onChange={(e) => setRedeployDb(e.target.checked)}
              />
              <span>
                <strong>Redeploy PostgreSQL database too?</strong> (<code className="font-mono">{inst.dbContainerName}</code>)
                <span className="block text-slate-500 mt-0.5">
                  If checked, the PostgreSQL container will also be recreated (data volume stays safe, brief DB disconnect). If unchecked, only the Odoo container is redeployed.
                </span>
              </span>
            </label>
          ) : inst.dbMode !== 'none' ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              Database mode <strong>{inst.dbMode}</strong>: PostgreSQL container will not be redeployed.
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowRedeployConfirm(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusyAction('redeploy')
                try {
                  await api.redeployInstance(inst.id, redeployDb)
                  setShowRedeployConfirm(false)
                  setHideDeployCard(false)
                  setDeploy({
                    instanceId: inst.id,
                    status: 'deploying',
                    step: `Re-deploying ${inst.name}...`,
                    percent: 5,
                    logs: [],
                  })
                  notify(`Re-deploying ${inst.name}...`)
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Redeploy failed', 'error')
                } finally {
                  setBusyAction(null)
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'redeploy' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Ya, Redeploy Sekarang
            </button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
