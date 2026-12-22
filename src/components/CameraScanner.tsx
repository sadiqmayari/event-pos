import { useEffect, useRef, useState } from 'react'
import { Flashlight, FlashlightOff } from 'lucide-react'
import { Button, cx, Modal } from './ui'

export interface ScanFeedback { ok: boolean; text: string }

interface Props {
  open: boolean
  onClose: () => void
  /** Called once per scanned code. Return feedback to show under the camera (e.g. "Added B-Complex"). */
  onCode: (code: string) => ScanFeedback | void
  title?: string
  /** Keep scanning after a code (Sell screen). When false the parent usually closes the scanner in onCode. */
  continuous?: boolean
}

// Native detector (Chrome on Android) is fastest; elsewhere (iPhone, desktop) the ZXing library is loaded on demand.
type NativeDetector = { detect: (src: HTMLVideoElement) => Promise<{ rawValue: string }[]> }
type NativeDetectorCtor = { new (o?: { formats: string[] }): NativeDetector; getSupportedFormats?: () => Promise<string[]> }
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix']
const SAME_CODE_PAUSE_MS = 2000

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

export function CameraScanner({ open, onClose, onCode, title = 'Scan a barcode', continuous = true }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const onCodeRef = useRef(onCode)
  useEffect(() => { onCodeRef.current = onCode })
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(true)
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null)
  const [torch, setTorch] = useState<{ on: boolean; track: MediaStreamTrack } | null>(null)

  useEffect(() => {
    if (!open) return
    let stopped = false
    let stream: MediaStream | null = null
    let stopZxing: (() => void) | null = null
    let timer: number | undefined
    let last = { code: '', at: 0 }
    setError(null); setFeedback(null); setStarting(true); setTorch(null)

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
          audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        })
      } catch (e) { if (!stopped) { setError(cameraError(e)); setStarting(false) }; return }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return }
      const video = videoRef.current!
      const track = stream.getVideoTracks()[0]
      const caps = (track.getCapabilities?.() ?? {}) as { torch?: boolean }
      if (caps.torch) setTorch({ on: false, track })

      const Native = (window as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector
      const supported = Native ? await Native.getSupportedFormats?.().catch(() => []) ?? [] : []
      const formats = FORMATS.filter((f) => supported.includes(f))
      if (Native && formats.length) {
        video.srcObject = stream
        await video.play().catch(() => {})
        setStarting(false)
        const detector = new Native({ formats })
        const tick = async () => {
          if (stopped) return
          try {
            if (video.readyState >= 2) { const r = await detector.detect(video); if (r[0]) handle(r[0].rawValue) }
          } catch { /* frame not ready */ }
          timer = window.setTimeout(tick, 120)
        }
        void tick()
      } else {
        const { BrowserMultiFormatReader } = await import('@zxing/browser')
        if (stopped) return
        const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 120, delayBetweenScanSuccess: 300 })
        const controls = await reader.decodeFromStream(stream, video, (result) => { if (result) handle(result.getText()) })
        stopZxing = () => controls.stop()
        if (stopped) stopZxing()
        setStarting(false)
      }
    }
    void start()

    return () => {
      stopped = true
      window.clearTimeout(timer)
      stopZxing?.()
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [open])

  async function toggleTorch() {
    if (!torch) return
    const on = !torch.on
    try {
      await torch.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
      setTorch({ ...torch, on })
    } catch { /* torch not available */ }
  }

  return (
    <Modal open={open} onClose={onClose} title={title} size="md"
      footer={<Button onClick={onClose}>{continuous ? 'Done' : 'Cancel'}</Button>}>
      {error ? (
        <div className="rounded-2xl bg-rose-50 p-4 text-sm font-medium text-rose-700">{error}</div>
      ) : (
        <div className="space-y-3">
          <div className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-slate-900">
            <video ref={videoRef} className="size-full object-cover" playsInline muted autoPlay />
            {/* scan window with a moving red laser */}
            <div className="pointer-events-none absolute inset-x-[10%] inset-y-[28%] rounded-xl border-2 border-white/90 shadow-[0_0_0_999px_rgba(15,23,42,0.45)]">
              <div className="absolute inset-x-2 top-1/2 h-0.5 animate-pulse rounded-full bg-rose-500 shadow-[0_0_8px_2px_rgba(244,63,94,0.7)]" />
            </div>
            {starting && <div className="absolute inset-0 grid place-items-center text-sm font-medium text-white/80">Starting camera…</div>}
            {torch && (
              <button type="button" onClick={() => void toggleTorch()} aria-label={torch.on ? 'Turn light off' : 'Turn light on'}
                className="absolute top-3 right-3 grid size-11 place-items-center rounded-full bg-black/50 text-white">
                {torch.on ? <FlashlightOff className="size-5" /> : <Flashlight className="size-5" />}
              </button>
            )}
          </div>
          <p className={cx('min-h-6 text-center text-sm font-semibold',
            !feedback && 'text-muted', feedback?.ok && 'text-emerald-700', feedback && !feedback.ok && 'text-rose-600')}>
            {feedback ? feedback.text : 'Hold the barcode inside the box. It scans by itself.'}
          </p>
        </div>
      )}
    </Modal>
  )
}
