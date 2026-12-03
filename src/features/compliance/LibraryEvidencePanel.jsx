import { Link } from 'react-router-dom'
import { FolderOpen, Plus } from 'lucide-react'
import { useAuth } from '@/hooks/useAuth'
import { usePermissions } from '@/hooks/usePermissions'
import { useAiSettings } from '@/hooks/useAskRisys'
import { useRequirementLibraryEvidence } from '@/hooks/useEvidenceAnalysis'
import { LibraryEvidenceVerdicts } from '@/features/evidence/verdicts'
import { ASK_RISYS_ENABLED } from '@/lib/env'
import { tx } from '@/lib/i18n'

/* Evidence-library items linked to this requirement, with their review state
 * and — when AI is on — RISYS's latest check verdict for this requirement.
 * "Add evidence" opens the library form with this requirement pre-linked;
 * with AI on, RISYS reads the new file and checks it against this requirement
 * as soon as it is saved. Read-only otherwise: linking and checking happen on
 * the evidence item itself. */
export function LibraryEvidencePanel({ frameworkId, requirementId }) {
  const { organization } = useAuth()
  const perms = usePermissions()
  const { rows, loading } = useRequirementLibraryEvidence(frameworkId, requirementId)
  const { enabled: aiOn } = useAiSettings(ASK_RISYS_ENABLED ? organization?.id : null)
  // The library links to these frameworks only (evidence_links_guard).
  const linkable = ['NCA ECC', 'NCA CCC', 'SDAIA PDPL'].includes(frameworkId)
  const canAdd = linkable && !perms.isReadOnly
  if (loading || (!rows.length && !canAdd)) return null
  const addHref = `/app/evidence/new?framework=${encodeURIComponent(frameworkId)}&requirement=${encodeURIComponent(requirementId)}`
  return (
    <div style={{ background: 'var(--bg-2)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: '14px 20px', marginBottom: 30 }}>
      <div className="flex items-center justify-between" style={{ marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
        <span className="flex items-center" style={{ gap: 8, fontSize: 'var(--t-section)', fontWeight: 600, color: 'var(--text)' }}>
          <FolderOpen size={14} style={{ color: 'var(--taupe)' }} /> {tx('Evidence library')}
          <span className="tnum" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', fontWeight: 400 }}>{rows.length}</span>
        </span>
        <span className="flex items-center" style={{ gap: 10 }}>
          {canAdd && <Link to={addHref} className="btn-secondary" style={{ padding: '4px 10px' }}><Plus size={12} /> {tx('Add evidence for this requirement')}</Link>}
          <Link to="/app/evidence" style={{ fontSize: 'var(--t-meta)' }}>{tx('Open library')}</Link>
        </span>
      </div>
      {rows.length ? <LibraryEvidenceVerdicts rows={rows} showVerdicts={ASK_RISYS_ENABLED && aiOn} />
        : <p style={{ margin: '4px 0 0', fontSize: 'var(--t-sm)', color: 'var(--text-3)' }}>{tx('No library evidence is linked to this requirement yet.')}</p>}
      {ASK_RISYS_ENABLED && aiOn && (
        <p style={{ margin: '6px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>
          {rows.length ? tx('Verdicts are RISYS AI advice on each file. They do not change this requirement’s status.')
            : tx('Files you add here are read and checked against this requirement automatically.')}
        </p>
      )}
    </div>
  )
}
