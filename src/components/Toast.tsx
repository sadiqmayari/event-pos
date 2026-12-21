import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { CircleAlert, CircleCheck, Info } from 'lucide-react'
import { cx } from './ui'

type ToastTone = 'success' | 'error' | 'info'
interface ToastItem { id: number; tone: ToastTone; text: string }

const ToastCtx = createContext<(text: string, tone?: ToastTone) => void>(() => {})

const icons = { success: CircleCheck, error: CircleAlert, info: Info }

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const push = useCallback((text: string, tone: ToastTone = 'success') => {
    const id = Date.now() + Math.random()
    setItems((xs) => [...xs, { id, tone, text }])
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), tone === 'error' ? 7000 : 3500)
  }, [])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      {/* phones: above the bottom tab bar; larger screens: top centre */}
      <div className="pointer-events-none fixed inset-x-0 bottom-24 z-60 flex flex-col items-center gap-2 px-4 lg:top-4 lg:bottom-auto" aria-live="polite">
        {items.map((t) => {
          const Icon = icons[t.tone]
          return (
            <div key={t.id} className={cx(
              'pointer-events-auto flex max-w-lg animate-toast-in items-center gap-3 rounded-2xl px-4 py-3 text-[15px] font-semibold text-white shadow-pop',
              t.tone === 'success' && 'bg-teal-700', t.tone === 'error' && 'bg-rose-600', t.tone === 'info' && 'bg-slate-900',
            )}>
              <Icon className="size-5 shrink-0" aria-hidden />
              <span>{t.text}</span>
            </div>
          )
        })}
      </div>
    </ToastCtx.Provider>
  )
}

export const useToast = () => useContext(ToastCtx)
