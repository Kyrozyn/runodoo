import React, { useEffect, useState } from 'react'
import { api } from '../api/client'

export interface IndexSkipState {
  skipIndexes: boolean
  skipUniqueIndexes: boolean
}

export function isDumpFileName(name?: string): boolean {
  if (!name) return false
  const lower = name.trim().toLowerCase()
  return lower.endsWith('.dump') || lower.endsWith('.backup')
}

export function isSqlOrZipFileName(name?: string): boolean {
  if (!name) return false
  const lower = name.trim().toLowerCase()
  return lower.endsWith('.sql') || lower.endsWith('.zip')
}

let cachedHostCores: number | null = null
let hostCoresPromise: Promise<number> | null = null

function fetchHostCores(): Promise<number> {
  if (cachedHostCores !== null) return Promise.resolve(cachedHostCores)
  if (!hostCoresPromise) {
    hostCoresPromise = api
      .systemInfo()
      .then((info) => {
        const cores = info?.cpuCores && info.cpuCores > 0 ? info.cpuCores : 1
        cachedHostCores = cores
        return cores
      })
      .catch(() => {
        const fallback = typeof navigator !== 'undefined' && navigator.hardwareConcurrency > 0 ? navigator.hardwareConcurrency : 4
        return fallback
      })
  }
  return hostCoresPromise
}

export function RestoreParallelOptions({
  fileName,
  value,
  parallelSql = false,
  disabled,
  onChange,
  onChangeParallelSql,
}: {
  fileName?: string
  value: number
  parallelSql?: boolean
  disabled?: boolean
  onChange: (jobs: number) => void
  onChangeParallelSql?: (enabled: boolean) => void
}) {
  const [hostCores, setHostCores] = useState<number>(cachedHostCores ?? 1)

  useEffect(() => {
    let active = true
    fetchHostCores().then((cores) => {
      if (active) setHostCores(cores)
    })
    return () => {
      active = false
    }
  }, [])

  const isDump = isDumpFileName(fileName)
  const isSql = isSqlOrZipFileName(fileName)
  if (!isDump && !isSql) return null

  const effectiveJobs = value > 0 ? Math.min(value, hostCores) : hostCores
  const halfCores = Math.max(1, Math.floor(hostCores / 2))

  return (
    <div className="space-y-2.5 rounded-lg border border-indigo-200 bg-indigo-50/50 p-3 text-xs text-slate-700">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-800">
          {isDump ? (
            <>Parallel Restore Cores (<code>pg_restore -j</code>)</>
          ) : (
            <>SQL Restore Acceleration &amp; Cores</>
          )}
        </span>
        <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-indigo-700 border border-indigo-200">
          {effectiveJobs} / {hostCores} cores
        </span>
      </div>

      {isSql && onChangeParallelSql && (
        <div className="space-y-1.5 rounded-md border border-indigo-200/80 bg-white p-2.5">
          <div className="font-medium text-slate-800">Mode Restore SQL:</div>
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="radio"
              name={`sql-mode-${fileName || 'restore'}`}
              className="mt-0.5"
              disabled={disabled}
              checked={!parallelSql}
              onChange={() => onChangeParallelSql(false)}
            />
            <span>
              <strong>Standard + Session Tuning (Aman)</strong> — 1 koneksi <code>psql</code> dengan{' '}
              <code>synchronous_commit=off</code>, <code>maintenance_work_mem</code> besar, dan paralel{' '}
              <code>CREATE INDEX</code> ({effectiveJobs} worker).
            </span>
          </label>
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="radio"
              name={`sql-mode-${fileName || 'restore'}`}
              className="mt-0.5"
              disabled={disabled}
              checked={parallelSql}
              onChange={() => onChangeParallelSql(true)}
            />
            <span>
              <strong>Parallel SQL Splitter (Maksimal — Multi-koneksi)</strong> — memecah blok{' '}
              <code>COPY</code> standar <code>pg_dump</code> ke <strong>{effectiveJobs} koneksi paralel</strong>{' '}
              + Session Tuning (otomatis fallback ke Standard jika format SQL bukan standar <code>pg_dump</code>).
            </span>
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="number"
          min={1}
          max={hostCores}
          disabled={disabled}
          value={effectiveJobs}
          onChange={(e) => {
            const parsed = parseInt(e.target.value, 10)
            if (!Number.isFinite(parsed) || parsed < 1) {
              onChange(1)
            } else if (parsed >= hostCores) {
              onChange(0) // 0 = all host cores
            } else {
              onChange(parsed)
            }
          }}
          className="w-20 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-mono text-xs text-slate-800 disabled:opacity-60"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(1)}
            className={`rounded border px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50 ${
              effectiveJobs === 1
                ? 'border-indigo-400 bg-indigo-100 text-indigo-800'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            1 core
          </button>
          {hostCores >= 4 && halfCores > 1 && halfCores < hostCores && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(halfCores)}
              className={`rounded border px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50 ${
                effectiveJobs === halfCores
                  ? 'border-indigo-400 bg-indigo-100 text-indigo-800'
                  : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {halfCores} cores (50%)
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(0)}
            className={`rounded border px-2 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50 ${
              effectiveJobs === hostCores
                ? 'border-indigo-400 bg-indigo-100 text-indigo-800'
                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            All ({hostCores} cores)
          </button>
        </div>
      </div>
      <p className="text-[11px] text-slate-500">
        Default menggunakan semua core yang tersedia ({hostCores} core) untuk mempercepat restore. Kurangi jika server sedang dipakai production.
      </p>
    </div>
  )
}

export function RestoreIndexOptions({
  value,
  disabled,
  onChange,
}: {
  value: IndexSkipState
  disabled?: boolean
  onChange: (next: IndexSkipState) => void
}) {
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-700">
      <div className="font-semibold text-slate-800">Indexing Options (Opsional)</div>
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          className="mt-0.5"
          disabled={disabled || value.skipUniqueIndexes}
          checked={value.skipIndexes || value.skipUniqueIndexes}
          onChange={(e) =>
            onChange({
              skipIndexes: e.target.checked,
              skipUniqueIndexes: value.skipUniqueIndexes,
            })
          }
        />
        <span>
          <strong>Skip regular indexes (<code>CREATE INDEX</code>)</strong> — mempercepat restore dengan melewati pembuatan index non-unique; <code>PRIMARY KEY</code> &amp; <code>UNIQUE INDEX</code> tetap dibuat.
        </span>
      </label>
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          className="mt-0.5"
          disabled={disabled}
          checked={value.skipUniqueIndexes}
          onChange={(e) =>
            onChange({
              skipIndexes: e.target.checked ? true : value.skipIndexes,
              skipUniqueIndexes: e.target.checked,
            })
          }
        />
        <span>
          <strong>Skip ALL indexes (termasuk <code>UNIQUE INDEX</code>)</strong> — paling cepat; melewati seluruh <code>CREATE INDEX</code> &amp; <code>CREATE UNIQUE INDEX</code> (<code>PRIMARY KEY</code> &amp; <code>CONSTRAINT</code> tetap dibuat).
        </span>
      </label>
    </div>
  )
}
