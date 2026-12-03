/* ── Evidence exports (PDF) ───────────────────────────────────────────────────
 *
 *   kind 'register'  the evidence register: every item shown in the library
 *   kind 'item'      one evidence item: record, files with fingerprints, what it
 *                    is used for, its review and — when AI is on — what RISYS
 *                    read in each file and how each file checked out.
 *
 * Working exports in the RISYS report style; not filed in the report archive.
 * -------------------------------------------------------------------------- */
import { View, Text } from './rtl'
import { ReportDocument, CoverPage, ContentPage, SectionTitle, H3, P, Muted, Callout, KpiRow, Table, FactGrid, Bullets } from './primitives'
import { C } from './theme'
import { fmtDate, fmtDateTime } from './models'
import { tx } from '@/lib/i18n'

const size = (n) => (!n ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const or = (v) => (v === null || v === undefined || v === '' ? '—' : v)
const VERDICT_COLOR = { supports: '#166534', partly: '#92400E', does_not_support: C.crimson, not_relevant: C.text3 }
const STATUS_COLOR = { met: '#166534', partly: '#92400E', not_met: C.crimson, not_shown: C.text3 }

export default function EvidencePdf(props) {
  return props.kind === 'item' ? <ItemPdf {...props} /> : <RegisterPdf {...props} />
}

function RegisterPdf({ rows, meta }) {
  const count = (fn) => rows.filter(fn).length
  return (
    <ReportDocument meta={meta}>
      <CoverPage meta={{ ...meta, periodLabel: meta.periodLabel }} />
      <ContentPage meta={meta}>
        <SectionTitle eyebrow={tx('Evidence library')} title={tx('Evidence register')} first />
        <KpiRow items={[
          { label: tx('Items'), value: rows.length },
          { label: tx('Awaiting review'), value: count((r) => r.review.startsWith(tx('Awaiting review'))) },
          { label: tx('Accepted'), value: count((r) => r.review.startsWith(tx('Accepted'))), tone: 'good' },
          { label: tx('Returned'), value: count((r) => r.review.startsWith(tx('Returned'))), tone: 'alert' },
          { label: tx('Expired'), value: count((r) => r.expiry === tx('Expired')), tone: 'alert' },
        ]} />
        <Table dense columns={[
          { key: 'ref', label: tx('Ref'), width: 0.8, bold: true },
          { key: 'title', label: tx('Evidence'), width: 2.4, render: (r) => (
            <View>
              <Text style={{ fontSize: 7.6, color: C.text, fontWeight: 600 }}>{r.title}</Text>
              <Text style={{ fontSize: 6.6, color: C.text3 }}>{r.kind} · {r.fileCount} {tx('files')}</Text>
            </View>
          ) },
          { key: 'usedFor', label: tx('Used for'), width: 2.2, render: (r) => (
            <View>
              <Text style={{ fontSize: 7, color: C.text2 }}>{or(r.usedFor)}</Text>
              {r.byRisys ? <Text style={{ fontSize: 6.4, color: C.rose }}>{tx('Mapped by RISYS')}: {r.byRisys}</Text> : null}
            </View>
          ) },
          { key: 'review', label: tx('Review'), width: 1.2 },
          { key: 'owner', label: tx('Owner'), width: 1.1 },
          { key: 'validUntil', label: tx('Valid until'), width: 1.1, render: (r) => (
            <View>
              <Text style={{ fontSize: 7.2, color: C.text2 }}>{r.validUntil ? fmtDate(r.validUntil) : '—'}</Text>
              {r.expiry ? <Text style={{ fontSize: 6.4, color: r.expiry === tx('Expired') ? C.crimson : C.text3 }}>{r.expiry}</Text> : null}
            </View>
          ) },
        ]} rows={rows} empty={tx('No evidence.')} />
        <Muted>{tx('Evidence counts only once it is accepted by a reviewer other than the person who added it. “Mapped by RISYS” marks requirements RISYS linked itself; the reviewer checks them.')}</Muted>
      </ContentPage>
    </ReportDocument>
  )
}

function ItemPdf({ item, links, ai, meta }) {
  const analyses = ai?.analyses ?? []
  const checks = ai?.checks ?? []
  return (
    <ReportDocument meta={meta}>
      <ContentPage meta={meta}>
        <SectionTitle eyebrow={`${tx('Evidence record')} · ${item.ref}`} title={item.title} first />
        <FactGrid facts={[
          [tx('Type'), item.kind],
          [tx('Review'), item.review],
          [tx('Owner'), or(item.owner)],
          [tx('Added'), `${or(item.addedBy)} · ${fmtDateTime(item.addedAt)}`],
          [tx('Valid'), `${item.validFrom ? fmtDate(item.validFrom) : '—'} – ${item.validUntil ? fmtDate(item.validUntil) : '—'}${item.expiry ? ` (${item.expiry})` : ''}`],
          item.reviewedBy ? [tx('Reviewed'), `${item.reviewedBy} · ${fmtDateTime(item.reviewedAt)}`] : null,
          item.reviewNote ? [tx('Review note'), item.reviewNote] : null,
          [tx('Source'), item.source],
        ]} />
        {item.description ? <P>{item.description}</P> : null}

        <H3>{tx('Files')}</H3>
        <Table dense columns={[
          { key: 'name', label: tx('File'), width: 2.4, bold: true },
          { key: 'size', label: tx('Size'), width: 0.7, render: (f) => size(f.size) },
          { key: 'sha256', label: 'SHA-256', width: 3.2, render: (f) => <Text style={{ fontSize: 6, color: C.text3 }}>{f.sha256 || '—'}</Text> },
        ]} rows={item.files} empty={tx('No files.')} />

        <H3>{tx('Used for')}</H3>
        <Table dense columns={[
          { key: 'label', label: tx('Requirement or control'), width: 1.2, bold: true },
          // The file sits under the requirement text: file names have no spaces,
          // and in a narrow column of their own they broke mid-word.
          { key: 'text', label: ai ? `${tx('Requirement text')} · ${tx('File')}` : tx('Requirement text'), width: ai ? 4.5 : 3.6, render: (l) => (
            <View>
              <Text style={{ fontSize: 7.4, color: C.text2 }}>{l.text || '—'}</Text>
              {ai && l.file ? <Text style={{ fontSize: 6.6, color: C.rose, marginTop: 1.5 }}>{l.file}</Text> : null}
            </View>
          ) },
          ...(ai ? [
            { key: 'verdict', label: tx('Verdict'), width: 1, render: (l) => (l.verdict
              ? <Text style={{ fontSize: 7, fontWeight: 600, color: VERDICT_COLOR[l.verdictKey] ?? C.text2 }}>{l.verdict}</Text>
              : <Text style={{ fontSize: 7, color: C.text3 }}>{tx('Not checked yet')}</Text>) },
          ] : []),
          { key: 'by', label: tx('Linked by'), width: 0.9 },
          { key: 'at', label: tx('Linked'), width: 0.9, render: (l) => (l.at ? fmtDate(l.at) : '—') },
        ]} rows={links} empty={tx('Not linked yet.')} />

        {ai ? (
          <View>
            {/* Kept together so the heading never sits alone at the foot of a page.
                (A forced page break here made react-pdf loop on large items.) */}
            <View wrap={false}>
              <SectionTitle eyebrow={tx('RISYS')} title={tx('What RISYS found')} />
              <Callout tone="rose" title={tx('AI advice · a person decides')}>
                {tx('RISYS read each file and checked it against the requirements it is linked to. A fact or a met condition is shown only when its exact words were found in the file. RISYS never accepts evidence or changes a compliance status.')}
              </Callout>
            </View>
            {analyses.length === 0 ? <Muted>{tx('RISYS has not read these files yet.')}</Muted> : analyses.map((a) => (
              <View key={a.id} style={{ marginBottom: 8 }}>
                <H3>{a.file_name}</H3>
                {a.title || a.doc_type ? <Text style={{ fontWeight: 600, marginBottom: 3 }}>{[a.doc_type, a.title].filter(Boolean).join(' · ')}</Text> : null}
                {a.summary || a.error ? <P>{a.summary || a.error}</P> : null}
                {a.signed || a.is_draft ? <Muted>{[a.signed, a.is_draft ? tx('Draft') : null].filter(Boolean).join(' · ')}</Muted> : null}
                {a.flags.length ? <View><Text style={{ fontWeight: 600, color: '#92400E', marginBottom: 2 }}>{tx('Needs attention')}</Text><Bullets items={a.flags} color="#92400E" /></View> : null}
                {a.facts.length ? <View><Text style={{ fontWeight: 600, marginBottom: 2 }}>{tx('Key facts')}</Text><Bullets items={a.facts} color={C.rose} /></View> : null}
                {checks.filter((c) => c.evidence_id === a.evidence_id && c.file_path === a.file_path).map((c) => (
                  <View key={c.id} style={{ borderLeftWidth: 2, borderLeftColor: c.verdict === 'supports' ? '#166534' : c.verdict === 'partly' ? '#92400E' : C.crimson,
                                                         paddingLeft: 7, marginTop: 5, marginBottom: 4 }}>
                    <Text style={{ fontWeight: 600 }}>{`${c.framework} ${c.requirement_id} — ${c.verdictLabel} · ${c.met}/${c.total} ${tx('met')}${c.partly ? ` · ${c.partly} ${tx('partly')}` : ''}`}</Text>
                    {c.summary ? <Text style={{ color: C.text2, marginTop: 2 }}>{c.summary}</Text> : null}
                    {(c.conditions || []).map((k) => (
                      <View key={k.id} style={{ flexDirection: 'row', marginTop: 1.5 }}>
                        <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: STATUS_COLOR[k.status] ?? C.text3, marginTop: 3, marginRight: 4 }} />
                        <Text style={{ flex: 1, fontSize: 7, color: C.text2 }}>{`${k.statusLabel}: ${k.text}${k.quote ? ` — “${k.quote}”` : ''}`}</Text>
                      </View>
                    ))}
                    {(c.missing || []).length ? <Text style={{ fontSize: 7, color: C.crimson, marginTop: 2 }}>{`${tx('To fully meet it, add')}: ${c.missing.join('; ')}`}</Text> : null}
                  </View>
                ))}
                {(ai.open || []).filter((s) => s.file_path === a.file_path).length ? (
                  <View style={{ marginTop: 4 }}>
                    <Text style={{ fontWeight: 600, marginBottom: 2 }}>{tx('Also suggested — not linked')}</Text>
                    <Bullets color={C.rose} items={ai.open.filter((s) => s.file_path === a.file_path)
                      .map((s) => `${s.framework.replace('NCA ', '').replace('SDAIA ', '')} ${s.requirement_id} · ${s.strengthLabel}${s.reason ? ` — ${s.reason}` : ''}`)} />
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </ContentPage>
    </ReportDocument>
  )
}
