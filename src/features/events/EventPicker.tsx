import { useAuth } from '../../auth/AuthProvider'
import { Badge, Select } from '../../components/ui'
import { formatDate } from '../../lib/time'
import { useCurrentEvent, useEvents, useViewedEvent } from './useEvents'

/** Admins choose which event Reports/History show; cashiers always see the open event. */
export function EventPicker() {
  const { isAdmin } = useAuth()
  const { event: current } = useCurrentEvent()
  const all = useEvents()
  const { eventId, set } = useViewedEvent()
  if (!isAdmin) return current ? <Badge tone="teal">{current.name}</Badge> : null
  const value = eventId ?? current?.id ?? ''
  return (
    <Select className="w-auto max-w-72" value={value} onChange={(e) => set(e.target.value === current?.id ? null : e.target.value)} aria-label="Event">
      {!current && <option value="">Choose an event…</option>}
      {(all.data ?? []).map((ev) => (
        <option key={ev.id} value={ev.id}>
          {ev.name}{ev.status === 'open' ? ' (open)' : ` — closed${ev.closed_at ? ' ' + formatDate(ev.closed_at) : ''}`}
        </option>
      ))}
    </Select>
  )
}
