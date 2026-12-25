import React, { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArchiveRestore,
  CheckCircle2,
  ChevronRight,
  Database,
  Download,
  File as FileIcon,
  Folder,
  FolderPlus,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react'
import { api, type UploadProgress } from '../api/client'
import type { FilestoreDBSummary, FilestoreEntry, FilestoreInspectResult } from '../types'
import { formatBytes, Modal } from './UI'

export function FilestoreTab({
  instanceId,
  instanceName,
  notify,
}: {
  instanceId: string
  instanceName: string
  notify: (msg: string, type?: 'success' | 'error') => void
}) {
  const [dbs, setDbs] = useState<FilestoreDBSummary[]>([])
  const [selectedDb, setSelectedDb] = useState('')
  const [curPath, setCurPath] = useState('')
  const [entries, setEntries] = useState<FilestoreEntry[]>([])
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<10 | 50 | 100>(10)
  const [loadingDbs, setLoadingDbs] = useState(true)
  const [loadingDir, setLoadingDir] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  // New folder modal
  const [showMkdir, setShowMkdir] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')

  // Regular file upload
  const fileUploadRef = useRef<HTMLInputElement | null>(null)
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null)

  // Auto-detect Restore Filestore modal
  const [showRestore, setShowRestore] = useState(false)
  const [restoreInspect, setRestoreInspect] = useState<FilestoreInspectResult | null>(null)
  const [restoreTargetDb, setRestoreTargetDb] = useState('')
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge')
  const [inspectProgress, setInspectProgress] = useState<UploadProgress | null>(null)

  const loadDatabases = async (preferredDb?: string) => {
    setLoadingDbs(true)
    try {
      const list = await api.filestoreDatabases(instanceId)
      setDbs(list)
      const target = preferredDb || selectedDb
      if (target && list.some((d) => d.name === target)) {
        setSelectedDb(target)
      } else if (list.length > 0) {
        setSelectedDb(list[0].name)
      } else {
        setSelectedDb('')
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed loading filestore list', 'error')
    } finally {
      setLoadingDbs(false)
    }
  }

  const loadDir = async (db: string, path: string) => {
    if (!db) {
      setEntries([])
      return
    }
    setLoadingDir(true)
    try {
      const res = await api.filestoreList(instanceId, db, path)
      setCurPath(res.path || '')
      setEntries(res.entries || [])
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed opening filestore directory', 'error')
      setEntries([])
    } finally {
      setLoadingDir(false)
    }
  }

  useEffect(() => {
    loadDatabases()
  }, [instanceId])

  useEffect(() => {
    if (selectedDb) {
      setCurPath('')
      setSearch('')
      loadDir(selectedDb, '')
    } else {
      setEntries([])
    }
  }, [selectedDb, instanceId])

  const activeDbInfo = dbs.find((d) => d.name === selectedDb)
  const filteredEntries = search.trim()
    ? entries.filter((e) => e.name.toLowerCase().includes(search.trim().toLowerCase()))
    : entries

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const startIdx = (safePage - 1) * pageSize
  const pagedEntries = filteredEntries.slice(startIdx, startIdx + pageSize)

  useEffect(() => {
    setPage(1)
  }, [selectedDb, curPath, search, pageSize])

  const breadcrumbs = curPath ? curPath.split('/').filter(Boolean) : []

  const handleMkdir = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedDb || !newFolderName.trim()) return
    setBusy('mkdir')
    try {
      await api.filestoreMkdir(instanceId, selectedDb, curPath, newFolderName.trim())
      notify(`Folder "${newFolderName.trim()}" created.`)
      setShowMkdir(false)
      setNewFolderName('')
      await loadDir(selectedDb, curPath)
      await loadDatabases(selectedDb)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed creating folder', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!selectedDb || !fileList || fileList.length === 0) return
    const files = Array.from(fileList)
    setBusy('upload')
    setUploadProgress({ loaded: 0, total: files.reduce((s, f) => s + f.size, 0), pct: 0, speedBps: 0, etaSeconds: 0 })
    try {
      const res = await api.filestoreUpload(instanceId, selectedDb, curPath, files, (p) => setUploadProgress(p))
      notify(`${res.uploaded} file(s) (${formatBytes(res.totalBytes)}) uploaded.`)
      await loadDir(selectedDb, curPath)
      await loadDatabases(selectedDb)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'File upload failed', 'error')
    } finally {
      setBusy(null)
      setUploadProgress(null)
      if (fileUploadRef.current) fileUploadRef.current.value = ''
    }
  }

  const handleDeleteEntry = async (entry: FilestoreEntry) => {
    if (!selectedDb) return
    const kind = entry.isDir ? 'folder and all its contents' : 'file'
    if (!confirm(`Delete ${kind} "${entry.name}" from filestore "${selectedDb}"?`)) return
    setBusy(`del:${entry.path}`)
    try {
      await api.filestoreDelete(instanceId, selectedDb, entry.path)
      notify(`"${entry.name}" deleted.`)
      await loadDir(selectedDb, curPath)
      await loadDatabases(selectedDb)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleDeleteWholeFilestore = async (dbName: string) => {
    if (!confirm(`Delete the ENTIRE filestore for database "${dbName}"? Odoo attachments for this database will be lost.`)) return
    setBusy(`del-db:${dbName}`)
    try {
      await api.filestoreDelete(instanceId, dbName, '')
      notify(`Filestore "${dbName}" deleted.`)
      await loadDatabases(dbName)
      if (selectedDb === dbName) {
        await loadDir(dbName, '')
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed deleting filestore', 'error')
    } finally {
      setBusy(null)
    }
  }

  const closeRestoreModal = async () => {
    if (busy === 'inspect' || busy === 'restore-apply') return
    if (restoreInspect?.stagingId) {
      api.filestoreDiscardStaging(instanceId, restoreInspect.stagingId).catch(() => {})
    }
    setShowRestore(false)
    setRestoreInspect(null)
    setInspectProgress(null)
    setRestoreMode('merge')
  }

  const handleInspectArchive = async (file: File | null) => {
    if (!file) return
    if (restoreInspect?.stagingId) {
      api.filestoreDiscardStaging(instanceId, restoreInspect.stagingId).catch(() => {})
    }
    setBusy('inspect')
    setRestoreInspect(null)
    setInspectProgress({ loaded: 0, total: file.size, pct: 0, speedBps: 0, etaSeconds: 0 })
    try {
      const res = await api.filestoreInspect(instanceId, file, (p) => setInspectProgress(p))
      setRestoreInspect(res)
      if (res.detectedDbName) {
        setRestoreTargetDb(res.detectedDbName)
      } else if (selectedDb) {
        setRestoreTargetDb(selectedDb)
      } else if (dbs.length > 0) {
        setRestoreTargetDb(dbs[0].name)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed reading filestore archive', 'error')
    } finally {
      setBusy(null)
      setInspectProgress(null)
    }
  }

  const handleFixPermissions = async (dbName = '') => {
    setBusy('fix-perm')
    try {
      const res = await api.filestoreFixPermissions(instanceId, dbName)
      notify(
        `Permissions fixed${dbName ? ` for "${dbName}"` : ''} (${res.dirsFixed.toLocaleString()} folder(s), ${res.filesFixed.toLocaleString()} file(s)).`
      )
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed fixing permissions', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleApplyRestore = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!restoreInspect || !restoreTargetDb.trim()) return
    const target = restoreTargetDb.trim()
    if (restoreMode === 'replace') {
      if (!confirm(`Replace mode will DELETE the existing filestore for "${target}" before extracting the new archive. Continue?`)) {
        return
      }
    }
    setBusy('restore-apply')
    try {
      const res = await api.filestoreRestoreApply(instanceId, restoreInspect.stagingId, target, restoreMode)
      notify(
        `Filestore "${res.targetDb}" restored (${res.restoredFiles.toLocaleString()} file(s), ${formatBytes(res.restoredBytes)}, ${res.mode} mode).`
      )
      setShowRestore(false)
      setRestoreInspect(null)
      setRestoreMode('merge')
      await loadDatabases(target)
      setSelectedDb(target)
      await loadDir(target, '')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed restoring filestore', 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      {/* Top Card: Database Filestore Selector & Restore Action */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <HardDrive className="h-4 w-4 text-[#714B67]" />
              Filestore Manager â€” {instanceName}
            </h3>
            <p className="text-xs text-slate-500">
              Manage Odoo attachments in <code>/var/lib/odoo/filestore/&lt;database&gt;/</code> or restore a filestore archive (<code>.zip</code> / <code>.tar.gz</code>) with auto-detection.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setRestoreTargetDb(selectedDb || dbs[0]?.name || '')
                setRestoreMode('merge')
                setRestoreInspect(null)
                setShowRestore(true)
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#5f3d57] cursor-pointer"
            >
              <ArchiveRestore className="h-3.5 w-3.5" /> Restore Filestore (Auto-Detect)
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleFixPermissions(selectedDb)}
              title="Fix filestore permissions (chmod/chown) so the Odoo container can read and write"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-60 cursor-pointer"
            >
              {busy === 'fix-perm' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              {busy === 'fix-perm' ? 'Fixing...' : 'Fix Permissions'}
            </button>
            <button
              type="button"
              onClick={() => loadDatabases(selectedDb)}
              disabled={loadingDbs}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingDbs ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>

        {/* DB cards */}
        {loadingDbs && dbs.length === 0 ? (
          <div className="flex items-center gap-2 text-xs text-slate-500 py-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading filestore database list...
          </div>
        ) : dbs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
            No databases or filestore folders found for this instance yet. Use the <strong>Restore Filestore</strong> button to upload a filestore archive.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {dbs.map((db) => {
              const isSelected = db.name === selectedDb
              return (
                <div
                  key={db.name}
                  onClick={() => setSelectedDb(db.name)}
                  className={`rounded-lg border p-3 transition cursor-pointer ${
                    isSelected
                      ? 'border-[#714B67] bg-purple-50/40 ring-1 ring-[#714B67]/20'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 truncate">
                        <Database className="h-3.5 w-3.5 shrink-0 text-[#714B67]" />
                        <span className="truncate">{db.name}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        <span>{formatBytes(db.sizeBytes)}</span>
                        <span>â€¢</span>
                        <span>{db.fileCount.toLocaleString()} files</span>
                        {!db.hasDb && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                            Orphan
                          </span>
                        )}
                        {!db.exists && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                            Empty
                          </span>
                        )}
                      </div>
                    </div>
                    {db.exists && (
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <a
                          href={api.filestoreDownloadUrl(instanceId, db.name, '')}
                          title={`Download seluruh filestore ${db.name} (.zip)`}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          title={`Delete entire filestore for ${db.name}`}
                          disabled={busy !== null}
                          onClick={() => handleDeleteWholeFilestore(db.name)}
                          className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* File Manager Explorer */}
      {selectedDb && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
            {/* Breadcrumb */}
            <div className="flex flex-wrap items-center gap-1 text-xs font-medium text-slate-700">
              <button
                type="button"
                onClick={() => loadDir(selectedDb, '')}
                className="rounded px-1.5 py-0.5 hover:bg-slate-200/70 text-[#714B67] font-semibold cursor-pointer"
              >
                filestore/{selectedDb}
              </button>
              {breadcrumbs.map((seg, idx) => {
                const targetPath = breadcrumbs.slice(0, idx + 1).join('/')
                return (
                  <React.Fragment key={targetPath}>
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                    <button
                      type="button"
                      onClick={() => loadDir(selectedDb, targetPath)}
                      className="rounded px-1.5 py-0.5 hover:bg-slate-200/70 font-mono cursor-pointer"
                    >
                      {seg}
                    </button>
                  </React.Fragment>
                )
              })}
            </div>

            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search in this folder..."
                  className="w-44 rounded-lg border border-slate-300 bg-white pl-8 pr-2.5 py-1.5 text-xs"
                />
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => {
                  setNewFolderName('')
                  setShowMkdir(true)
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <FolderPlus className="h-3.5 w-3.5" /> New Folder
              </button>
              <input
                ref={fileUploadRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => handleUploadFiles(e.target.files)}
              />
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => fileUploadRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" /> Upload Files
              </button>
              {activeDbInfo?.exists && (
                <a
                  href={api.filestoreDownloadUrl(instanceId, selectedDb, curPath)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" /> Download ZIP
                </a>
              )}
            </div>
          </div>

          {uploadProgress && (
            <div className="border-b border-slate-200 bg-indigo-50/60 px-4 py-2.5 space-y-1 text-xs">
              <div className="flex items-center justify-between font-medium text-indigo-900">
                <span>Uploading files...</span>
                <span className="font-mono">{uploadProgress.pct.toFixed(1)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-indigo-200">
                <div className="h-full bg-[#714B67] transition-all duration-150" style={{ width: `${uploadProgress.pct}%` }} />
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Name</th>
                  <th className="px-4 py-2.5">Size</th>
                  <th className="px-4 py-2.5">Modified</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {curPath && (
                  <tr
                    onClick={() => {
                      const parent = breadcrumbs.slice(0, -1).join('/')
                      loadDir(selectedDb, parent)
                    }}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td colSpan={4} className="px-4 py-2.5 font-mono text-slate-600">
                      .. (back to parent folder)
                    </td>
                  </tr>
                )}
                {loadingDir ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Loading folder contents...
                      </span>
                    </td>
                  </tr>
                ) : filteredEntries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                      {entries.length === 0
                        ? 'This filestore folder is empty.'
                        : 'No files or folders match your search.'}
                    </td>
                  </tr>
                ) : (
                  pagedEntries.map((entry) => (
                    <tr key={entry.path} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        {entry.isDir ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSearch('')
                              loadDir(selectedDb, entry.path)
                            }}
                            className="inline-flex items-center gap-2 font-mono font-semibold text-slate-800 hover:text-[#714B67] cursor-pointer"
                          >
                            <Folder className="h-4 w-4 text-amber-500 shrink-0" />
                            <span>{entry.name}</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-2 font-mono text-slate-700">
                            <FileIcon className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                            <span className="break-all">{entry.name}</span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-500">
                        {entry.isDir ? 'â€”' : formatBytes(entry.size)}
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">
                        {entry.modTime ? new Date(entry.modTime).toLocaleString() : 'â€”'}
                      </td>
                      <td className="px-4 py-2.5 text-right space-x-1">
                        <a
                          href={api.filestoreDownloadUrl(instanceId, selectedDb, entry.path)}
                          title={entry.isDir ? 'Download folder as ZIP' : 'Download file'}
                          className="inline-flex items-center rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => handleDeleteEntry(entry)}
                          title="Delete"
                          className="inline-flex items-center rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                        >
                          {busy === `del:${entry.path}` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {!loadingDir && filteredEntries.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-4 py-2.5 text-xs text-slate-600">
              <div className="flex items-center gap-2">
                <span>
                  Showing <strong>{startIdx + 1}</strong>–<strong>{Math.min(startIdx + pageSize, filteredEntries.length)}</strong> of{' '}
                  <strong>{filteredEntries.length.toLocaleString()}</strong> items
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5">
                  <span>Per page:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value) as 10 | 50 | 100)}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
                  >
                    <option value={10}>10</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                  >
                    Prev
                  </button>
                  <span className="px-2 font-mono text-[11px] text-slate-600">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* New Folder Modal */}
      <Modal open={showMkdir} onClose={() => setShowMkdir(false)} title="Create New Folder">
        <form onSubmit={handleMkdir} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Lokasi: <code>filestore/{selectedDb}{curPath ? `/${curPath}` : ''}</code>
            </label>
            <input
              type="text"
              required
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="Folder name (e.g. 0a)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowMkdir(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy === 'mkdir' || !newFolderName.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 cursor-pointer"
            >
              {busy === 'mkdir' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create Folder
            </button>
          </div>
        </form>
      </Modal>

      {/* Auto-Detect Restore Filestore Modal */}
      <Modal open={showRestore} onClose={closeRestoreModal} title="Restore Filestore (Auto-Detect)" maxWidth="max-w-lg">
        <form onSubmit={handleApplyRestore} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Upload Filestore Archive (<code>.zip</code>, <code>.tar.gz</code>, or <code>.tgz</code>)
            </label>
            <input
              type="file"
              accept=".zip,.tar.gz,.tgz"
              disabled={busy === 'inspect' || busy === 'restore-apply'}
              onChange={(e) => handleInspectArchive(e.target.files?.[0] || null)}
              className="w-full rounded-lg border border-slate-300 p-2 text-xs disabled:opacity-60"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              RunOdoo will automatically scan the archive to detect the Odoo filestore folder (<code>00/..ff/</code>) and database name.
            </p>
          </div>

          {inspectProgress && (
            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="flex items-center justify-between font-medium text-slate-700">
                <span>{inspectProgress.pct >= 100 ? 'Scanning archive contents...' : 'Uploading archive...'}</span>
                <span className="font-mono">{inspectProgress.pct.toFixed(1)}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                <div className="h-full bg-[#714B67] transition-all duration-150" style={{ width: `${inspectProgress.pct}%` }} />
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                {formatBytes(inspectProgress.loaded)} / {formatBytes(inspectProgress.total)}
              </div>
            </div>
          )}

          {restoreInspect && (
            <>
              <div
                className={`rounded-lg border p-3.5 space-y-2 text-xs ${
                  restoreInspect.isOdooFilestore
                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                    : 'border-amber-200 bg-amber-50/70 text-amber-900'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold">
                  {restoreInspect.isOdooFilestore ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                      <span>Odoo Filestore Auto-Detected</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-4 w-4 text-amber-600 shrink-0" />
                      <span>Hex Bucket Structure (00–ff) Not Detected</span>
                    </>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
                  <div>
                    Source in archive:{' '}
                    <code className="rounded bg-white/80 px-1 py-0.5 font-mono">
                      {restoreInspect.detectedPath ? `${restoreInspect.detectedPath}/` : '(archive root)'}
                    </code>
                  </div>
                  <div>
                    Detected DB:{' '}
                    <code className="rounded bg-white/80 px-1 py-0.5 font-mono">
                      {restoreInspect.detectedDbName || '(select manually)'}
                    </code>
                  </div>
                  <div>
                    File count: <strong>{restoreInspect.fileCount.toLocaleString()}</strong>
                    {restoreInspect.hexBuckets > 0 ? ` (${restoreInspect.hexBuckets} hex buckets)` : ''}
                  </div>
                  <div>
                    Uncompressed size: <strong>{formatBytes(restoreInspect.totalSize)}</strong>
                  </div>
                </div>
                {restoreInspect.sampleFiles && restoreInspect.sampleFiles.length > 0 && (
                  <div className="pt-1 text-[11px]">
                    <span className="opacity-75">Sample files: </span>
                    <span className="font-mono">{restoreInspect.sampleFiles.slice(0, 3).join(', ')}</span>
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Target Database</label>
                <input
                  type="text"
                  required
                  value={restoreTargetDb}
                  onChange={(e) => setRestoreTargetDb(e.target.value)}
                  placeholder="Target database name"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                {dbs.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-500">Select DB:</span>
                    {dbs.map((d) => (
                      <button
                        key={d.name}
                        type="button"
                        onClick={() => setRestoreTargetDb(d.name)}
                        className={`rounded border px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                          restoreTargetDb.trim() === d.name
                            ? 'border-[#714B67] bg-purple-50 text-[#714B67]'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {d.name}
                      </button>
                    ))}
                  </div>
                )}
                {restoreTargetDb.trim() && (
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    Will be saved to: <code className="rounded bg-slate-100 px-1 py-0.5 font-mono">/var/lib/odoo/filestore/{restoreTargetDb.trim()}/</code>
                  </p>
                )}
              </div>

              <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-700">
                <div className="font-semibold text-slate-800">Filestore Restore Mode:</div>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="filestore-restore-mode"
                    className="mt-0.5"
                    checked={restoreMode === 'merge'}
                    onChange={() => setRestoreMode('merge')}
                  />
                  <span>
                    <strong>Merge (Default — Safe)</strong> — merges new files and overwrites matching ones without deleting other existing files.
                  </span>
                </label>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="filestore-restore-mode"
                    className="mt-0.5"
                    checked={restoreMode === 'replace'}
                    onChange={() => setRestoreMode('replace')}
                  />
                  <span>
                    <strong>Replace</strong> — deletes the entire existing filestore for the target database and replaces it with the contents of this archive.
                  </span>
                </label>
              </div>
            </>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy === 'inspect' || busy === 'restore-apply'}
              onClick={closeRestoreModal}
              className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!restoreInspect || !restoreTargetDb.trim() || busy !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-xs font-semibold text-white hover:bg-[#5f3d57] disabled:opacity-50 cursor-pointer"
            >
              {busy === 'restore-apply' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy === 'restore-apply' ? 'Restoring Filestore...' : 'Confirm Restore Filestore'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
