import { useState } from 'react'
import { Files, Upload, Loader2, FileText, History, Info } from 'lucide-react'
import { usePeople } from '@/hooks/usePeople'
import { useComplianceEvidence, useDocuments } from '@/hooks/useCompliance'
import { tx, appLocale } from '@/lib/i18n'

/* ── Documents and their versions ────────────────────────────────────────────
 *
 * Every document filed against this control, with its full version history.
 * "Upload new version" ties the file to the document by its id, so a renamed
 * file (Access_Policy_FINAL.pdf) still becomes the next version. Older versions
 * are kept and can be opened: an approval stays provable against the exact
 * file it approved.
 * -------------------------------------------------------------------------- */

const MAX_BYTES = 10 * 1024 * 1024 // the AI service's limit (MAX_FILE_MB)
const ACCEPT = '.pdf,.docx,.txt,.md,.csv'

const when = (iso) => (iso ? new Date(iso).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' }) : '')

export function DocumentVersionsPanel({ frameworkId, requirementId, canManage }) {
  const { members } = usePeople()
  const { uploadFile, signedUrl } = useComplianceEvidence(frameworkId, requirementId)
  const { documents, migrated, uploadVersion } = useDocuments(frameworkId, requirementId)
  const [busyId, setBusyId] = useState(null)
  const [openId, setOpenId] = useState(null)
  const [message, setMessage] = useState({ tone: '', text: '' })

  const nameOf = uid => {
    const m = members.find(x => x.user_id === uid)
    return m?.full_name || m?.email || tx('a team member')
  }

  const upload = async (doc, fileList) => {
    const file = fileList?.[0]
    if (!file) return
    if (file.size > MAX_BYTES) { setMessage({ tone: 'error', text: `${file.name} ${tx('is larger than 10 MB.')}` }); return }
    setMessage({ tone: '', text: '' })
    setBusyId(doc.id)
    try {
      const uploaded = await uploadFile(file, { index: false })
      const { version, unchanged } = await uploadVersion(doc.id, uploaded)
      setMessage(unchanged
        ? { tone: 'info', text: tx('This file is identical to the current version, so no new version was made.') }
        : { tone: 'ok', text: `${doc.title}: ${tx('version')} ${version.version_no} ${tx('is now the current version.')}` })
      setOpenId(doc.id)
    } catch (e) {
      setMessage({ tone: 'error', text: e.message })
    } finally {
      setBusyId(null)
    }
  }

  // Open the tab synchronously so the popup blocker allows it, then point it at the signed link.
  const openFile = async (path) => {
    const win = window.open('', '_blank')
    try {
      const url = await signedUrl(path)
      if (win) { win.opener = null; win.location.href = url }
    } catch (e) {
      win?.close()
      setMessage({ tone: 'error', text: e.message })
    }
  }

  if (!migrated) return null

  return (
    <section style={{ marginBottom: 30 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <Files size={14} style={{ color: 'var(--crimson)' }} />
        <h2 style={{ fontSize: 'var(--t-section)', fontWeight: 600, color: 'var(--text)', margin: 0 }}>{tx('Documents')}</h2>
      </div>

      <div style={{ background: 'var(--bg-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '18px 20px' }}>
        <p style={{ fontSize: 'var(--t-sm)', color: 'var(--text-2)', lineHeight: 1.6, margin: '0 0 14px' }}>
          {tx('Each document keeps every version. Upload a new version to replace the current one, even under a different file name; earlier versions stay available for audit.')}
        </p>

        {message.text && (
          <p role={message.tone === 'error' ? 'alert' : 'status'} style={{
            fontSize: 'var(--t-meta)', margin: '0 0 12px',
            color: message.tone === 'error' ? 'var(--critical)' : message.tone === 'ok' ? 'var(--low)' : 'var(--text-2)',
          }}>{message.text}</p>
        )}

        {documents.length === 0 && (
          <p style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: 0 }}>
            <Info size={13} /> {tx('No documents yet. Files uploaded as evidence for this control appear here with their versions.')}
          </p>
        )}

        {documents.map((doc, i) => {
          const current = doc.versions.find(v => !v.superseded_at) || doc.versions[0]
          const open = openId === doc.id
          const busy = busyId === doc.id
          return (
            <div key={doc.id} style={{ borderTop: i ? '1px solid var(--border-3)' : 'none', padding: i ? '12px 0 0' : 0, marginTop: i ? 12 : 0 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                <FileText size={14} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                <span style={{ fontSize: 'var(--t-sm)', fontWeight: 600, color: 'var(--text)' }}>{doc.title}</span>
                {current && (
                  <span className="tnum" style={{ fontSize: 12, padding: '1px 8px', borderRadius: 'var(--r-full)',
                    color: 'var(--low)', background: 'var(--low-bg)', border: '1px solid var(--low-bd)' }}>
                    v{current.version_no} · {tx('current')}
                  </span>
                )}
                <button type="button" onClick={() => setOpenId(open ? null : doc.id)} aria-expanded={open}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'none', border: 'none', padding: 0,
                    cursor: 'pointer', fontSize: 'var(--t-meta)', color: 'var(--text-2)' }}>
                  <History size={12} /> {doc.versions.length} {doc.versions.length === 1 ? tx('version') : tx('versions')}
                </button>
                {canManage && (
                  <label className="btn-secondary" style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, marginInlineStart: 'auto',
                    cursor: busy ? 'wait' : 'pointer', opacity: busyId && !busy ? 0.6 : 1,
                  }}>
                    {busy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                    {busy ? tx('Uploading…') : tx('Upload new version')}
                    <input type="file" accept={ACCEPT} disabled={!!busyId} style={{ display: 'none' }}
                      onChange={e => { upload(doc, e.target.files); e.target.value = '' }} />
                  </label>
                )}
              </div>

              {open && (
                <ol style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gap: 6 }}>
                  {doc.versions.map(v => (
                    <li key={v.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8,
                      fontSize: 'var(--t-meta)', color: v.superseded_at ? 'var(--text-3)' : 'var(--text-2)' }}>
                      <span className="tnum" style={{ fontWeight: 600, minWidth: 28 }}>v{v.version_no}</span>
                      <button type="button" onClick={() => openFile(v.storage_path)}
                        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--crimson)', fontSize: 'inherit' }}>
                        {v.file_name}
                      </button>
                      <span>{when(v.uploaded_at)} · {nameOf(v.uploaded_by)}</span>
                      <span>{v.superseded_at ? `${tx('replaced')} ${when(v.superseded_at)}` : tx('current')}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
