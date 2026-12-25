import React, { useEffect, useRef, useState } from 'react'
import { Archive, Calendar, CheckCircle2, Clock, Download, Loader2, Plus, RotateCcw, Trash2, Upload, XCircle } from 'lucide-react'
import { api, type UploadProgress } from '../api/client'
import type { BackupInspection, BackupJob, BackupRecord, BackupSchedule, DatabaseInfo, OdooInstance } from '../types'
import { formatBytes, Modal } from '../components/UI'
import { RestoreIndexOptions, RestoreParallelOptions, type IndexSkipState } from '../components/RestoreIndexOptions'
import { RestoreAnalyzePanel, type RestoreSelectionState } from '../components/RestoreAnalyzePanel'
import { formatEta } from './BackupJobDetail'

const CRON_TEMPLATES = [
  { label: 'Every 15 minutes', cron: '*/15 * * * *' },
  { label: 'Every 30 minutes', cron: '*/30 * * * *' },
  { label: 'Hourly (at :00)', cron: '0 * * * *' },
  { label: 'Every 6 hours', cron: '0 */6 * * *' },
  { label: 'Every 12 hours', cron: '0 */12 * * *' },
  { label: 'Daily at 02:00', cron: '0 2 * * *' },
  { label: 'Daily at 00:00 (Midnight)', cron: '0 0 * * *' },
  { label: 'Weekdays (Mon–Fri) at 02:00', cron: '0 2 * * 1-5' },
  { label: 'Weekly (Sunday) at 02:00', cron: '0 2 * * 0' },
  { label: 'Weekly (Monday) at 02:00', cron: '0 2 * * 1' },
  { label: 'Monthly (1st day) at 02:00', cron: '0 2 1 * *' },
  { label: 'Yearly (Jan 1) at 02:00', cron: '0 2 1 1 *' },
] as const

