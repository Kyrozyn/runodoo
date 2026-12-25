import React from 'react'
import { Database, FolderArchive, GitBranch, HardDrive, Loader2, Package } from 'lucide-react'
import type { BackupInspection } from '../types'
import { formatBytes } from './UI'

export type AddonConflictMode = 'overwrite' | 'skip' | 'copy'

export interface RestoreSelectionState {
  restoreDb: boolean
  restoreFilestore: boolean
  restoreAddons: boolean
  addonConflictMode: AddonConflictMode
}

export function RestoreAnalyzePanel({
  loading,
  error,
  inspection,
  selection,
  onChange,
  disabled,
}: {
  loading: boolean
  error?: string | null
  inspection: BackupInspection | null
  selection: RestoreSelectionState
  onChange: (next: RestoreSelectionState) => void
  disabled?: boolean
}) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600">
        <Loader2 className="h-4 w-4 animate-spin text-[#714B67]" />
        Analyzing backup archive (Database, Filestore, Addons)...
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
        Failed analyzing backup: {error}
      </div>
    )
  }

  if (!inspection) return null

  const modeLabel =
    inspection.backupMode === 'full'
      ? 'Full Backup (DB + Filestore + Addons)'
      : inspection.backupMode === 'standard'
        ? 'Standard Backup (DB + Filestore)'
        : inspection.backupMode === 'addons_only'
          ? 'Addons Only'
          : inspection.backupMode === 'filestore_only'
            ? 'Filestore Only'
            : 'Unknown Format'

  const anySelected = selection.restoreDb || selection.restoreFilestore || selection.restoreAddons

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-slate-800">Backup Analysis Results</div>
        <span
          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            inspection.backupMode === 'full'
              ? 'bg-[#714B67]/15 text-[#714B67]'
              : 'bg-slate-200 text-slate-700'
          }`}
        >
          {modeLabel}
        </span>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
        <span>Archive size: <strong className="text-slate-700">{formatBytes(inspection.sizeBytes)}</strong></span>
        {inspection.dbName && (
          <span>Source DB: <strong className="text-slate-700">{inspection.dbName}</strong></span>
        )}
        {inspection.odooVersion && (
          <span>Odoo: <strong className="text-slate-700">{inspection.odooVersion}</strong></span>
        )}
      </div>

      <div className="space-y-2 pt-1">
        <div className="text-[11px] font-medium text-slate-600">Select components to restore:</div>

        {/* Database */}
        <label
          className={`flex items-start gap-2.5 rounded-lg border p-2.5 transition ${
            !inspection.hasDb
              ? 'border-slate-200 bg-slate-100/70 opacity-60 cursor-not-allowed'
              : selection.restoreDb
                ? 'border-[#714B67]/50 bg-white cursor-pointer'
                : 'border-slate-200 bg-white/70 cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={disabled || !inspection.hasDb}
            checked={inspection.hasDb && selection.restoreDb}
            onChange={(e) => onChange({ ...selection, restoreDb: e.target.checked })}
          />
          <div className="flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                <Database className="h-3.5 w-3.5 text-[#714B67]" /> Database (PostgreSQL)
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {inspection.hasDb ? formatBytes(inspection.dbDumpSize) : 'Not found'}
              </span>
            </div>
            {inspection.hasDb && (
              <div className="text-[11px] text-slate-500">
                Will replace the selected Target Database Name.
              </div>
            )}
          </div>
        </label>

        {/* Filestore */}
        <label
          className={`flex items-start gap-2.5 rounded-lg border p-2.5 transition ${
            !inspection.hasFilestore
              ? 'border-slate-200 bg-slate-100/70 opacity-60 cursor-not-allowed'
              : selection.restoreFilestore
                ? 'border-[#714B67]/50 bg-white cursor-pointer'
                : 'border-slate-200 bg-white/70 cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={disabled || !inspection.hasFilestore}
            checked={inspection.hasFilestore && selection.restoreFilestore}
            onChange={(e) => onChange({ ...selection, restoreFilestore: e.target.checked })}
          />
          <div className="flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                <HardDrive className="h-3.5 w-3.5 text-[#714B67]" /> Filestore (Attachments)
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {inspection.hasFilestore
                  ? `${inspection.filestoreFiles} file(s) • ${formatBytes(inspection.filestoreSize)}`
                  : 'Not found'}
              </span>
            </div>
          </div>
        </label>

        {/* Addons */}
        <div
          className={`rounded-lg border p-2.5 transition ${
            !inspection.hasAddons
              ? 'border-slate-200 bg-slate-100/70 opacity-60'
              : selection.restoreAddons
                ? 'border-[#714B67]/50 bg-white'
                : 'border-slate-200 bg-white/70'
          }`}
        >
          <label
            className={`flex items-start gap-2.5 ${
              !inspection.hasAddons ? 'cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            <input
              type="checkbox"
              className="mt-0.5"
              disabled={disabled || !inspection.hasAddons}
              checked={inspection.hasAddons && selection.restoreAddons}
              onChange={(e) => onChange({ ...selection, restoreAddons: e.target.checked })}
            />
            <div className="flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                  <Package className="h-3.5 w-3.5 text-[#714B67]" /> Custom Addons
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  {inspection.hasAddons
                    ? `${inspection.addons.length} repo(s) • ${formatBytes(inspection.addonsSize)}`
                    : 'Not found'}
                </span>
              </div>
            </div>
          </label>

          {inspection.hasAddons && (
            <div className="mt-2 space-y-1 pl-6">
              {inspection.addons.map((a) => (
                <div key={a.name} className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    {a.hasGit ? <GitBranch className="h-3 w-3 text-emerald-600" /> : <FolderArchive className="h-3 w-3 text-slate-400" />}
                    <span className="font-mono">{a.name}</span>
                    {a.hasGit && <span className="rounded bg-emerald-50 px-1 text-[10px] text-emerald-700">.git</span>}
                    {a.alreadyExist && (
                      <span className="rounded bg-amber-100 px-1 text-[10px] text-amber-800">already exists</span>
                    )}
                  </span>
                  <span className="font-mono text-slate-400">
                    {a.fileCount} file • {formatBytes(a.sizeBytes)}
                  </span>
                </div>
              ))}

              {selection.restoreAddons && (
                <div className="pt-2">
                  <label className="mb-1 block text-[11px] font-medium text-slate-700">
                    If an addon repository/folder already exists:
                  </label>
                  <select
                    disabled={disabled}
                    value={selection.addonConflictMode}
                    onChange={(e) =>
                      onChange({ ...selection, addonConflictMode: e.target.value as AddonConflictMode })
                    }
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="overwrite">Overwrite existing folder &amp; attach</option>
                    <option value="skip">Skip existing, keep attached</option>
                    <option value="copy">Create new copy (with timestamp suffix) &amp; attach</option>
                  </select>
                  <p className="mt-1.5 text-[11px] text-amber-700">
                    Odoo will automatically redeploy after restore so addon volumes &amp; <code>addons_path</code> are mounted (brief downtime).
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {!anySelected && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
          Select at least 1 component (Database, Filestore, or Addons) to restore.
        </div>
      )}
    </div>
  )
}
