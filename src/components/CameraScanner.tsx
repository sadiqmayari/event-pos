import { useEffect, useRef, useState, type RefObject } from 'react'
import { Flashlight, FlashlightOff, X } from 'lucide-react'
import { Button, cx, Modal } from './ui'

export interface ScanFeedback { ok: boolean; text: string; sub?: string }

// Native detector (Chrome on Android) is fastest; elsewhere (iPhone, desktop) ZXing is loaded on demand.
type NativeDetector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> }
type NativeDetectorCtor = { new (o?: { formats: string[] }): NativeDetector; getSupportedFormats?: () => Promise<string[]> }
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix']
const SAME_CODE_PAUSE_MS = 1500
/** Part of the camera frame that is read: the middle band where the on-screen box is. Smaller = faster. */
const CROP = { w: 0.86, h: 0.5 }
const MAX_DECODE_WIDTH = 1000

export const canUseCamera = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

function beep(ok: boolean) {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new AC()
    const o = ctx.createOscillator(); const g = ctx.createGain()
    o.frequency.value = ok ? 1800 : 300
    g.gain.value = 0.08
    o.connect(g).connect(ctx.destination)
    o.start(); o.stop(ctx.currentTime + (ok ? 0.09 : 0.25))
    o.onended = () => void ctx.close()
  } catch { /* no sound available */ }
  navigator.vibrate?.(ok ? 60 : [80, 60, 80])
}

function cameraError(e: unknown): string {
  const name = (e as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Camera is blocked. Allow the camera for this site in your browser settings (tap the lock icon next to the address), then try again.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found on this device.'
  if (name === 'NotReadableError') return 'The camera is being used by another app. Close it and try again.'
  return 'Could not start the camera.'
}

/** Runs the camera into `videoRef` while `active`, and calls onCode for each barcode read (same code paused 1.5 s). */
function useBarcodeCamera(videoRef: RefObject<HTMLVideoElement | null>, active: boolean, onCode: (code: string) => ScanFeedback | void) {
  const onCodeRef = useRef(onCode)
  useEffect(() => { onCodeRef.current = onCode })
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(true)
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null)
  const [torch, setTorch] = useState<{ on: boolean; track: MediaStreamTrack } | null>(null)

  useEffect(() => {
    if (!active) return
    let stopped = false
    let stream: MediaStream | null = null
    let timer: number | undefined
    let last = { code: '', at: 0 }
    setError(null); setStarting(true); setTorch(null)

    const handle = (raw: string) => {
      const code = raw.trim()
      if (!code || stopped) return
      const now = Date.now()
      if (code === last.code && now - last.at < SAME_CODE_PAUSE_MS) return
      last = { code, at: now }
      const fb = onCodeRef.current(code)
      if (fb) { setFeedback(fb); beep(fb.ok) } else beep(true)
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) { setError('This browser cannot use the camera. Use Chrome or Safari.'); setStarting(false); return }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        })
      } catch (e) { if (!stopped) { setError(cameraError(e)); setStarting(false) } return }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return }
      const video = videoRef.current!
      const track = stream.getVideoTracks()[0]
      const caps = (track.getCapabilities?.() ?? {}) as { torch?: boolean; focusMode?: string[] }
      if (caps.focusMode?.includes('continuous'))
        await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {})
      if (caps.torch) setTorch({ on: false, track })
      video.srcObject = stream
      await video.play().catch(() => {})

      // Read only the middle band of the frame, scaled down: much faster than the full 1080p frame.
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      const grab = () => {
        const vw = video.videoWidth, vh = video.videoHeight
        if (!vw || !vh) return null
        const sw = vw * CROP.w, sh = vh * CROP.h
        const scale = Math.min(1, MAX_DECODE_WIDTH / sw)
        canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale)
        ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height)
        return canvas
      }

      const Native = (window as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector
      const supported = Native ? await Native.getSupportedFormats?.().catch(() => []) ?? [] : []
      const formats = FORMATS.filter((f) => supported.includes(f))
      let read: (c: HTMLCanvasElement) => Promise<string | null>
      if (Native && formats.length) {
        const detector = new Native({ formats })
        read = async (c) => (await detector.detect(c))[0]?.rawValue ?? null
      } else {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([import('@zxing/browser'), import('@zxing/library')])
        const hints = new Map<number, unknown>([[DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39, BarcodeFormat.ITF, BarcodeFormat.QR_CODE]]])
        const reader = new BrowserMultiFormatReader(hints)
        read = async (c) => { try { return reader.decodeFromCanvas(c).getText() } catch { return null } }
      }
      if (stopped) return
      setStarting(false)
      const tick = async () => {
        if (stopped) return
        if (!document.hidden) {
          try { const c = grab(); const code = c && await read(c); if (code) handle(code) } catch { /* frame not ready */ }
        }
        timer = window.setTimeout(tick, 60)
      }
      void tick()
    }
    void start()

    return () => {
      stopped = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [active, videoRef])

  async function toggleTorch() {
    if (!torch) return
    const on = !torch.on
    try {
      await torch.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
      setTorch({ ...torch, on })
    } catch { /* torch not available */ }
  }

  return { error, starting, feedback, torch, toggleTorch }
}

