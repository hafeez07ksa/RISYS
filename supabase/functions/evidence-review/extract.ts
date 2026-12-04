// Turns an uploaded file into numbered lines, each with the location a reviewer
// (and later an auditor) can cite: "p.3 L.12" for PDF, "¶41" for Word,
// "Sheet!7" for a spreadsheet row, "L.12" for plain text.
import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1'
import mammoth from 'npm:mammoth@1.8.0'
import * as XLSX from 'npm:xlsx@0.18.5'
import { Buffer } from 'node:buffer'
import type { Line } from './review.ts'

const LONG_LINE = 400

/** PDF text often arrives as one string per page; split long runs at sentence ends so a line is citable. */
export function splitLong(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return []
  if (t.length <= LONG_LINE) return [t]
  const out: string[] = []
  let current = ''
  for (const sentence of t.split(/(?<=[.!?؟;])\s+/)) {
    if (current && (current + ' ' + sentence).length > LONG_LINE) {
      out.push(current)
      current = sentence
    } else {
      current = current ? `${current} ${sentence}` : sentence
    }
  }
  if (current) out.push(current)
  return out
}

export function numberLines(rawLines: string[], marker: (n: number) => string): Line[] {
  const lines: Line[] = []
  for (const raw of rawLines) {
    for (const piece of splitLong(raw)) lines.push({ marker: marker(lines.length + 1), text: piece })
  }
  return lines
}

async function fromPdf(bytes: Uint8Array): Promise<Line[]> {
  const pdf = await getDocumentProxy(bytes)
  const { text } = await extractText(pdf, { mergePages: false })
  const pages = Array.isArray(text) ? text : [text]
  return pages.flatMap((pageText, i) => numberLines(String(pageText).split('\n'), n => `p.${i + 1} L.${n}`))
}

async function fromDocx(bytes: Uint8Array): Promise<Line[]> {
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) })
  return numberLines(String(value).split('\n'), n => `¶${n}`)
}

function fromSpreadsheet(bytes: Uint8Array): Line[] {
  const wb = XLSX.read(bytes, { type: 'array' })
  const lines: Line[] = []
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name]
    if (!sheet?.['!ref']) continue
    const range = XLSX.utils.decode_range(sheet['!ref'])
    for (let r = range.s.r; r <= range.e.r; r++) {
      const cells: string[] = []
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })]
        const v = cell ? String(cell.w ?? cell.v ?? '').replace(/\s+/g, ' ').trim() : ''
        if (v) cells.push(v)
      }
      if (cells.length) lines.push({ marker: `${name}!${r + 1}`, text: cells.join(' | ') })
    }
  }
  return lines
}

function fromText(bytes: Uint8Array): Line[] {
  return numberLines(new TextDecoder().decode(bytes).split(/\r?\n/), n => `L.${n}`)
}

export const SUPPORTED = ['pdf', 'docx', 'xlsx', 'xls', 'csv', 'txt', 'md']

export async function extractLines(bytes: Uint8Array, fileName: string): Promise<Line[]> {
  const ext = fileName.toLowerCase().split('.').pop() ?? ''
  switch (ext) {
    case 'pdf': return await fromPdf(bytes)
    case 'docx': return await fromDocx(bytes)
    case 'xlsx':
    case 'xls':
    case 'csv': return fromSpreadsheet(bytes)
    case 'txt':
    case 'md': return fromText(bytes)
    default:
      throw new Error(`Files of type .${ext} cannot be reviewed yet. Supported: ${SUPPORTED.join(', ')}.`)
  }
}
