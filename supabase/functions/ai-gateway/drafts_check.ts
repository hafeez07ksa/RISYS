// Self-check for drafts.ts pure functions: deno run --allow-env --no-lock --node-modules-dir=none drafts_check.ts
import { _test } from './drafts.ts'
const { refsIn, splitSections, flatten } = _test
const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`) }

eq(refsIn('Per ECC 2-2-3-1, SAMA 3.3.5-4e, PDPL IR-23 and RSK-0004.').sort(), ['2-2-3-1', '3.3.5-4e', 'IR-23', 'RSK-0004'].sort(), 'refs')
// Arabic-Indic digits count as the same reference.
eq(refsIn('وفق الضابط ٢-٢-٣-١'), ['2-2-3-1'], 'arabic digits')
eq(refsIn('No references here.'), [], 'none')

const doc = '# Title\n\nIntro\n\n## 1. Access\n\nA\n\n## 2. Logging\n\nB'
eq(splitSections(doc).length, 3, 'split on headings')
const long = '## Big\n\n' + Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ` + 'x'.repeat(300)).join('\n\n')
const parts = splitSections(long)
if (parts.length < 2 || parts.some((p) => p.length > 5000)) throw new Error('long section not chunked')
eq(parts.join('\n\n').replace(/\s+/g, ''), long.replace(/\s+/g, ''), 'chunks keep all text')

eq(flatten({ a: 'x', b: [{ c: 1 }], link: '/app/x', d: null }), ['a: x', 'b[0].c: 1'], 'flatten')
console.log('drafts_check: ok')