function ScanWindow({ className }: { className?: string }) {
  return (
    <div className={cx('pointer-events-none absolute inset-x-[7%] inset-y-[25%] rounded-xl border-2 border-white/90 shadow-[0_0_0_999px_rgba(15,23,42,0.4)]', className)}>
      <div className="absolute inset-x-2 top-1/2 h-0.5 animate-pulse rounded-full bg-rose-500 shadow-[0_0_8px_2px_rgba(244,63,94,0.7)]" />
    </div>
  )
}

function TorchButton({ torch, onClick }: { torch: { on: boolean } | null; onClick: () => void }) {
  if (!torch) return null
  return (
    <button type="button" onClick={onClick} aria-label={torch.on ? 'Turn light off' : 'Turn light on'}
      className="absolute top-2 right-2 grid size-11 place-items-center rounded-full bg-black/50 text-white">
      {torch.on ? <FlashlightOff className="size-5" /> : <Flashlight className="size-5" />}
    </button>
  )
}

/** Pop-up scanner (product form: scan once to fill the barcode). */
export function CameraScanner({ open, onClose, onCode, title = 'Scan a barcode' }: {
  open: boolean; onClose: () => void; onCode: (code: string) => ScanFeedback | void; title?: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const { error, starting, feedback, torch, toggleTorch } = useBarcodeCamera(videoRef, open, onCode)
  return (
    <Modal open={open} onClose={onClose} title={title} size="md" footer={<Button onClick={onClose}>Cancel</Button>}>
      {error ? <div className="rounded-2xl bg-rose-50 p-4 text-sm font-medium text-rose-700">{error}</div> : (
        <div className="space-y-3">
          <div className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-slate-900">
            <video ref={videoRef} className="size-full object-cover" playsInline muted autoPlay />
            <ScanWindow />
            {starting && <div className="absolute inset-0 grid place-items-center text-sm font-medium text-white/80">Starting camera…</div>}
            <TorchButton torch={torch} onClick={() => void toggleTorch()} />
          </div>
          <p className={cx('min-h-6 text-center text-sm font-semibold', !feedback ? 'text-muted' : feedback.ok ? 'text-emerald-700' : 'text-rose-600')}>
            {feedback ? feedback.text : 'Hold the barcode inside the box. It scans by itself.'}
          </p>
        </div>
      )}
    </Modal>
  )
}

/** Camera strip that stays open on the Sell screen, so the cart and total stay in view while scanning. */
export function DockedScanner({ active, onCode, onClose, cartLine }: {
  active: boolean; onCode: (code: string) => ScanFeedback | void; onClose: () => void; cartLine: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const { error, starting, feedback, torch, toggleTorch } = useBarcodeCamera(videoRef, active, onCode)
  // Flash the result for a moment, then go back to the hint.
  const [shown, setShown] = useState<ScanFeedback | null>(null)
  useEffect(() => {
    if (!feedback) return
    setShown(feedback)
    const t = window.setTimeout(() => setShown(null), 2500)
    return () => window.clearTimeout(t)
  }, [feedback])

  return (
    <div className="relative overflow-hidden rounded-2xl bg-slate-900 shadow-card">
      {error ? (
        <div className="flex items-start gap-3 p-4 pr-12 text-sm font-medium text-white">{error}</div>
      ) : (
        <div className="relative h-40 sm:h-48">
          <video ref={videoRef} className="size-full object-cover" playsInline muted autoPlay />
          <ScanWindow className="inset-y-[22%]" />
          {starting && <div className="absolute inset-0 grid place-items-center text-sm font-medium text-white/80">Starting camera…</div>}
          <TorchButton torch={torch} onClick={() => void toggleTorch()} />
        </div>
      )}
      {/* result bar: big and clear, with the running cart total */}
      <div className={cx('flex min-h-12 items-center justify-between gap-3 px-3 py-2 transition-colors',
        !shown ? 'bg-slate-800 text-white/80' : shown.ok ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white')} aria-live="polite">
        <span className="min-w-0 truncate text-[15px] font-bold">
          {shown ? shown.text : 'Point at a barcode. It adds by itself.'}
          {shown?.sub && <span className="ml-2 font-semibold opacity-90">{shown.sub}</span>}
        </span>
        <span className="shrink-0 rounded-lg bg-black/25 px-2 py-1 text-sm font-extrabold tabular-nums text-white">{cartLine}</span>
      </div>
      <button type="button" onClick={onClose} aria-label="Close camera"
        className="absolute top-2 left-2 grid size-10 place-items-center rounded-full bg-black/50 text-white"><X className="size-5" /></button>
    </div>
  )
}
