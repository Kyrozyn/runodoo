import { useState } from 'react'
import { Loader2, ScanSearch } from 'lucide-react'
import { api } from '../api/client'
import type { ScanImportResult } from '../api/client'

export default function ScanImportCard() {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ScanImportResult | null>(null)
  const [error, setError] = useState('')

  const run = async () => {
    setBusy(true)
    setError('')
    try {
      setResult(await api.scanImport())
    } catch (e) {
      setResult(null)
      setError(e instanceof Error ? e.message : 'Scan failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs space-y-4">
      <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
        <ScanSearch className="h-5 w-5 text-[#714B67]" />
        Scan &amp; Import Existing Resources
      </h2>
      <p className="text-sm text-slate-600">
        Detects Odoo containers, PostgreSQL, addon repositories and domains already created by RunOdoo on this
        server and registers the ones missing from the panel. Existing instances are never modified. Useful after
        state loss or when restoring a server.
      </p>
      <button
        onClick={run}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg bg-[#714B67] px-4 py-2 text-sm font-semibold text-white hover:bg-[#5c3c54] disabled:opacity-60 cursor-pointer"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
        {busy ? 'Scanning…' : 'Scan & Import'}
      </button>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {result && (
        <div className="space-y-2 text-sm">
          <p className="text-slate-800">
            Imported <b>{result.imported.length}</b> instance(s){result.imported.length ? `: ${result.imported.join(', ')}` : ''}
            {result.skipped.length ? ` · ${result.skipped.length} already registered` : ''}
            {result.addonRepos.length ? ` · addon repos: ${result.addonRepos.join(', ')}` : ''}
            {result.sharedPostgres ? ' · shared PostgreSQL credentials restored' : ''}
          </p>
          {result.warnings.length > 0 && (
            <ul className="list-disc pl-5 text-amber-700">
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
