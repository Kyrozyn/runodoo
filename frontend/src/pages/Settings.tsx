import React, { useEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, Globe, Info, KeyRound, Loader2, Lock, Network, Play, RefreshCw, ScanSearch, ShieldAlert, ShieldCheck, Square, Terminal } from 'lucide-react'
import { api, clearToken, setToken } from '../api/client'
import ScanImportCard from '../components/ScanImportCard'
import { useAutoRefresh } from '../hooks/useAutoRefresh'
import type { MDNSStatus, PanelSettings } from '../types'
import { copyToClipboard } from '../utils/clipboard'

function computePanelDomain(root: string, sub: string): string {
  const cleanRoot = root.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0].replace(/^\.+|\.+$/g, '')
  if (!cleanRoot) return ''
  const cleanSub = sub.trim().toLowerCase().replace(/^\.+|\.+$/g, '')
  if (!cleanSub || cleanSub === '@') return cleanRoot
  return `${cleanSub}.${cleanRoot}`
}

export function Settings({ notify }: { notify: (msg: string, type?: 'success' | 'error') => void }) {
  const [tab, setTab] = useState<'domain' | 'security' | 'recovery' | 'about'>('domain')
  const [settings, setSettings] = useState<PanelSettings | null>(null)
  const [rootDomain, setRootDomain] = useState('')
  const [panelSubdomain, setPanelSubdomain] = useState('panel')
  const [email, setEmail] = useState('')
  const [forceHttps, setForceHttps] = useState(false)
  const [disableDirectPort, setDisableDirectPort] = useState(false)
  const [mdnsEnabled, setMdnsEnabled] = useState(false)
  const [mdnsStatus, setMdnsStatus] = useState<MDNSStatus | null>(null)
  const [showMdnsLogs, setShowMdnsLogs] = useState(false)
  const [mdnsLogs, setMdnsLogs] = useState('')
  const [mdnsLogAutoRefresh, setMdnsLogAutoRefresh] = useState(true)
  const mdnsLogPreRef = useRef<HTMLPreElement | null>(null)
  const [panelPort, setPanelPort] = useState('3000')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [rateLimitEnabled, setRateLimitEnabled] = useState(false)
  const [maxAttempts, setMaxAttempts] = useState('5')
  const [lockoutMinutes, setLockoutMinutes] = useState('10')
  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUri: string; qrDataUrl: string } | null>(null)
  const [totpCode, setTotpCode] = useState('')
  const [disable2faPass, setDisable2faPass] = useState('')
  const [disable2faCode, setDisable2faCode] = useState('')
  const [busyAction, setBusyAction] = useState<
    'save' | 'ssl' | 'nginx' | 'mdns' | 'port' | 'password' | 'security' | '2fa' | 'revoke' | null
  >(null)
  const busy = busyAction !== null
  const isLocalRoot = rootDomain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/^\.+|\.+$/g, '')
    .endsWith('.local')

  const load = async () => {
    try {
      const s = await api.getSettings()
      setSettings(s)
      setRootDomain(s.rootDomain || '')
      setPanelSubdomain(s.panelSubdomain || 'panel')
      setEmail(s.letsEncryptEmail || '')
      setForceHttps(s.panelForceHttps || false)
      setDisableDirectPort(s.disableDirectPort || false)
      setMdnsEnabled(s.mdnsEnabled || false)
      setPanelPort(s.panelPort || '3000')
      setRateLimitEnabled(s.loginRateLimitEnabled || false)
      setMaxAttempts(String(s.loginMaxAttempts || 5))
      setLockoutMinutes(String(s.loginLockoutMinutes || 10))
      api.mdnsStatus().then(setMdnsStatus).catch(() => {})
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed loading settings', 'error')
    }
  }

  useEffect(() => {
    load()
  }, [])

  useAutoRefresh(
    async () => {
      const [l, st] = await Promise.all([api.mdnsLogs(150), api.mdnsStatus()])
      setMdnsLogs(l.logs)
      setMdnsStatus(st)
      setMdnsEnabled(st.enabled)
    },
    2000,
    tab === 'domain' && showMdnsLogs && mdnsLogAutoRefresh
  )

  useEffect(() => {
    if (showMdnsLogs && mdnsLogAutoRefresh && mdnsLogPreRef.current) {
      mdnsLogPreRef.current.scrollTop = mdnsLogPreRef.current.scrollHeight
    }
  }, [mdnsLogs, showMdnsLogs, mdnsLogAutoRefresh])

  const runMdnsAction = async (action: 'start' | 'stop' | 'restart' | 'sync') => {
    setBusyAction('mdns')
    try {
      const st = await api.mdnsAction(action)
      setMdnsStatus(st)
      setMdnsEnabled(st.enabled)
      setSettings((prev) =>
        prev
          ? { ...prev, mdnsEnabled: st.enabled, mdnsRunning: st.running, mdnsHosts: st.hosts }
          : prev
      )
      const label =
        action === 'start'
          ? 'mDNS started!'
          : action === 'stop'
          ? 'mDNS stopped.'
          : action === 'restart'
          ? 'mDNS restarted!'
          : 'mDNS hosts synced!'
      notify(label)
      if (showMdnsLogs || action === 'start' || action === 'restart') {
        api.mdnsLogs(150).then((r) => setMdnsLogs(r.logs)).catch(() => {})
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : `Failed to ${action} mDNS`, 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const reloadOrRedirect = (s: PanelSettings) => {
    const targetDomain = computePanelDomain(s.rootDomain, s.panelSubdomain)
    const onTargetHost = targetDomain && window.location.hostname.toLowerCase() === targetDomain.toLowerCase()
    const onDirectPort = window.location.port !== ''

    setTimeout(() => {
      if (s.disableDirectPort && targetDomain && (!onTargetHost || onDirectPort)) {
        const proto = s.panelHasSsl ? 'https' : 'http'
        window.location.href = `${proto}://${targetDomain}${window.location.pathname}`
        return
      }
      if (s.panelForceHttps && s.panelHasSsl && targetDomain && window.location.protocol === 'http:') {
        window.location.href = `https://${targetDomain}${window.location.pathname}`
        return
      }
      window.location.reload()
    }, 700)
  }

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusyAction('save')
    try {
      const s = await api.updateSettings({
        rootDomain,
        panelSubdomain: isLocalRoot ? '@' : panelSubdomain,
        letsEncryptEmail: email,
        panelForceHttps: isLocalRoot ? false : forceHttps,
        disableDirectPort: rootDomain.trim() ? disableDirectPort : false,
        mdnsEnabled,
      })
      setSettings(s)
      setDisableDirectPort(s.disableDirectPort || false)
      notify('Settings saved and Nginx reloaded! Reloading...')
      reloadOrRedirect(s)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed saving settings', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleEnableSsl = async () => {
    setBusyAction('ssl')
    try {
      await api.updateSettings({
        rootDomain,
        panelSubdomain,
        letsEncryptEmail: email,
        panelForceHttps: forceHttps,
      })
      const res = await api.enablePanelSsl()
      notify(`HTTPS enabled for ${res.domain}! Reloading...`)
      setTimeout(() => {
        if (forceHttps && window.location.protocol === 'http:') {
          window.location.href = `https://${res.domain}${window.location.pathname}`
          return
        }
        window.location.reload()
      }, 700)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed enabling SSL', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleChangePort = async (e: React.FormEvent) => {
    e.preventDefault()
    const portNum = Number(panelPort.trim())
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      notify('Port must be an integer between 1 and 65535', 'error')
      return
    }
    setBusyAction('port')
    try {
      const res = await api.changePanelPort(portNum)
      if (!res.recreating) {
        notify(`Panel is already running on port ${res.port}`)
        setBusyAction(null)
        return
      }

      const usingDirectPort = window.location.port !== ''
      const nextUrl = usingDirectPort
        ? `${window.location.protocol}//${window.location.hostname}:${res.port}${window.location.pathname}`
        : window.location.href
      const healthUrl = usingDirectPort
        ? `${window.location.protocol}//${window.location.hostname}:${res.port}/api/health`
        : '/api/health'

      notify(`Recreating RunOdoo container on port ${res.port}... Please wait.`)

      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, 1000))
        try {
          const resp = await fetch(healthUrl, { cache: 'no-store' })
          if (resp.ok) {
            window.location.href = nextUrl
            return
          }
        } catch {
          // Container still restarting
        }
      }

      notify(`Container recreated. Redirecting to port ${res.port}...`)
      window.location.href = nextUrl
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed changing panel port', 'error')
      setBusyAction(null)
    }
  }

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusyAction('password')
    try {
      await api.changePassword(currentPassword, newPassword)
      clearToken()
      window.dispatchEvent(new Event('runodoo:unauthorized'))
      notify('Admin password updated! Please sign in again.')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Password change failed', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSaveSecurity = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusyAction('security')
    try {
      const updated = await api.updateSettings({
        loginRateLimitEnabled: rateLimitEnabled,
        loginMaxAttempts: parseInt(maxAttempts, 10) || 5,
        loginLockoutMinutes: parseInt(lockoutMinutes, 10) || 10,
      })
      setSettings(updated)
      notify('Login security settings saved!')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed saving security settings', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSetup2FA = async () => {
    setBusyAction('2fa')
    try {
      const res = await api.setup2FA()
      setTotpSetup(res)
      setTotpCode('')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed initializing 2FA', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleEnable2FA = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!totpSetup) return
    setBusyAction('2fa')
    try {
      await api.enable2FA(totpSetup.secret, totpCode.trim())
      setTotpSetup(null)
      setTotpCode('')
      await load()
      notify('Two-Factor Authentication (2FA) enabled!')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Invalid 2FA code', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleDisable2FA = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusyAction('2fa')
    try {
      const res = await api.disable2FA(disable2faPass, disable2faCode.trim())
      if (res.token) setToken(res.token)
      setDisable2faPass('')
      setDisable2faCode('')
      await load()
      notify('2FA disabled.')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed disabling 2FA', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRevokeSessions = async () => {
    setBusyAction('revoke')
    try {
      const res = await api.revokeSessions()
      if (res.token) setToken(res.token)
      notify('All other active sessions have been logged out!')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed revoking sessions', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Settings</h1>
        <p className="text-sm text-slate-500">Configure RunOdoo Root Domain, HTTPS (Certbot), Panel Port, and Security</p>
      </div>

      {/* 3 Tabs: Domain & Network | Security & 2FA | About */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        <button
          type="button"
          onClick={() => setTab('domain')}
          className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition cursor-pointer ${
            tab === 'domain'
              ? 'border-[#714B67] text-[#714B67]'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Globe className="h-4 w-4" />
          Domain &amp; Network
        </button>
        <button
          type="button"
          onClick={() => setTab('security')}
          className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition cursor-pointer ${
            tab === 'security'
              ? 'border-[#714B67] text-[#714B67]'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <ShieldCheck className="h-4 w-4" />
          Security &amp; 2FA
        </button>
        <button
          type="button"
          onClick={() => setTab('recovery')}
          className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition cursor-pointer ${
            tab === 'recovery'
              ? 'border-[#714B67] text-[#714B67]'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <ScanSearch className="h-4 w-4" />
          Recovery
        </button>
        <button
          type="button"
          onClick={() => setTab('about')}
          className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition cursor-pointer ${
            tab === 'about'
              ? 'border-[#714B67] text-[#714B67]'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Info className="h-4 w-4" />
          About
        </button>
      </div>

      {tab === 'domain' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3 items-start">
          {/* Domain & SSL (2 cols) */}
          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Globe className="h-5 w-5 text-[#714B67]" />
            Panel Domain &amp; Nginx Reverse Proxy
          </h2>
          {settings?.panelHasSsl && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 border border-emerald-200">
              <ShieldCheck className="h-3.5 w-3.5" /> SSL Active
            </span>
          )}
        </div>

        <form onSubmit={handleSaveSettings} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Root Domain</label>
              <input
                type="text"
                value={rootDomain}
                onChange={(e) => setRootDomain(e.target.value)}
                placeholder="e.g. odoo.example.com"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Panel Subdomain</label>
              <input
                type="text"
                value={isLocalRoot ? '@' : panelSubdomain}
                disabled={isLocalRoot}
                onChange={(e) => setPanelSubdomain(e.target.value)}
                placeholder="panel (or @ for root)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
              />
              {isLocalRoot && (
                <p className="mt-1 text-[11px] text-amber-700">
                  .local domains must be a single label without subdomains (e.g. panel.local).
                </p>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Let's Encrypt Email (for SSL certificates)</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@example.com"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-2">
            <div>
              <label className={`inline-flex items-center gap-2 text-sm ${isLocalRoot ? 'text-slate-400 cursor-not-allowed' : 'text-slate-700 cursor-pointer'}`}>
                <input
                  type="checkbox"
                  checked={isLocalRoot ? false : forceHttps}
                  disabled={isLocalRoot}
                  onChange={(e) => setForceHttps(e.target.checked)}
                />
                Force HTTPS redirect on Panel Domain
              </label>
              {isLocalRoot ? (
                <p className="ml-6 mt-0.5 text-xs text-amber-700">
                  Let's Encrypt SSL is not supported for .local domains (HTTP only).
                </p>
              ) : !settings?.panelHasSsl && (
                <p className="ml-6 mt-0.5 text-xs text-slate-500">
                  Requires active SSL (Enable HTTPS via Certbot) or an external HTTPS proxy (e.g. Cloudflare) to redirect HTTP to HTTPS.
                </p>
              )}
            </div>

            <div>
              <label className={`inline-flex items-center gap-2 text-sm ${!rootDomain.trim() ? 'text-slate-400 cursor-not-allowed' : 'text-slate-700 cursor-pointer'}`}>
                <input
                  type="checkbox"
                  checked={disableDirectPort}
                  disabled={!rootDomain.trim()}
                  onChange={(e) => setDisableDirectPort(e.target.checked)}
                />
                Disable direct port {settings?.panelPort || '3000'} access (Panel Domain only)
              </label>
              <p className="ml-6 mt-0.5 text-xs text-slate-500">
                Blocks direct access via IP:{settings?.panelPort || '3000'} and allows access only through the configured Panel Domain. Make sure your Panel Domain is reachable first.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}
              {busyAction === 'save' ? 'Saving...' : 'Save Domain Settings'}
            </button>
            <button
              type="button"
              disabled={busy || !rootDomain || isLocalRoot}
              title={isLocalRoot ? "Let's Encrypt SSL is not supported for .local domains (HTTP only)." : undefined}
              onClick={handleEnableSsl}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
            >
              {busyAction === 'ssl' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              {busyAction === 'ssl' ? 'Issuing SSL...' : 'Enable HTTPS (Certbot)'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusyAction('nginx')
                try {
                  await api.syncProxy()
                  notify('Nginx proxy container synced & reloaded!')
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Nginx sync failed', 'error')
                } finally {
                  setBusyAction(null)
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'nginx' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {busyAction === 'nginx' ? 'Syncing Nginx...' : 'Ensure / Reload Nginx'}
            </button>
          </div>
        </form>

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={mdnsEnabled}
                disabled={busy}
                onChange={(e) => runMdnsAction(e.target.checked ? 'start' : 'stop')}
              />
              <span>Local Network mDNS (<code>.local</code>)</span>
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {(() => {
                const isRunning = mdnsStatus ? mdnsStatus.running : !!settings?.mdnsRunning
                const activeHosts = mdnsStatus ? mdnsStatus.hosts : settings?.mdnsHosts || []
                if (isRunning && activeHosts.length > 0) {
                  return (
                    <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 border border-emerald-200">
                      Running
                    </span>
                  )
                }
                if (isRunning) {
                  return (
                    <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 border border-amber-200">
                      Running (Standby)
                    </span>
                  )
                }
                if (mdnsStatus?.state === 'restarting') {
                  return (
                    <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 border border-amber-200">
                      Restarting
                    </span>
                  )
                }
                if (mdnsStatus?.error) {
                  return (
                    <span className="inline-flex items-center rounded-full bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-700 border border-rose-200">
                      Error
                    </span>
                  )
                }
                return (
                  <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 border border-slate-200">
                    Stopped
                  </span>
                )
              })()}
            </div>
          </div>

          <p className="text-xs text-slate-500">
            Runs container <code>runodoo-mdns</code> (<code>network_mode: host</code>) to broadcast single-label{' '}
            <code>.local</code> domains (e.g. <code>panel.local</code>, <code>odoo.local</code>) over HTTP on the same LAN subnet.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            {!(mdnsStatus ? mdnsStatus.running : !!settings?.mdnsRunning) ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => runMdnsAction('start')}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
              >
                {busyAction === 'mdns' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                Start
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => runMdnsAction('stop')}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
              >
                {busyAction === 'mdns' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Square className="h-3 w-3" />}
                Stop
              </button>
            )}
            {(mdnsEnabled || (mdnsStatus ? mdnsStatus.running : !!settings?.mdnsRunning)) && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runMdnsAction('restart')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" /> Restart
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runMdnsAction('sync')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" /> Sync Hosts
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                const next = !showMdnsLogs
                setShowMdnsLogs(next)
                if (next) {
                  api.mdnsLogs(150).then((r) => setMdnsLogs(r.logs)).catch((e) => setMdnsLogs(e.message))
                  api.mdnsStatus().then(setMdnsStatus).catch(() => {})
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <Terminal className="h-3 w-3" /> {showMdnsLogs ? 'Hide Logs' : 'Logs'}
            </button>
          </div>

          {mdnsStatus?.error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {mdnsStatus.error}
            </div>
          )}

          {(() => {
            const isRunning = mdnsStatus ? mdnsStatus.running : !!settings?.mdnsRunning
            const activeHosts = mdnsStatus ? mdnsStatus.hosts : settings?.mdnsHosts || []
            if ((mdnsEnabled || isRunning) && activeHosts.length === 0) {
              return (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  No <code>.local</code> domains configured yet. Add a <code>.local</code> domain (e.g.{' '}
                  <code>panel.local</code> in Root Domain or as a custom domain on an Odoo App) to start broadcasting.
                </p>
              )
            }
            if (activeHosts.length > 0) {
              return (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="text-[11px] font-medium text-slate-600">Active hosts:</span>
                  {activeHosts.map((h) => (
                    <a
                      key={h}
                      href={`http://${h}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-mono text-[11px] text-indigo-600 border border-slate-200 hover:underline"
                    >
                      http://{h}
                    </a>
                  ))}
                </div>
              )
            }
            return null
          })()}

          {showMdnsLogs && (
            <div className="space-y-1.5 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mdnsLogAutoRefresh}
                    onChange={(e) => setMdnsLogAutoRefresh(e.target.checked)}
                  />
                  <span>Auto-refresh (2s)</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    api.mdnsLogs(150).then((r) => setMdnsLogs(r.logs)).catch((e) => setMdnsLogs(e.message))
                    api.mdnsStatus().then(setMdnsStatus).catch(() => {})
                  }}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" /> Refresh
                </button>
              </div>
              <pre
                ref={mdnsLogPreRef}
                className="max-h-64 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-emerald-300 whitespace-pre-wrap"
              >
                {mdnsLogs || 'No logs yet.'}
              </pre>
            </div>
          )}
        </div>
          </div>

          {/* Panel Port (1 col) */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <Network className="h-5 w-5 text-[#714B67]" />
                Panel Port
              </h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                Current: {settings?.panelPort || '3000'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Change the host port used to access RunOdoo directly. Saving will recreate the RunOdoo container with the new port mapping (and roll back automatically if the port is unavailable). Make sure the new port is allowed in your firewall.
            </p>
            <form onSubmit={handleChangePort} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Host Port (1-65535)</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={panelPort}
                  onChange={(e) => setPanelPort(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
              >
                {busyAction === 'port' && <Loader2 className="h-4 w-4 animate-spin" />}
                {busyAction === 'port' ? 'Updating Port...' : 'Change Panel Port'}
              </button>
            </form>
          </div>
        </div>
      )}

      {tab === 'security' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 items-start">
          <div className="space-y-6">
            {/* Change Admin Password */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <KeyRound className="h-5 w-5 text-[#714B67]" />
          Change Panel Admin Password
        </h2>
        <form onSubmit={handleChangePassword} className="space-y-3 max-w-md">
          <input
            type="password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Current password"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="password"
            required
            minLength={10}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="New password (min 10 chars)"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'password' && <Loader2 className="h-4 w-4 animate-spin" />}
              {busyAction === 'password' ? 'Updating...' : 'Update Password'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleRevokeSessions}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              {busyAction === 'revoke' && <Loader2 className="h-4 w-4 animate-spin" />}
              Revoke Other Sessions
            </button>
          </div>
        </form>
      </div>

      {/* Login Rate Limiter */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <ShieldAlert className="h-5 w-5 text-[#714B67]" />
            Login Rate Limiter &amp; Lockout
          </h2>
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
              rateLimitEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
            }`}
          >
            {rateLimitEnabled ? 'Active' : 'Disabled (Default)'}
          </span>
        </div>
        <p className="text-xs text-slate-500">
          When enabled, IPs exceeding the failed login limit will be temporarily blocked to prevent brute-force attacks.
        </p>
        <form onSubmit={handleSaveSecurity} className="space-y-3 max-w-md">
          <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={rateLimitEnabled}
              onChange={(e) => setRateLimitEnabled(e.target.checked)}
            />
            Enable login rate limiting &amp; temporary IP lockout
          </label>
          {rateLimitEnabled && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Max Failed Attempts</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Lockout (minutes)</label>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={lockoutMinutes}
                  onChange={(e) => setLockoutMinutes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
          >
            {busyAction === 'security' && <Loader2 className="h-4 w-4 animate-spin" />}
            Save Security Settings
          </button>
        </form>
      </div>
          </div>

      {/* Two-Factor Authentication (2FA / TOTP) (Right column) */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Lock className="h-5 w-5 text-[#714B67]" />
            Two-Factor Authentication (2FA / TOTP)
          </h2>
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
              settings?.totpEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
            }`}
          >
            {settings?.totpEnabled ? 'Enabled' : 'Not Enabled'}
          </span>
        </div>
        <p className="text-xs text-slate-500">
          Require a 6-digit code from an Authenticator app (Google Authenticator, Bitwarden, Authy, 1Password) when signing in.
        </p>

        {settings?.totpEnabled ? (
          <form onSubmit={handleDisable2FA} className="space-y-3 max-w-md">
            <input
              type="password"
              required
              value={disable2faPass}
              onChange={(e) => setDisable2faPass(e.target.value)}
              placeholder="Enter admin password"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={disable2faCode}
              onChange={(e) => setDisable2faCode(e.target.value)}
              placeholder="6-digit 2FA code from Authenticator"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tracking-widest"
            />
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-60 cursor-pointer"
            >
              {busyAction === '2fa' && <Loader2 className="h-4 w-4 animate-spin" />}
              Disable 2FA
            </button>
          </form>
        ) : totpSetup ? (
          <form onSubmit={handleEnable2FA} className="space-y-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
              <div className="font-semibold text-slate-700">
                1. Scan the QR Code or enter the Setup Key into your Authenticator App:
              </div>
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                {totpSetup.qrDataUrl && (
                  <img
                    src={totpSetup.qrDataUrl}
                    alt="2FA QR Code"
                    className="h-40 w-40 shrink-0 rounded-lg border border-slate-200 bg-white p-1.5"
                  />
                )}
                <div className="flex-1 min-w-0 space-y-2 w-full">
                  <div className="text-[11px] font-medium text-slate-600">Manual Setup Key:</div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded bg-white border border-slate-200 px-2.5 py-1.5 font-mono text-xs text-slate-900 select-all">
                      {totpSetup.secret}
                    </code>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyToClipboard(totpSetup.secret)
                        notify(ok ? '2FA Secret copied!' : 'Failed to copy 2FA Secret', ok ? 'success' : 'error')
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <Copy className="h-3.5 w-3.5" /> Copy
                    </button>
                  </div>
                  <div className="text-[11px] text-slate-500 break-all">
                    URI: <code className="font-mono">{totpSetup.otpauthUri}</code>
                  </div>
                </div>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                2. Enter the 6-digit code from your Authenticator App to verify:
              </label>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="123456"
                className="w-48 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tracking-widest"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setTotpSetup(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
              >
                {busyAction === '2fa' && <Loader2 className="h-4 w-4 animate-spin" />}
                Verify &amp; Activate 2FA
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={handleSetup2FA}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
          >
            {busyAction === '2fa' && <Loader2 className="h-4 w-4 animate-spin" />}
            Setup 2FA (Authenticator)
          </button>
        )}
      </div>
        </div>
      )}

      {tab === 'about' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-2">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#714B67] text-sm font-bold text-white">
                    R
                  </span>
                  <h2 className="text-lg font-bold text-slate-900">RunOdoo Control Panel</h2>
                </div>
                <p className="max-w-2xl text-sm text-slate-600">
                  Self-hosted Odoo Docker orchestration &amp; management panel for deploying, scaling, backing up, and
                  monitoring multi-version Odoo instances and PostgreSQL databases from a unified web interface.
                </p>
              </div>
              <a
                href="https://github.com/Kyrozyn/runodoo"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 transition"
              >
                <ExternalLink className="h-4 w-4" />
                GitHub Repository
              </a>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
                <div className="font-semibold text-slate-900">Multi-Version Odoo</div>
                <p className="text-slate-600">
                  Deploy and manage Odoo 17–20 containers with isolated configs, custom Python packages, and web terminal.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
                <div className="font-semibold text-slate-900">PostgreSQL &amp; Backup / Restore</div>
                <p className="text-slate-600">
                  Shared or dedicated PostgreSQL, scheduled cron backups, and async restore from <code>.zip</code>,{' '}
                  <code>.sql</code>, or <code>.dump</code> files.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
                <div className="font-semibold text-slate-900">Custom Addons &amp; Git Sync</div>
                <p className="text-slate-600">
                  Clone Git repositories or upload ZIP addons, attach to instances, auto-update apps list, and upgrade modules.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
                <div className="font-semibold text-slate-900">Domains, Nginx &amp; SSL</div>
                <p className="text-slate-600">
                  Automatic Nginx reverse proxy routing and Let&apos;s Encrypt Certbot SSL provisioning for panel &amp; apps.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
                <div className="font-semibold text-slate-900">Resource Limits &amp; Benchmark</div>
                <p className="text-slate-600">
                  Live CPU, RAM, and Disk IOPS / MB/s throttling with host disk benchmarking and percentage presets.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
                <div className="font-semibold text-slate-900">Monitoring &amp; Security</div>
                <p className="text-slate-600">
                  Prometheus, Grafana &amp; Loki log analytics integration, plus TOTP 2FA and login rate limiting.
                </p>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <div>
                Tech Stack: <span className="font-medium text-slate-800">Go</span> +{' '}
                <span className="font-medium text-slate-800">React / TypeScript / Tailwind CSS</span> +{' '}
                <span className="font-medium text-slate-800">Docker Engine API</span>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <a
                  href="https://github.com/Kyrozyn/runodoo"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-[#714B67] hover:underline"
                >
                  github.com/Kyrozyn/runodoo <ExternalLink className="h-3 w-3" />
                </a>
                <a
                  href="https://github.com/Kyrozyn/runodoo/issues"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 hover:underline"
                >
                  Report Issue <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
      {tab === 'recovery' && <ScanImportCard />}
    </div>
  )
}
