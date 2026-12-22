import { useEffect, useRef, useState, type RefObject } from 'react'
import { Flashlight, FlashlightOff, SwitchCamera, X } from 'lucide-react'
import { Button, cx, Modal } from './ui'

export interface ScanFeedback { ok: boolean; text: string; sub?: string }

// Native detector (Chrome on Android) is fastest; elsewhere (iPhone, desktop) ZXing is loaded on demand.
type NativeDetector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> }
type NativeDetectorCtor = { new (o?: { formats: string[] }): NativeDetector; getSupportedFormats?: () => Promise<string[]> }
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix']
/** The same code counts again only after it has been out of view this long (so holding one item adds it once). */
const GONE_MS = 900
/** Never add two items closer together than this. */
const MIN_GAP_MS = 500
/** Share of the on-screen picture that is read (the picture is cropped to fill its box, so only what is visible counts). */
const CROP = 0.9
const MAX_DECODE_WIDTH = 960
/** The back camera the cashier picked with the switch button (phones with several lenses). Empty = phone's default. */
const CAMERA_KEY = 'event-pos-camera-pick'
// an earlier version picked a lens by itself and saved it; that could pick one that can't read, so forget it
try { localStorage.removeItem('event-pos-camera') } catch { /* storage unavailable */ }
/** After this long with nothing read, extra (slower) ways of reading are tried and a tip is shown. */
const STRUGGLE_MS = 1500
const TIP_MS = 7000
/** Average brightness (0-255) below which a frame counts as dark. */
const DARK_LUMA = 70

/** Brightens and stretches contrast of a dark frame in place (grayscale), so barcodes read in dim light. */
function enhance(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  const hist = new Uint32Array(256)
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8
    d[i] = y; hist[y]++
  }
  // ignore the darkest and brightest 1% so a single light or reflection doesn't spoil the stretch
  const n = w * h, cut = n * 0.01
  let lo = 0, hi = 255, acc = 0
  while (lo < 255 && (acc += hist[lo]) < cut) lo++
  acc = 0
  while (hi > 0 && (acc += hist[hi]) < cut) hi--
  const range = Math.max(24, hi - lo)
  const lut = new Uint8ClampedArray(256)
  for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / range
  for (let i = 0; i < d.length; i += 4) { const v = lut[d[i]]; d[i] = d[i + 1] = d[i + 2] = v }
  ctx.putImageData(img, 0, 0)
}

/** Average brightness of a small sample of the frame. */
function luma(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const sx = Math.floor(w / 4), sy = Math.floor(h / 4)
  const d = ctx.getImageData(sx, sy, sx * 2, sy * 2).data
  let sum = 0, n = 0
  for (let i = 0; i < d.length; i += 64) { sum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; n++ }
  return n ? sum / n : 255
}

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

