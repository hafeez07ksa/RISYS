import { useState, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  Zap, ShieldCheck, BookOpen, FileText, Link2, Info, ChevronRight, ClipboardList,
  CheckCircle2, XCircle, MinusCircle, HelpCircle, AlertTriangle, Clock, ScanSearch,
} from 'lucide-react'
import { usePermissions } from '@/hooks/usePermissions'
import { SelectField } from '@/components/ui/Combobox'
import { Skeleton, SkeletonText } from '@/components/ui/Skeleton'
import { BackLink } from '@/components/ui/BackLink'
import {
  getFramework, STATUS_CONFIG, STATUS_OPTIONS,
  useScopedRequirements, useComplianceStatuses, useFrameworkMappings,
  useRequirementAutomation, useRequirementFindings, hasFindingsWarning,
  computeEffectiveStatus, isSubControl,
  isAutomated, hasAutomatedResult, isOverridingEvidence,
} from '@/hooks/useCompliance'
import { ControlMapper } from './ComplianceFrameworkPage'
import { EvidenceCompliancePanel } from './EvidenceCompliancePanel'
import { AiEvidenceReviewPanel } from './AiEvidenceReviewPanel'
import { DocumentVersionsPanel } from './DocumentVersionsPanel'
import { buildReviewContext } from '@/lib/evidenceReview'
import { LibraryEvidencePanel } from './LibraryEvidencePanel'
import { AUTOMATION_META } from '@/data/eccAutomation'
import {
  automationClassForFramework, mainIdForFramework, evidenceRequirementForFramework, hasAutomationClasses,
} from '@/data/frameworkAutomation'
import { CCC_EXTENDS_ECC, CCC_LEVELS, cccRoleOf } from '@/data/cccAutomation'
import {
  PDPL_LAW_REFS, PDPL_ALSO_SERVES_ECC, PDPL_CONDITION_LABELS, pdplConditionFor, pdplLabel, printedSubId,
} from '@/data/pdplAutomation'
import { ApplicabilityChip } from './ComplianceFrameworkPage'
import { tx, appLocale } from '@/lib/i18n'
import { useRequirementRisks } from '@/hooks/useRiskRequirements'
import { bandFor, bandMeta } from '@/lib/matrix'
import { ShieldAlert as RiskIcon } from 'lucide-react'

const GUIDE_SECTIONS = [
  { key: 'plain',     label: tx('In plain terms') },
  { key: 'how',       label: tx('How to implement') },
  { key: 'evidence',  label: tx('Evidence to keep') },
  { key: 'platforms', label: tx('Platforms') },
  { key: 'in_risys',  label: tx('In RISYS') },
]

/*
 * ── Control detail ──────────────────────────────────────────────────────────
 *
 * One page per requirement. It answers, in order:
 *
 *   What does the regulation actually say?     — verbatim clause + subcontrols
 *   What does it mean and how do I do it?      — NCA guidance, RISYS commentary
 *   Where do we stand and how do we know?      — signals, status, evidence
 *
 * The ordering is deliberate. An auditor reads the clause first and the
 * entity's position last, and every claim on the page can be traced to a
 * source: published text, named guidance with its version, a measured signal
 * with its timestamp, or a named person who set a status.
 *
 * ── On the layout ───────────────────────────────────────────────────────────
 *
 * The measure is capped at ~72 characters. This page is the one place in the
 * product people actually *read* rather than scan, and NCA's guidance bullets
 * run long — at full viewport width a single bullet was setting at 150+
 * characters, where the eye loses its place on the return sweep. Everything
 * else here follows from that: the column is narrow, so the page has to earn
 * its hierarchy through weight and spacing rather than through width.
 *
 * Sources are never merged. Each panel is badged with its publisher and
 * version, because "the regulator says" and "we think" are different claims
 * and an auditor is entitled to tell them apart at a glance.
 */

/* The page uses the full width: the rail sits hard against the right edge and
 * the reading column takes everything else. An earlier pass pinned the column
 * to 720px and left-aligned the pair, which put a dead band of empty canvas
 * down the right of a 1900px screen.
 *
 * Prose still needs a ceiling — past ~95 characters the eye loses the return
 * sweep — but the ceiling is now generous and only bites on very wide monitors,
 * where the alternative was that empty band. On a laptop nothing is capped. */
const MEASURE_MAX = 1040     // ~95ch at 14px; only engages above ~1500px viewport
const RAIL        = 340

const SIGNAL_TONES = {
  pass:           { color: 'var(--low)',      bg: 'var(--low-bg)',      label: tx('Pass'),         Icon: CheckCircle2 },
  fail:           { color: 'var(--critical)', bg: 'var(--critical-bg)', label: tx('Fail'),         Icon: XCircle },
  partial:        { color: 'var(--medium)',   bg: 'var(--medium-bg)',   label: tx('Partial'),      Icon: AlertTriangle },
  not_applicable: { color: 'var(--text-3)',   bg: 'var(--surface)',     label: 'N/A',          Icon: MinusCircle },
  unknown:        { color: 'var(--text-3)',   bg: 'var(--surface)',     label: tx('Not measured'), Icon: HelpCircle },
}

const FINDING_TONES = {
  critical: { color: 'var(--critical)', label: tx('Critical') },
  warning:  { color: 'var(--medium)',   label: tx('Warning') },
  info:     { color: 'var(--text-3)',   label: tx('Info') },
}

const FINDING_CONNECTORS = {
  m365:       tx('Microsoft 365'),
  defender:   tx('Microsoft Defender'),
  sharepoint: tx('SharePoint'),
}

// How many open findings the rail lists before pointing to the Findings page.
const FINDINGS_SHOWN = 6

/* ── Building blocks ─────────────────────────────────────────────────────── */

/* A source panel. The heading sits outside the card so the card holds only
 * content — the old version put title, subtitle and badge inside the same
 * bordered box as the prose, which is what made the page read as one
 * undifferentiated slab. */
