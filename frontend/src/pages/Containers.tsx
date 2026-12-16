import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Loader2, Play, RefreshCw, RotateCw, Square, Terminal } from 'lucide-react'
import { api } from '../api/client'
import type { ContainerSummary } from '../types'
import { Modal, StatusBadge } from '../components/UI'

export function Containers({ notify }: { notify: (msg: string, type?: 'success' | 'error') => void }) {
  const [containers, setContainers] = useState<ContainerSummary[]>([])
  const [onlyManaged, setOnlyManaged] = useState(true)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [logModal, setLogModal] = useState<{ id: string; name: string; logs: string } | null>(null)
  const [logAutoRefresh, setLogAutoRefresh] = useState(true)
  const logPreRef = useRef<HTMLPreElement | null>(null)
  const [confirmAction, setConfirmAction] = useState<{
    id: string
    name: string
    role: string
    action: 'stop' | 'restart'
  } | null>(null)

  const load = async () => {
    setLoading(true)
    try {
      setContainers(await api.listContainers(onlyManaged))
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed loading containers', 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [onlyManaged])

  const act = async (id: string, action: 'start' | 'stop' | 'restart') => {
    setBusyId(id)
    try {
      if (action === 'start') await api.startContainer(id)
      if (action === 'stop') await api.stopContainer(id)
      if (action === 'restart') await api.restartContainer(id)
      notify(`Container ${action} succeeded`)
      load()
    } catch (err) {
      notify(err instanceof Error ? err.message : `Failed to ${action}`, 'error')
    } finally {
      setBusyId(null)
    }
  }

  const refreshModalLogs = async (id: string) => {
    try {
      const res = await api.containerLogs(id, 250)
      setLogModal((prev) => (prev && prev.id === id ? { ...prev, logs: res.logs } : prev))
    } catch {
      // ignore transient poll errors while modal is open
    }
  }

  const openLogs = async (c: ContainerSummary) => {
    const name = c.Names?.[0]?.replace(/^\//, '') || c.Id.slice(0, 12)
    try {
      const res = await api.containerLogs(c.Id, 250)
      setLogModal({ id: c.Id, name, logs: res.logs })
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed reading logs', 'error')
    }
  }

  useEffect(() => {
    if (!logModal?.id || !logAutoRefresh) return
    const timer = setInterval(() => {
      refreshModalLogs(logModal.id)
    }, 2000)
    return () => clearInterval(timer)
  }, [logModal?.id, logAutoRefresh])

  useEffect(() => {
    if (logAutoRefresh && logPreRef.current) {
      logPreRef.current.scrollTop = logPreRef.current.scrollHeight
    }
  }, [logModal?.logs, logAutoRefresh])
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Containers</h1>
          <p className="text-sm text-slate-500">Inspect and control Docker containers (Odoo, PostgreSQL, Nginx)</p>
        </div>
        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input type="checkbox" checked={onlyManaged} onChange={(e) => setOnlyManaged(e.target.checked)} />
            RunOdoo managed only
          </label>
          <button
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Name</th>
                <th className="px-5 py-3">Image</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">State</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {containers.map((c) => {
                const name = c.Names?.[0]?.replace(/^\//, '') || c.Id.slice(0, 12)
                return (
                  <tr key={c.Id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-900">{name}</td>
                    <td className="px-5 py-3 text-xs text-slate-600">{c.Image}</td>
                    <td className="px-5 py-3 text-xs">
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">
                        {c.Labels?.['runodoo.role'] || 'external'}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      <StatusBadge status={c.State} />
                    </td>
                    <td className="px-5 py-3 text-right space-x-1">
                      {busyId === c.Id ? (
                        <span className="inline-flex items-center gap-1 text-xs text-[#714B67]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Working...
                        </span>
                      ) : (
                        <>
                          <button title="Logs" onClick={() => openLogs(c)} className="rounded p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer">
                            <Terminal className="h-4 w-4" />
                          </button>
                          {c.State !== 'running' ? (
                            <button title="Start" onClick={() => act(c.Id, 'start')} className="rounded p-1.5 text-emerald-600 hover:bg-emerald-50 cursor-pointer">
                              <Play className="h-4 w-4" />
                            </button>
                          ) : (
                            <button
                              title="Stop"
                              onClick={() =>
                                setConfirmAction({
                                  id: c.Id,
                                  name,
                                  role: c.Labels?.['runodoo.role'] || 'external',
                                  action: 'stop',
                                })
                              }
                              className="rounded p-1.5 text-amber-600 hover:bg-amber-50 cursor-pointer"
                            >
                              <Square className="h-4 w-4" />
                            </button>
                          )}
                          <button
                            title="Restart"
                            onClick={() =>
                              setConfirmAction({
                                id: c.Id,
                                name,
                                role: c.Labels?.['runodoo.role'] || 'external',
                                action: 'restart',
                              })
                            }
                            className="rounded p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            <RotateCw className="h-4 w-4" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                )
              })}
              {containers.length === 0 && !loading && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                    No containers found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={!!logModal} onClose={() => setLogModal(null)} title={`Logs: ${logModal?.name}`} maxWidth="max-w-4xl">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={logAutoRefresh}
                onChange={(e) => setLogAutoRefresh(e.target.checked)}
              />
              <span>Auto-refresh (2s)</span>
            </label>
            {logModal && (
              <button
                type="button"
                onClick={() => refreshModalLogs(logModal.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
            )}
          </div>
          <pre
            ref={logPreRef}
            className="max-h-[65vh] overflow-auto rounded-lg bg-slate-950 p-4 font-mono text-xs text-emerald-300 whitespace-pre-wrap"
          >
            {logModal?.logs || 'No logs.'}
          </pre>
        </div>
      </Modal>

      <Modal
        open={!!confirmAction}
        onClose={() => setConfirmAction(null)}
        title={confirmAction?.action === 'stop' ? `Stop Container "${confirmAction.name}"?` : `Restart Container "${confirmAction?.name}"?`}
      >
        {confirmAction && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <div className="space-y-1">
                <p>
                  Anda akan melakukan <strong>{confirmAction.action.toUpperCase()}</strong> pada container{' '}
                  <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">{confirmAction.name}</code> (role:{' '}
                  <strong>{confirmAction.role}</strong>).
                </p>
                {confirmAction.role === 'postgres-shared' && (
                  <p>
                    <strong>Perhatian:</strong> Container ini dipakai bersama oleh semua Odoo instance mode{' '}
                    <em>shared</em>. Menghentikan atau me-restart container ini akan memutus koneksi database seluruh
                    shared instance.
                  </p>
                )}
                {(confirmAction.role === 'proxy' || confirmAction.role === 'nginx') && (
                  <p>
                    <strong>Perhatian:</strong> Container reverse proxy ini melayani akses domain/SSL ke panel dan
                    instance Odoo.
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = confirmAction
                  setConfirmAction(null)
                  act(target.id, target.action)
                }}
                className={`rounded-lg px-4 py-2 text-sm font-semibold text-white cursor-pointer ${
                  confirmAction.action === 'stop'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-[#714B67] hover:bg-[#5c3c54]'
                }`}
              >
                {confirmAction.action === 'stop' ? 'Confirm Stop' : 'Confirm Restart'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
