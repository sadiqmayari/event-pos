import { useState, type FormEvent } from 'react'
import { Navigate } from 'react-router'
import { useAuth } from './AuthProvider'
import { Eye, EyeOff, Lock, Mail } from 'lucide-react'
import { Button, ErrorBox, Field, Input } from '../components/ui'
import { LoginArt } from './LoginArt'

export function LoginPage() {
  const { session, signIn } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState(false)

  if (session) return <Navigate to="/" replace />

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(await signIn(email, password))
    setBusy(false)
  }

  return (
    <div className="min-h-dvh bg-canvas md:grid md:grid-cols-[55%_45%]">
      {/* Picture: a rounded banner on phones, the left half on laptops */}
      <div className="relative h-[34dvh] min-h-52 overflow-hidden rounded-b-[28px] bg-linear-to-b from-teal-100 to-teal-50 md:h-auto md:rounded-none">
        <LoginArt className="absolute inset-x-0 bottom-0 top-0 md:top-36 [&>svg]:size-full" />
        <div className="absolute inset-x-[7%] top-[7%] hidden text-teal-900 md:block">
          <h2 className="text-3xl font-extrabold leading-tight tracking-tight lg:text-4xl">Sell faster at every event.</h2>
          <p className="mt-1 text-teal-700">Scan, charge and print in seconds.</p>
        </div>
      </div>
      <div className="relative z-10 -mt-12 flex justify-center px-4 pb-6 md:mt-0 md:items-center md:p-8">
      <form onSubmit={onSubmit} className="w-full max-w-sm space-y-4 rounded-3xl border border-line bg-white p-6 shadow-pop sm:p-8">
        <div className="text-center">
          <div className="mx-auto mb-2 grid size-14 place-items-center rounded-2xl bg-teal-600 text-xl font-extrabold text-white shadow-card">Rs</div>
          <h1 className="text-2xl font-extrabold tracking-tight">Event POS</h1>
          <p className="text-muted">Log in to start selling</p>
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
        <Field label="Email">
          <Input icon={<Mail className="size-4" />} type="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <div className="relative">
            <Input icon={<Lock className="size-4" />} type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="pr-11" />
            <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-xl text-slate-400 hover:text-slate-700">
              {show ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
            </button>
          </div>
        </Field>
        <Button type="submit" size="lg" className="w-full" busy={busy}>Log in</Button>
        <p className="text-center text-xs text-slate-500">Accounts are created by the admin. Ask them if you can't log in.</p>
      </form>
      </div>
    </div>
  )
}
