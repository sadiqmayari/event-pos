import { useState, type FormEvent } from 'react'
import { KeyRound } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { errorMessage } from '../lib/errors'
import { useAuth } from './AuthProvider'
import { Button, ErrorBox, Field, Input } from '../components/ui'
import { useToast } from '../components/Toast'

/** Lets the logged-in person change their own password (needs their current one). */
export function ChangePassword() {
  const { session } = useAuth()
  const toast = useToast()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const email = session?.user.email ?? ''

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (next.length < 6) return setError('The new password must be at least 6 characters.')
    if (next !== again) return setError('The two new passwords do not match.')
    if (next === current) return setError('The new password is the same as the current one.')
    if (!navigator.onLine) return setError('You are offline. Connect to the internet to change your password.')
    setBusy(true)
    try {
      const check = await supabase.auth.signInWithPassword({ email, password: current })
      if (check.error) {
        setError(/invalid login credentials/i.test(check.error.message) ? 'Your current password is wrong.' : errorMessage(check.error))
        return
      }
      const { error: upd } = await supabase.auth.updateUser({ password: next })
      if (upd) { setError(errorMessage(upd)); return }
      setCurrent(''); setNext(''); setAgain('')
      toast('Password changed. Use the new one next time you log in.')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-4 rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
      <div className="flex items-center gap-2">
        <KeyRound className="size-5 text-teal-700" aria-hidden />
        <h2 className="text-lg font-bold">Change my password</h2>
      </div>
      <p className="text-sm text-muted">Logged in as <b className="text-ink">{email}</b></p>
      <form onSubmit={onSubmit} className="grid gap-3 md:grid-cols-3">
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password" hint="At least 6 characters">
          <Input type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="New password again">
          <Input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
        </Field>
        {error && <div className="md:col-span-3"><ErrorBox>{error}</ErrorBox></div>}
        <div className="md:col-span-3">
          <Button type="submit" busy={busy} className="w-full sm:w-auto">Change password</Button>
        </div>
      </form>
    </section>
  )
}