function Source({ icon: Icon, title, attribution, badge, children }) {
  return (
    <section style={{ marginBottom: 30 }}>
      <div style={{
        display: 'flex', alignItems: 'baseline', justifyContent: 'space-between',
        gap: 14, marginBottom: 10,
      }}>
        <div style={{ minWidth: 0 }}>
          <h2 style={{
            display: 'flex', alignItems: 'center', gap: 7,
            fontSize: 13.5, fontWeight: 600, color: 'var(--text)', margin: 0,
          }}>
            {Icon && <Icon size={14} style={{ color: 'var(--rose)', flexShrink: 0 }} />}
            {title}
          </h2>
          {attribution && (
            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: '3px 0 0 21px' }}>
              {attribution}
            </p>
          )}
        </div>
        {badge}
      </div>
      {children}
    </section>
  )
}

function Panel({ children, style }) {
  return (
    <div style={{
      background: 'var(--bg-2)', border: '1px solid var(--border)',
      borderRadius: 'var(--r-md)', padding: '18px 20px', ...style,
    }}>
      {children}
    </div>
  )
}

/* Subsection label inside a guidance panel. Previously three uppercase rose
 * headings stacked in every panel, which shouted louder than the clause they
 * were explaining. Now sentence case, quiet, with a rule to separate. */
function SubHead({ children }) {
  return (
    <p style={{
      fontSize: 'var(--t-meta)', fontWeight: 600, letterSpacing: '0.02em',
      color: 'var(--text-2)', margin: '0 0 9px',
    }}>{children}</p>
  )
}

function BulletList({ items, dir }) {
  return (
    <ul dir={dir} style={{ display: 'flex', flexDirection: 'column', gap: 8, listStyle: 'none', padding: 0, margin: 0 }}>
      {items.map((b, i) => (
        <li key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', paddingInlineStart: b.level * 20 }}>
          <span style={{
            width: b.level === 0 ? 4 : 3, height: b.level === 0 ? 4 : 3,
            borderRadius: '50%', flexShrink: 0, marginTop: b.level === 0 ? 8 : 8.5,
            background: b.level === 0 ? 'var(--rose)' : 'var(--taupe)',
          }} />
          <span style={{
            fontSize: b.level === 0 ? 13.5 : 13, lineHeight: 1.7,
            color: b.level === 0 ? 'var(--text-2)' : 'var(--text-3)',
          }}>{b.text}</span>
        </li>
      ))}
    </ul>
  )
}

/* A caveat is not body text and must not read as one. It carries an icon and a
 * tinted ground so it is legible as an editorial note about the source above
 * it — here, that NCA's guide predates ECC-2 and may lag the clause. */
function Caveat({ children }) {
  return (
    <div style={{
      display: 'flex', gap: 9, alignItems: 'flex-start',
      marginTop: 18, padding: '11px 13px',
      background: 'var(--surface)', borderRadius: 'var(--r)',
      border: '1px solid var(--border)',
    }}>
      <Info size={13} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', lineHeight: 1.65, margin: 0 }}>
        {children}
      </p>
    </div>
  )
}

/* Right-rail card. Lighter chrome than the main column so the rail reads as
 * supporting apparatus rather than a second article. */
function RailCard({ icon: Icon, title, action, children, muted }) {
  return (
    <div style={{
      background: 'var(--bg-2)', border: '1px solid var(--border)',
      borderRadius: 'var(--r-md)', overflow: 'hidden',
    }}>
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
        padding: '10px 14px', borderBottom: '1px solid var(--border-3)',
        background: 'var(--bg-2)',
      }}>
        <h3 style={{
          display: 'flex', alignItems: 'center', gap: 6,
          fontSize: 'var(--t-sm)', fontWeight: 600, color: 'var(--text)', margin: 0,
        }}>
          {Icon && <Icon size={12.5} style={{ color: 'var(--taupe)' }} />}
          {title}
        </h3>
        {action}
      </div>
      <div style={{ padding: '12px 14px', background: muted ? 'var(--bg-2)' : undefined }}>
        {children}
      </div>
    </div>
  )
}

function RailEmpty({ children }) {
  return (
    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', lineHeight: 1.6, margin: 0 }}>
      {children}
    </p>
  )
}

