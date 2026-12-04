// extract.ts — turn an evidence file into text the model can read.
//
// Evidence Intelligence phase 1 reads files inside the edge function, with no
// separate server:
//   • PDF with a text layer  → unpdf (pdf.js build for serverless runtimes)
//   • Word (.docx)           → unzip + read the document XML
//   • Excel (.xlsx, .xlsm)   → unzip + read the sheet XML (no SheetJS: the npm
//                              build has known parsing vulnerabilities)
//   • CSV, TXT, MD, JSON     → decoded as text (UTF-8, falling back to Arabic Windows-1256)
//   • PNG, JPEG, WebP, GIF   → passed to the vision model, which reads the text itself
//
// Not in phase 1: scanned PDFs (pages are pictures), old .doc/.xls, and
// password-protected files. These come back as `unreadable` with a reason the
// page can explain, and nothing is sent to a model.

import { extractText, getDocumentProxy } from 'npm:unpdf@1.4.0'
import { unzipSync, strFromU8 } from 'npm:fflate@0.8.2'
import { callRisysAi, risysAiConfigured } from '../_shared/risysAi.ts'

export type Extracted =
  | { kind: 'text'; method: 'pdf_text' | 'docx' | 'xlsx' | 'text' | 'ocr'; text: string; pages: number | null }
  | { kind: 'image'; method: 'vision'; mime: string; base64: string }
  | { kind: 'unreadable'; reason: UnreadableReason }

export type UnreadableReason =
  | 'unsupported_type' | 'scanned_pdf' | 'password_protected' | 'empty' | 'too_large' | 'image_too_large' | 'corrupt'

export const MAX_FILE_BYTES = 15 * 1024 * 1024        // what we download at all
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024        // base64 image limit for the vision call
export const MAX_STORED_CHARS = 200_000               // extracted_text cap
const MAX_SHEET_ROWS = 400
const MAX_SHEETS = 10

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
}
const TEXT_TYPES = new Set(['csv', 'txt', 'md', 'json', 'log', 'tsv'])

export function extensionOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name || '')
  return m ? m[1].toLowerCase() : ''
}

export async function extractFile(bytes: Uint8Array, name: string): Promise<Extracted> {
  if (!bytes.length) return { kind: 'unreadable', reason: 'empty' }
  if (bytes.length > MAX_FILE_BYTES) return { kind: 'unreadable', reason: 'too_large' }
  const ext = extensionOf(name)

  if (IMAGE_TYPES[ext]) {
    if (bytes.length > MAX_IMAGE_BYTES) return { kind: 'unreadable', reason: 'image_too_large' }
    return { kind: 'image', method: 'vision', mime: IMAGE_TYPES[ext], base64: toBase64(bytes) }
  }
  try {
    if (ext === 'pdf') return await readPdf(bytes)
    if (ext === 'docx') return capped(readDocx(bytes), 'docx', null)
    if (ext === 'xlsx' || ext === 'xlsm') return capped(readXlsx(bytes), 'xlsx', null)
    if (TEXT_TYPES.has(ext)) return capped(decodeText(bytes), 'text', null)
  } catch (err) {
    const msg = String((err as Error)?.message ?? err)
    if (/password|encrypt/i.test(msg)) return { kind: 'unreadable', reason: 'password_protected' }
    console.error('[extract]', ext, msg)
    return { kind: 'unreadable', reason: 'corrupt' }
  }
  return { kind: 'unreadable', reason: 'unsupported_type' }
}

function capped(text: string, method: 'pdf_text' | 'docx' | 'xlsx' | 'text', pages: number | null): Extracted {
  const t = tidy(text)
  if (!t.replace(/\s/g, '')) return { kind: 'unreadable', reason: 'empty' }
  return { kind: 'text', method, text: t.slice(0, MAX_STORED_CHARS), pages }
}

