import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { Profile, Role } from '../../lib/types'
import { errorMessage } from '../../lib/errors'
import { useAuth } from '../../auth/AuthProvider'
import { Badge, Button, ErrorBox, Input, Select, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { AddStaffDialog, SetPasswordDialog } from './StaffLoginDialogs'

export function StaffPage() {
  const { profile: me, refreshProfile } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [pwFor, setPwFor] = useState<Profile | null>(null)
  const staff = useQuery({
    queryKey: ['profiles'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('*').order('full_name')
      if (error) throw error
      return data as Profile[]
    },
  })

  async function update(p: Profile, patch: Partial<Pick<Profile, 'full_name' | 'role' | 'active' | 'can_discount' | 'can_collect'>>) {
    setError(null)
    const { error } = await supabase.from('profiles').update(patch).eq('id', p.id)
    if (error) { setError(errorMessage(error)); return }
    toast('Staff updated')
    await qc.invalidateQueries({ queryKey: ['profiles'] })
    if (p.id === me?.id) await refreshProfile()
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-extrabold tracking-tight">Staff</h1>
        <Button onClick={() => setAdding(true)}>+ Add staff member</Button>
      </div>
      <p className="text-sm text-slate-600">Each person logs in with their own email and password. Deactivate someone to stop them logging in; their sales stay in the records.</p>
      {error && <ErrorBox>{error}</ErrorBox>}
      {staff.isLoading ? <Spinner /> : (
        <div className="overflow-x-auto rounded-2xl border border-line bg-white shadow-card">
          <table className="w-full min-w-[760px]">
            <thead className="bg-slate-50 text-left text-xs font-semibold tracking-wide text-slate-500 uppercase">
              <tr><th className="px-4 py-3">Name (printed on receipts)</th><th className="px-4 py-3">Email</th><th className="px-4 py-3">Role</th><th className="px-4 py-3">Permissions</th><th className="px-4 py-3">Status</th></tr>
            </thead>
            <tbody>
              {(staff.data ?? []).map((p) => (
                <tr key={p.id} className="border-t border-slate-100">
                  <td className="px-4 py-2">
                    <Input defaultValue={p.full_name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== p.full_name) void update(p, { full_name: v }) }} />
                  </td>
                  <td className="px-4 py-2 text-slate-600">{p.email}{p.id === me?.id && <Badge tone="teal" className="ml-2">you</Badge>}</td>
                  <td className="px-4 py-2">
                    <Select value={p.role} onChange={(e) => void update(p, { role: e.target.value as Role })} className="w-36">
                      <option value="cashier">Cashier</option>
                      <option value="admin">Admin</option>
                    </Select>
                  </td>
                  <td className="px-4 py-2">
                    {p.role === 'admin' ? <span className="text-sm text-slate-500">always</span> : (
                      <div className="space-y-1">
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" className="size-5 accent-teal-700" checked={Boolean(p.can_discount)} onChange={(e) => void update(p, { can_discount: e.target.checked })} />
                          Can give discounts
                        </label>
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" className="size-5 accent-teal-700" checked={Boolean(p.can_collect)} onChange={(e) => void update(p, { can_collect: e.target.checked })} />
                          Can collect payments
                        </label>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2">
                    <Button size="sm" variant={p.active ? 'secondary' : 'success'} onClick={() => void update(p, { active: !p.active })}>
                      {p.active ? 'Deactivate' : 'Activate'}
                    </Button>
                    {!p.active && <Badge tone="red" className="ml-2">inactive</Badge>}
                    <Button size="sm" variant="ghost" className="ml-1" onClick={() => setPwFor(p)}>Password…</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddStaffDialog open={adding} onClose={() => setAdding(false)} onCreated={() => void qc.invalidateQueries({ queryKey: ['profiles'] })} />
      <SetPasswordDialog staff={pwFor} onClose={() => setPwFor(null)} />
    </div>
  )
}
