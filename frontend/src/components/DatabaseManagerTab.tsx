import React, { useEffect, useRef, useState } from 'react'
import {
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react'
import { api } from '../api/client'
import type { DomainConfig, OdooInstance, PGAdminStatus, PanelSettings, StackInstallProgress } from '../types'
import { StatusBadge } from './UI'
import { copyToClipboard } from '../utils/clipboard'

function resolveServiceUrl(raw: string): string {
  if (!raw) return ''
  if (raw.startsWith(':')) {
    return `http://${window.location.hostname}${raw}`
  }
  return raw.replace(/^(https?:\/\/)+/i, (m) =>
    m.toLowerCase().startsWith('https') ? 'https://' : 'http://'
  )
}

export function DatabaseManagerTab({
  instance,
  settings,
  notify,
}: {
  instance: OdooInstance
  settings: PanelSettings | null
  notify: (msg: string, type?: 'success' | 'error') => void
}) {
  const [status, setStatus] = useState<PGAdminStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)

  // Install form state
  const [instExposePort, setInstExposePort] = useState(true)
  const [instPort, setInstPort] = useState('5050')
  const [instRootSub, setInstRootSub] = useState(!!settings?.rootDomain)
  const [instCustomDomain, setInstCustomDomain] = useState('')
  const [instEmail, setInstEmail] = useState('admin@runodoo.com')
  const [instPass, setInstPass] = useState('')
  const [installLog, setInstallLog] = useState('')
  const [installProgress, setInstallProgress] = useState<StackInstallProgress | null>(null)
  const installLogRef = useRef<HTMLPreElement | null>(null)

  // Config edit state
  const [exposePort, setExposePort] = useState(true)
  const [httpPort, setHttpPort] = useState('5050')
  const [useRootSub, setUseRootSub] = useState(false)
  const [newDomain, setNewDomain] = useState('')

  // Account edit state
  const [accEmail, setAccEmail] = useState('admin@runodoo.com')
  const [accPass, setAccPass] = useState('')
  const [showPass, setShowPass] = useState(false)

  const syncForm = (st: PGAdminStatus) => {
    setExposePort(st.config.exposePort)
    setHttpPort(String(st.config.httpPort || 5050))
    setInstPort(String(st.config.httpPort || 5050))
    setUseRootSub(st.config.useRootSubdomain)
    setAccEmail(st.config.email || 'admin@runodoo.com')
    setAccPass(st.config.password || '')
  }

  const load = async () => {
    setLoading(true)
    try {
      const [res, prog] = await Promise.all([
        api.pgadminStatus(instance.id),
        api.pgadminInstallStatus(instance.id).catch(() => null),
      ])
      setStatus(res)
      syncForm(res)
      if (prog && prog.status !== 'idle') {
        setInstallProgress(prog)
        setInstallLog(prog.logs || '')
      } else {
        setInstallProgress(null)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed loading pgAdmin status', 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [instance.id])

  // Auto-poll pgAdmin HTTP readiness while container is running but still warming up
  useEffect(() => {
    if (!status?.config.installed || status.containerStatus !== 'running' || status.ready !== false) return
    let active = true
    const timer = setInterval(async () => {
      try {
        const res = await api.pgadminStatus(instance.id)
        if (!active) return
        setStatus(res)
        if (res.ready !== false || res.containerStatus !== 'running') {
          clearInterval(timer)
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 3000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [instance.id, status?.config.installed, status?.containerStatus, status?.ready])

  useEffect(() => {
    if (installProgress?.status !== 'deploying') return
    let active = true
    const timer = setInterval(async () => {
      try {
        const prog = await api.pgadminInstallStatus(instance.id)
        if (!active) return
        setInstallProgress(prog)
        setInstallLog(prog.logs || '')
        if (prog.status !== 'deploying') {
          clearInterval(timer)
          if (prog.status === 'done') {
            notify(`pgAdmin 4 deployed for ${instance.name}!`)
            await load()
          } else if (prog.status === 'failed') {
            notify(prog.error || 'Failed deploying pgAdmin', 'error')
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }, 1500)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [installProgress?.status, instance.id])

  useEffect(() => {
    if (installLogRef.current) {
      installLogRef.current.scrollTop = installLogRef.current.scrollHeight
    }
  }, [installLog])

  const handleInstall = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy('install')
    setInstallLog('')
    try {
      const domains: DomainConfig[] = instCustomDomain.trim()
        ? [{ domain: instCustomDomain.trim(), hasSsl: false, forceHttps: false }]
        : []
      const prog = await api.pgadminInstallAsync(instance.id, {
        exposePort: instExposePort,
        httpPort: parseInt(instPort, 10) || 5050,
        useRootSubdomain: instRootSub && !!settings?.rootDomain,
        domains,
        email: instEmail.trim() || 'admin@runodoo.com',
        password: instPass.trim(),
      })
      setInstallProgress(prog)
      setInstallLog(prog.logs || '')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed deploying pgAdmin', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy('config')
    try {
      const res = await api.pgadminUpdateConfig(instance.id, {
        exposePort,
        httpPort: parseInt(httpPort, 10) || 5050,
        useRootSubdomain: useRootSub,
      })
      setStatus(res)
      syncForm(res)
      notify('pgAdmin network & domain settings saved!')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed updating pgAdmin config', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy('account')
    try {
      const res = await api.pgadminUpdateAccount(instance.id, accEmail.trim(), accPass)
      setStatus(res)
      syncForm(res)
      notify('pgAdmin login credentials updated!')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed updating credentials', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!status || !newDomain.trim()) return
    const next = [
      ...(status.config.domains || []),
      { domain: newDomain.trim(), hasSsl: false, forceHttps: false },
    ]
    setBusy('domain-add')
    try {
      const res = await api.pgadminUpdateConfig(instance.id, { domains: next })
      setStatus(res)
      setNewDomain('')
      notify('Custom domain added to pgAdmin!')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed adding domain', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleRemoveDomain = async (domain: string) => {
    if (!status) return
    const next = (status.config.domains || []).filter((d) => d.domain !== domain)
    setBusy(`domain-del:${domain}`)
    try {
      const res = await api.pgadminUpdateConfig(instance.id, { domains: next })
      setStatus(res)
      notify(`Domain ${domain} removed`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed removing domain', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleIssueSSL = async (domain: string) => {
    setBusy(`ssl:${domain}`)
    try {
      const res = await api.pgadminIssueSSL(instance.id, domain)
      setStatus(res)
      notify(`SSL certificate issued for ${domain}!`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'SSL issuance failed', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleControl = async (action: 'start' | 'stop' | 'restart') => {
    setBusy(`ctrl:${action}`)
    try {
      const res = await api.pgadminControl(instance.id, action)
      setStatus(res)
      notify(`pgAdmin ${action} completed`)
    } catch (err) {
      notify(err instanceof Error ? err.message : `Failed to ${action} pgAdmin`, 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleResync = async () => {
    setBusy('resync')
    try {
      const res = await api.pgadminResync(instance.id)
      setStatus(res)
      syncForm(res)
      notify('pgAdmin configuration, server list & Nginx resynced!')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Resync failed', 'error')
    } finally {
      setBusy(null)
    }
  }

  const handleUninstall = async () => {
    if (!confirm(`Uninstall pgAdmin for "${instance.name}"? Container and pgAdmin settings will be removed.`)) return
    setBusy('uninstall')
    try {
      const res = await api.pgadminUninstall(instance.id, true)
      setStatus(res)
      setInstallProgress(null)
      setInstallLog('')
      notify('pgAdmin uninstalled')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Uninstall failed', 'error')
    } finally {
      setBusy(null)
    }
  }

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading Manager Database (pgAdmin)...
      </div>
    )
  }

  const installed = !!status?.config.installed
  const primaryHref = resolveServiceUrl(status?.primaryUrl || '')
  const isShared = status?.shared ?? instance.dbMode === 'shared'
  const rootSubdomainHost = settings?.rootDomain
    ? isShared
      ? `pgadmin.${settings.rootDomain}`
      : `pgadmin.${instance.name}.${settings.rootDomain}`
    : ''

  const isInstalling = busy === 'install' || installProgress?.status === 'deploying'

  if (!installed) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-purple-100 p-2.5 text-[#714B67]">
            <Database className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">
                {isShared ? 'Deploy Shared pgAdmin 4' : `Deploy pgAdmin 4 for ${instance.name}`}
              </h3>
              {isShared && (
                <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[11px] font-semibold text-[#714B67]">
                  Shared PostgreSQL
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {isShared
                ? 'This instance uses Shared PostgreSQL. One shared pgAdmin container serves all Shared PostgreSQL instances (deploy once).'
                : `Deploy a dedicated pgAdmin 4 instance for this app. Connection to PostgreSQL (${instance.dbContainerName}) is automatically configured via servers.json.`}
            </p>
          </div>
        </div>

        <form onSubmit={handleInstall} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">pgAdmin Login Email</label>
              <input
                type="email"
                required
                value={instEmail}
                onChange={(e) => setInstEmail(e.target.value)}
                placeholder="admin@runodoo.com"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                pgAdmin Password <span className="text-slate-400 font-normal">(blank = auto-generate)</span>
              </label>
              <input
                type="text"
                value={instPass}
                onChange={(e) => setInstPass(e.target.value)}
                placeholder="Auto-generated if empty"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={instExposePort}
                  onChange={(e) => setInstExposePort(e.target.checked)}
                  className="accent-[#714B67]"
                />
                Expose Host Port
              </label>
              {instExposePort && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-500">Port:</span>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={instPort}
                    onChange={(e) => setInstPort(e.target.value)}
                    className="w-24 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-mono"
                  />
                </div>
              )}
            </div>

            {rootSubdomainHost && (
              <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={instRootSub}
                  onChange={(e) => setInstRootSub(e.target.checked)}
                  className="accent-[#714B67]"
                />
                <span>
                  Enable Root Subdomain: <code className="rounded bg-white px-1.5 py-0.5 border border-slate-200">{rootSubdomainHost}</code>
                </span>
              </label>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Custom Domain (opsional)</label>
              <input
                type="text"
                value={instCustomDomain}
                onChange={(e) => setInstCustomDomain(e.target.value)}
                placeholder="e.g. db.example.com"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
          </div>

          {installProgress?.status === 'failed' && installProgress.error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <strong>Deploy failed:</strong> {installProgress.error}
            </div>
          )}

          {installLog && (
            <pre
              ref={installLogRef}
              className="max-h-56 overflow-y-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-slate-200 whitespace-pre-wrap"
            >
              {installLog}
            </pre>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy !== null || isInstalling}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {isInstalling ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              {isInstalling ? 'Deploying pgAdmin...' : 'Deploy pgAdmin'}
            </button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Status & Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-purple-100 p-2 text-[#714B67]">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">pgAdmin 4 ({status.config.containerName})</h3>
                {status.containerStatus === 'running' && status.ready === false ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                    <Loader2 className="h-3 w-3 animate-spin" /> Starting...
                  </span>
                ) : (
                  <StatusBadge status={status.containerStatus} />
                )}
                {isShared && (
                  <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-[#714B67]">
                    Shared PostgreSQL
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Pre-configured PostgreSQL: <code>{status.dbHost}:5432</code> (user: <code>{status.dbUser}</code>)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {primaryHref && status.containerStatus === 'running' && (
              status.ready === false ? (
                <button
                  type="button"
                  disabled
                  title="pgAdmin is still starting up and initializing"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67]/60 px-3.5 py-1.5 text-xs font-semibold text-white cursor-not-allowed"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Starting...
                </button>
              ) : (
                <a
                  href={primaryHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#5c3c54]"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open pgAdmin
                </a>
              )
            )}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleControl(status.containerStatus === 'running' ? 'stop' : 'start')}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              {status.containerStatus === 'running' ? (
                <>
                  <Square className="h-3.5 w-3.5" /> Stop
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" /> Start
                </>
              )}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleControl('restart')}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              <RotateCw className="h-3.5 w-3.5" /> Restart
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleResync}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              {busy === 'resync' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {busy === 'resync' ? 'Resyncing...' : 'Resync'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={load}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleUninstall}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-60 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" /> Uninstall
            </button>
          </div>
        </div>
        {status.containerStatus === 'running' && status.ready === false && (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin mt-0.5 text-amber-600" />
            <div>
              <strong>pgAdmin is still starting up and initializing.</strong> First boot usually takes 15–30 seconds before it can accept connections. This page checks automatically and will unlock <strong>Open pgAdmin</strong> as soon as it is ready.
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Login Credentials */}
        <form onSubmit={handleSaveAccount} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <KeyRound className="h-4 w-4 text-[#714B67]" /> pgAdmin Login Credentials
          </div>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
              <div className="flex gap-1.5">
                <input
                  type="email"
                  required
                  value={accEmail}
                  onChange={(e) => setAccEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(accEmail)
                    notify(ok ? 'Email copied!' : 'Failed to copy email', ok ? 'success' : 'error')
                  }}
                  className="rounded-lg border border-slate-300 px-2.5 text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
              <div className="flex gap-1.5">
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={accPass}
                  onChange={(e) => setAccPass(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="rounded-lg border border-slate-300 px-2.5 text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  {showPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(accPass)
                    notify(ok ? 'Password copied!' : 'Failed to copy password', ok ? 'success' : 'error')
                  }}
                  className="rounded-lg border border-slate-300 px-2.5 text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {busy === 'account' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Update Credentials
            </button>
          </div>
        </form>

        {/* Port & Root Subdomain */}
        <form onSubmit={handleSaveConfig} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Globe className="h-4 w-4 text-[#714B67]" /> Port &amp; Subdomain Access
          </div>
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={exposePort}
                  onChange={(e) => setExposePort(e.target.checked)}
                  className="accent-[#714B67]"
                />
                Expose Host Port
              </label>
              <input
                type="number"
                min={1024}
                max={65535}
                disabled={!exposePort}
                value={httpPort}
                onChange={(e) => setHttpPort(e.target.value)}
                className="w-24 rounded border border-slate-300 px-2.5 py-1 font-mono disabled:opacity-50"
              />
            </div>

            {rootSubdomainHost && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useRootSub}
                    onChange={(e) => setUseRootSub(e.target.checked)}
                    className="accent-[#714B67]"
                  />
                  <span>
                    <code>{rootSubdomainHost}</code>
                  </span>
                </label>
                {status.config.useRootSubdomain && (
                  status.config.rootSubdomainSsl ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                      <ShieldCheck className="h-3.5 w-3.5" /> SSL Active
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => handleIssueSSL(rootSubdomainHost)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Enable SSL
                    </button>
                  )
                )}
              </div>
            )}
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {busy === 'config' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save Network Settings
            </button>
          </div>
        </form>
      </div>

      {/* Custom Domains */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="text-sm font-semibold text-slate-900">Custom Domains</div>
        <form onSubmit={handleAddDomain} className="flex gap-2">
          <input
            type="text"
            value={newDomain}
            onChange={(e) => setNewDomain(e.target.value)}
            placeholder="e.g. pgadmin.example.com"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
          />
          <button
            type="submit"
            disabled={busy !== null || !newDomain.trim()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#714B67] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> Add Domain
          </button>
        </form>
        <div className="divide-y divide-slate-100 text-xs">
          {(status.config.domains || []).map((d) => (
            <div key={d.domain} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="flex items-center gap-2">
                <a
                  href={`${d.hasSsl ? 'https' : 'http'}://${d.domain}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-[#714B67] hover:underline"
                >
                  {d.domain}
                </a>
                {d.hasSsl && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                    <ShieldCheck className="h-3 w-3" /> SSL
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!d.hasSsl && (
                  <button
                    type="button"
                    disabled={busy !== null || d.domain.trim().toLowerCase().endsWith('.local')}
                    title={d.domain.trim().toLowerCase().endsWith('.local') ? 'SSL is not supported for .local domains (HTTP only)' : undefined}
                    onClick={() => handleIssueSSL(d.domain)}
                    className="rounded border border-slate-300 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    {busy === `ssl:${d.domain}` ? 'Issuing...' : 'Issue SSL'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => handleRemoveDomain(d.domain)}
                  className="rounded border border-rose-200 px-2.5 py-1 font-medium text-rose-600 hover:bg-rose-50 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
          {(status.config.domains || []).length === 0 && (
            <div className="py-2 text-slate-400">No custom domains configured.</div>
          )}
        </div>
      </div>
    </div>
  )
}
