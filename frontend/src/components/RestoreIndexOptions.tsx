import React from 'react'

export interface IndexSkipState {
  skipIndexes: boolean
  skipUniqueIndexes: boolean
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
