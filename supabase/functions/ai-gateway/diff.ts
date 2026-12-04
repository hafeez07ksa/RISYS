// What changed between two versions of a document, at paragraph level. Pure, so it can be tested.
// Chunk boundaries move when text is inserted, so whole chunks are not compared: their lines are.

export interface ChunkRow { id: string; page: number | null; section?: string | null; text: string }
export interface Change {
  id: string; change: 'added' | 'removed'; version_no: number; page: number | null; section: string | null; text: string
}

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()

function lines(chunks: ChunkRow[]) {
  return chunks.flatMap(c => c.text.split('\n').map((text, i) =>
    ({ id: `${c.id}:${i}`, page: c.page, section: c.section ?? null, text: text.trim() })))
    .filter(l => l.text)
}

export function diffVersions(from: ChunkRow[], fromNo: number, to: ChunkRow[], toNo: number, limit = 20): Change[] {
  const a = lines(from), b = lines(to)
  const inA = new Set(a.map(l => norm(l.text))), inB = new Set(b.map(l => norm(l.text)))
  const removed = a.filter(l => !inB.has(norm(l.text))).slice(0, limit)
    .map(l => ({ ...l, change: 'removed' as const, version_no: fromNo }))
  const added = b.filter(l => !inA.has(norm(l.text))).slice(0, limit)
    .map(l => ({ ...l, change: 'added' as const, version_no: toNo }))
  return [...removed, ...added]
}