/** Runs the camera into `videoRef` while `active`, and calls onCode once per item shown (barcode or QR). */
function useBarcodeCamera(videoRef: RefObject<HTMLVideoElement | null>, active: boolean, onCode: (code: string) => ScanFeedback | void) {
  const onCodeRef = useRef(onCode)
  useEffect(() => { onCodeRef.current = onCode })
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(true)
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null)
  const [torch, setTorch] = useState<{ on: boolean; track: MediaStreamTrack } | null>(null)
  const [dark, setDark] = useState(false)
  const [struggling, setStruggling] = useState(false)
  const trackRef = useRef<MediaStreamTrack | null>(null)
  const [camId, setCamId] = useState<string | null>(() => { try { return localStorage.getItem(CAMERA_KEY) } catch { return null } })
  const [cams, setCams] = useState<string[]>([])
  const torchRef = useRef(torch)
  useEffect(() => { torchRef.current = torch })
  /** Once the cashier turns the light off themselves, don't switch it on again by itself. */
  const torchManual = useRef(false)

  useEffect(() => {
    if (!active) return
    let stopped = false
    let stream: MediaStream | null = null
    let timer: number | undefined
    // seen: when each code was last in view. A code is added when it appears, and again only after it has left the view.
    const seen = new Map<string, number>()
    let lastAdd = 0
    let darkSince = 0, isDark = false
    let lastReadAt = Date.now()
    setError(null); setStarting(true); setTorch(null); setDark(false); setStruggling(false)

    const handle = (raw: string) => {
      const code = raw.trim()
      if (!code || stopped) return
      const now = Date.now()
      lastReadAt = now
      const prev = seen.get(code)
      seen.set(code, now)
      if (prev !== undefined && now - prev < GONE_MS) return // still the same item in front of the camera
      if (now - lastAdd < MIN_GAP_MS) return
      lastAdd = now
      const fb = onCodeRef.current(code)
      if (fb) { setFeedback(fb); beep(fb.ok) } else beep(true)
    }

    const setTorchOn = async (track: MediaStreamTrack, on: boolean) => {
      try {
        await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
        if (!stopped) setTorch({ on, track })
      } catch { /* torch not available */ }
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) { setError('This browser cannot use the camera. Use Chrome or Safari.'); setStarting(false); return }
      const size = { width: { ideal: 1920 }, height: { ideal: 1080 } }
      const open = (deviceId?: string) => navigator.mediaDevices.getUserMedia({
        audio: false,
        video: deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: { ideal: 'environment' }, ...size },
      })
      try {
        stream = await open(camId ?? undefined).catch((e) => {
          if (!camId) throw e
          try { localStorage.removeItem(CAMERA_KEY) } catch { /* ignore */ }
          return open()
        })
      } catch (e) { if (!stopped) { setError(cameraError(e)); setStarting(false) } return }
      // back cameras, for the switch button (labels are only known after the camera is allowed)
      void navigator.mediaDevices.enumerateDevices().then((list) => {
        const video = list.filter((d) => d.kind === 'videoinput' && d.deviceId)
        const back = video.filter((d) => /back|rear|environment/i.test(d.label))
        if (!stopped) setCams((back.length ? back : video).map((d) => d.deviceId))
      }).catch(() => {})
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return }
      const video = videoRef.current!
      const track = stream.getVideoTracks()[0]
      trackRef.current = track
      const caps = (track.getCapabilities?.() ?? {}) as {
        torch?: boolean; focusMode?: string[]; exposureMode?: string[]; whiteBalanceMode?: string[]
        exposureCompensation?: { min: number; max: number }; zoom?: { min: number; max: number }
      }
      const auto: Record<string, unknown> = {}
      const canFocus = !!caps.focusMode?.includes('continuous')
      if (canFocus) auto.focusMode = 'continuous'
      if (caps.exposureMode?.includes('continuous')) auto.exposureMode = 'continuous'
      if (caps.whiteBalanceMode?.includes('continuous')) auto.whiteBalanceMode = 'continuous'
      // Cameras that can't focus up close: zoom in, so the code can be held further away where it is sharp.
      if (!canFocus && caps.zoom && caps.zoom.max >= 1.5) auto.zoom = Math.min(2, caps.zoom.max)
      if (Object.keys(auto).length) await track.applyConstraints({ advanced: [auto as MediaTrackConstraintSet] }).catch(() => {})
      if (caps.torch) setTorch({ on: false, track })
      const exposure = caps.exposureCompensation
      let brightened = false
      video.srcObject = stream
      await video.play().catch(() => {})

      // Read only the middle band of the frame, scaled down: much faster than the full 1080p frame.
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      let maxWidth = MAX_DECODE_WIDTH
      const grab = () => {
        const vw = video.videoWidth, vh = video.videoHeight
        if (!vw || !vh) return null
        // visible part of the frame under object-cover
        const ew = video.clientWidth || vw, eh = video.clientHeight || vh
        const fit = Math.max(ew / vw, eh / vh)
        // the docked strip is short and wide: read a taller area than shown, so a whole QR code fits
        const sw = Math.min(vw, ew / fit) * CROP, sh = Math.min(vh, Math.max(eh / fit * CROP, sw * 0.75))
        const scale = Math.min(1, maxWidth / sw)
        canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale)
        ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height)
        return canvas
      }

      // Low light: check brightness twice a second; when dark for 1 s, turn on the light (if the phone has one),
      // raise the camera's exposure, and brighten each frame before reading it.
      let lastLumaAt = 0
      const checkLight = () => {
        const now = Date.now()
        if (now - lastLumaAt < 500) return
        lastLumaAt = now
        const l = luma(ctx, canvas.width, canvas.height)
        if (l < DARK_LUMA) { if (!darkSince) darkSince = now } else if (l > DARK_LUMA + 25) darkSince = 0
        const nowDark = !!darkSince && now - darkSince > 1000
        if (nowDark === isDark) return
        isDark = nowDark
        setDark(nowDark)
        if (nowDark) {
          const t = torchRef.current
          if (t && !t.on && !torchManual.current) void setTorchOn(t.track, true)
          if (exposure && !brightened) {
            brightened = true
            const value = exposure.min + (exposure.max - exposure.min) * 0.8
            void track.applyConstraints({ advanced: [{ exposureCompensation: value } as MediaTrackConstraintSet] }).catch(() => {})
          }
        }
      }

      const Native = (window as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector
      const supported = Native ? await Native.getSupportedFormats?.().catch(() => []) ?? [] : []
      const formats = FORMATS.filter((f) => supported.includes(f))
      let read: (c: HTMLCanvasElement, hard: boolean) => Promise<string | null>
      /** A second way of turning the picture into black and white (better for blurry codes); ZXing only. */
      let readGlobal: ((c: HTMLCanvasElement) => string | null) | null = null
      const native = !!(Native && formats.length)
      if (Native && formats.length) {
        const detector = new Native({ formats })
        read = async (c) => (await detector.detect(c))[0]?.rawValue ?? null
      } else {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([import('@zxing/browser'), import('@zxing/library')])
        const fmts = [BarcodeFormat.QR_CODE, BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF, BarcodeFormat.DATA_MATRIX]
        const fast = new BrowserMultiFormatReader(new Map<number, unknown>([[DecodeHintType.POSSIBLE_FORMATS, fmts]]))
        // slower but more patient reader for dim, low-contrast frames
        const patient = new BrowserMultiFormatReader(new Map<number, unknown>([[DecodeHintType.POSSIBLE_FORMATS, fmts], [DecodeHintType.TRY_HARDER, true]]))
        read = async (c, hard) => { try { return (hard ? patient : fast).decodeFromCanvas(c).getText() } catch { return null } }
        const [{ HTMLCanvasElementLuminanceSource }, { BinaryBitmap, GlobalHistogramBinarizer, MultiFormatReader }] =
          await Promise.all([import('@zxing/browser'), import('@zxing/library')])
        const multi = new MultiFormatReader()
        multi.setHints(new Map<number, unknown>([[DecodeHintType.POSSIBLE_FORMATS, fmts], [DecodeHintType.TRY_HARDER, true]]) as never)
        readGlobal = (c) => {
          try { return multi.decodeWithState(new BinaryBitmap(new GlobalHistogramBinarizer(new HTMLCanvasElementLuminanceSource(c)))).getText() }
          catch { return null }
        }
      }
      // Extra tries, one per frame in turn, only while nothing is being read.
      const small = document.createElement('canvas'), smallCtx = small.getContext('2d', { willReadFrequently: true })!
      const shrink = (c: HTMLCanvasElement) => { // blurry codes often read once made smaller
        small.width = Math.round(c.width / 2); small.height = Math.round(c.height / 2)
        smallCtx.drawImage(c, 0, 0, small.width, small.height); return small
      }
      const turn = (c: HTMLCanvasElement) => { // code held upright
        small.width = c.height; small.height = c.width
        smallCtx.setTransform(0, 1, -1, 0, c.height, 0); smallCtx.drawImage(c, 0, 0); smallCtx.setTransform(1, 0, 0, 1, 0, 0)
        return small
      }
      const extras: ((c: HTMLCanvasElement) => Promise<string | null>)[] = [
        async (c) => readGlobal ? readGlobal(c) : null,
        async (c) => read(shrink(c), true),
        async (c) => { enhance(ctx, c.width, c.height); return read(c, true) },
        async (c) => read(turn(c), true),
      ]
      let extra = 0
      let slowFrames = 0, frame = 0
      if (stopped) return
      setStarting(false)
      const tick = async () => {
        if (stopped) return
        if (!document.hidden) {
          try {
            const c = grab()
            if (c) {
              checkLight()
              const t0 = performance.now()
              let code = await read(c, false)
              // slow phone: read smaller pictures so the camera keeps up
              if (!native && performance.now() - t0 > 140 && ++slowFrames > 5 && maxWidth > 640) { maxWidth = 640; slowFrames = 0 }
              const idle = Date.now() - lastReadAt
              if (!code && isDark) { enhance(ctx, c.width, c.height); code = await read(c, true) }
              else if (!code && idle > STRUGGLE_MS && (frame++ & 1)) { code = await extras[extra](c); extra = (extra + 1) % extras.length }
              if (code) handle(code)
              setStruggling(!code && idle > TIP_MS)
            }
          } catch { /* frame not ready */ }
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
  }, [active, videoRef, camId])

  async function toggleTorch() {
    if (!torch) return
    const on = !torch.on
    torchManual.current = true
    try {
      await torch.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
      setTorch({ ...torch, on })
    } catch { /* torch not available */ }
  }

  /** Tap on the picture: ask the camera to focus again (on phones that support it). */
  function refocus() {
    const track = trackRef.current
    const modes = (track?.getCapabilities?.() as { focusMode?: string[] } | undefined)?.focusMode ?? []
    if (!track || !modes.includes('single-shot')) return
    void track.applyConstraints({ advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet] })
      .then(() => window.setTimeout(() => {
        if (modes.includes('continuous')) void track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {})
      }, 1200)).catch(() => {})
  }

  /** Next back camera (phones with several lenses: one of them may focus better). */
  const switchCamera = cams.length > 1 ? () => {
    const cur = trackRef.current?.getSettings().deviceId ?? camId
    const next = cams[(cams.indexOf(cur ?? '') + 1) % cams.length]
    try { localStorage.setItem(CAMERA_KEY, next) } catch { /* ignore */ }
    setCamId(next)
  } : null

  return { error, starting, feedback, torch, toggleTorch, dark, struggling, refocus, switchCamera, camNo: cams.indexOf(trackRef.current?.getSettings().deviceId ?? camId ?? '') + 1, camCount: cams.length }
}