export function Backups({
  notify,
  onOpenJob,
}: {
  notify: (msg: string, type?: 'success' | 'error') => void
  onOpenJob?: (jobId: string) => void
}) {
  const [backups, setBackups] = useState<BackupRecord[]>([])
  const [jobs, setJobs] = useState<BackupJob[]>([])
  const [schedules, setSchedules] = useState<BackupSchedule[]>([])
  const [instances, setInstances] = useState<OdooInstance[]>([])
  const [instanceDbs, setInstanceDbs] = useState<DatabaseInfo[]>([])
  const [loadingDbs, setLoadingDbs] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [showUpload, setShowUpload] = useState(false)
  const [showSched, setShowSched] = useState(false)
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const prevActiveRef = useRef(0)

  // Forms
  const [instId, setInstId] = useState('')
  const [dbName, setDbName] = useState('')
  const [createIncludeAddons, setCreateIncludeAddons] = useState(false)
  const [schedIncludeAddons, setSchedIncludeAddons] = useState(false)
  const [restoreInstId, setRestoreInstId] = useState('')
  const [restoreDbName, setRestoreDbName] = useState('')
  const [restoreNeutralize, setRestoreNeutralize] = useState(false)
  const [restoreIndexOpts, setRestoreIndexOpts] = useState<IndexSkipState>({ skipIndexes: false, skipUniqueIndexes: false })
  const [restoreParallelJobs, setRestoreParallelJobs] = useState(0)
  const [restoreParallelSql, setRestoreParallelSql] = useState(false)
  const [restoreInspection, setRestoreInspection] = useState<BackupInspection | null>(null)
  const [restoreInspecting, setRestoreInspecting] = useState(false)
  const [restoreInspectErr, setRestoreInspectErr] = useState<string | null>(null)
  const [restoreSelection, setRestoreSelection] = useState<RestoreSelectionState>({
    restoreDb: true,
    restoreFilestore: true,
    restoreAddons: false,
    addonConflictMode: 'overwrite',
  })
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null)
  const [uploadNeutralize, setUploadNeutralize] = useState(false)
  const [uploadIndexOpts, setUploadIndexOpts] = useState<IndexSkipState>({ skipIndexes: false, skipUniqueIndexes: false })
  const [uploadParallelJobs, setUploadParallelJobs] = useState(0)
  const [uploadParallelSql, setUploadParallelSql] = useState(false)
  const [uploadInspection, setUploadInspection] = useState<BackupInspection | null>(null)
  const [uploadInspecting, setUploadInspecting] = useState(false)
  const [uploadInspectErr, setUploadInspectErr] = useState<string | null>(null)
  const [uploadSelection, setUploadSelection] = useState<RestoreSelectionState>({
    restoreDb: true,
    restoreFilestore: true,
    restoreAddons: false,
    addonConflictMode: 'overwrite',
  })
  const [cronExpr, setCronExpr] = useState('0 2 * * *')
  const [retention, setRetention] = useState(7)

  const load = async () => {
    try {
      const [b, j, sc, insts] = await Promise.all([
        api.listBackups(),
        api.listBackupJobs(),
        api.listSchedules(),
        api.listInstances(),
      ])
      const safeInsts = Array.isArray(insts) ? insts : []
      const safeJobs = Array.isArray(j) ? j : []
      setBackups(Array.isArray(b) ? b : [])
      setJobs(safeJobs)
      setSchedules(Array.isArray(sc) ? sc : [])
      setInstances(safeInsts)
      if (safeInsts.length > 0 && !instId) setInstId(safeInsts[0].id)
      prevActiveRef.current = safeJobs.filter((item) => item.status === 'queued' || item.status === 'running').length
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed loading backups', 'error')
    }
  }

  useEffect(() => {
    load()
  }, [])

  useEffect(() => {
    if (!instId) {
      setInstanceDbs([])
      return
    }
    let cancelled = false
    setLoadingDbs(true)
    api
      .listInstanceDatabases(instId)
      .then((dbs) => {
        if (cancelled) return
        const safe = Array.isArray(dbs) ? dbs : []
        setInstanceDbs(safe)
        setDbName((prev) => (safe.some((d) => d.name === prev) ? prev : safe[0]?.name || ''))
      })
      .catch(() => {
        if (!cancelled) {
          setInstanceDbs([])
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDbs(false)
      })
    return () => {
      cancelled = true
    }
  }, [instId])

  useEffect(() => {
    const hasActive = jobs.some((j) => j.status === 'queued' || j.status === 'running')
    if (!hasActive) return
    const timer = setInterval(async () => {
      try {
        const nextJobs = await api.listBackupJobs()
        const safeJobs = Array.isArray(nextJobs) ? nextJobs : []
        setJobs(safeJobs)
        const activeCount = safeJobs.filter((j) => j.status === 'queued' || j.status === 'running').length
        if (activeCount < prevActiveRef.current) {
          const [b, sc] = await Promise.all([api.listBackups(), api.listSchedules()])
          setBackups(Array.isArray(b) ? b : [])
          setSchedules(Array.isArray(sc) ? sc : [])
        }
        prevActiveRef.current = activeCount
      } catch {
        // Ignore transient polling errors
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [jobs])

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      await api.createBackup(instId, dbName.trim(), createIncludeAddons)
      notify(createIncludeAddons ? 'Full backup (DB + Filestore + Addons) queued!' : 'Backup queued! Check Backup Jobs below for progress.')
      setShowCreate(false)
      setDbName('')
      setCreateIncludeAddons(false)
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed queueing backup', 'error')
    } finally {
      setBusy(false)
    }
  }

  const closeUploadModal = () => {
    if (uploadInspection?.token) {
      api.discardInspectedUpload(uploadInspection.token).catch(() => {})
    }
    setShowUpload(false)
    setUploadFile(null)
    setUploadInspection(null)
    setUploadInspectErr(null)
    setUploadInspecting(false)
    setUploadNeutralize(false)
    setUploadIndexOpts({ skipIndexes: false, skipUniqueIndexes: false })
    setUploadParallelJobs(0)
    setUploadParallelSql(false)
  }

  const handleAnalyzeUpload = async () => {
    if (!uploadFile) return
    setUploadInspecting(true)
    setUploadInspectErr(null)
    setUploadProgress({ loaded: 0, total: uploadFile.size, pct: 0, speedBps: 0, etaSeconds: 0 })
    try {
      if (uploadInspection?.token) {
        api.discardInspectedUpload(uploadInspection.token).catch(() => {})
      }
      const info = await api.uploadInspectBackup(uploadFile, (p) => setUploadProgress(p))
      setUploadInspection(info)
      if (!dbName.trim() && info.dbName) setDbName(info.dbName)
      setUploadSelection({
        restoreDb: info.hasDb,
        restoreFilestore: info.hasFilestore,
        restoreAddons: info.hasAddons,
        addonConflictMode: 'overwrite',
      })
    } catch (err) {
      setUploadInspectErr(err instanceof Error ? err.message : 'Failed analyzing backup')
    } finally {
      setUploadInspecting(false)
      setUploadProgress(null)
    }
  }

  const handleUploadRestore = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!uploadInspection?.token) {
      await handleAnalyzeUpload()
      return
    }
    if (!uploadSelection.restoreDb && !uploadSelection.restoreFilestore && !uploadSelection.restoreAddons) {
      notify('Pilih minimal 1 komponen untuk di-restore', 'error')
      return
    }
    setBusy(true)
    try {
      await api.restoreUploadedBackup({
        token: uploadInspection.token,
        instanceId: instId,
        targetDbName: dbName.trim(),
        neutralize: uploadSelection.restoreDb ? uploadNeutralize : false,
        ...uploadIndexOpts,
        parallelJobs: uploadParallelJobs,
        parallelSql: uploadParallelSql,
        restoreDb: uploadSelection.restoreDb,
        restoreFilestore: uploadSelection.restoreFilestore,
        restoreAddons: uploadSelection.restoreAddons,
        addonConflictMode: uploadSelection.addonConflictMode,
      })
      notify(`Restore queued! Check Backup Jobs below for progress.`)
      setShowUpload(false)
      setDbName('')
      setUploadFile(null)
      setUploadInspection(null)
      setUploadInspectErr(null)
      setUploadNeutralize(false)
      setUploadIndexOpts({ skipIndexes: false, skipUniqueIndexes: false })
      setUploadParallelJobs(0)
      setUploadParallelSql(false)
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed queueing restore', 'error')
    } finally {
      setBusy(false)
      setUploadProgress(null)
    }
  }

  const handleRestoreExisting = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!restoreTarget || !restoreInstId) return
    if (!restoreSelection.restoreDb && !restoreSelection.restoreFilestore && !restoreSelection.restoreAddons) {
      notify('Pilih minimal 1 komponen untuk di-restore', 'error')
      return
    }
    setBusy(true)
    try {
      await api.restoreBackup(
        restoreTarget.id,
        restoreInstId,
        restoreDbName.trim(),
        restoreSelection.restoreDb ? restoreNeutralize : false,
        {
          ...restoreIndexOpts,
          parallelJobs: restoreParallelJobs,
          parallelSql: restoreParallelSql,
          restoreDb: restoreSelection.restoreDb,
          restoreFilestore: restoreSelection.restoreFilestore,
          restoreAddons: restoreSelection.restoreAddons,
          addonConflictMode: restoreSelection.addonConflictMode,
        }
      )
      notify(`Restore queued! Check Backup Jobs below for progress.`)
      setRestoreTarget(null)
      setRestoreInspection(null)
      setRestoreInspectErr(null)
      setRestoreNeutralize(false)
      setRestoreIndexOpts({ skipIndexes: false, skipUniqueIndexes: false })
      setRestoreParallelJobs(0)
      setRestoreParallelSql(false)
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed queueing restore', 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await api.createSchedule({
        instanceId: instId,
        dbName: dbName.trim(),
        cronExpression: cronExpr.trim(),
        retentionCount: retention,
        includeAddons: schedIncludeAddons,
      })
      notify('Scheduled backup created!')
      setShowSched(false)
      setDbName('')
      setSchedIncludeAddons(false)
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed creating schedule', 'error')
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Backups &amp; Restore</h1>
          <p className="text-sm text-slate-500">
            Full Odoo database + filestore <code className="bg-slate-100 px-1 rounded">.zip</code> snapshots &amp; scheduled cron backups
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            disabled={instances.length === 0}
            onClick={() => {
              if (!dbName && instanceDbs.length > 0) setDbName(instanceDbs[0].name)
              setShowSched(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Calendar className="h-4 w-4" /> Schedule Cron
          </button>
          <button
            disabled={instances.length === 0}
            onClick={() => setShowUpload(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Upload className="h-4 w-4" /> Upload &amp; Restore
          </button>
          <button
            disabled={instances.length === 0}
            onClick={() => {
              if (!dbName && instanceDbs.length > 0) setDbName(instanceDbs[0].name)
              setShowCreate(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] cursor-pointer"
          >
            <Plus className="h-4 w-4" /> Create Backup
          </button>
        </div>
      </div>

      {/* Backup & Restore Jobs Queue */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="font-semibold text-sm text-slate-900">
            Backup &amp; Restore Jobs ({jobs.length})
          </div>
          {jobs.some((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled') && (
            <button
              onClick={async () => {
                await api.clearBackupJobs()
                load()
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Clear Finished
            </button>
          )}
        </div>
        <div className="divide-y divide-slate-100">
          {jobs.map((j) => (
            <div key={j.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                  <span className="uppercase text-[10px] font-semibold rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">
                    {j.type}
                  </span>
                  <span>
                    {j.instanceName} /{' '}
                    <span className="font-semibold">
                      {j.sourceDb ? `${j.sourceDb} → ${j.dbName}` : j.dbName}
                    </span>
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-normal text-slate-600">
                    {j.source}
                  </span>
                  {j.neutralize && (
                    <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                      neutralized
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500">
                  {j.error ? (
                    <span className="text-rose-600">{j.error}</span>
                  ) : (
                    <span>{j.step || j.status}</span>
                  )}
                  {j.fileName && <span className="ml-2 font-mono text-[11px] text-slate-600">({j.fileName})</span>}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {j.status === 'queued' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-medium text-amber-700">
                    <Clock className="h-3 w-3" /> Queued
                  </span>
                )}
                {j.status === 'running' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200 px-2.5 py-0.5 text-xs font-medium text-blue-700">
                    <Loader2 className="h-3 w-3 animate-spin" /> Running
                  </span>
                )}
                {j.status === 'completed' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" /> Completed
                  </span>
                )}
                {j.status === 'failed' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2.5 py-0.5 text-xs font-medium text-rose-700">
                    <XCircle className="h-3 w-3" /> Failed
                  </span>
                )}
                {j.status === 'awaiting_action' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-300 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                    <Clock className="h-3 w-3" /> Action Required
                  </span>
                )}
                {j.status === 'cancelled' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-300 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                    <XCircle className="h-3 w-3" /> Cancelled
                  </span>
                )}
                {(j.status === 'queued' || j.status === 'running' || j.status === 'awaiting_action') && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!confirm(`Batalkan paksa job "${j.dbName}"?`)) return
                      try {
                        await api.cancelBackupJob(j.id)
                        notify(`Job "${j.dbName}" dibatalkan`)
                        load()
                      } catch (err) {
                        notify(err instanceof Error ? err.message : 'Gagal membatalkan job', 'error')
                      }
                    }}
                    className="rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
                  >
                    Batalkan
                  </button>
                )}
                {onOpenJob && (
                  <button
                    type="button"
                    onClick={() => onOpenJob(j.id)}
                    className="rounded border border-slate-300 px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Details
                  </button>
                )}
              </div>
            </div>
          ))}
          {jobs.length === 0 && (
            <div className="px-5 py-6 text-center text-xs text-slate-500">
              No backup or restore jobs in queue.
            </div>
          )}
        </div>
      </div>

      {/* Saved Backups */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 font-semibold text-sm text-slate-900">
          Saved Backup Archives ({backups.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-2.5">Archive</th>
                <th className="px-5 py-2.5">Instance / DB</th>
                <th className="px-5 py-2.5">Size</th>
                <th className="px-5 py-2.5">Created</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {backups.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 font-mono text-xs text-slate-800 flex items-center gap-2">
                    <Archive className="h-4 w-4 text-[#714B67]" />
                    {b.fileName}
                    {b.hasFilestore && (
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-sans text-emerald-700">
                        +filestore
                      </span>
                    )}
                    {b.hasAddons && (
                      <span className="rounded bg-[#714B67]/15 px-1.5 py-0.5 text-[10px] font-sans font-medium text-[#714B67]">
                        +addons{b.addonNames?.length ? ` (${b.addonNames.length})` : ''}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-700">
                    {b.instanceName} / <span className="font-semibold">{b.dbName}</span>
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-600">{formatBytes(b.sizeBytes)}</td>
                  <td className="px-5 py-3 text-xs text-slate-500">{new Date(b.createdAt).toLocaleString()}</td>
                  <td className="px-5 py-3 text-right space-x-1.5">
                    <a
                      href={api.downloadBackupUrl(b.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Download className="h-3 w-3" /> Download
                    </a>
                    <button
                      onClick={async () => {
                        setRestoreTarget(b)
                        setRestoreInstId(instances.some((i) => i.id === b.instanceId) ? b.instanceId : instances[0]?.id || '')
                        setRestoreDbName(b.dbName)
                        setRestoreNeutralize(false)
                        setRestoreIndexOpts({ skipIndexes: false, skipUniqueIndexes: false })
                        setRestoreParallelJobs(0)
                        setRestoreParallelSql(false)
                        setRestoreInspection(null)
                        setRestoreInspectErr(null)
                        setRestoreInspecting(true)
                        try {
                          const info = await api.inspectBackup(b.id)
                          setRestoreInspection(info)
                          setRestoreSelection({
                            restoreDb: info.hasDb,
                            restoreFilestore: info.hasFilestore,
                            restoreAddons: info.hasAddons,
                            addonConflictMode: 'overwrite',
                          })
                        } catch (err) {
                          setRestoreInspectErr(err instanceof Error ? err.message : 'Failed analyzing backup')
                        } finally {
                          setRestoreInspecting(false)
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" /> Restore
                    </button>
                    <button
                      onClick={async () => {
                        if (!confirm(`Delete backup ${b.fileName}?`)) return
                        await api.deleteBackup(b.id)
                        notify('Backup deleted')
                        load()
                      }}
                      className="rounded-lg p-1 text-rose-500 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {backups.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                    No backups yet. Create one manually or set up a cron schedule.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Scheduled Backups */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 font-semibold text-sm text-slate-900">
          Scheduled Cron Backups ({schedules.length})
        </div>
        <div className="divide-y divide-slate-100">
          {schedules.map((sc) => {
            const inst = instances.find((i) => i.id === sc.instanceId)
            return (
              <div key={sc.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div>
                  <div className="text-sm font-medium text-slate-900">
                    {inst?.name || sc.instanceId} / <span className="font-semibold">{sc.dbName}</span>
                  </div>
                  <div className="text-xs text-slate-500">
                    Cron: <code className="bg-slate-100 px-1 rounded">{sc.cronExpression}</code> &bull; Keep last {sc.retentionCount} &bull; {sc.includeAddons ? 'Full (+Addons)' : 'Standard (DB + Filestore)'}
                    {sc.lastStatus && ` • Last run: ${sc.lastStatus}`}
                  </div>
                </div>
                <button
                  onClick={async () => {
                    await api.deleteSchedule(sc.id)
                    notify('Schedule removed')
                    load()
                  }}
                  className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 cursor-pointer"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            )
          })}
          {schedules.length === 0 && (
            <div className="p-6 text-center text-xs text-slate-500">No recurring backup schedules configured.</div>
          )}
        </div>
      </div>

      {/* Modals */}
      <Modal open={showCreate} onClose={() => setShowCreate(false)} title="Create Backup">
        <form onSubmit={handleCreateBackup} className="space-y-4">
          <select value={instId} onChange={(e) => setInstId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
          <select
            required
            disabled={loadingDbs || instanceDbs.length === 0}
            value={dbName}
            onChange={(e) => setDbName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50 disabled:text-slate-500"
          >
            {loadingDbs && <option value="">Loading databases...</option>}
            {!loadingDbs && instanceDbs.length === 0 && <option value="">No databases found for this instance</option>}
            {!loadingDbs && instanceDbs.map((d) => (
              <option key={d.name} value={d.name}>
                {d.name} ({d.sizePretty})
              </option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <button
              type="button"
              onClick={() => setCreateIncludeAddons(false)}
              className={`rounded-lg border p-2.5 text-left transition cursor-pointer ${
                !createIncludeAddons ? 'border-[#714B67] bg-[#714B67]/5' : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="font-semibold text-slate-900">Standard</div>
              <div className="text-[11px] text-slate-500">DB + Filestore</div>
            </button>
            <button
              type="button"
              onClick={() => setCreateIncludeAddons(true)}
              className={`rounded-lg border p-2.5 text-left transition cursor-pointer ${
                createIncludeAddons ? 'border-[#714B67] bg-[#714B67]/5' : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="font-semibold text-slate-900">Full Backup</div>
              <div className="text-[11px] text-slate-500">DB + Filestore + Addons (.git)</div>
            </button>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm cursor-pointer">Cancel</button>
            <button type="submit" disabled={busy || loadingDbs || !dbName} className="rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 cursor-pointer">{busy ? 'Queueing...' : createIncludeAddons ? 'Create Full Backup' : 'Create Backup'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={showUpload} onClose={closeUploadModal} title="Upload & Restore Backup">
        <form onSubmit={handleUploadRestore} className="space-y-4">
          <div>
            <input
              type="file"
              accept=".zip,.sql,.dump,.backup"
              required={!uploadInspection}
              onChange={(e) => {
                const f = e.target.files?.[0] || null
                if (uploadInspection?.token) {
                  api.discardInspectedUpload(uploadInspection.token).catch(() => {})
                }
                setUploadFile(f)
                setUploadInspection(null)
                setUploadInspectErr(null)
              }}
              className="w-full rounded-lg border border-slate-300 p-2 text-sm"
            />
            <p className="mt-1 text-xs text-slate-500">Supported: <code>.zip</code> (Standard atau Full + Addons), <code>.sql</code>, <code>.dump</code> / <code>.backup</code>. File akan dianalisa dulu sebelum di-restore.</p>
          </div>

          {(uploadInspecting || uploadInspectErr || uploadInspection) && (
            <RestoreAnalyzePanel
              loading={uploadInspecting}
              error={uploadInspectErr}
              inspection={uploadInspection}
              selection={uploadSelection}
              onChange={setUploadSelection}
              disabled={busy}
            />
          )}

          {uploadInspection && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Target Instance</label>
                <select value={instId} onChange={(e) => setInstId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  {instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </div>
              {(uploadSelection.restoreDb || uploadSelection.restoreFilestore) && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Target Database Name</label>
                  <input type="text" required value={dbName} onChange={(e) => setDbName(e.target.value)} placeholder="Target Database Name (will be replaced)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
              )}
              {uploadSelection.restoreDb && (
                <>
                  <label className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={uploadNeutralize}
                      onChange={(e) => setUploadNeutralize(e.target.checked)}
                    />
                    <span>
                      <strong>Neutralize database (Dev / Staging)</strong> — menonaktifkan scheduled actions (cron), mail server, dan payment providers setelah restore (container Odoo harus sedang berjalan).
                    </span>
                  </label>
                  <RestoreParallelOptions fileName={uploadFile?.name || uploadInspection.fileName} value={uploadParallelJobs} parallelSql={uploadParallelSql} disabled={busy} onChange={setUploadParallelJobs} onChangeParallelSql={setUploadParallelSql} />
                  <RestoreIndexOptions value={uploadIndexOpts} disabled={busy} onChange={setUploadIndexOpts} />
                </>
              )}
            </>
          )}

          {uploadProgress && (
            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="flex items-center justify-between font-medium text-slate-700">
                <span>{uploadProgress.pct >= 100 ? 'Menganalisa isi arsip...' : 'Uploading file...'}</span>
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
            <button type="button" onClick={closeUploadModal} className="rounded-lg border border-slate-300 px-4 py-2 text-sm cursor-pointer">Cancel</button>
            {!uploadInspection ? (
              <button type="submit" disabled={uploadInspecting || !uploadFile} className="rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 cursor-pointer">
                {uploadInspecting ? 'Menganalisa...' : 'Upload & Analisa'}
              </button>
            ) : (
              <button
                type="submit"
                disabled={busy || (!uploadSelection.restoreDb && !uploadSelection.restoreFilestore && !uploadSelection.restoreAddons)}
                className="rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 cursor-pointer"
              >
                {busy ? 'Restoring...' : 'Restore Selected'}
              </button>
            )}
          </div>
        </form>
      </Modal>

      <Modal open={!!restoreTarget} onClose={() => { setRestoreTarget(null); setRestoreNeutralize(false); setRestoreInspection(null); setRestoreInspectErr(null) }} title={`Restore ${restoreTarget?.fileName}`}>
        <form onSubmit={handleRestoreExisting} className="space-y-4">
          <RestoreAnalyzePanel
            loading={restoreInspecting}
            error={restoreInspectErr}
            inspection={restoreInspection}
            selection={restoreSelection}
            onChange={setRestoreSelection}
            disabled={busy}
          />
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Target Instance</label>
            <select
              required
              value={restoreInstId}
              onChange={(e) => setRestoreInstId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {instances.length === 0 ? (
                <option value="">No instances available</option>
              ) : (
                instances.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name} (Odoo {i.version})
                  </option>
                ))
              )}
            </select>
          </div>
          {(restoreSelection.restoreDb || restoreSelection.restoreFilestore) && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Target Database Name</label>
              <input type="text" required value={restoreDbName} onChange={(e) => setRestoreDbName(e.target.value)} placeholder="Target database name" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
          )}
          {restoreSelection.restoreDb && (
            <>
              <label className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={restoreNeutralize}
                  onChange={(e) => setRestoreNeutralize(e.target.checked)}
                />
                <span>
                  <strong>Neutralize database (Dev / Staging)</strong> — menonaktifkan scheduled actions (cron), mail server, dan payment providers setelah restore (container Odoo harus sedang berjalan).
                </span>
              </label>
              <RestoreParallelOptions fileName={restoreTarget?.fileName} value={restoreParallelJobs} parallelSql={restoreParallelSql} disabled={busy} onChange={setRestoreParallelJobs} onChangeParallelSql={setRestoreParallelSql} />
              <RestoreIndexOptions value={restoreIndexOpts} disabled={busy} onChange={setRestoreIndexOpts} />
            </>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setRestoreTarget(null); setRestoreNeutralize(false); setRestoreInspection(null); setRestoreInspectErr(null); setRestoreIndexOpts({ skipIndexes: false, skipUniqueIndexes: false }); setRestoreParallelJobs(0); setRestoreParallelSql(false) }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm cursor-pointer">Cancel</button>
            <button
              type="submit"
              disabled={busy || restoreInspecting || !restoreInstId || ((restoreSelection.restoreDb || restoreSelection.restoreFilestore) && !restoreDbName.trim()) || (!restoreSelection.restoreDb && !restoreSelection.restoreFilestore && !restoreSelection.restoreAddons)}
              className="rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 cursor-pointer"
            >
              {busy ? 'Restoring...' : 'Confirm Restore'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={showSched} onClose={() => setShowSched(false)} title="New Scheduled Backup">
        <form onSubmit={handleCreateSchedule} className="space-y-4">
          <select value={instId} onChange={(e) => setInstId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {instances.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
          <select
            required
            disabled={loadingDbs || instanceDbs.length === 0}
            value={dbName}
            onChange={(e) => setDbName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50 disabled:text-slate-500"
          >
            {loadingDbs && <option value="">Loading databases...</option>}
            {!loadingDbs && instanceDbs.length === 0 && <option value="">No databases found for this instance</option>}
            {!loadingDbs && instanceDbs.map((d) => (
              <option key={d.name} value={d.name}>
                {d.name} ({d.sizePretty})
              </option>
            ))}
          </select>
          <div>
            <label className="mb-1 block text-xs text-slate-600">Schedule Template</label>
            <select
              value={CRON_TEMPLATES.some((t) => t.cron === cronExpr.trim()) ? cronExpr.trim() : '__custom__'}
              onChange={(e) => {
                if (e.target.value !== '__custom__') setCronExpr(e.target.value)
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {CRON_TEMPLATES.map((t) => (
                <option key={t.cron} value={t.cron}>
                  {t.label} ({t.cron})
                </option>
              ))}
              <option value="__custom__">Custom Cron Expression</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-slate-600">Cron Expression</label>
              <input type="text" required value={cronExpr} onChange={(e) => setCronExpr(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-600">Retention Count</label>
              <input type="number" min={1} max={100} value={retention} onChange={(e) => setRetention(parseInt(e.target.value, 10) || 7)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
          </div>
          <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={schedIncludeAddons}
              onChange={(e) => setSchedIncludeAddons(e.target.checked)}
            />
            <span>
              <strong>Full Backup (+ Addons termasuk .git)</strong> — jika tidak dicentang, jadwal hanya backup Database + Filestore.
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowSched(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm cursor-pointer">Cancel</button>
            <button type="submit" className="rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white cursor-pointer">Save Schedule</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
