/** Login page illustration: an event stall with a till printing a receipt. Drawn in code (no image file). */
const AWNING = Array.from({ length: 10 }, (_, i) =>
  `<path d="M${150 + i * 50} 154 h50 v36 a25 14 0 0 1 -50 0z" fill="${i % 2 ? '#fff' : '#0d9488'}"/>`).join('')
const BULBS = [[180, 135], [215, 141], [250, 144], [285, 144], [320, 141], [355, 136], [445, 136], [480, 141], [515, 144], [550, 144], [585, 141], [620, 135]]
  .map(([x, y]) => `<circle class="la-bulb" cx="${x}" cy="${y}" r="5"/>`).join('')
const TRUSS = 'M-800 38' + ' l20 -10 l20 10'.repeat(60)
const plant = (x: number) =>
  `<path d="M${x - 20} 470 h40 l-6 -44 h-28z" fill="#0f766e"/><g fill="#34d399"><ellipse cx="${x - 8}" cy="410" rx="10" ry="26" transform="rotate(-20 ${x - 8} 410)"/><ellipse cx="${x + 8}" cy="406" rx="10" ry="28" transform="rotate(18 ${x + 8} 406)"/><ellipse cx="${x}" cy="400" rx="8" ry="30"/></g>`
// [x, y, w, h, fill, capColour?] for the products on the shelves
const PRODUCTS: [number, number, number, number, string, string?][] = [
  [215, 222, 22, 40, '#f59e0b', '#fff'], [245, 230, 26, 32, '#fb7185'], [279, 218, 20, 44, '#fff', '#0f766e'], [307, 236, 34, 26, '#a78bfa'],
  [349, 224, 22, 38, '#34d399', '#fff'], [460, 226, 24, 36, '#fff', '#f59e0b'], [492, 232, 30, 30, '#38bdf8'], [530, 220, 22, 42, '#fb7185', '#fff'],
  [560, 236, 28, 26, '#fcd34d'], [215, 298, 30, 32, '#34d399'], [253, 292, 20, 38, '#fff', '#fb7185'], [281, 302, 36, 28, '#f59e0b'],
  [325, 294, 22, 36, '#a78bfa'], [470, 300, 34, 30, '#fb7185'], [512, 290, 20, 40, '#38bdf8'], [540, 298, 24, 32, '#fff'], [570, 304, 22, 26, '#34d399'],
]
const SHELF = PRODUCTS.map(([x, y, w, h, f, cap]) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="${f}"${f === '#fff' ? ' stroke="#e2e8f0"' : ''}/>` +
  (cap ? `<rect x="${x + 4}" y="${y - 8}" width="${w - 8}" height="10" rx="2" fill="${cap}"/>` : '')).join('')

const SVG = `<svg viewBox="0 0 800 600" preserveAspectRatio="xMidYMax meet" overflow="visible" role="img" aria-label="An event stall with a till printing a receipt">
<style>
.la-bulb{animation:la-tw 2.4s ease-in-out infinite}.la-bulb:nth-child(2n){animation-delay:.6s}.la-bulb:nth-child(3n){animation-delay:1.2s}
@keyframes la-tw{0%,100%{opacity:1}50%{opacity:.45}}
.la-rcpt{animation:la-print 4s ease-in-out infinite}
@keyframes la-print{0%,15%{transform:translateY(-34px)}55%,85%{transform:translateY(0)}100%{transform:translateY(-34px)}}
.la-beam{animation:la-sway 6s ease-in-out infinite;transform-origin:top center;transform-box:fill-box}.la-b2{animation-delay:-3s}
@keyframes la-sway{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}
@media (prefers-reduced-motion:reduce){.la-bulb,.la-rcpt,.la-beam{animation:none}}
</style>
<defs>
<linearGradient id="la-wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ccfbf1" stop-opacity="0"/><stop offset=".35" stop-color="#ccfbf1" stop-opacity=".6"/><stop offset=".8" stop-color="#f0fdfa"/></linearGradient>
<linearGradient id="la-cone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<linearGradient id="la-floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e2e8f0"/><stop offset="1" stop-color="#cbd5e1"/></linearGradient>
</defs>
<rect x="-800" y="-400" width="2400" height="1000" fill="url(#la-wall)"/>
<rect x="-800" y="28" width="2400" height="10" fill="#94a3b8"/>
<path d="${TRUSS}" fill="none" stroke="#94a3b8" stroke-width="2"/>
<g class="la-beam"><polygon points="232,44 150,470 330,470" fill="url(#la-cone)"/><rect x="222" y="38" width="20" height="14" rx="4" fill="#334155"/></g>
<g class="la-beam la-b2"><polygon points="568,44 470,470 650,470" fill="url(#la-cone)"/><rect x="558" y="38" width="20" height="14" rx="4" fill="#334155"/></g>
<g opacity=".35" fill="#5eead4"><rect x="-20" y="250" width="120" height="200" rx="6"/><rect x="700" y="240" width="130" height="210" rx="6"/></g>
<g opacity=".5" fill="#fff"><rect x="10" y="280" width="60" height="30" rx="4"/><rect x="725" y="270" width="60" height="30" rx="4"/></g>
<rect x="-800" y="470" width="2400" height="130" fill="url(#la-floor)"/>
<g stroke="#cbd5e1" stroke-width="2"><line x1="400" y1="470" x2="-200" y2="600"/><line x1="400" y1="470" x2="1000" y2="600"/><line x1="400" y1="470" x2="200" y2="600"/><line x1="400" y1="470" x2="600" y2="600"/></g>
<ellipse cx="400" cy="478" rx="250" ry="14" fill="#0f172a" opacity=".1"/>
<rect x="180" y="190" width="440" height="200" fill="#ccfbf1"/>
<rect x="200" y="262" width="400" height="8" rx="3" fill="#0f766e"/><rect x="200" y="330" width="400" height="8" rx="3" fill="#0f766e"/>
${SHELF}
<rect x="380" y="212" width="66" height="104" rx="10" fill="#fff"/><rect x="393" y="226" width="40" height="40" rx="10" fill="#0d9488"/>
<text x="413" y="252" text-anchor="middle" font-weight="800" font-size="17" fill="#fff">Rs</text>
<rect x="391" y="276" width="44" height="6" rx="3" fill="#99f6e4"/><rect x="397" y="288" width="32" height="6" rx="3" fill="#ccfbf1"/>
<rect x="168" y="150" width="14" height="322" fill="#0f766e"/><rect x="618" y="150" width="14" height="322" fill="#0f766e"/>
<rect x="150" y="130" width="500" height="24" rx="6" fill="#134e4a"/>
${AWNING}
<path d="M150 128 Q 275 160 400 128 Q 525 160 650 128" fill="none" stroke="#475569" stroke-width="2"/>
<g fill="#fcd34d">${BULBS}</g>
<rect x="190" y="372" width="420" height="16" rx="4" fill="#f8fafc"/>
<rect x="200" y="388" width="400" height="84" fill="#0f766e"/><rect x="200" y="388" width="400" height="10" fill="#115e59"/>
<rect x="368" y="408" width="64" height="44" rx="8" fill="#14b8a6"/>
<text x="400" y="437" text-anchor="middle" font-weight="800" font-size="16" fill="#fff">Rs</text>
<rect x="246" y="354" width="40" height="18" rx="3" fill="#334155"/>
<g transform="rotate(-8 266 330)"><rect x="226" y="300" width="84" height="58" rx="8" fill="#0f172a"/><rect x="232" y="306" width="72" height="46" rx="4" fill="#f0fdfa"/>
<rect x="238" y="312" width="28" height="6" rx="2" fill="#0d9488"/><rect x="238" y="322" width="60" height="4" rx="2" fill="#cbd5e1"/><rect x="238" y="330" width="44" height="4" rx="2" fill="#cbd5e1"/><rect x="270" y="340" width="28" height="8" rx="3" fill="#0d9488"/></g>
<rect class="la-rcpt" x="324" y="318" width="34" height="44" fill="#fff" stroke="#e2e8f0"/>
<rect x="316" y="348" width="50" height="26" rx="6" fill="#1e293b"/><rect x="322" y="346" width="38" height="4" rx="2" fill="#0f172a"/><circle cx="356" cy="362" r="3" fill="#34d399"/>
<rect x="452" y="332" width="30" height="42" rx="6" fill="#0f172a"/><rect x="456" y="337" width="22" height="13" rx="2" fill="#6ee7b7"/>
<path d="M508 318 q0 -22 20 -22 q20 0 20 22" fill="none" stroke="#b45309" stroke-width="4"/>
<path d="M496 318 h64 l-5 56 h-54z" fill="#f59e0b"/><rect x="514" y="334" width="28" height="22" rx="6" fill="#fff" opacity=".9"/>
<text x="528" y="350" text-anchor="middle" font-weight="800" font-size="11" fill="#b45309">Rs</text>
${plant(130)}${plant(670)}
</svg>`

export function LoginArt({ className }: { className?: string }) {
  return <div className={className} dangerouslySetInnerHTML={{ __html: SVG }} />
}
