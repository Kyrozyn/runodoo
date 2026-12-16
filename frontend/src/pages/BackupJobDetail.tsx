import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Ban, CheckCircle2, Clock, Database, FileText, Gauge, Loader2, Timer } from 'lucide-react'
import { api } from '../api/client'
import type { BackupJob } from '../types'
import { formatBytes } from '../components/UI'

export function formatEta(seconds?: number): string {
  if (!seconds || seconds <= 0) return '—'
  if (seconds < 60) return `~${Math.ceil(seconds)}s`
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  if (mins < 60) return `~${mins}m ${secs}s`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  return `~${hrs}h ${remMins}m`
}

function formatElapsed(startedAt?: string, finishedAt?: string): string {
  if (!startedAt) return '0s'
  const start = new Date(startedAt).getTime()
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now()
  const sec = Math.max(0, Math.floor((end - start) / 1000))
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  if (m < 60) return `${m}m ${s}s`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

export function BackupJobDetail({
  jobId,
  backLabel = 'Back',
  onBack,
}: {
  jobId: string
  backLabel?: string
  onBack: () => void
}) {
  const [job, setJob] = useState<BackupJob | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [, setTick] = useState(0)
  const logEndRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let active = true
    const fetchJob = async () => {
      try {
        const data = await api.getBackupJob(jobId)
        if (!active) return
        setJob(data)
        setError(null)
      } catch (err) {
        if (!active) return
        setError(err instanceof Error ? err.message : 'Failed loading job details')
      }
    }
    fetchJob()
    const poll = setInterval(() => {
      if (job && job.status !== 'queued' && job.status !== 'running') return
      fetchJob()
    }, 1000)
    const clock = setInterval(() => {
      if (job && (job.status === 'queued' || job.status === 'running')) {
        setTick((t) => t + 1)
      }
    }, 1000)
    return () => {
      active = false
      clearInterval(poll)
      clearInterval(clock)
    }
  }, [jobId, job?.status])

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [job?.logs?.length])

  const pct = job
    ? job.status === 'completed'
      ? 100
      : Math.min(100, Math.max(0, job.progressPct ?? 0))
    : 0

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" /> {backLabel}
        </button>

        {job && (
          <div className="flex items-center gap-2">
            {job.status === 'queued' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700">
                <Clock className="h-3.5 w-3.5" /> Queued
              </span>
            )}
            {job.status === 'running' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Running
              </span>
            )}
            {job.status === 'completed' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" /> Completed
              </span>
            )}
            {job.status === 'failed' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700">
                <AlertCircle className="h-3.5 w-3.5" /> Failed
              </span>
            )}
            {job.status === 'cancelled' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                <Ban className="h-3.5 w-3.5" /> Cancelled
              </span>
            )}
            {(job.status === 'queued' || job.status === 'running') && (
              <button
                type="button"
                disabled={cancelling}
                onClick={async () => {
                  if (!confirm('Batalkan paksa proses ini? Proses restore/backup yang sedang berjalan akan dihentikan.')) return
                  setCancelling(true)
                  try {
                    const updated = await api.cancelBackupJob(job.id)
                    setJob(updated)
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed cancelling job')
                  } finally {
                    setCancelling(false)
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-60 cursor-pointer"
              >
                {cancelling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Ban className="h-3.5 w-3.5" />}
                {cancelling ? 'Cancelling...' : 'Batalkan Paksa'}
              </button>
            )}
          </div>
        )}
      </div>

      {error && !job && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</div>
      )}

      {!job && !error && (
        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading job details...
        </div>
      )}

      {job && (
        <>
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <span>{job.type === 'restore' ? 'Database Restore Job' : 'Database Backup Job'}</span>
                  <span>•</span>
                  <span className="font-mono">{job.id}</span>
                </div>
                <h1 className="mt-1 text-xl font-bold text-slate-900">
                  {job.instanceName} / <span className="text-[#714B67]">{job.dbName}</span>
                </h1>
                {job.fileName && (
                  <p className="mt-1 text-xs text-slate-500 font-mono">Source file: {job.fileName}</p>
                )}
              </div>
              <div className="text-right">
                <div className="text-3xl font-bold text-slate-900">{pct.toFixed(1)}%</div>
                <div className="text-xs text-slate-500">{job.step || job.status}</div>
              </div>
            </div>

            <div className="w-full overflow-hidden rounded-full bg-slate-100 h-3">
              <div
                className={`h-full transition-all duration-500 ${
                  job.status === 'failed'
                    ? 'bg-rose-500'
                    : job.status === 'cancelled'
                      ? 'bg-slate-400'
                      : job.status === 'completed'
                      ? 'bg-emerald-500'
                      : 'bg-[#714B67]'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>

            {job.error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
                <strong>Error:</strong> {job.error}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <Database className="h-3.5 w-3.5" /> Processed
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">
                  {job.totalBytes
                    ? `${formatBytes(job.processedBytes || 0)} / ${formatBytes(job.totalBytes)}`
                    : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <Gauge className="h-3.5 w-3.5" /> Speed
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">
                  {job.speedBytesPerSec && job.speedBytesPerSec > 0
                    ? `${formatBytes(job.speedBytesPerSec)}/s`
                    : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <Clock className="h-3.5 w-3.5" /> Estimated Remaining
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">
                  {job.status === 'completed' ? 'Done' : formatEta(job.etaSeconds)}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <Timer className="h-3.5 w-3.5" /> Elapsed
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">
                  {formatElapsed(job.startedAt, job.finishedAt)}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-950 text-slate-100 overflow-hidden shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-xs font-medium text-slate-300">
              <div className="flex items-center gap-2">
                <FileText className="h-3.5 w-3.5 text-slate-400" />
                <span>Restore Activity Log</span>
              </div>
              <span className="text-[11px] text-slate-500">{job.logs?.length || 0} lines</span>
            </div>
            <div className="max-h-96 overflow-y-auto p-4 font-mono text-xs leading-relaxed space-y-0.5">
              {(!job.logs || job.logs.length === 0) && (
                <div className="text-slate-500">Waiting for output...</div>
              )}
              {job.logs?.map((line, idx) => (
                <div key={idx} className="whitespace-pre-wrap break-all text-slate-200">
                  {line}
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
