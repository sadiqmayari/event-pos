/** The Event POS icon (same drawing as public/favicon.svg): stall awning with string lights over an Rs receipt. */
const AWNING = [64, 128, 192, 256, 320, 384]

export function AppLogo({ className = 'size-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={`shrink-0 ${className}`} role="img" aria-label="Event POS">
      <rect width="512" height="512" rx="112" fill="#0f766e" />
      <rect x="48" y="96" width="416" height="44" rx="16" fill="#134e4a" />
      <g fill="#fcd34d">{AWNING.map((x) => <circle key={x} cx={x + 32} cy="118" r="8" />)}</g>
      {AWNING.map((x, i) => <path key={x} d={`M${x} 140h64v38a32 24 0 0 1-64 0z`} fill={i % 2 ? '#14b8a6' : '#fff'} />)}
      <path d="M166 236h180v180l-22.5 18-22.5-18-22.5 18-22.5-18-22.5 18-22.5-18-22.5 18-22.5-18z" fill="#fff" />
      <text x="256" y="346" textAnchor="middle" fontSize="100" fontWeight="800" fill="#0f766e">Rs</text>
      <rect x="200" y="372" width="112" height="12" rx="6" fill="#99f6e4" />
    </svg>
  )
}
