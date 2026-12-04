// Calls the private risys-ai service (ai-service/). It has no database access:
// edge functions read and write Postgres, and send it only what the AI needs.
// Secrets: RISYS_AI_URL (e.g. http://risys-ai-service:8090), RISYS_AI_SECRET.
import { HttpError } from './auth.ts'

const RISYS_AI_URL = (Deno.env.get('RISYS_AI_URL') ?? '').replace(/\/+$/, '')
const RISYS_AI_SECRET = Deno.env.get('RISYS_AI_SECRET') ?? ''

export const risysAiConfigured = () => !!RISYS_AI_URL

// deno-lint-ignore no-explicit-any
export async function callRisysAi(path: string, body: Record<string, unknown>, requestId: string): Promise<any> {
  if (!RISYS_AI_URL) throw new HttpError(503, 'The AI service is not configured on this server.')
  const res = await fetch(`${RISYS_AI_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-RISYS-Secret': RISYS_AI_SECRET, 'X-Request-Id': requestId },
    body: JSON.stringify(body),
  }).catch(() => { throw new HttpError(502, 'The AI service is unavailable. Try again in a minute.') })
  const out = await res.json().catch(() => ({}))
  // 401 means our secret is wrong: a server fault, not the caller's.
  if (!res.ok) throw new HttpError(res.status === 401 ? 502 : res.status, out.message ?? `The AI service failed (${res.status})`)
  return out
}
