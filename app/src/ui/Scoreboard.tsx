// A stadium scoreboard at night that spells the crowd's number in bulbs. It stands in wherever a question has no picture
// of its own, so every picture on the site is about its question, and this one is live. Plain SVG, rendered on the server.

/** A 5 × 7 bulb alphabet: only what a number needs. */
const GLYPHS: Record<string, string> = {
  '0': '01110100011001110101110011000101110',
  '1': '00100011000010000100001000010001110',
  '2': '01110100010000100010001000100011111',
  '3': '11111000100010000010000011000101110',
  '4': '00010001100101010010111110001000010',
  '5': '11111100001111000001000011000101110',
  '6': '00110010001000011110100011000101110',
  '7': '11111000010001000100010000100001000',
  '8': '01110100011000101110100011000101110',
  '9': '01110100011000101111000010001001100',
  $: '00100011111010001110001011111000100',
  '%': '11000110010001000100010001001100011',
  '.': '00000000000000000000000000110001100',
  ',': '00000000000000000000001100010001000',
  '+': '00000001000010011111001000010000000',
  '−': '00000000000000011111000000000000000',
  '-': '00000000000000011111000000000000000',
  '<': '00010001000100010000010000010000010',
  '>': '01000001000001000001000100010001000',
  '°': '01100100101001001100000000000000000',
  K: '10001100101010011000101001001010001',
  M: '10001110111010110101100011000110001',
  B: '11110100011000111110100011000111110',
  T: '11111001000010000100001000010000100',
  C: '01110100011000010000100001000101110',
  F: '11111100001000011110100001000010000',
  '£': '00110010010100011110010000100011111',
  '€': '00111010001111001000111100100000111',
};
const NARROW = new Set(['.', ',']);

const W = 640;
const H = 360;

/** The bulbs that are on, as column and row, with the text centred. */
function bulbs(text: string, cols: number, rows: number): [number, number][] {
  const out: [number, number][] = [];
  const chars = [...text].filter((c) => GLYPHS[c]);
  const width = chars.reduce((w, c) => w + (NARROW.has(c) ? 3 : 6), -1);
  let x = Math.round((cols - width) / 2);
  const y = Math.round((rows - 7) / 2);
  for (const c of chars) {
    const g = GLYPHS[c]!;
    const from = c === '.' ? 2 : c === ',' ? 1 : 0;
    for (let r = 0; r < 7; r++) for (let k = from; k < 5; k++) if (g[r * 5 + k] === '1') out.push([x + k - from, y + r]);
    x += NARROW.has(c) ? 3 : 6;
  }
  return out;
}

export function Scoreboard({ text, id, className = '' }: { text: string; /** Unique on the page. */ id: string; className?: string }) {
  const long = [...text].length;
  const cols = long > 5 ? 43 : 35;
  const pitch = W / cols;
  const rows = Math.round((H * 0.8) / pitch);
  const top = H * 0.06;
  const r = pitch * 0.36;
  const on = bulbs(text, cols, rows);
  const dot = (k: number) => on.map(([c, y]) => `M${(c * pitch + pitch / 2 - r * k).toFixed(1)} ${(top + y * pitch + pitch / 2).toFixed(1)}a${(r * k).toFixed(1)} ${(r * k).toFixed(1)} 0 1 0 ${(r * k * 2).toFixed(1)} 0a${(r * k).toFixed(1)} ${(r * k).toFixed(1)} 0 1 0 ${(-r * k * 2).toFixed(1)} 0`).join('');
  const bottom = top + rows * pitch;
  return (
    <svg className={`sb ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" role="img" aria-label={`A stadium scoreboard at night, its bulbs spelling ${text}`}>
      <defs>
        <pattern id={`${id}-p`} width={pitch} height={pitch} patternUnits="userSpaceOnUse" y={top}>
          <circle cx={pitch / 2} cy={pitch / 2} r={r} className="sb-off" />
          <circle cx={pitch / 2 - r * 0.28} cy={pitch / 2 - r * 0.34} r={r * 0.24} className="sb-glint" />
        </pattern>
        <radialGradient id={`${id}-h`} cx=".5" cy=".42" r=".62">
          <stop offset="0" className="sb-haze-0" />
          <stop offset=".5" className="sb-haze-1" />
          <stop offset="1" className="sb-haze-2" />
        </radialGradient>
        <linearGradient id={`${id}-d`} x1="0" y1="0" x2="1" y2=".25">
          <stop offset="0" className="sb-dusk-0" />
          <stop offset=".5" className="sb-dusk-1" />
          <stop offset="1" className="sb-dusk-0" />
        </linearGradient>
        <filter id={`${id}-g`} x="-20%" y="-60%" width="140%" height="220%">
          <feGaussianBlur stdDeviation={pitch * 0.95} />
        </filter>
      </defs>
      <rect width={W} height={H} className="sb-night" />
      <g className="sb-tilt">
        <rect x="-60" y={top - 9} width={W + 120} height={rows * pitch + 18} className="sb-panel" />
        <rect x="-60" y={top} width={W + 120} height={rows * pitch} fill={`url(#${id}-p)`} />
        <rect x="-60" y={top - 9} width={W + 120} height="2.5" className="sb-rail" />
        <rect x="-60" y={bottom + 7} width={W + 120} height="2.5" className="sb-rail" />
        <path d={dot(1.9)} className="sb-halo" filter={`url(#${id}-g)`} />
        <path d={dot(1.5)} className="sb-ring" />
        <path d={dot(1)} className="sb-on" />
        <path d={dot(0.52)} className="sb-core" />
        {[0.16, 0.5, 0.84].map((x) => (
          <rect key={x} x={W * x} y={bottom + 9} width="7" height={H - bottom} className="sb-post" />
        ))}
      </g>
      <rect width={W} height={H} fill={`url(#${id}-h)`} className="sb-air" />
      <rect width={W} height={H} fill={`url(#${id}-d)`} />
    </svg>
  );
}
