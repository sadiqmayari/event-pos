import { useEffect, useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { errorMessage } from '../../lib/errors'
import type { Profile, Role } from '../../lib/types'
import { Button, ErrorBox, Field, Input, Modal, Select } from '../../components/ui'
import { useToast } from '../../components/Toast'

/** Calls the staff-admin Edge Function (it holds the service key and checks the caller is an admin). */
async function staffAdmin(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke('staff-admin', { body })
  if (error) {
    let msg = error.message
    const ctx = (error as { context?: Response }).context
    if (ctx && typeof ctx.json === 'function') {
      try { const j = await ctx.json() as { error?: string }; if (j.error) msg = j.error } catch { /* keep message */ }
    }
    if (/Failed to send a request|FunctionsFetchError/i.test(msg)) msg = 'Could not reach the staff service. Check the internet connection.'
    throw new Error(msg)
  }
  return data as Record<string, unknown>
}

/** A readable random password, e.g. "bilal-4827-kite". The admin can change it before saving. */
function suggestPassword(name: string): string {
  const words = ['kite', 'mango', 'river', 'tiger', 'lotus', 'cedar', 'amber', 'pearl', 'falcon', 'maple']
  const n = crypto.getRandomValues(new Uint32Array(2))
  const first = (name.trim().split(/\s+/)[0] || 'staff').toLowerCase().replace(/[^a-z]/g, '') || 'staff'
  return `${first}-${1000 + (n[0] % 9000)}-${words[n[1] % words.length]}`
}

export function AddStaffDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<Role>('cashier')
  const [canDiscount, setCanDiscount] = useState(false)
  const [canCollect, setCanCollect] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ email: string; password: string; name: string } | null>(null)

  useEffect(() => {
    if (!open) return
    setName(''); setEmail(''); setPassword(''); setRole('cashier'); setCanDiscount(false); setCanCollect(false)
    setError(null); setDone(null)
  }, [open])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (name.trim().length < 2) return setError('Enter the name to print on receipts.')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter a valid email. It is the login name.')
    if (password.length < 8) return setError('The password must be at least 8 characters.')
    setBusy(true)
    try {
      await staffAdmin({ action: 'create', email: email.trim(), password, full_name: name.trim(), role, can_discount: canDiscount, can_collect: canCollect })
      toast(`${name.trim()} can now log in`)
      setDone({ email: email.trim().toLowerCase(), password, name: name.trim() })
      onCreated()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={done ? 'Staff member added' : 'Add staff member'}
      footer={done
        ? <Button onClick={onClose}>Done</Button>
        : <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="add-staff" busy={busy}>Create login</Button></>}>
      {done ? (
        <div className="space-y-3">
          <p>Give these login details to <b>{done.name}</b>. The password is not shown again.</p>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 font-mono text-lg">
            <div><span className="text-sm text-slate-500">Email: </span>{done.email}</div>
            <div><span className="text-sm text-slate-500">Password: </span>{done.password}</div>
          </div>
          <p className="text-sm text-slate-600">They open the app, log in, and can sell straight away.</p>
        </div>
      ) : (
        <form id="add-staff" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          {error && <div className="sm:col-span-2"><ErrorBox>{error}</ErrorBox></div>}
          <Field label="Name (printed on receipts) *">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Bilal" />
          </Field>
          <Field label="Email (login name) *" hint="Any address they can remember; it is not emailed.">
            <Input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="bilal@yourshop.pk" />
          </Field>
          <Field label="Password *" hint="At least 8 characters.">
            <div className="flex gap-2">
              <Input type="text" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="flex-1 font-mono" />
              <Button variant="secondary" onClick={() => setPassword(suggestPassword(name))}>Suggest</Button>
            </div>
          </Field>
          <Field label="Role">
            <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="cashier">Cashier (sales only)</option>
              <option value="admin">Admin (everything)</option>
            </Select>
          </Field>
          {role === 'cashier' && (
            <div className="space-y-2 sm:col-span-2">
              <label className="flex items-center gap-3"><input type="checkbox" className="size-6 accent-teal-700" checked={canDiscount} onChange={(e) => setCanDiscount(e.target.checked)} /><span className="font-medium">Can give discounts</span></label>
              <label className="flex items-center gap-3"><input type="checkbox" className="size-6 accent-teal-700" checked={canCollect} onChange={(e) => setCanCollect(e.target.checked)} /><span className="font-medium">Can collect payments (Collect cash screen)</span></label>
            </div>
          )}
        </form>
      )}
    </Modal>
  )
}

export function SetPasswordDialog({ staff, onClose }: { staff: Profile | null; onClose: () => void }) {
  const toast = useToast()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setPassword(''); setError(null) }, [staff])

  async function save() {
    if (!staff) return
    if (password.length < 8) return setError('The password must be at least 8 characters.')
    setBusy(true); setError(null)
    try {
      await staffAdmin({ action: 'set_password', user_id: staff.id, password })
      toast(`New password set for ${staff.full_name}`)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={Boolean(staff)} onClose={onClose} size="sm" title={staff ? `New password for ${staff.full_name}` : 'New password'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} onClick={() => void save()}>Set password</Button></>}>
      <div className="space-y-3">
        {error && <ErrorBox>{error}</ErrorBox>}
        <p className="text-sm text-slate-600">For when they forgot it. Their old password stops working; devices already logged in stay logged in.</p>
        <div className="flex gap-2">
          <Input type="text" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="flex-1 font-mono" placeholder="At least 8 characters" />
          <Button variant="secondary" onClick={() => setPassword(suggestPassword(staff?.full_name ?? ''))}>Suggest</Button>
        </div>
      </div>
    </Modal>
  )
}
