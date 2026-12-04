// platform-purge-files — removes a deleted company's files from Storage.
//
// platform_delete_organization() deletes a company's rows, but Supabase refuses
// SQL deletes on storage.objects ("Use the Storage API instead"), so its files
// stayed in every bucket. The console calls this right after the deletion.
//
// It acts only when:
//   • the caller is a platform admin (platform_admins), and
//   • the company is gone and its deletion is in platform_audit_log
//     (action 'company.deleted'), so a live company's files are never touched.
// Files live under "<org_id>/…" in each bucket.

import { adminClient, errorResponse, HttpError, isUuid, json, serveWithCors } from '../_shared/auth.ts'

const BUCKETS = ['risk-evidence', 'compliance-evidence', 'audit-evidence', 'reports']
const PAGE = 1000

type Admin = ReturnType<typeof adminClient>

// Every object path under prefix (Storage lists one folder at a time).
async function listAll(admin: Admin, bucket: string, prefix: string): Promise<string[]> {
  const paths: string[] = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await admin.storage.from(bucket).list(prefix, { limit: PAGE, offset })
    if (error) throw new Error(`${bucket}: ${error.message}`)
    for (const item of data ?? []) {
      const path = `${prefix}/${item.name}`
      if (item.id) paths.push(path)                       // a file
      else paths.push(...await listAll(admin, bucket, path)) // a folder
    }
    if (!data || data.length < PAGE) return paths
  }
}

serveWithCors(async (req) => {
  try {
    const admin = adminClient()
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    const { data: auth, error: authErr } = await admin.auth.getUser(jwt)
    if (authErr || !auth?.user) throw new HttpError(401, 'Invalid or expired session')

    const { data: pa } = await admin.from('platform_admins').select('user_id').eq('user_id', auth.user.id).maybeSingle()
    if (!pa) throw new HttpError(403, 'Platform admin access required')

    const { org_id: orgId } = await req.json().catch(() => ({}))
    if (!isUuid(orgId)) throw new HttpError(400, 'Invalid org_id')

    const { data: live } = await admin.from('organizations').select('id').eq('id', orgId).maybeSingle()
    if (live) throw new HttpError(409, 'This company still exists. Delete it first.')
    const { data: logged } = await admin.from('platform_audit_log').select('id')
      .eq('org_id', orgId).eq('action', 'company.deleted').limit(1).maybeSingle()
    if (!logged) throw new HttpError(404, 'No deletion is recorded for this company.')

    const removed: Record<string, number> = {}
    for (const bucket of BUCKETS) {
      const { data: exists } = await admin.storage.getBucket(bucket)
      if (!exists) continue
      const paths = await listAll(admin, bucket, orgId)
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await admin.storage.from(bucket).remove(paths.slice(i, i + 100))
        if (error) throw new Error(`${bucket}: ${error.message}`)
      }
      removed[bucket] = paths.length
    }
    return json({ org_id: orgId, removed })
  } catch (err) {
    return errorResponse(err, 'platform-purge-files')
  }
})
