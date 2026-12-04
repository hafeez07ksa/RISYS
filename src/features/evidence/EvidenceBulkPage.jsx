import { useMemo, useRef, useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { UploadCloud, FolderUp, FilePlus2, X, CheckCircle2, AlertTriangle, Copy, FileText } from 'lucide-react'
import { Combobox, SelectField } from '@/components/ui/Combobox'
import { DateField } from '@/components/ui/DateField'
import { FormPage, FormSection, PageNotFound } from '@/components/ui/FormPage'
import { Spinner } from '@/components/ui/Spinner'
import { useAuth } from '@/hooks/useAuth'
import { usePeople } from '@/hooks/usePeople'
import { usePermissions } from '@/hooks/usePermissions'
import { useEvidenceLibrary } from '@/hooks/useEvidenceLibrary'
import { useBulkProgress, LIVE } from '@/hooks/useEvidenceAiJobs'
import { useAiSettings } from '@/hooks/useAskRisys'
import { FRAMEWORK_SHORT } from '@/hooks/useCompliance'
import { EVIDENCE_KINDS, todayRiyadh, addMonths, fileSize, sha256Hex } from '@/lib/policies'
import { Field } from '@/features/audits/parts'
import { ASK_RISYS_ENABLED } from '@/lib/env'
import { tx } from '@/lib/i18n'
import mark from '@/assets/risys-mark.png'
import './evidence.css'

/* ── /app/evidence/bulk — many files at once ──────────────────────────────────
 * Drop files or a whole folder: each file becomes its own evidence item, with
 * a title from its file name, and the owner, kind and validity set once for
 * all of them. Files already in the library (same SHA-256) are left out unless
 * you tick them. When AI is on, RISYS then reads, maps and checks every file in
 * the background; this page follows the progress.
 * -------------------------------------------------------------------------- */

const MAX_FILES = 100
const MAX_BYTES = 50 * 1024 * 1024
const SKIP = /^(\.|~\$|thumbs\.db$|desktop\.ini$)/i

const val = (e) => (e?.target ? e.target.value : e)

/** "01_Identity_and_Access-Management Policy_v3.pdf" → "Identity and Access Management Policy v3" */
export function titleFromName(name) {
  const base = String(name || '').replace(/\.[a-z0-9]{1,6}$/i, '')
  const t = base.replace(/[_]+/g, ' ').replace(/\s*-\s*/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^\d{1,3}[\s.)-]+(?=\S)/, '')
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, 200) || base
}

function kindFromName(name) {
  const ext = String(name).split('.').pop().toLowerCase()
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) return 'screenshot'
  if (['xlsx', 'xls', 'csv', 'json', 'xml'].includes(ext)) return 'export'
  if (['log', 'txt'].includes(ext)) return 'record'
  return 'document'
}

let seq = 0