// ── PDF ─────────────────────────────────────────────────────────────────────
async function readPdf(bytes: Uint8Array): Promise<Extracted> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes))
  const { totalPages, text } = await extractText(pdf, { mergePages: false })
  const pages = Array.isArray(text) ? text : [String(text)]
  const joined = pages.map((p, i) => (pages.length > 1 ? `[Page ${i + 1}]\n` : '') + p).join('\n\n')
  // A scanned PDF has pages but (almost) no text layer.
  const visible = joined.replace(/\[Page \d+\]/g, '').replace(/\s/g, '').length
  if (visible < Math.max(80, 25 * totalPages)) return { kind: 'unreadable', reason: 'scanned_pdf' }
  return capped(joined, 'pdf_text', totalPages)
}

// ── Word ────────────────────────────────────────────────────────────────────
function readDocx(bytes: Uint8Array): string {
  const files = unzipSync(bytes, { filter: (f) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(f.name) })
  const body = files['word/document.xml']
  if (!body) throw new Error('Not a Word document')
  const part = (k: string) => (files[k] ? wordXmlToText(strFromU8(files[k])) : '')
  const headers = Object.keys(files).filter((k) => /header\d*\.xml$/.test(k)).sort().map(part).filter(Boolean)
  const footers = Object.keys(files).filter((k) => /footer\d*\.xml$/.test(k)).sort().map(part).filter(Boolean)
  return [
    headers.length ? `[Header]\n${[...new Set(headers)].join('\n')}` : '',
    wordXmlToText(strFromU8(body)),
    footers.length ? `[Footer]\n${[...new Set(footers)].join('\n')}` : '',
  ].filter(Boolean).join('\n\n')
}

function wordXmlToText(xml: string): string {
  return decodeEntities(
    xml
      .replace(/<w:instrText[^>]*>[\s\S]*?<\/w:instrText>/g, '')   // field codes
      .replace(/<w:delText[^>]*>[\s\S]*?<\/w:delText>/g, '')       // deleted tracked changes
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:(br|cr)\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>\s*<\/w:tc>/g, '</w:tc>')                   // last paragraph of a cell
      .replace(/<\/w:tc>\s*<\/w:tr>/g, '</w:tr>')                  // last cell of a row
      .replace(/<\/w:tc>/g, ' | ')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  )
}

// ── Excel ───────────────────────────────────────────────────────────────────
function readXlsx(bytes: Uint8Array): string {
  const files = unzipSync(bytes, {
    filter: (f) => f.name === 'xl/workbook.xml' || f.name === 'xl/_rels/workbook.xml.rels'
      || f.name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(f.name),
  })
  const wb = files['xl/workbook.xml']
  if (!wb) throw new Error('Not an Excel workbook')
  const shared = files['xl/sharedStrings.xml']
    ? [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runsText(m[1]))
    : []
  const rels = new Map<string, string>()
  if (files['xl/_rels/workbook.xml.rels']) {
    for (const m of strFromU8(files['xl/_rels/workbook.xml.rels']).matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const id = attr(m[1], 'Id'), target = attr(m[1], 'Target')
      if (id && target) rels.set(id, target.replace(/^\/?(xl\/)?/, 'xl/'))
    }
  }
  const out: string[] = []
  const sheets = [...strFromU8(wb).matchAll(/<sheet\b([^>]*)\/?>/g)].slice(0, MAX_SHEETS)
  sheets.forEach((s, i) => {
    const name = decodeEntities(attr(s[1], 'name') ?? `Sheet${i + 1}`)
    const rid = attr(s[1], 'r:id')
    const path = (rid && rels.get(rid)) || `xl/worksheets/sheet${i + 1}.xml`
    const xml = files[path] ? strFromU8(files[path]) : ''
    if (!xml) return
    const rows: string[] = []
    let total = 0
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      total++
      if (rows.length >= MAX_SHEET_ROWS) continue
      const cells: string[] = []
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], 'r') ?? ''
        const col = colIndex(ref.replace(/\d+/g, ''))
        const type = attr(c[1], 't')
        const inner = c[2] ?? ''
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
        let val = ''
        if (type === 's' && v !== undefined) val = shared[Number(v)] ?? ''
        else if (type === 'inlineStr') val = runsText(inner)
        else if (type === 'b') val = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : ''
        else if (v !== undefined) val = decodeEntities(v)
        if (col >= 0) { while (cells.length < col) cells.push(''); cells[col] = val.replace(/[\t\n\r]+/g, ' ') }
      }
      while (cells.length && !cells[cells.length - 1]) cells.pop()
      if (cells.length) rows.push(cells.join('\t'))
    }
    out.push(`[Sheet: ${name}]${total > MAX_SHEET_ROWS ? ` (first ${MAX_SHEET_ROWS} of ${total} rows)` : ''}\n${rows.join('\n')}`)
  })
  return out.join('\n\n')
}