function ScanWindow({ className }: { className?: string }) {
  return (
    <div className={cx('pointer-events-none absolute inset-x-[10%] inset-y-[14%] rounded-xl border-2 border-white/90 shadow-[0_0_0_999px_rgba(15,23,42,0.4)]', className)}>
      <div className="absolute inset-x-2 top-1/2 h-0.5 animate-pulse rounded-full bg-rose-500 shadow-[0_0_8px_2px_rgba(244,63,94,0.7)]" />
    </div>
  )
}

function LensButton({ onClick, no, count }: { onClick: (() => void) | null; no: number; count: number }) {
  if (!onClick) return null
  return (
    <button type="button" onClick={onClick} aria-label="Switch camera lens"
      className="absolute right-2 bottom-2 flex h-10 items-center gap-1.5 rounded-full bg-black/55 px-3 text-xs font-bold text-white">
      <SwitchCamera className="size-4" /> Lens {Math.max(no, 1)}/{count}
    </button>
  )
}

function TorchButton({ torch, onClick, dark }: { torch: { on: boolean } | null; onClick: () => void; dark?: boolean }) {
  if (!torch) return null
  return (
    <button type="button" onClick={onClick} aria-label={torch.on ? 'Turn light off' : 'Turn light on'}
      className={cx('absolute top-2 right-2 grid size-11 place-items-center rounded-full text-white',
        torch.on ? 'bg-amber-400 text-slate-900' : dark ? 'animate-pulse bg-amber-500' : 'bg-black/50')}>
      {torch.on ? <FlashlightOff className="size-5" /> : <Flashlight className="size-5" />}
    </button>
  )
}

