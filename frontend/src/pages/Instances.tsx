import React, { useEffect, useState } from 'react'
import { ExternalLink, Loader2, Play, Plus, RefreshCw, RotateCw, Square, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import type { AddonRepo, DBMode, OdooInstance, OdooVersion, OdooVersionInfo } from '../types'
import { Modal, StatusBadge } from '../components/UI'

export function Instances({
  onSelectInstance,
  notify,
}: {
  onSelectInstance: (id: string) => void
  notify: (msg: string, type?: 'success' | 'error') => void
}) {
  const [instances, setInstances] = useState<OdooInstance[]>([])
  const [versions, setVersions] = useState<OdooVersionInfo[]>([])
  const [addons, setAddons] = useState<AddonRepo[]>([])
  const [loading, setLoading] = useState(true)
  const [showCreate, setShowCreate] = useState(false)
  const [creating, setCreating] = useState(false)
  const [cardBusy, setCardBusy] = useState<Record<string, string>>({})
  const [deleteTarget, setDeleteTarget] = useState<OdooInstance | null>(null)
  const [deleteData, setDeleteData] = useState(false)
  const [deleteDb, setDeleteDb] = useState(false)
  const [deleting, setDeleting] = useState(false)

  // Create form state
  const [name, setName] = useState('')
  const [version, setVersion] = useState<OdooVersion>('18')
  const [customImage, setCustomImage] = useState('')
  const [dbMode, setDbMode] = useState<DBMode>('shared')
  const [adminPassword, setAdminPassword] = useState('')
  const [exposePort, setExposePort] = useState(true)
  const [httpPort, setHttpPort] = useState('')
  const [useRootSubdomain, setUseRootSubdomain] = useState(true)
  const [customDomain, setCustomDomain] = useState('')
  const [selectedAddons, setSelectedAddons] = useState<string[]>([])

  const load = async () => {
    setLoading(true)
    try {
      const [insts, vers, ads] = await Promise.all([
        api.listInstances(),
        api.versions(),
        api.listAddons(),
      ])
      setInstances(Array.isArray(insts) ? insts : [])
      setVersions(Array.isArray(vers) ? vers : [])
      setAddons(Array.isArray(ads) ? ads : [])
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed loading instances', 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreating(true)
    try {
      const created = await api.createInstance({
        name,
        version,
        customImage: customImage || undefined,
        dbMode,
        adminPassword: adminPassword || undefined,
        exposePort,
        httpPort: httpPort ? parseInt(httpPort, 10) : 0,
        useRootSubdomain,
        customDomain: customDomain || undefined,
        addonRepoIds: selectedAddons,
      })
      notify(`Deployment started for "${created.name}"!`)
      setShowCreate(false)
      setName('')
      setCustomImage('')
      setAdminPassword('')
      setCustomDomain('')
      setSelectedAddons([])
      onSelectInstance(created.id)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed creating instance', 'error')
    } finally {
      setCreating(false)
    }
  }

  const doAction = async (e: React.MouseEvent, id: string, action: 'start' | 'stop' | 'restart') => {
    e.stopPropagation()
    setCardBusy((prev) => ({ ...prev, [id]: action }))
    try {
      if (action === 'start') await api.startInstance(id)
      if (action === 'stop') await api.stopInstance(id)
      if (action === 'restart') await api.restartInstance(id)
      notify(`Instance ${action} completed`)
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : `Failed to ${action}`, 'error')
    } finally {
      setCardBusy((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
  }

  const openDeleteModal = (e: React.MouseEvent, inst: OdooInstance) => {
    e.stopPropagation()
    setDeleteData(false)
    setDeleteDb(false)
    setDeleteTarget(inst)
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const inst = deleteTarget
    setDeleting(true)
    setCardBusy((prev) => ({ ...prev, [inst.id]: 'delete' }))
    try {
      await api.deleteInstance(inst.id, deleteData, deleteDb)
      notify(`Instance "${inst.name}" deleted`)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed', 'error')
    } finally {
      setDeleting(false)
      setCardBusy((prev) => {
        const next = { ...prev }
        delete next[inst.id]
        return next
      })
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Odoo Apps</h1>
          <p className="text-sm text-slate-500">
            Deploy and manage Odoo 17, 18, 19 &amp; 20 Community instances
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Install New Odoo
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {instances.map((inst) => (
          <div
            key={inst.id}
            onClick={() => onSelectInstance(inst.id)}
            className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-[#714B67]/50 hover:shadow-md cursor-pointer"
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-slate-900 group-hover:text-[#714B67]">
                    {inst.name}
                  </h3>
                  <p className="text-xs text-slate-500">{inst.image}</p>
                </div>
                <StatusBadge status={inst.status} />
              </div>

              <div className="mt-4 flex flex-wrap gap-1.5 text-xs">
                <span className="rounded-md bg-purple-50 px-2 py-0.5 font-medium text-[#714B67]">
                  Odoo {inst.version} Community
                </span>
                <span
                  className={`rounded-md px-2 py-0.5 font-medium ${
                    inst.dbMode === 'none'
                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {inst.dbMode === 'none' ? 'DB: Not Configured' : `DB: ${inst.dbMode}`}
                </span>
                {inst.exposePort ? (
                  <span className="rounded-md bg-sky-50 px-2 py-0.5 text-sky-700">
                    :{inst.httpPort}
                  </span>
                ) : (
                  <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-emerald-700">
                    Domain Only
                  </span>
                )}
                {inst.addonRepoIds?.length > 0 && (
                  <span className="rounded-md bg-amber-50 px-2 py-0.5 text-amber-700">
                    {inst.addonRepoIds.length} addon repo(s)
                  </span>
                )}
              </div>

              {inst.primaryUrl && (() => {
                const targetUrl = inst.primaryUrl.startsWith(':')
                  ? `http://${window.location.hostname}${inst.primaryUrl}`
                  : inst.primaryUrl.replace(/^(https?:\/\/)+/i, (m) => (m.toLowerCase().startsWith('https') ? 'https://' : 'http://'))
                return (
                  <div className="mt-3 text-xs text-slate-600 truncate">
                    URL:{' '}
                    <a
                      href={targetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        e.stopPropagation()
                        e.preventDefault()
                        window.open(targetUrl, '_blank', 'noopener,noreferrer')
                      }}
                      className="inline-flex items-center gap-1 font-medium text-indigo-600 hover:underline"
                    >
                      {targetUrl}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                )
              })()}
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3">
              <div className="flex items-center gap-1">
                {cardBusy[inst.id] ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#714B67] px-1.5 py-1">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {cardBusy[inst.id] === 'stop'
                      ? 'Stopping...'
                      : cardBusy[inst.id] === 'start'
                      ? 'Starting...'
                      : cardBusy[inst.id] === 'restart'
                      ? 'Restarting...'
                      : 'Deleting...'}
                  </span>
                ) : (
                  <>
                    {inst.status !== 'running' ? (
                      <button
                        title="Start"
                        onClick={(e) => doAction(e, inst.id, 'start')}
                        className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 cursor-pointer"
                      >
                        <Play className="h-4 w-4" />
                      </button>
                    ) : (
                      <button
                        title="Stop"
                        onClick={(e) => doAction(e, inst.id, 'stop')}
                        className="rounded-lg p-1.5 text-amber-600 hover:bg-amber-50 cursor-pointer"
                      >
                        <Square className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      title="Restart"
                      onClick={(e) => doAction(e, inst.id, 'restart')}
                      className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      <RotateCw className="h-4 w-4" />
                    </button>
                  </>
                )}
              </div>
              <button
                type="button"
                title="Delete"
                disabled={!!cardBusy[inst.id]}
                onClick={(e) => openDeleteModal(e, inst)}
                className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 disabled:opacity-40 cursor-pointer"
              >
                {cardBusy[inst.id] === 'delete' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        ))}
      </div>

      {instances.length === 0 && !loading && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <p className="text-sm font-medium text-slate-700">No Odoo instances deployed yet.</p>
          <p className="mt-1 text-xs text-slate-500">Click "Install New Odoo" to launch Odoo 17, 18, 19, or 20.</p>
        </div>
      )}

      <Modal open={showCreate} onClose={() => setShowCreate(false)} title="Install New Odoo Community Instance" maxWidth="max-w-2xl">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Instance Name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                placeholder="e.g. erp-prod"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#714B67] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Odoo Community Version *</label>
              <select
                value={version}
                onChange={(e) => setVersion(e.target.value as OdooVersion)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#714B67] focus:outline-none"
              >
                {(versions.length > 0
                  ? versions
                  : [
                      { version: '17', label: 'Odoo 17 Community (LTS)', defaultImage: 'odoo:17.0', status: 'stable' },
                      { version: '18', label: 'Odoo 18 Community', defaultImage: 'odoo:18.0', status: 'stable' },
                      { version: '19', label: 'Odoo 19 Community', defaultImage: 'odoo:19.0', status: 'stable' },
                      { version: '20', label: 'Odoo 20 Community', defaultImage: 'odoo:20.0', status: 'latest' },
                    ]
                ).map((v) => (
                  <option key={v.version} value={v.version}>
                    {v.label} ({v.defaultImage})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">PostgreSQL Mode</label>
              <select
                value={dbMode}
                onChange={(e) => setDbMode(e.target.value as DBMode)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#714B67] focus:outline-none"
              >
                <option value="shared">Shared PostgreSQL (Hemat RAM)</option>
                <option value="dedicated">Dedicated PostgreSQL Container (Isolasi Penuh)</option>
                <option value="none">None — Configure later in Databases tab</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Custom Docker Image (optional)</label>
              <input
                type="text"
                value={customImage}
                onChange={(e) => setCustomImage(e.target.value)}
                placeholder={`Default: odoo:${version}.0`}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#714B67] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Master Admin Password (optional)</label>
            <input
              type="text"
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              placeholder="Auto-generated if empty"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#714B67] focus:outline-none"
            />
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center gap-6">
              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input type="checkbox" checked={exposePort} onChange={(e) => setExposePort(e.target.checked)} />
                Expose Direct HTTP Port
              </label>
              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input type="checkbox" checked={useRootSubdomain} onChange={(e) => setUseRootSubdomain(e.target.checked)} />
                Attach Root Subdomain
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {exposePort && (
                <input
                  type="number"
                  value={httpPort}
                  onChange={(e) => setHttpPort(e.target.value)}
                  placeholder="Port (auto 8069+ if empty)"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                />
              )}
              <input
                type="text"
                value={customDomain}
                onChange={(e) => setCustomDomain(e.target.value)}
                placeholder="Custom domain (optional, e.g. erp.client.com)"
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
              />
            </div>
          </div>

          {addons.length > 0 && (
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-700">Attach Addons Repositories</label>
              <div className="flex flex-wrap gap-2">
                {addons.map((a) => {
                  const checked = selectedAddons.includes(a.id)
                  return (
                    <button
                      type="button"
                      key={a.id}
                      onClick={() =>
                        setSelectedAddons((prev) =>
                          checked ? prev.filter((x) => x !== a.id) : [...prev, a.id]
                        )
                      }
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                        checked
                          ? 'border-[#714B67] bg-purple-50 text-[#714B67]'
                          : 'border-slate-300 bg-white text-slate-600'
                      }`}
                    >
                      {a.name} ({a.modules.length} mods)
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-[#714B67] px-5 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {creating ? 'Starting Deployment...' : 'Deploy Odoo Instance'}
            </button>
          </div>
        </form>
      </Modal>
      <Modal
        open={!!deleteTarget}
        onClose={() => !deleting && setDeleteTarget(null)}
        title={`Delete "${deleteTarget?.name}"`}
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Apakah Anda yakin ingin menghapus instance Odoo{' '}
            <span className="font-semibold text-slate-900">{deleteTarget?.name}</span>?
            Container Odoo akan dihentikan dan dihapus.
          </p>

          <label className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-800 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={deleteData}
              disabled={deleting}
              onChange={(e) => setDeleteData(e.target.checked)}
            />
            <span>
              <strong>Hapus juga data persisten &amp; filestore di disk</strong> (tidak bisa dikembalikan).
            </span>
          </label>

          {deleteTarget && deleteTarget.dbMode !== 'none' && (
            <label className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-800 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={deleteDb}
                disabled={deleting}
                onChange={(e) => setDeleteDb(e.target.checked)}
              />
              <span>
                <strong>Hapus juga database PostgreSQL</strong>{' '}
                {deleteTarget.dbMode === 'dedicated'
                  ? '(container PostgreSQL dedicated & folder pgdata akan dihapus; jika tidak dicentang, container DB tetap dibiarkan berjalan).'
                  : `(semua database milik instance & role "${deleteTarget.dbUser || deleteTarget.name}" di Shared PostgreSQL akan di-drop; tidak bisa dikembalikan).`}
              </span>
            </label>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={confirmDelete}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
            >
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {deleting ? 'Deleting...' : 'Delete Instance'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
