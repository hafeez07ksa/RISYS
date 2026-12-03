import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, X, Search, Pencil, BookCheck, Sparkles } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/hooks/useAuth'
import { frameworksFor, ClauseList } from '@/features/controls/FrameworkClausePicker'
import { groupRefs, fwShort, refKey, requirementPath } from '@/lib/frameworkRefs'
import { tx } from '@/lib/i18n'

/* ── A risk's requirements, in every framework the workspace works against ───
 * RequirementsField  — pick any number of requirements across frameworks
 *                      (form use: value / onChange, saved by the caller).
 * RequirementsCard   — the risk page's card: grouped by framework, each id
 *                      with its text and a link to its compliance page;
 *                      edited in place.
 * -------------------------------------------------------------------------- */

/** Requirement text for each ref, from framework_requirements_v. */
export function useRequirementTexts(refs) {
  const [texts, setTexts] = useState({})
  const key = (refs || []).map(refKey).sort().join(',')
  useEffect(() => {
    let live = true
    const ids = [...new Set((refs || []).map(r => r.requirement_id))]
    if (!ids.length) { setTexts({}); return }
    supabase.from('framework_requirements_v').select('framework, requirement_id, requirement_text').in('requirement_id', ids)
      .then(({ data }) => {
        if (!live) return
        const m = {}
        for (const r of data || []) m[refKey(r)] = r.requirement_text
        setTexts(m)
      })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return texts
}

const chip = (on) => ({
  display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999,
  fontSize: 12, fontFamily: 'var(--font-mono)', fontWeight: 500, whiteSpace: 'nowrap',
  background: on ? 'var(--crimson-wash)' : 'var(--surface)', color: on ? 'var(--crimson)' : 'var(--text-2)',
  border: `1px solid ${on ? 'var(--blush, #e8cfcb)' : 'var(--border)'}`, textDecoration: 'none',
})

/** Grouped chips. `link` makes each a link to its requirement page. */
export function RequirementChips({ refs, first, link = true, texts = {}, onRemove, empty }) {
  const groups = groupRefs(refs, first)
  if (!groups.length) return empty ?? null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {groups.map(g => (
        <div key={g.framework} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--text-3)', minWidth: 42, paddingTop: 4 }}>{fwShort(g.framework)}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, flex: 1, minWidth: 0 }}>
            {g.ids.map(id => {
              const title = texts[`${g.framework}|${id}`] || `${g.framework} ${id}`
              const body = <>{id}{onRemove && (
                <button type="button" aria-label={`${tx('Remove')} ${g.framework} ${id}`} onClick={() => onRemove({ framework: g.framework, requirement_id: id })}
                  style={{ display: 'inline-flex', background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit' }}><X size={11} /></button>
              )}</>
              return link && !onRemove
                ? <Link key={id} to={requirementPath(g.framework, id)} title={title} style={chip(true)}>{body}</Link>
                : <span key={id} title={title} style={chip(true)}>{body}</span>
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Multi-select across the workspace's frameworks. value: [{framework, requirement_id}] */
export function RequirementsField({ value, onChange, help }) {
  const { organization } = useAuth()
  const FRAMEWORKS = frameworksFor(organization)
  const [open, setOpen] = useState(false)
  const [fwId, setFwId] = useState(FRAMEWORKS[0]?.id)
  const [search, setSearch] = useState('')
  const searchRef = useRef(null)
  const fw = FRAMEWORKS.find(f => f.id === fwId) ?? FRAMEWORKS[0]
  const selected = useMemo(() => new Set((value || []).map(refKey)), [value])
  const texts = useRequirementTexts(value)
  const counts = useMemo(() => {
    const c = {}
    for (const r of value || []) c[r.framework] = (c[r.framework] || 0) + 1
    return c
  }, [value])

  useEffect(() => { if (open) setTimeout(() => searchRef.current?.focus(), 30) }, [open])

  const toggle = (framework, requirement_id) => {
    const k = `${framework}|${requirement_id}`
    onChange(selected.has(k)
      ? value.filter(r => refKey(r) !== k)
      : [...(value || []), { framework, requirement_id }])
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ padding: '10px 12px', border: '1px solid var(--border-2)', borderRadius: 'var(--r)', background: 'var(--bg-2)' }}>
        <RequirementChips refs={value} texts={texts} link={false} onRemove={(r) => toggle(r.framework, r.requirement_id)}
          empty={<span style={{ fontSize: 'var(--t-sm)', color: 'var(--text-3)' }}>{tx('No requirements yet.')}</span>} />
        {!open && (
          <button type="button" className="btn-ghost" onClick={() => setOpen(true)} style={{ marginTop: 8, padding: '4px 8px', fontSize: 12 }}>
            <Plus size={12} /> {tx('Add requirements')}
          </button>
        )}
      </div>
      {help && !open && <p className="field-help" style={{ margin: 0 }}>{help}</p>}

      {open && fw && (
        <div className="anim-fade" style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', background: 'var(--bg-2)', overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 10, borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
            {FRAMEWORKS.map(f => (
              <button key={f.id} type="button" onClick={() => setFwId(f.id)} className={f.id === fw.id ? 'btn-primary' : 'btn-secondary'} style={{ padding: '4px 9px' }}>
                {f.label}{counts[f.id] ? ` · ${counts[f.id]}` : ''}
              </button>
            ))}
            <div style={{ position: 'relative', flex: 1, minWidth: 180 }}>
              <Search size={13} style={{ position: 'absolute', insetInlineStart: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-3)', pointerEvents: 'none' }} />
              <input ref={searchRef} className="risys-input" value={search} onChange={(e) => setSearch(e.target.value)}
                placeholder={tx('Search by number or wording…')} style={{ paddingInlineStart: 30 }} />
            </div>
            <button type="button" className="btn-secondary" onClick={() => { setOpen(false); setSearch('') }}>{tx('Done')}</button>
          </div>
          <div style={{ maxHeight: 380, overflowY: 'auto' }}>
            <ClauseList fw={fw} search={search}
              selected={(f, id) => selected.has(`${f}|${id}`)}
              onSelect={(_ref, _text, f, id) => toggle(f, id)} />
          </div>
        </div>
      )}
    </div>
  )
}

/** The risk page's Frameworks card. */
export function RequirementsCard({ refs, loading, canEdit, onSave, automated }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const texts = useRequirementTexts(refs)
  const groups = groupRefs(refs)

  const start = () => { setDraft(refs.map(r => ({ framework: r.framework, requirement_id: r.requirement_id }))); setError(''); setEditing(true) }
  const save = async () => {
    setBusy(true); setError('')
    try { await onSave(draft); setEditing(false) }
    catch (e) { setError(e.message || tx('That did not work.')) }
    finally { setBusy(false) }
  }

  return (
    <div className="card" style={{ padding: '16px 18px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <BookCheck size={13} style={{ color: 'var(--crimson)' }} />
        <p style={{ margin: 0, fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-2)', flex: 1 }}>{tx('Frameworks')}</p>
        {canEdit && !editing && (
          <button type="button" className="btn-ghost" onClick={start} style={{ padding: '3px 7px', fontSize: 12 }}><Pencil size={11} /> {tx('Edit')}</button>
        )}
      </div>

      {editing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <RequirementsField value={draft} onChange={setDraft} />
          {error && <p className="field-error" role="alert" style={{ margin: 0 }}>{error}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-primary" onClick={save} disabled={busy}>{busy ? tx('Saving…') : tx('Save')}</button>
            <button type="button" className="btn-secondary" onClick={() => setEditing(false)} disabled={busy}>{tx('Cancel')}</button>
          </div>
        </div>
      ) : loading ? (
        <p style={{ fontSize: 12, color: 'var(--text-3)', margin: 0 }}>{tx('Loading…')}</p>
      ) : !groups.length ? (
        <p style={{ fontSize: 12, color: 'var(--text-3)', margin: 0, lineHeight: 1.55 }}>
          {tx('Not linked to any requirement yet. Link the requirements this risk threatens so it shows on their compliance pages and in framework reports.')}
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {groups.map(g => (
            <div key={g.framework}>
              <p style={{ margin: '0 0 6px', fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                {g.framework} <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>· {g.ids.length}</span>
              </p>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {g.ids.map((id, n) => (
                  <Link key={id} to={requirementPath(g.framework, id)} title={texts[`${g.framework}|${id}`] || ''} style={{
                    display: 'flex', gap: 10, alignItems: 'baseline', padding: '5px 0', textDecoration: 'none',
                    borderTop: n ? '1px solid var(--border-3)' : 'none',
                  }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 600, color: 'var(--crimson)', minWidth: 78, flexShrink: 0 }}>{id}</span>
                    <span style={{ fontSize: 12, color: 'var(--text-2)', lineHeight: 1.45, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                      {texts[`${g.framework}|${id}`] || ''}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          ))}
          {automated && (
            <p style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 11.5, color: 'var(--text-3)', margin: 0, lineHeight: 1.5 }}>
              <Sparkles size={11} style={{ color: 'var(--crimson)', flexShrink: 0, marginTop: 2 }} />
              {tx('Linked by RISYS from the findings and measurements that raised this risk.')}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
