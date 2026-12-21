import { useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import {
  Banknote, CalendarDays, ChartColumn, Ellipsis, LogOut, Package, ReceiptText, Settings, ShoppingCart, Users, type LucideIcon,
} from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { cx, Modal } from './ui'
import { OfflineBanner, OfflineStatus } from '../features/offline/OfflineStatus'
import { StationBadge } from '../features/receipts/StationPanel'
import { useCurrentEvent } from '../features/events/useEvents'
import { useCanCollect } from '../features/discounts/useDiscountReasons'

interface NavItem { to: string; label: string; icon: LucideIcon; admin?: boolean; collect?: boolean; tab?: boolean }
const links: NavItem[] = [
  { to: '/', label: 'Sell', icon: ShoppingCart, tab: true },
  { to: '/collect', label: 'Collect cash', icon: Banknote, collect: true, tab: true },
  { to: '/history', label: 'History', icon: ReceiptText, tab: true },
  { to: '/products', label: 'Stock', icon: Package, admin: true },
  { to: '/reports', label: 'Reports', icon: ChartColumn, admin: true },
  { to: '/events', label: 'Events', icon: CalendarDays, admin: true },
  { to: '/staff', label: 'Staff', icon: Users, admin: true },
  { to: '/settings', label: 'Settings', icon: Settings },
]

function initials(name?: string | null) {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}

export function Layout() {
  const { profile, isAdmin, signOut } = useAuth()
  const canCollect = useCanCollect()
  const [moreOpen, setMoreOpen] = useState(false)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const visible = links.filter((l) => (!l.admin || isAdmin) && (!l.collect || canCollect))
  const tabs = visible.filter((l) => l.tab)
  const more = visible.filter((l) => !l.tab)
  const inMore = more.some((l) => pathname.startsWith(l.to))

  return (
    <div className="flex h-dvh bg-canvas">
      {/* ---------- laptop / tablet landscape: sidebar ---------- */}
      <aside className="hidden w-60 shrink-0 flex-col gap-5 border-r border-line bg-white px-3 py-4 lg:flex">
        <Brand />
        <nav className="flex flex-col gap-0.5" aria-label="Main">
          {visible.map((l) => (
            <NavLink key={l.to} to={l.to} end={l.to === '/'} className={({ isActive }) => cx(
              'flex h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-semibold transition-colors',
              isActive ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-100 hover:text-ink',
            )}>
              {({ isActive }) => (<><l.icon className={cx('size-5', isActive ? 'text-teal-700' : 'text-slate-400')} aria-hidden />{l.label}</>)}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto flex items-center gap-2.5 rounded-2xl border border-line p-2.5">
          <Avatar name={profile?.full_name} />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-sm font-bold">{profile?.full_name}</div>
            <div className="text-xs capitalize text-muted">{profile?.role}</div>
          </div>
          <button type="button" onClick={() => void signOut()} aria-label="Log out" title="Log out"
            className="grid size-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-ink"><LogOut className="size-4.5" /></button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* ---------- top bar (status lives here on every screen size, mounted once) ---------- */}
        <header className="z-30 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-white/95 px-3 backdrop-blur sm:px-4">
          <div className="flex min-w-0 items-center gap-2.5 lg:hidden"><Logo /><EventName /></div>
          <div className="hidden min-w-0 lg:block"><EventName /></div>
          <div className="ml-auto flex items-center gap-2">
            <StationBadge />
            <OfflineStatus />
            <button type="button" onClick={() => setMoreOpen(true)} className="lg:hidden" aria-label="Account and more">
              <Avatar name={profile?.full_name} />
            </button>
          </div>
        </header>
        <OfflineBanner />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>

        {/* ---------- phones: bottom tab bar ---------- */}
        <nav aria-label="Main" className="pb-safe shrink-0 border-t border-line bg-white lg:hidden">
          <div className="grid h-16" style={{ gridTemplateColumns: `repeat(${tabs.length + 1}, minmax(0, 1fr))` }}>
            {tabs.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.to === '/'} className={({ isActive }) => cx(
                'flex flex-col items-center justify-center gap-1 text-xs font-semibold',
                isActive ? 'text-teal-700' : 'text-slate-500',
              )}>
                {({ isActive }) => (<>
                  <span className={cx('grid h-7 w-12 place-items-center rounded-full transition-colors', isActive && 'bg-teal-50')}><l.icon className="size-5.5" aria-hidden /></span>
                  {l.label === 'Collect cash' ? 'Collect' : l.label}
                </>)}
              </NavLink>
            ))}
            <button type="button" onClick={() => setMoreOpen(true)}
              className={cx('flex flex-col items-center justify-center gap-1 text-xs font-semibold', inMore ? 'text-teal-700' : 'text-slate-500')}>
              <span className={cx('grid h-7 w-12 place-items-center rounded-full', inMore && 'bg-teal-50')}><Ellipsis className="size-5.5" aria-hidden /></span>
              More
            </button>
          </div>
        </nav>
      </div>

      <Modal open={moreOpen} onClose={() => setMoreOpen(false)} title="More" size="sm">
        <div className="mb-4 flex items-center gap-3 rounded-2xl bg-slate-50 p-3">
          <Avatar name={profile?.full_name} />
          <div className="leading-tight"><div className="font-bold">{profile?.full_name}</div><div className="text-sm capitalize text-muted">{profile?.role}</div></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {more.map((l) => (
            <button key={l.to} type="button" onClick={() => { setMoreOpen(false); void navigate(l.to) }}
              className={cx('flex h-20 flex-col items-start justify-between rounded-2xl border p-3 text-left font-semibold',
                pathname.startsWith(l.to) ? 'border-teal-300 bg-teal-50 text-teal-800' : 'border-line bg-white text-ink active:bg-slate-50')}>
              <l.icon className="size-5 text-teal-700" aria-hidden />{l.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => { setMoreOpen(false); void signOut() }}
          className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-rose-200 font-semibold text-rose-700 active:bg-rose-50">
          <LogOut className="size-5" aria-hidden />Log out
        </button>
      </Modal>
    </div>
  )
}

function Logo() {
  return <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-teal-700 text-[13px] font-extrabold text-white">Rs</div>
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5 px-1.5">
      <Logo />
      <div className="font-extrabold tracking-tight">Event POS</div>
    </div>
  )
}

function Avatar({ name }: { name?: string | null }) {
  return <span className="grid size-9 shrink-0 place-items-center rounded-full bg-teal-100 text-[13px] font-bold text-teal-800">{initials(name)}</span>
}

/** The open event's name, so everyone can see which event they are selling in. */
function EventName() {
  const { event, isLoading } = useCurrentEvent()
  if (isLoading) return null
  return event
    ? <div className="min-w-0 leading-tight"><div className="hidden text-[11px] font-semibold tracking-wide text-slate-400 uppercase sm:block">Event</div><div className="truncate text-sm font-bold text-ink">{event.name}</div></div>
    : <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900 ring-1 ring-amber-300">No event open</span>
}