/** Pop-up scanner (product form: scan once to fill the barcode). */
export function CameraScanner({ open, onClose, onCode, title = 'Scan a barcode' }: {
  open: boolean; onClose: () => void; onCode: (code: string) => ScanFeedback | void; title?: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const { error, starting, feedback, torch, toggleTorch, dark, struggling, refocus, switchCamera, camNo, camCount } = useBarcodeCamera(videoRef, open, onCode)
  return (
    <Modal open={open} onClose={onClose} title={title} size="md" footer={<Button onClick={onClose}>Cancel</Button>}>
      {error ? <div className="rounded-2xl bg-rose-50 p-4 text-sm font-medium text-rose-700">{error}</div> : (
        <div className="space-y-3">
          <div className="relative aspect-[4/3] overflow-hidden rounded-2xl bg-slate-900">
            <video ref={videoRef} onClick={refocus} className="size-full object-cover" playsInline muted autoPlay />
            <ScanWindow />
            {starting && <div className="absolute inset-0 grid place-items-center text-sm font-medium text-white/80">Starting camera…</div>}
            <TorchButton torch={torch} dark={dark} onClick={() => void toggleTorch()} />
            <LensButton onClick={switchCamera} no={camNo} count={camCount} />
          </div>
          <p className={cx('min-h-6 text-center text-sm font-semibold', !feedback ? 'text-muted' : feedback.ok ? 'text-emerald-700' : 'text-rose-600')}>
            {feedback ? feedback.text : dark && !torch?.on ? 'It is dark. Move to more light or hold the code closer.'
              : struggling ? `Not reading? Hold it 15–20 cm away and keep it still, or tap the picture to focus.${switchCamera ? ' Or try another lens.' : ''}`
              : 'Hold the barcode or QR code inside the box. It scans by itself.'}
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
  const { error, starting, feedback, torch, toggleTorch, dark, struggling, refocus, switchCamera, camNo, camCount } = useBarcodeCamera(videoRef, active, onCode)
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
          <video ref={videoRef} onClick={refocus} className="size-full object-cover" playsInline muted autoPlay />
          <ScanWindow className="inset-x-[12%] inset-y-[10%]" />
          {starting && <div className="absolute inset-0 grid place-items-center text-sm font-medium text-white/80">Starting camera…</div>}
          <TorchButton torch={torch} dark={dark} onClick={() => void toggleTorch()} />
            <LensButton onClick={switchCamera} no={camNo} count={camCount} />
        </div>
      )}
      {/* result bar: big and clear, with the running cart total */}
      <div className={cx('flex min-h-12 items-center justify-between gap-3 px-3 py-2 transition-colors',
        !shown ? 'bg-slate-800 text-white/80' : shown.ok ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white')} aria-live="polite">
        <span className="min-w-0 truncate text-[15px] font-bold">
          {shown ? shown.text : dark && !torch?.on ? (torch ? 'Dark here — tap the light' : 'Dark here — hold the code closer')
            : struggling ? switchCamera ? 'Not reading? Hold 15–20 cm away or try another lens' : 'Not reading? Hold it 15–20 cm away, keep still, or tap the picture'
            : 'Show one item at a time. It adds once.'}
          {shown?.sub && <span className="ml-2 font-semibold opacity-90">{shown.sub}</span>}
        </span>
        <span className="shrink-0 rounded-lg bg-black/25 px-2 py-1 text-sm font-extrabold tabular-nums text-white">{cartLine}</span>
      </div>
      <button type="button" onClick={onClose} aria-label="Close camera"
        className="absolute top-2 left-2 grid size-10 place-items-center rounded-full bg-black/50 text-white"><X className="size-5" /></button>
    </div>
  )
}
