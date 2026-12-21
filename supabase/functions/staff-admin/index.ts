// Event POS - staff-admin Edge Function
// Lets an ADMIN create staff logins and set a staff member's password from the app.
// The service-role key lives only here (Supabase injects it); it never reaches the browser.
//
// POST { action: 'create', email, password, full_name, role, can_discount, can_collect }
// POST { action: 'set_password', user_id, password }
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return reply(405, { error: 'POST only' })

  const url = Deno.env.get('SUPABASE_URL')!
  // Older projects expose SUPABASE_SERVICE_ROLE_KEY; newer ones SUPABASE_SECRET_KEYS ({"default": "sb_secret_..."}).
  let service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!service) {
    try { service = (Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}'))[0] as string) ?? '' } catch { /* none */ }
  }
  if (!service) return reply(500, { error: 'The server key is not available to this function.' })
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })

  // who is calling? (the user's own access token)
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return reply(401, { error: 'NOT_AUTHORIZED: please log in again' })
  const { data: who, error: whoErr } = await admin.auth.getUser(token)
  if (whoErr || !who.user) return reply(401, { error: 'NOT_AUTHORIZED: please log in again' })
  const { data: me } = await admin.from('profiles').select('id, full_name, role, active').eq('id', who.user.id).single()
  if (!me || me.role !== 'admin' || !me.active) return reply(403, { error: 'NOT_AUTHORIZED: only admins can manage staff logins' })

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return reply(400, { error: 'INVALID_INPUT: bad request' }) }
  const password = String(body.password ?? '')
  if (password.length < 8) return reply(400, { error: 'INVALID_INPUT: the password must be at least 8 characters' })

  const audit = (action: string, entityId: string, details: Record<string, unknown>) =>
    admin.from('audit_log').insert({ actor_id: me.id, actor_name: me.full_name, action, entity: 'profile', entity_id: entityId, details })

  if (body.action === 'create') {
    const email = String(body.email ?? '').trim().toLowerCase()
    const fullName = String(body.full_name ?? '').trim()
    const role = body.role === 'admin' ? 'admin' : 'cashier'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: 'INVALID_INPUT: enter a valid email (it is the login name)' })
    if (fullName.length < 2) return reply(400, { error: 'INVALID_INPUT: enter the name to print on receipts' })

    const { data: created, error } = await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { full_name: fullName },
    })
    if (error || !created.user) {
      const msg = error?.message ?? 'could not create the login'
      return reply(400, { error: /already|registered|exists/i.test(msg) ? 'ALREADY_EXISTS: a login with this email already exists' : msg })
    }
    // the on_auth_user_created trigger made the profile; set role and permissions
    const { data: profile, error: pErr } = await admin.from('profiles').update({
      full_name: fullName, role, active: true,
      can_discount: Boolean(body.can_discount), can_collect: Boolean(body.can_collect),
    }).eq('id', created.user.id).select().single()
    if (pErr) return reply(500, { error: `Login created, but setting the role failed: ${pErr.message}` })
    await audit('staff.create', created.user.id, { email, full_name: fullName, role })
    return reply(200, { profile })
  }

  if (body.action === 'set_password') {
    const id = String(body.user_id ?? '')
    const { data: target } = await admin.from('profiles').select('id, full_name').eq('id', id).single()
    if (!target) return reply(404, { error: 'NOT_FOUND: staff member not found' })
    const { error } = await admin.auth.admin.updateUserById(id, { password })
    if (error) return reply(400, { error: error.message })
    await audit('staff.set_password', id, { full_name: target.full_name })
    return reply(200, { ok: true })
  }

  return reply(400, { error: 'INVALID_INPUT: unknown action' })
})
