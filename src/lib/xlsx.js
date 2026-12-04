/* ── A small Excel (.xlsx) writer ─────────────────────────────────────────────
 *
 * Enough for exports: several sheets, a bold header row that stays in view,
 * a filter on the header, column widths, wrapped text, right-to-left sheets
 * for Arabic, and dates/numbers kept as their own types. Text is written as
 * inline strings, so there is no shared-string table to keep in step.
 *
 *   const blob = buildXlsx([{ name: 'Evidence', columns: [{ label, width }], rows: [[...], ...] }])
 *
 * A cell is a string, a number, a boolean, a Date, null, or { v, wrap }.
 * Cells starting with = + - @ are prefixed with ' so Excel never runs them as
 * formulas (CSV/formula injection).
 * -------------------------------------------------------------------------- */
import { zipSync, strToU8 } from 'fflate'

const esc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function colName(i) {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

// Excel stores dates as days since 1899-12-30.
// The person's local clock (Riyadh for most users), as Excel has no time zones.
const excelDate = (d) =>
  (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) - Date.UTC(1899, 11, 30)) / 86400000

// Style ids (see stylesXml): 0 normal, 1 header, 2 wrapped, 3 date, 4 date-time
function cellXml(ref, value, header) {
  if (value === null || value === undefined || value === '') return ''
  const wrap = typeof value === 'object' && !(value instanceof Date) && value.wrap
  const v = typeof value === 'object' && !(value instanceof Date) ? value.v : value
  if (v === null || v === undefined || v === '') return ''
  if (header) return `<c r="${ref}" s="1" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${wrap ? ' s="2"' : ''}><v>${v}</v></c>`
  if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const hasTime = v.getHours() || v.getMinutes()
    return `<c r="${ref}" s="${hasTime ? 4 : 3}"><v>${excelDate(v)}</v></c>`
  }
  let s = String(v)
  if (/^[=+\-@]/.test(s)) s = `'${s}`
  return `<c r="${ref}" s="${wrap || s.includes('\n') ? 2 : 0}" t="inlineStr"><is><t xml:space="preserve">${esc(s)}</t></is></c>`
}

function sheetXml({ columns, rows, rtl }) {
  const cols = columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? 16}" customWidth="1"/>`).join('')
  const head = `<row r="1">${columns.map((c, i) => cellXml(`${colName(i)}1`, c.label, true)).join('')}</row>`
  const body = rows.map((r, ri) => `<row r="${ri + 2}">${r.map((v, ci) => cellXml(`${colName(ci)}${ri + 2}`, v, false)).join('')}</row>`).join('')
  const last = `${colName(Math.max(0, columns.length - 1))}${Math.max(1, rows.length + 1)}`
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${cols}</cols><sheetData>${head}${body}</sheetData>` +
    (rows.length ? `<autoFilter ref="A1:${last}"/>` : '') +
    '</worksheet>'
}

const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts>' +
  '<fonts count="2"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF6E1423"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="5">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>' +
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

// Sheet names: at most 31 characters, none of : \ / ? * [ ], unique.
function sheetNames(sheets) {
  const used = new Set()
  return sheets.map((s, i) => {
    let n = String(s.name || `Sheet${i + 1}`).replace(/[:\\/?*[\]]/g, ' ').slice(0, 31).trim() || `Sheet${i + 1}`
    let k = 2
    while (used.has(n.toLowerCase())) n = `${n.slice(0, 28)} ${k++}`
    used.add(n.toLowerCase())
    return n
  })
}

// The filter on each sheet's header row needs a hidden defined name.
function definedNames(names, sheets) {
  const list = names.map((n, i) => sheets[i].rows.length
    ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(n.replace(/'/g, "''"))}'!$A$1:$${colName(sheets[i].columns.length - 1)}$${sheets[i].rows.length + 1}</definedName>`
    : '').join('')
  return list ? `<definedNames>${list}</definedNames>` : ''
}

/** sheets: [{ name, columns: [{ label, width }], rows: [[cell, …]], rtl }] → Blob (.xlsx) */
export function buildXlsx(sheets, { title = 'RISYS export', author = 'RISYS' } = {}) {
  const names = sheetNames(sheets)
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      '</Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '</Relationships>'),
    'docProps/core.xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${esc(title)}</dc:title><dc:creator>${esc(author)}</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`),
    'xl/workbook.xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      '</sheets>' + definedNames(names, sheets) + '</workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>'),
    'xl/styles.xml': strToU8(stylesXml),
  }
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s)) })
  const zipped = zipSync(files, { level: 6 })
  return new Blob([zipped], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

/** Save a Blob as a file. */
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