function runsText(xml: string): string {
  return decodeEntities([...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''))
}
function attr(s: string, name: string): string | null {
  const m = new RegExp(`\\b${name.replace(':', '\\:')}="([^"]*)"`).exec(s)
  return m ? m[1] : null
}
function colIndex(letters: string): number {
  if (!letters) return -1
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

// ── Text ────────────────────────────────────────────────────────────────────
function decodeText(bytes: Uint8Array): string {
  let b = bytes
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b) }
  catch { return new TextDecoder('windows-1256').decode(b) }
}

// ── Helpers ─────────────────────────────────────────────────────────────────
function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}
function safeChar(n: number): string {
  try { return String.fromCodePoint(n) } catch { return '' }
}
function tidy(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[  ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
// Scanned PDFs: the AI service (ai-service, RISYS_AI_URL) reads them with OCR in English
// and Arabic. Not configured, or it fails: null, and the file stays unreadable as before.
export async function ocrScannedPdf(bytes: Uint8Array, name: string): Promise<Extracted | null> {
  if (!risysAiConfigured()) return null
  try {
    const id = crypto.randomUUID()
    const out = await callRisysAi('/v1/extract', {
      request_id: id, document: { name, mime_type: 'application/pdf', content_base64: toBase64(bytes) },
    }, id)
    const pages: { text?: string }[] = Array.isArray(out?.pages) ? out.pages : []
    // Same page markers as the text-layer path, so findings can say which page.
    const text = pages.map((p, i) => (pages.length > 1 ? `[Page ${i + 1}]\n` : '') + (p?.text ?? '').trim())
      .join('\n\n').trim()
    return text ? { kind: 'text', method: 'ocr', text: text.slice(0, MAX_STORED_CHARS), pages: pages.length } : null
  } catch (err) {
    console.warn('[ai-gateway:extract] OCR failed:', (err as Error)?.message)
    return null
  }
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(bin)
}

// ── Quote checking ──────────────────────────────────────────────────────────
// A fact the model reports counts only if its quote really is in the file.
// Comparison ignores case, spacing, Arabic diacritics and letter variants.
export function normaliseForMatch(s: string): string {
  return (s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))   // Arabic-Indic digits
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))   // Persian digits
    .replace(/[ً-ْٰـ]/g, '')          // tashkeel, superscript alef, tatweel
    .replace(/[آأإٱ]/g, 'ا')    // آ أ إ ٱ → ا
    .replace(/ى/g, 'ي')                         // ى → ي
    .replace(/ة/g, 'ه')                         // ة → ه
    .replace(/[‘’“”"'`«»]/g, '')
    // Punctuation and table separators differ between how a quote is written and
    // how the file's text came out (Word tables, "Approved by: X" vs "Approved by | X").
    .replace(/[|\t:;,،؛\-–—_/\\()\[\]{}<>*•·]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function quoteFound(quote: string | null | undefined, haystackNormalised: string): boolean {
  const q = normaliseForMatch(quote ?? '')
  if (q.length < 3) return false
  if (haystackNormalised.includes(q)) return true
  // "start … end" quotes: every part must be present, in order.
  const parts = q.split(/\s*(?:\.\.\.|…)\s*/).filter((p) => p.length >= 3)
  if (parts.length < 2) return false
  let from = 0
  for (const p of parts) {
    const at = haystackNormalised.indexOf(p, from)
    if (at < 0) return false
    from = at + p.length
  }
  return true
}