/* ── Page ────────────────────────────────────────────────────────────────── */
export function ComplianceControlPage({ frameworkId, requirementId, onBack, onOpenControl }) {
  const fw = getFramework(frameworkId)
  const perms = usePermissions()
  // The compliance writer tier — what the compliance_statuses, compliance_evidence and mapping policies allow.
  const canManage = perms.isComplianceWriter

  const {
    requirements: scopedRequirements, allRequirements, loading: reqLoading, profile: scopeProfile, profileKind,
  } = useScopedRequirements(frameworkId)
  const isCcc = frameworkId === 'NCA CCC'
  const isPdpl = frameworkId === 'SDAIA PDPL'
  const cccScope = profileKind === 'ccc' ? scopeProfile : null
  const pdplScope = profileKind === 'pdpl' ? scopeProfile : null
  // CCC rows carry _applicability for the workspace's role and level; a CCC id
  // outside that role still opens (from a link or search) but says so. PDPL
  // rows carry it for the workspace's PDPL scope; reference articles open too.
  const requirements = (isCcc && cccScope) || (isPdpl && pdplScope) ? scopedRequirements : allRequirements
  const { statuses, setStatus, refetch: refetchStatuses } = useComplianceStatuses(frameworkId)
  const { controls, mappingsFor, controlsFor, linkControl, unlinkControl } = useFrameworkMappings(frameworkId)
  const { automation } = useRequirementAutomation(frameworkId)
  const { findings: reqFindings } = useRequirementFindings(frameworkId)
  // Risks linked to this requirement or one of its subcontrols, in any state.
  const { risks: reqRisks } = useRequirementRisks(frameworkId, requirementId)

  // CCC builds on ECC: show where the ECC controls it extends stand, and on
  // an ECC control, the CCC controls in this workspace's scope that extend it.
  const { statuses: eccStatuses } = useComplianceStatuses(isCcc || isPdpl ? 'NCA ECC' : null)
  const { automation: eccAutomation } = useRequirementAutomation(isCcc || isPdpl ? 'NCA ECC' : null)

  const [guidance, setGuidance] = useState(null)
  const [guidanceError, setGuidanceError] = useState(false)
  const [implGuide, setImplGuide] = useState(null)
  const [showMap, setShowMap] = useState(false)
  const [notes, setNotes] = useState('')
  const [savingNotes, setSavingNotes] = useState(false)

  // Bundled reference content — loaded on demand, never per tenant.
  useEffect(() => {
    let cancelled = false
    setGuidance(null); setGuidanceError(false)
    const load = frameworkId === 'NCA CCC' ? import('@/data/cccGuidance.json')
      : frameworkId === 'SDAIA PDPL' ? import('@/data/pdplGuidance.json')
      : import('@/data/eccGuidance.json')
    load
      .then(m => { if (!cancelled) setGuidance(m.default ?? m) })
      .catch(() => { if (!cancelled) setGuidanceError(true) })
    return () => { cancelled = true }
  }, [frameworkId])

  // The implementation guide covers every ECC main control; subcontrols read their parent's entry.
  useEffect(() => {
    if (frameworkId !== 'NCA ECC') return
    let cancelled = false
    import('@/data/eccImplementationGuide.json')
      .then(m => { if (!cancelled) setImplGuide(m.default ?? m) })
      .catch(() => { /* optional reference content */ })
    return () => { cancelled = true }
  }, [frameworkId])

  const idKey   = fw?.requirementKey || 'control_id'
  const textKey = fw?.textKey || 'control_text'

  const scopedReq = useMemo(
    () => requirements.find(r => r[idKey] === requirementId),
    [requirements, requirementId, idKey]
  )
  const req = scopedReq || allRequirements.find(r => r[idKey] === requirementId)
  const outOfCccScope = isCcc && !!req && (!cccScope || !scopedReq)
  // PDPL: a reference article (definitions, the regulator, the Law text the
  // Regulations implement), or a requirement while PDPL is not in scope.
  const pdplReference = isPdpl && !!req && !req.is_requirement
  const outOfPdplScope = isPdpl && !!req && req.is_requirement && !pdplScope
  const applicability = scopedReq?._applicability || null

  const children = useMemo(
    () => requirements
      .filter(r => isSubControl(r) && String(r[idKey]).replace(/-[0-9]+$/, '') === requirementId)
      .sort((a, b) => String(a[idKey]).localeCompare(String(b[idKey]), undefined, { numeric: true })),
    [requirements, requirementId, idKey]
  )
  const parentId = isSubControl(req || {}) ? requirementId.replace(/-[0-9]+$/, '') : null

  const statusRow = statuses[requirementId]
  const auto      = automation[requirementId]
  const mapped    = controlsFor(requirementId)
  const effective = computeEffectiveStatus(statusRow?.status, mapped, auto)
  const conflict  = isOverridingEvidence(statusRow?.status, auto)
  const openFindings = reqFindings[requirementId]
  const findingsWarning = hasFindingsWarning(effective, openFindings)

  useEffect(() => { setNotes(statusRow?.notes || '') }, [statusRow?.notes, requirementId])

  const node = guidance?.controls?.[requirementId]
  // Same source as the list filter, covering all 108 main controls (the guidance file carried 20).
  const cls = AUTOMATION_META[automationClassForFramework(fw?.id, requirementId)] ?? null

  const isEcc = fw?.id === 'NCA ECC'
  const classified = hasAutomationClasses(fw?.id)
  const isSub = isSubControl(req || {})
  const mainId = mainIdForFramework(fw?.id, requirementId)
  // CCC: no evidence form outside the workspace's scope, or where the level makes the control not applicable.
  const evidenceAllowed = isCcc ? (!outOfCccScope && applicability !== 'not_applicable')
    : isPdpl ? (!!scopedReq && applicability !== 'not_applicable')
    : true
  const evidence = classified && !isSub && evidenceAllowed
    ? evidenceRequirementForFramework(fw?.id, requirementId, { measured: hasAutomatedResult(auto), level: cccScope?.level })
    : null
  const evidenceParent = classified && isSub && automationClassForFramework(fw?.id, requirementId) ? mainId : null
  const guideEntry = isEcc ? implGuide?.controls?.[mainId] : null

  // ECC controls a CCC main control extends ("In addition to ECC 2-2-3 …")
  const extendsEcc = isCcc && !isSub ? (req?.ecc_refs?.length ? req.ecc_refs : CCC_EXTENDS_ECC[requirementId] || []) : []
  // PDPL: the Law articles this requirement implements, and the ECC controls its evidence also serves
  const pdplLawRefs = isPdpl && !isSub ? (req?.law_refs?.length ? req.law_refs : PDPL_LAW_REFS[requirementId] || []) : []
  const pdplAlsoServes = isPdpl && !isSub ? PDPL_ALSO_SERVES_ECC[requirementId] || [] : []
  const pdplCondition = isPdpl ? pdplConditionFor(requirementId) : null
  // CCC controls in scope that extend this ECC control
  const extendedByCcc = isEcc && cccScope
    ? Object.entries(CCC_EXTENDS_ECC)
        .filter(([cid, refs]) => refs.includes(requirementId) && cccScope.roles.includes(cccRoleOf(cid)))
        .map(([cid]) => cid)
    : []
  // A semi-automated control cannot be complied over a failing measurement.
  const measuredBlocker = evidence?.mode === 'semi' && hasAutomatedResult(auto)
    && ['not_compliant', 'partial'].includes(auto.automated_status)
    ? `The connector measures this control as ${STATUS_CONFIG[auto.automated_status]?.label}. Resolve what it reports before complying.`
    : null
  // What an AI evidence review checks an uploaded document against: the same checklist a person would complete.
  // Only generic NCA content comes from here; the organisation's own expected evidence is added server-side.
  const reviewContext = evidence && evidence.mode !== 'attestation'
    ? buildReviewContext({ controlText: req?.[textKey], guideEntry, def: evidence.def })
    : null
  // Manual and semi-automated controls reach Compliant only through the evidenced Comply flow.
  const statusOptions = ['manual', 'semi'].includes(evidence?.mode) ? STATUS_OPTIONS.filter(o => o.value !== 'compliant') : STATUS_OPTIONS

  const childrenWithGuidance = useMemo(
    () => children
      .map(c => c[idKey])
      .filter(sid => guidance?.controls?.[sid]?.nca_official),
    [children, guidance, idKey]
  )

  const saveNotes = async () => {
    setSavingNotes(true)
    try { await setStatus(requirementId, effective, notes) }
    finally { setSavingNotes(false) }
  }

  if (reqLoading) {
    return (
      <div style={{ padding: 'var(--s-6) var(--gutter)', maxWidth: MEASURE_MAX }}>
        <Skeleton width={150} height={10} />
        <div style={{ height: 12 }} />
        <Skeleton width={90} height={22} />
        <div style={{ height: 24 }} />
        <Panel><SkeletonText lines={4} /></Panel>
      </div>
    )
  }

  if (!fw || !req) {
    return (
      <div style={{ padding: 'var(--s-10) var(--gutter)' }}>
        <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-3)' }}>{tx('No control')} {requirementId} {tx('in')} {frameworkId}.
                  </p>
        <button onClick={onBack} className="btn-secondary" style={{ marginTop: 14 }}>{tx('Back to')} {fw?.label || 'framework'}
        </button>
      </div>
    )
  }

  const text = req[textKey] || ''
  const statusCfg = STATUS_CONFIG[effective] || {}

  return (
    <>

      {/* ── Header ───────────────────────────────────────────────────────────
          Back steps up the tree by one level rather than running the browser
          history, so it is predictable: a subcontrol goes to its parent
          control, a control goes to the framework, and from there to
          Compliance. Chaining it walks you out of the hierarchy the same way
          every time, which history cannot promise — arriving at 2-2-3-1 from
          a search result would otherwise send "back" to the search.

          The domain path is an eyebrow so the reference number is the first
          thing read. */}
      <header style={{
        padding: 'var(--s-5) var(--gutter) var(--s-4)',
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-2)',
      }}>
        {/* Up one level: subcontrol → parent control → framework */}
        <BackLink
          to={() => (parentId ? onOpenControl(parentId) : onBack?.())}
          style={{ marginBottom: 10 }}
        >
          {parentId
            ? <>{tx('Back to')} <span className="mono">{parentId}</span></>
            : <>{tx('Back to')} {fw.label}</>}
        </BackLink>

        <div style={{
          display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
          gap: 20, flexWrap: 'wrap',
        }}>
          <div style={{ minWidth: 0 }}>
            <p className="eyebrow" style={{ marginBottom: 6 }}>
              {req.domain_name}
              {req.subdomain_name ? ` · ${req.subdomain_id} ${req.subdomain_name}` : ''}
            </p>

            <div style={{ display: 'flex', alignItems: 'center', gap: 11, flexWrap: 'wrap' }}>
              <h1 className="mono" style={{
                fontSize: 19, fontWeight: 700, color: 'var(--text)', margin: 0, letterSpacing: '0.01em',
              }}>
                {requirementId}
              </h1>

              {cls && (
                <span title={cls.note} style={{
                  fontSize: 'var(--t-micro)', padding: '2px 8px', borderRadius: 'var(--r-full)',
                  fontWeight: 600, color: cls.tone, background: cls.bg, border: `1px solid ${cls.border}`,
                }}>{cls.label}</span>
              )}

              {isCcc && req.role && (
                <span title={req.role === 'CSP' ? tx('Cloud service provider control') : tx('Cloud service tenant control')} style={{
                  fontSize: 'var(--t-micro)', padding: '2px 8px', borderRadius: 'var(--r-full)', fontWeight: 600,
                  color: '#6d28d9', background: '#f5f3ff', border: '1px solid #ddd6fe',
                }}>{req.role === 'CSP' ? tx('Provider (CSP)') : tx('Tenant (CST)')}</span>
              )}

              <ApplicabilityChip value={applicability} frameworkId={frameworkId} />

              {isPdpl && req.regulation_part && (
                <span style={{
                  fontSize: 'var(--t-micro)', padding: '2px 8px', borderRadius: 'var(--r-full)', fontWeight: 600,
                  color: '#166534', background: '#f0fdf4', border: '1px solid #bbf7d0',
                }}>{tx(req.regulation_part)}</span>
              )}

              {isSubControl(req) && (
                <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)' }}>{tx('Subcontrol of')} <span className="mono">{parentId}</span>
                </span>
              )}
            </div>
          </div>

          <span style={{
            fontSize: 'var(--t-sm)', padding: '5px 12px', borderRadius: 'var(--r-full)',
            fontWeight: 600, flexShrink: 0,
            color: statusCfg.color, background: statusCfg.bg,
            border: `1px solid ${statusCfg.border}`,
          }}>
            {statusCfg.label}
          </span>
        </div>
      </header>

      <div style={{ padding: 'var(--s-6) var(--gutter) var(--s-12)' }}>
        <div style={{
          display: 'grid',
          gridTemplateColumns: `minmax(0, 1fr) ${RAIL}px`,
          gap: 36, alignItems: 'start', width: '100%',
        }}>

          {/* ── Main column ────────────────────────────────────────────── */}
          <div style={{ minWidth: 0, maxWidth: MEASURE_MAX }}>

            {/* The clause. Given the strongest treatment on the page — a
                crimson rule and larger measure — because everything below is
                commentary on it. */}
            <Source
              icon={FileText}
              title={tx('Control')}
              attribution={`${fw.fullName} ${fw.version} · reproduced without abridgement`}
            >
              <div style={{
                background: 'var(--bg-2)', border: '1px solid var(--border)',
                borderInlineStart: '3px solid var(--crimson)',
                borderRadius: 'var(--r-md)', padding: '20px 22px',
              }}>
                <p style={{ fontSize: 15, lineHeight: 1.78, color: 'var(--text)', margin: 0 }}>
                  {text}
                </p>

                {children.length > 0 && (
                  <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
                    <SubHead>{tx('Subcontrols')}</SubHead>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                      {children.map(sub => {
                        const sid = sub[idKey]
                        const sAuto = automation[sid]
                        return (
                          <button
                            key={sid}
                            onClick={() => onOpenControl(sid)}
                            className="row-hover"
                            style={{
                              display: 'flex', gap: 12, alignItems: 'flex-start', textAlign: 'start',
                              background: 'none', border: 'none', width: '100%',
                              padding: '9px 10px', margin: '0 -10px', cursor: 'pointer',
                              borderRadius: 'var(--r)',
                            }}
                          >
                            <span className="mono" style={{
                              fontSize: 'var(--t-sm)', color: 'var(--crimson)', flexShrink: 0,
                              minWidth: 52, paddingTop: 1, fontWeight: 500,
                            }}>
                              {printedSubId(sid)}
                            </span>
                            <span style={{ fontSize: 13.5, lineHeight: 1.65, color: 'var(--text-2)', flex: 1 }}>
                              {sub[textKey]}
                            </span>
                            {isAutomated(sAuto) && (
                              <Zap size={11} style={{ color: 'var(--info)', flexShrink: 0, marginTop: 4 }}
                                aria-label={tx('Has a measured signal')} />
                            )}
                            <ChevronRight
                              size={13}
                              style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }}
                              className='rtl-flip' />
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </Source>

            {outOfCccScope && (
              <Panel style={{ marginBottom: 30, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <Info size={14} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
                  <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>
                    {cccScope
                      ? (req.role === 'CSP'
                          ? tx('This control applies to cloud service providers (CSP), which is outside your CCC scope.')
                          : tx('This control applies to cloud service tenants (CST), which is outside your CCC scope.'))
                      : tx('NCA CCC is not in scope for this workspace yet. A workspace administrator sets the CCC role and data level in Settings → Organization.')}
                  </p>
                </div>
              </Panel>
            )}

            {(pdplReference || outOfPdplScope) && (
              <Panel style={{ marginBottom: 30, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <Info size={14} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
                  <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>
                    {pdplReference
                      ? (req.part === 'L'
                          ? tx('Reference text. RISYS scores the Law through the Implementing Regulation and Transfer Regulation articles that implement it.')
                          : tx('Reference text: definitions, scope or the duties of the Competent Authority. It puts no obligation on the Controller and is not scored.'))
                      : tx('SDAIA PDPL is not in scope for this workspace yet. A workspace administrator sets the PDPL scope in Settings → Organization.')}
                  </p>
                </div>
              </Panel>
            )}

            {isPdpl && pdplScope && applicability === 'not_applicable' && (
              <Panel style={{ marginBottom: 30, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <Info size={14} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
                  <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>
                    {tx('{{condition}}. Your PDPL scope says it does not, so this article is not applicable and does not count towards the PDPL score. A workspace administrator can change the scope in Settings → Organization.',
                      { condition: tx(PDPL_CONDITION_LABELS[pdplCondition] || 'Applies only in some cases') })}
                  </p>
                </div>
              </Panel>
            )}

            {(pdplLawRefs.length > 0 || pdplAlsoServes.length > 0) && (
              <Source
                icon={Link2}
                title={tx('Where it comes from')}
                attribution={tx('The Law article this requirement implements, and the NCA ECC controls the same evidence serves.')}
              >
                <Panel>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {pdplLawRefs.map(lid => (
                      <Link key={lid} to={`/app/compliance/${encodeURIComponent('SDAIA PDPL')}/${encodeURIComponent(lid)}`}
                        style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none' }}>
                        <span className="mono" style={{ fontSize: 'var(--t-sm)', color: 'var(--crimson)', fontWeight: 600, minWidth: 90 }}>
                          {pdplLabel(lid)}
                        </span>
                        <span style={{ fontSize: 'var(--t-sm)', color: 'var(--text-2)' }}>{tx('Personal Data Protection Law')}</span>
                        <ChevronRight size={12} className="rtl-flip" style={{ color: 'var(--taupe)', marginInlineStart: 'auto' }} />
                      </Link>
                    ))}
                    {pdplAlsoServes.map(eid => {
                      const st = computeEffectiveStatus(eccStatuses[eid]?.status, [], eccAutomation[eid])
                      const sc = STATUS_CONFIG[st] || STATUS_CONFIG.not_started
                      return (
                        <Link key={eid} to={`/app/compliance/${encodeURIComponent('NCA ECC')}/${encodeURIComponent(eid)}`}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none' }}>
                          <span className="mono" style={{ fontSize: 'var(--t-sm)', color: 'var(--crimson)', fontWeight: 600, minWidth: 90 }}>
                            ECC {eid}
                          </span>
                          <span style={{
                            fontSize: 'var(--t-micro)', padding: '1px 7px', borderRadius: 'var(--r-full)', fontWeight: 600,
                            color: sc.color, background: sc.bg, border: `1px solid ${sc.border}`,
                          }}>{sc.label}</span>
                          <ChevronRight size={12} className="rtl-flip" style={{ color: 'var(--taupe)', marginInlineStart: 'auto' }} />
                        </Link>
                      )
                    })}
                  </div>
                </Panel>
              </Source>
            )}

            {isCcc && !outOfCccScope && applicability && applicability !== 'mandatory' && (
              <Panel style={{ marginBottom: 30, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <Info size={14} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
                  <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>
                    {applicability === 'optional'
                      ? tx('Optional at {{level}} (CCC Annex A). You can still evidence it; it does not count towards the CCC score.', { level: tx(CCC_LEVELS[cccScope.level].label) })
                      : tx('Not applicable at {{level}} (CCC Annex A). It does not count towards the CCC score.', { level: tx(CCC_LEVELS[cccScope.level].label) })}
                  </p>
                </div>
              </Panel>
            )}

            {extendsEcc.length > 0 && (
              <Source
                icon={Link2}
                title={tx('Builds on ECC')}
                attribution={tx('CCC adds these requirements to the ECC controls below; both must be met.')}
              >
                <Panel>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {extendsEcc.map(eid => {
                      const st = computeEffectiveStatus(eccStatuses[eid]?.status, [], eccAutomation[eid])
                      const sc = STATUS_CONFIG[st] || STATUS_CONFIG.not_started
                      return (
                        <Link key={eid} to={`/app/compliance/${encodeURIComponent('NCA ECC')}/${encodeURIComponent(eid)}`}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none' }}>
                          <span className="mono" style={{ fontSize: 'var(--t-sm)', color: 'var(--crimson)', fontWeight: 600, minWidth: 64 }}>
                            ECC {eid}
                          </span>
                          <span style={{
                            fontSize: 'var(--t-micro)', padding: '1px 7px', borderRadius: 'var(--r-full)', fontWeight: 600,
                            color: sc.color, background: sc.bg, border: `1px solid ${sc.border}`,
                          }}>{sc.label}</span>
                          <ChevronRight size={12} className="rtl-flip" style={{ color: 'var(--taupe)', marginInlineStart: 'auto' }} />
                        </Link>
                      )
                    })}
                  </div>
                </Panel>
              </Source>
            )}

            {extendedByCcc.length > 0 && (
              <Panel style={{ marginBottom: 30, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <Link2 size={14} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
                  <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>
                    {tx('NCA CCC extends this control for your cloud services:')}{' '}
                    {extendedByCcc.map((cid, i) => (
                      <span key={cid}>
                        {i > 0 && ', '}
                        <Link to={`/app/compliance/${encodeURIComponent('NCA CCC')}/${encodeURIComponent(cid)}`}
                          className="mono" style={{ color: 'var(--crimson)', fontSize: 'var(--t-sm)', fontWeight: 500 }}>
                          {cid}
                        </Link>
                      </span>
                    ))}
                  </p>
                </div>
              </Panel>
            )}

            {evidence && (
              <EvidenceCompliancePanel
                key={`${requirementId}:${evidence.mode}`}
                frameworkId={frameworkId}
                requirementId={requirementId}
                mode={evidence.mode}
                def={evidence.def}
                statusRow={statusRow}
                canManage={canManage}
                measuredBlocker={measuredBlocker}
                onComplied={refetchStatuses}
              />
            )}

            <DocumentVersionsPanel
              key={`documents:${requirementId}`}
              frameworkId={frameworkId}
              requirementId={requirementId}
              canManage={canManage}
            />

            {reviewContext && (
              <AiEvidenceReviewPanel
                key={`ai-review:${requirementId}`}
                frameworkId={frameworkId}
                requirementId={requirementId}
                context={reviewContext}
                canManage={canManage}
                blocker={measuredBlocker}
                onDecided={refetchStatuses}
              />
            )}

            {evidenceParent && (
              <Panel style={{ marginBottom: 30, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <ShieldCheck size={14} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
                  <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>{tx('Evidence for this subcontrol is recorded once, against its main control')}{' '}
                    <button
                      onClick={() => onOpenControl(evidenceParent)}
                      className="mono"
                      style={{
                        background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                        color: 'var(--crimson)', fontSize: 'var(--t-sm)', fontWeight: 500,
                      }}>
                      {evidenceParent}
                    </button>.
                  </p>
                </div>
              </Panel>
            )}

            {/* Evidence-library items linked here, with RISYS's check verdict when AI is on */}
            <LibraryEvidencePanel key={`lib:${frameworkId}:${requirementId}`} frameworkId={frameworkId} requirementId={requirementId} />

            {/* Guidance, by source, attributed */}
            {guidanceError && (
              <Panel style={{ marginBottom: 30 }}>
                <RailEmpty>{tx('Reference guidance could not be loaded.')}</RailEmpty>
              </Panel>
            )}

            {!guidance && !guidanceError && (
              <Panel style={{ marginBottom: 30 }}><SkeletonText lines={5} /></Panel>
            )}

            {guidance && ['nca_official', 'risys'].map(srcKey => {
              const sections = node?.[srcKey]
              // CCC guidance comes from two NCA guides (tenant / provider); the node names which.
              const src = guidance.sources[srcKey === 'nca_official' ? (node?.nca_source || srcKey) : srcKey]
              if (!sections || !src) return null
              const regulatory = src.authority === 'regulatory'
              return (
                <Source
                  key={srcKey}
                  icon={srcKey === 'nca_official' ? BookOpen : Info}
                  title={src.label}
                  attribution={`${src.publisher} · ${src.version}`}
                  badge={
                    <span style={{
                      fontSize: 'var(--t-micro)', padding: '2px 8px', borderRadius: 'var(--r-full)',
                      fontWeight: 600, flexShrink: 0,
                      color: regulatory ? 'var(--info)' : 'var(--text-3)',
                      background: regulatory ? 'var(--info-bg)' : 'var(--surface-2)',
                      border: `1px solid ${regulatory ? 'var(--info-bd)' : 'var(--border)'}`,
                    }}>
                      {regulatory ? tx('Regulatory') : tx('Internal')}
                    </span>
                  }
                >
                  <Panel>
                    {sections.map((sec, i) => (
                      <div key={sec.key} style={{
                        marginTop: i === 0 ? 0 : 20,
                        paddingTop: i === 0 ? 0 : 18,
                        borderTop: i === 0 ? 'none' : '1px solid var(--border-3)',
                      }}>
                        <SubHead>{sec.label}</SubHead>
                        <BulletList items={sec.items} dir={sec.dir} />
                      </div>
                    ))}
                    {src.caveat && <Caveat>{src.caveat}</Caveat>}
                  </Panel>
                </Source>
              )
            })}

            {guidance && !node?.nca_official && !node?.risys && !guideEntry && childrenWithGuidance.length === 0 && (
              <Panel style={{ marginBottom: 30 }}>
                <RailEmpty>{tx('No implementation guidance loaded for this control.')}</RailEmpty>
              </Panel>
            )}

            {/* NCA writes its guidance against the subcontrols of a "minimum
                requirements" control, not the lead-in clause. Say so, rather
                than showing an empty panel that looks like a gap. */}
            {guidance && !node?.nca_official && childrenWithGuidance.length > 0 && (
              <Panel style={{ marginBottom: 30, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <Info size={14} style={{ color: 'var(--taupe)', flexShrink: 0, marginTop: 2 }} />
                  <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>{tx(
                    'NCA publishes its guidance for this control against each of its subcontrols rather than the lead-in clause. Open'
                  )}{' '}
                    {childrenWithGuidance.map((sid, i) => (
                      <span key={sid}>
                        {i > 0 && (i === childrenWithGuidance.length - 1 ? tx(' and ') : ', ')}
                        <button
                          onClick={() => onOpenControl(sid)}
                          className="mono"
                          style={{
                            background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                            color: 'var(--crimson)', fontSize: 'var(--t-sm)', fontWeight: 500,
                          }}>
                          {printedSubId(sid)}
                        </button>
                      </span>
                    ))}
                    {' '}{tx('for it.')}</p>
                </div>
              </Panel>
            )}
            {guideEntry && (
              <Source
                icon={ClipboardList}
                title={implGuide.source.label}
                attribution={`${implGuide.source.publisher} · ${implGuide.source.version}${isSub ? ` · from main control ${mainId}` : ''}`}
                badge={
                  <span style={{
                    fontSize: 'var(--t-micro)', padding: '2px 8px', borderRadius: 'var(--r-full)',
                    fontWeight: 600, flexShrink: 0,
                    color: 'var(--text-3)', background: 'var(--surface-2)', border: '1px solid var(--border)',
                  }}>{tx('Internal')}</span>
                }
              >
                <Panel>
                  {GUIDE_SECTIONS.filter(s => guideEntry[s.key]).map((s, i) => (
                    <div key={s.key} style={{
                      marginTop: i === 0 ? 0 : 20,
                      paddingTop: i === 0 ? 0 : 18,
                      borderTop: i === 0 ? 'none' : '1px solid var(--border-3)',
                    }}>
                      <SubHead>{s.label}</SubHead>
                      <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-2)', lineHeight: 1.7, margin: 0 }}>
                        {guideEntry[s.key]}
                      </p>
                    </div>
                  ))}
                  {implGuide.source.caveat && <Caveat>{implGuide.source.caveat}</Caveat>}
                </Panel>
              </Source>
            )}
          </div>

          {/* ── Rail: the entity's position ─────────────────────────────── */}
          <aside style={{
            display: 'flex', flexDirection: 'column', gap: 14,
            position: 'sticky', top: 'var(--s-4)',
          }}>

            {/* Measured */}
            <RailCard icon={Zap} title={tx('Measured')}>
              {!isAutomated(auto) && (
                <RailEmpty>{tx(
                  'No connector signal covers this control, so its status is a human judgement recorded below.'
                )}</RailEmpty>
              )}

              {isAutomated(auto) && (
                <>
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: '0 0 10px', lineHeight: 1.55 }}>{tx('Read from connector data, not asserted.')}</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {(auto.signals || []).map(sig => {
                      const tone = SIGNAL_TONES[sig.status] || SIGNAL_TONES.unknown
                      return (
                        <div key={sig.signal_key} style={{
                          display: 'flex', gap: 9, alignItems: 'flex-start',
                          padding: '8px 9px', margin: '0 -9px',
                          borderRadius: 'var(--r)', background: tone.bg,
                        }}>
                          <tone.Icon size={13} style={{ color: tone.color, flexShrink: 0, marginTop: 1 }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <p style={{ fontSize: 'var(--t-sm)', color: 'var(--text-2)', lineHeight: 1.45, margin: 0 }}>
                              {sig.name}
                              {!sig.direct && (
                                <span title={tx('Inherited from a subcontrol')}
                                  style={{ color: 'var(--text-3)' }}> ↳</span>
                              )}
                            </p>
                            {sig.summary && (
                              <p className="tnum" style={{
                                fontSize: 'var(--t-meta)', color: 'var(--text-3)',
                                margin: '2px 0 0', lineHeight: 1.45,
                              }}>{sig.summary}</p>
                            )}
                            {!sig.summary && sig.status === 'unknown' && sig.requires_license && (
                              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: '2px 0 0' }}>{tx('Requires')} {String(sig.requires_license).replace(/_/g, ' ')}
                              </p>
                            )}
                          </div>
                          <span style={{
                            fontSize: 'var(--t-micro)', fontWeight: 600,
                            color: tone.color, flexShrink: 0, whiteSpace: 'nowrap',
                          }}>{tone.label}</span>
                        </div>
                      )
                    })}
                  </div>

                  {auto.last_computed_at && (
                    <p style={{
                      display: 'flex', alignItems: 'center', gap: 5,
                      fontSize: 'var(--t-micro)', color: 'var(--text-3)', margin: '10px 0 0',
                    }}>
                      <Clock size={10} />{tx('Last measured')} {new Date(auto.last_computed_at).toLocaleString(appLocale())}
                    </p>
                  )}
                </>
              )}
            </RailCard>

            {/* Open findings — evidence of gaps, shown beside the status, never folded into it */}
            {classified && (
              <RailCard icon={ScanSearch} title={tx('Open findings')}>
                {!openFindings?.open_count ? (
                  <RailEmpty>{tx(
                    'No open connector finding points to this control.'
                  )}</RailEmpty>
                ) : (
                  <>
                    {findingsWarning && (
                      <div style={{
                        display: 'flex', gap: 8, alignItems: 'flex-start',
                        padding: '8px 9px', margin: '0 -9px 10px',
                        borderRadius: 'var(--r)', background: 'var(--medium-bg)',
                      }}>
                        <AlertTriangle size={13} style={{ color: 'var(--medium)', flexShrink: 0, marginTop: 1 }} />
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-2)', lineHeight: 1.5, margin: 0 }}>
                          {tx('Measured as compliant, but open findings point to this control. They do not change the status; review them before relying on it.')}
                        </p>
                      </div>
                    )}

                    <p className="tnum" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-3)', margin: '0 0 8px', lineHeight: 1.55 }}>
                      {[
                        openFindings.open_critical > 0 && `${openFindings.open_critical} ${tx('critical')}`,
                        openFindings.open_warning > 0 && `${openFindings.open_warning} ${tx('warning')}`,
                        openFindings.open_info > 0 && `${openFindings.open_info} ${tx('info')}`,
                      ].filter(Boolean).join(', ')}
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {(openFindings.findings || []).slice(0, FINDINGS_SHOWN).map(f => {
                        const tone = FINDING_TONES[f.severity] || FINDING_TONES.info
                        return (
                          <Link key={`${f.connector}:${f.finding_id}`} to={`/app/findings/${f.connector}`}
                            style={{
                              display: 'flex', gap: 9, alignItems: 'flex-start',
                              padding: '7px 9px', margin: '0 -9px',
                              borderRadius: 'var(--r)', textDecoration: 'none',
                            }}>
                            <span aria-hidden style={{
                              width: 7, height: 7, borderRadius: '50%', background: tone.color,
                              flexShrink: 0, marginTop: 6,
                            }} />
                            <span style={{ flex: 1, minWidth: 0 }}>
                              <span style={{ display: 'block', fontSize: 'var(--t-sm)', color: 'var(--text-2)', lineHeight: 1.45 }}>
                                {f.title}
                                {!f.direct && (
                                  <span title={tx('Raised against a subcontrol')} style={{ color: 'var(--text-3)' }}> ↳</span>
                                )}
                              </span>
                              <span style={{ display: 'block', fontSize: 'var(--t-meta)', color: 'var(--text-3)', marginTop: 2 }}>
                                {FINDING_CONNECTORS[f.connector] || f.connector} · {tone.label}
                              </span>
                            </span>
                          </Link>
                        )
                      })}
                    </div>

                    {openFindings.open_count > FINDINGS_SHOWN && (
                      <Link to="/app/findings" style={{
                        display: 'inline-block', marginTop: 8,
                        fontSize: 'var(--t-meta)', color: 'var(--text-2)',
                      }}>
                        {openFindings.open_count - FINDINGS_SHOWN} {tx('more in Findings')}
                      </Link>
                    )}
                  </>
                )}
              </RailCard>
            )}

            {/* Assessed position */}
            <RailCard title={tx('Assessed status')}>
              <SelectField
                value={statusRow?.status ?? ''}
                disabled={!canManage}
                onChange={e => setStatus(requirementId, e.target.value || null, notes)}
                className="w-full"
              >
                <option value="">
                  {hasAutomatedResult(auto) ? tx('Use measured result') : tx('Not set')}
                </option>
                {statusOptions.map(o => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
                {/* Compliant is reached only through evidence here, so it is shown but cannot be picked. */}
                {statusRow?.status === 'compliant' && !statusOptions.some(o => o.value === 'compliant') && (
                  <option value="compliant" disabled>{tx('Compliant — set by evidence')}</option>
                )}
              </SelectField>

              {conflict && (
                <div style={{
                  display: 'flex', gap: 8, padding: '10px 11px', borderRadius: 'var(--r)',
                  marginTop: 10, background: 'var(--medium-bg)', border: '1px solid var(--medium-bd)',
                }}>
                  <AlertTriangle size={13} style={{ color: 'var(--medium)', flexShrink: 0, marginTop: 1 }} />
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--medium)', lineHeight: 1.55, margin: 0 }}>{tx('This differs from what the connectors measured (')}{STATUS_CONFIG[auto.automated_status]?.label}{tx('). An assessor may need to justify the difference.')}</p>
                </div>
              )}

              <textarea
                value={notes}
                onChange={e => setNotes(e.target.value)}
                disabled={!canManage}
                rows={4}
                placeholder={tx('Assessor note — why this position, and what it rests on.')}
                className="risys-input"
                style={{ resize: 'vertical', lineHeight: 1.6, marginTop: 10 }}
              />

              {canManage && notes !== (statusRow?.notes || '') && (
                <button onClick={saveNotes} disabled={savingNotes}
                  className="btn-primary" style={{ marginTop: 9, width: '100%' }}>
                  {savingNotes ? tx('Saving…') : tx('Save note')}
                </button>
              )}

              {statusRow?.updated_at && (
                <p style={{ fontSize: 'var(--t-micro)', color: 'var(--text-3)', margin: '10px 0 0' }}>{tx('Set')} {new Date(statusRow.updated_at).toLocaleDateString(appLocale())}
                </p>
              )}
            </RailCard>

            {/* Risks that threaten this requirement */}
            <RailCard icon={RiskIcon} title={`${tx('Risks')}${reqRisks.length ? ` · ${reqRisks.length}` : ''}`}>
              {reqRisks.length === 0 ? (
                <RailEmpty>{tx('No risk in the register is linked to this requirement.')}</RailEmpty>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {reqRisks.map(r => {
                    const l = r.residual_likelihood || r.inherent_likelihood, i = r.residual_impact || r.inherent_impact
                    const meta = bandMeta(bandFor(l, i))
                    return (
                      <Link key={r.id} to={`/app/risks/${r.id}`} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', textDecoration: 'none' }}>
                        <span className="tnum" style={{
                          minWidth: 26, textAlign: 'center', fontSize: 'var(--t-micro)', fontWeight: 700, padding: '2px 5px', borderRadius: 6,
                          color: meta.color, background: meta.bg, border: `1px solid ${meta.border}`, flexShrink: 0,
                        }}>{(l || 0) * (i || 0)}</span>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: 'block', fontSize: 'var(--t-sm)', color: 'var(--text)', lineHeight: 1.4 }}>{r.title}</span>
                          <span style={{ display: 'block', fontSize: 'var(--t-micro)', color: 'var(--text-3)', fontFamily: 'var(--font-mono)' }}>
                            {r.risk_id}{r.via.some(v => v !== requirementId) ? ` · ${tx('via')} ${r.via.filter(v => v !== requirementId).join(', ')}` : ''}
                          </span>
                        </span>
                      </Link>
                    )
                  })}
                </div>
              )}
            </RailCard>

            {/* Mapped controls */}
            <RailCard
              icon={ShieldCheck}
              title={tx('Mapped controls')}
              action={canManage && !showMap && (
                <button onClick={() => setShowMap(true)} className="btn-ghost"
                  style={{ fontSize: 'var(--t-meta)', padding: '3px 7px', gap: 4 }}>
                  <Link2 size={11} /> {tx('Map')}</button>
              )}
            >
              {showMap ? (
                <ControlMapper requirementId={requirementId} controls={controls} mappingsFor={mappingsFor}
                  onLink={linkControl} onUnlink={unlinkControl} onDone={() => setShowMap(false)} />
              ) : mapped.length === 0 ? (
                <RailEmpty>{tx('No internal control mapped to this requirement.')}</RailEmpty>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {mapped.map(c => {
                    const pass = c.testing_status === 'Pass'
                    const fail = c.testing_status === 'Fail'
                    return (
                      <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{
                          fontSize: 'var(--t-sm)', color: 'var(--text-2)', flex: 1, minWidth: 0,
                        }}>{c.name}</span>
                        <span style={{
                          fontSize: 'var(--t-micro)', padding: '1px 7px', borderRadius: 'var(--r-full)',
                          fontWeight: 600, flexShrink: 0,
                          color: pass ? 'var(--low)' : fail ? 'var(--critical)' : 'var(--text-3)',
                          background: pass ? 'var(--low-bg)' : fail ? 'var(--critical-bg)' : 'var(--surface)',
                          border: `1px solid ${pass ? 'var(--low-bd)' : fail ? 'var(--critical-bd)' : 'var(--border)'}`,
                        }}>{c.testing_status || tx('Not tested')}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </RailCard>
          </aside>
        </div>
      </div>
    </>
  )
}