export function EvidenceBulkPage() {
  const navigate = useNavigate()
  const { organization, user } = useAuth()
  const perms = usePermissions()
  const { members } = usePeople()
  const { items: library, addItem, refetch } = useEvidenceLibrary()
  const { enabled: aiOn } = useAiSettings(ASK_RISYS_ENABLED ? organization?.id : null)
  const today = todayRiyadh()
  const [common, setCommon] = useState({ kind: 'auto', owner_id: user?.id || '', valid_from: today, valid_until: addMonths(today, 12) })
  const [rows, setRows] = useState([])
  const [stage, setStage] = useState('pick') // pick → uploading → done
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(false)
  const fileInput = useRef(null)
  const folderInput = useRef(null)

  // SHA-256 of every file already in the library → its item.
  const known = useMemo(() => {
    const m = new Map()
    for (const i of library) for (const f of i.files || []) if (f.sha256) m.set(f.sha256, i)
    return m
  }, [library])

  const addFiles = async (list) => {
    setError('')
    const incoming = [...list].filter((f) => !SKIP.test(f.name))
    const room = MAX_FILES - rows.length
    if (incoming.length > room) setError(`${tx('At most')} ${MAX_FILES} ${tx('files at a time. The rest were left out.')}`)
    const take = incoming.slice(0, Math.max(0, room))
    const fresh = take.map((file) => ({
      key: ++seq, file, name: file.name, size: file.size, path: file.webkitRelativePath || file.name,
      title: titleFromName(file.name), kind: kindFromName(file.name), include: file.size <= MAX_BYTES,
      tooBig: file.size > MAX_BYTES, sha: null, dupOf: null, dupInBatch: false, status: 'ready', itemId: null, ref: null, message: '',
    }))
    setRows((xs) => [...xs, ...fresh])
    // Fingerprint each file to spot ones already in the library or twice in this batch.
    for (const r of fresh) {
      if (r.tooBig) continue
      try {
        const sha = await sha256Hex(r.file)
        setRows((xs) => {
          const dupInBatch = xs.some((x) => x.key !== r.key && x.sha === sha)
          const dupOf = known.get(sha) || null
          return xs.map((x) => (x.key === r.key ? { ...x, sha, dupOf, dupInBatch, include: x.include && !dupOf && !dupInBatch } : x))
        })
      } catch { /* the hash is computed again on upload */ }
    }
  }

  const onDrop = (e) => {
    e.preventDefault(); setDrag(false)
    const dt = e.dataTransfer
    // Folders dropped: walk them (Chrome / Edge / Firefox).
    const entries = [...(dt.items || [])].map((it) => it.webkitGetAsEntry?.()).filter(Boolean)
    if (entries.some((en) => en.isDirectory)) {
      const out = []
      const walk = (entry) => new Promise((resolve) => {
        if (entry.isFile) { entry.file((f) => { out.push(f); resolve() }, () => resolve()); return }
        const reader = entry.createReader()
        const readAll = () => reader.readEntries(async (batch) => {
          if (!batch.length) { resolve(); return }
          await Promise.all(batch.map(walk)); readAll()
        }, () => resolve())
        readAll()
      })
      Promise.all(entries.map(walk)).then(() => addFiles(out))
    } else addFiles(dt.files || [])
  }

  const setRow = (key, patch) => setRows((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)))
  const chosen = rows.filter((r) => r.include && !r.tooBig)
  const totalBytes = chosen.reduce((s, r) => s + r.size, 0)

  const start = async () => {
    if (!chosen.length) { setError(tx('Choose at least one file to add.')); return }
    if (chosen.some((r) => r.title.trim().length < 3)) { setError(tx('Every title needs at least 3 characters.')); return }
    if (common.valid_from && common.valid_until && common.valid_until < common.valid_from) { setError(tx('It stops being valid before it starts.')); return }
    setError(''); setStage('uploading')
    for (const r of chosen) {
      setRow(r.key, { status: 'uploading' })
      try {
        const item = await addItem({
          title: r.title.trim(), description: null, kind: common.kind === 'auto' ? r.kind : common.kind, owner_id: common.owner_id || null,
          valid_from: common.valid_from || null, valid_until: common.valid_until || null,
        }, [r.file], [], { refresh: false })
        setRow(r.key, { status: 'added', itemId: item.id, ref: item.ref })
      } catch (e) {
        setRow(r.key, { status: 'failed', message: e.message })
      }
    }
    await refetch()
    setStage('done')
  }

  if (perms.isReadOnly) return <PageNotFound title={tx('Read-only role')} back={{ label: tx('Evidence library'), onClick: () => navigate('/app/evidence') }}>{tx('Viewers and auditors cannot add evidence.')}</PageNotFound>

  if (stage !== 'pick') return <BulkProgress rows={rows.filter((r) => r.include && !r.tooBig)} stage={stage} aiOn={ASK_RISYS_ENABLED && !!aiOn} onDone={() => navigate('/app/evidence')} />

  const dupCount = rows.filter((r) => r.dupOf || r.dupInBatch).length

  return (
    <FormPage
      title={tx('Upload many files')}
      description={tx('Each file becomes its own evidence item. Set the owner and validity once; RISYS reads, maps and checks every file in the background.')}
      back={{ label: tx('Evidence library'), onClick: () => navigate('/app/evidence') }}
      onSubmit={start}
      error={error}
      note={chosen.length ? `${chosen.length} ${chosen.length === 1 ? tx('file') : tx('files')} · ${fileSize(totalBytes)}` : null}
      footer={<>
        <button className="btn-secondary" onClick={() => navigate('/app/evidence')}>{tx('Cancel')}</button>
        <button className="btn-primary" onClick={start} disabled={!chosen.length}>
          <UploadCloud size={14} /> {chosen.length ? `${tx('Add')} ${chosen.length} ${chosen.length === 1 ? tx('evidence item') : tx('evidence items')}` : tx('Add to the library')}
        </button>
      </>}
    >
      <FormSection title={tx('Files')} description={tx('Drop files or a whole folder. Up to 100 files at a time, 50 MB each.')}
        tips={[
          tx('One document per file works best: each gets its own review, validity and mappings.'),
          tx('Titles come from the file names. Change any of them in the list.'),
          tx('A file that is already in the library is left out, so nothing is added twice.'),
        ]}>
        <div className={`ev-drop${drag ? ' is-over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={onDrop}>
          <UploadCloud size={26} />
          <strong>{tx('Drop files or a folder here')}</strong>
          <span>{tx('PDF, Word, Excel, CSV, text and images')}</span>
          <div className="flex items-center" style={{ gap: 8, marginTop: 6 }}>
            <button type="button" className="btn-secondary" onClick={() => fileInput.current?.click()}><FilePlus2 size={13} /> {tx('Choose files')}</button>
            <button type="button" className="btn-secondary" onClick={() => folderInput.current?.click()}><FolderUp size={13} /> {tx('Choose a folder')}</button>
          </div>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files || []); e.target.value = '' }} />
          <input ref={folderInput} type="file" multiple hidden webkitdirectory="" directory="" onChange={(e) => { addFiles(e.target.files || []); e.target.value = '' }} />
        </div>
      </FormSection>

      {rows.length > 0 && (
        <FormSection title={`${tx('Evidence items to add')} · ${chosen.length}/${rows.length}`}
          description={dupCount ? `${dupCount} ${tx('already in the library or listed twice — left out. Tick one to add it anyway.')}` : tx('Check the titles before adding.')}>
          <div className="ev-bulk-list">
            {rows.map((r) => (
              <div key={r.key} className={`ev-bulk-row${r.include ? '' : ' is-off'}`}>
                <input type="checkbox" className="ev-check" checked={r.include} disabled={r.tooBig} onChange={() => setRow(r.key, { include: !r.include })}
                  aria-label={`${tx('Add')} ${r.name}`} />
                <FileText size={15} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                <div className="ev-bulk-main">
                  <input className="risys-input" value={r.title} onChange={(e) => setRow(r.key, { title: e.target.value })} aria-label={tx('Title')} dir="auto" />
                  <div className="ev-sub">
                    <span dir="auto">{r.path}</span><span className="ev-dot" /><span>{fileSize(r.size)}</span>
                    {r.tooBig && <><span className="ev-dot" /><span style={{ color: 'var(--critical)' }}>{tx('Larger than 50 MB')}</span></>}
                    {r.dupOf && <><span className="ev-dot" /><span style={{ color: 'var(--medium)' }}><Copy size={11} style={{ verticalAlign: '-1px' }} /> {tx('Already in the library as')} <Link to={`/app/evidence/${r.dupOf.id}`}>{r.dupOf.ref}</Link></span></>}
                    {!r.dupOf && r.dupInBatch && <><span className="ev-dot" /><span style={{ color: 'var(--medium)' }}>{tx('Same file listed twice')}</span></>}
                  </div>
                </div>
                {common.kind === 'auto' && (
                  <div style={{ width: 150, flexShrink: 0 }}>
                    <SelectField className="w-full" value={r.kind} onChange={(e) => setRow(r.key, { kind: val(e) })}
                      options={EVIDENCE_KINDS.filter((k) => k.value !== 'policy_version')} />
                  </div>
                )}
                <button type="button" className="btn-ghost" onClick={() => setRows((xs) => xs.filter((x) => x.key !== r.key))} aria-label={tx('Remove')}><X size={13} /></button>
              </div>
            ))}
          </div>
          <div><button type="button" className="btn-ghost" onClick={() => setRows([])}>{tx('Clear the list')}</button></div>
        </FormSection>
      )}

      <FormSection title={tx('For every item')} description={tx('Applied to all the files above. Change any item later on its own page.')}
        tips={[tx('Validity: how long the evidence describes the current state. Policies are usually valid for 12 months.'), tx('The owner is asked to replace evidence before it expires.')]}>
        <div className="fp-grid-2">
          <Field label={tx('Kind')}><SelectField className="w-full" value={common.kind} onChange={(e) => setCommon((x) => ({ ...x, kind: val(e) }))}
            options={[{ value: 'auto', label: tx('From each file') }, ...EVIDENCE_KINDS.filter((k) => k.value !== 'policy_version')]} /></Field>
          <Field label={tx('Owner')}><Combobox value={common.owner_id} onChange={(v) => setCommon((x) => ({ ...x, owner_id: v || '' }))}
            options={members.filter((m) => m.role !== 'viewer').map((m) => ({ value: m.user_id, label: m.full_name || m.email }))} /></Field>
          <Field label={tx('Valid from')}><DateField value={common.valid_from} onChange={(e) => setCommon((x) => ({ ...x, valid_from: val(e) }))} /></Field>
          <Field label={tx('Valid until')}><DateField value={common.valid_until} onChange={(e) => setCommon((x) => ({ ...x, valid_until: val(e) }))} /></Field>
        </div>
      </FormSection>
    </FormPage>
  )
}

/* ── After adding: what happened to each file ─────────────────────────────── */
function BulkProgress({ rows, stage, aiOn, onDone }) {
  const added = rows.filter((r) => r.itemId)
  const { perItem, live } = useBulkProgress(added.map((r) => r.itemId), { enabled: aiOn && added.length > 0 })
  const uploading = stage === 'uploading'
  const up = { done: rows.filter((r) => r.status === 'added').length, failed: rows.filter((r) => r.status === 'failed').length }

  const count = (fn) => added.filter((r) => fn(perItem[r.itemId] || {})).length
  const tiles = aiOn ? [
    { label: tx('Read'), value: count((p) => p.analysis?.status === 'done'), tone: 'low' },
    { label: tx('Requirements mapped'), value: added.reduce((s, r) => s + (perItem[r.itemId]?.mapped.length || 0), 0), tone: 'brand' },
    { label: tx('Needs attention'), value: count((p) => p.issues > 0), tone: 'medium' },
    { label: tx('Could not read'), value: count((p) => p.analysis?.status === 'unreadable' || p.job?.status === 'failed'), tone: 'critical' },
    { label: tx('Still working'), value: count((p) => p.live || !p.job), tone: '' },
  ] : []

  return (
    <div className="fp-root" style={{ overflowY: 'auto' }}>
      <div style={{ maxWidth: 1560, padding: 'var(--s-6) var(--gutter) var(--s-10)', width: '100%' }}>
        <div className="flex items-center" style={{ gap: 10, marginBottom: 6 }}>
          {uploading ? <Spinner size="sm" /> : <CheckCircle2 size={20} style={{ color: 'var(--low)' }} />}
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>
            {uploading ? `${tx('Adding')} ${up.done + up.failed + 1 > rows.length ? rows.length : up.done + up.failed + 1} ${tx('of')} ${rows.length}…`
              : `${up.done} ${up.done === 1 ? tx('evidence item added') : tx('evidence items added')}`}
          </h1>
        </div>
        <p style={{ margin: '0 0 18px', color: 'var(--text-2)', fontSize: 'var(--t-sm)' }}>
          {uploading ? tx('Keep this page open until every file is uploaded.')
            : aiOn ? (live ? tx('RISYS is reading, mapping and checking them in the background. You can leave this page; the library shows the progress.')
              : tx('RISYS has finished. Each item still needs its review by someone other than the person who added it.'))
              : tx('Each item still needs its review by someone other than the person who added it.')}
          {up.failed > 0 && <span style={{ color: 'var(--critical)' }}> {up.failed} {tx('could not be added — see below.')}</span>}
        </p>

        {tiles.length > 0 && !uploading && (
          <div className="ev-tiles">
            {tiles.map((t) => (
              <div key={t.label} className={`ev-tile${t.tone ? ` is-${t.tone}` : ''}`}>
                <strong>{t.value}</strong><span>{t.label}{t.sub ? ` · ${t.sub}` : ''}</span>
              </div>
            ))}
          </div>
        )}

        <section className="section">
          <table className="ev-table">
            <thead><tr>
              <th className="ev-th" style={{ width: 96 }}>{tx('Ref')}</th><th className="ev-th">{tx('Evidence')}</th>
              {aiOn && <th className="ev-th">{tx('RISYS')}</th>}
              {aiOn && <th className="ev-th">{tx('Mapped by RISYS')}</th>}
            </tr></thead>
            <tbody>{rows.map((r) => {
              const p = r.itemId ? perItem[r.itemId] : null
              return (
                <tr key={r.key}>
                  <td className="ev-td" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                    {r.ref ? <Link to={`/app/evidence/${r.itemId}`}>{r.ref}</Link> : r.status === 'uploading' ? <Spinner size="sm" /> : r.status === 'failed' ? <AlertTriangle size={14} style={{ color: 'var(--critical)' }} /> : <span style={{ color: 'var(--text-3)' }}>—</span>}
                  </td>
                  <td className="ev-td">
                    <div className="ev-title" dir="auto">{r.title}</div>
                    <div className="ev-sub"><span dir="auto">{r.name}</span>{r.status === 'failed' && <><span className="ev-dot" /><span style={{ color: 'var(--critical)' }}>{r.message}</span></>}</div>
                  </td>
                  {aiOn && <td className="ev-td"><RisysState p={p} added={!!r.itemId} /></td>}
                  {aiOn && (
                    <td className="ev-td">
                      {p?.mapped.length ? (
                        <div className="ev-chips">{p.mapped.slice(0, 4).map((l) => (
                          <span key={`${l.framework}${l.requirement_id}`} className="ev-chip is-ai"><img src={mark} alt="" />{FRAMEWORK_SHORT[l.framework] || l.framework} {l.requirement_id}</span>
                        ))}{p.mapped.length > 4 && <span className="ev-chip-more">+{p.mapped.length - 4}</span>}</div>
                      ) : <span style={{ color: 'var(--text-3)', fontSize: 'var(--t-sm)' }}>{p?.job?.status === 'done' && p.analysis?.status !== 'unreadable' ? tx('No strong match — see suggestions') : '—'}</span>}
                    </td>
                  )}
                </tr>
              )
            })}</tbody>
          </table>
        </section>

        {!uploading && (
          <div className="flex items-center" style={{ gap: 8, marginTop: 16 }}>
            <button className="btn-primary" onClick={onDone}>{tx('Go to the evidence library')}</button>
          </div>
        )}
      </div>
    </div>
  )
}

const STEP = { read: 'Reading…', suggest: 'Finding where it fits…', map: 'Mapping…', check: 'Checking…' }
function RisysState({ p, added }) {
  if (!added) return <span style={{ color: 'var(--text-3)' }}>—</span>
  if (!p || !p.job) return <span className="ev-state"><Spinner size="sm" /> {tx('Waiting in line')}</span>
  if (LIVE.includes(p.job.status)) return <span className="ev-state"><Spinner size="sm" /> {p.job.status === 'queued' ? tx('Waiting in line') : tx(STEP[p.job.step] || 'Working…')}</span>
  if (p.job.status === 'failed') return <span className="ev-state is-bad"><AlertTriangle size={12} /> {tx('Could not finish')}</span>
  if (p.job.status === 'skipped') return <span className="ev-state">{tx('Skipped')}</span>
  if (p.analysis?.status === 'unreadable') return <span className="ev-state is-bad"><AlertTriangle size={12} /> {tx('Could not read')}</span>
  return (
    <span className="ev-state is-ok"><CheckCircle2 size={12} /> {tx('Done')}
      {p.issues > 0 && <span className="ev-state-issues">· {p.issues} {p.issues === 1 ? tx('issue') : tx('issues')}</span>}
    </span>
  )
}
