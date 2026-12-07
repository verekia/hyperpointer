// The script a hand is played along on real hardware: every shape the board cares about, sized to fit on a
// 1470x956pt screen. Positions at 1ms, rounded to whole points like a wired mouse's counts. Each segment is
// labelled so the analysis can score shapes separately.
type Seg = { label: string; ms: number; at: (t: number) => [number, number] } // at: offset from segment start
const segs: Seg[] = []
let cx = 300,
  cy = 520
const push = (label: string, ms: number, at: (t: number) => [number, number]) => {
  const sx = cx,
    sy = cy
  segs.push({
    label,
    ms,
    at: t => {
      const [dx, dy] = at(t)
      return [sx + dx, sy + dy]
    },
  })
  const [ex, ey] = at(ms)
  cx = sx + ex
  cy = sy + ey
}
const hold = (ms: number, label = 'hold') => push(label, ms, () => [0, 0])
// Straight move covering `dist` along angle, cosine ease-in over inMs, cruise at v, ease-out over outMs.
const stroke = (label: string, v: number, deg: number, inMs: number, cruiseMs: number, outMs: number) => {
  const ux = Math.cos((deg * Math.PI) / 180),
    uy = Math.sin((deg * Math.PI) / 180)
  const dIn = (v * inMs) / 2,
    dCruise = v * cruiseMs
  const s = (t: number) => {
    if (t < inMs) return v * (t / 2 - (inMs / (2 * Math.PI)) * Math.sin((Math.PI * t) / inMs))
    if (t < inMs + cruiseMs) return dIn + v * (t - inMs)
    const u = Math.min(t - inMs - cruiseMs, outMs)
    return dIn + dCruise + v * (u / 2 + (outMs / (2 * Math.PI)) * Math.sin((Math.PI * u) / outMs))
  }
  push(label, inMs + cruiseMs + outMs, t => [ux * s(t), uy * s(t)])
}
// A plain move to an absolute point, eased both ends, to keep the script on screen.
const moveTo = (x: number, y: number, v = 1.2) => {
  const d = Math.hypot(x - cx, y - cy)
  if (d < 1) return
  const deg = (Math.atan2(y - cy, x - cx) * 180) / Math.PI
  const inMs = 150,
    outMs = 150
  const cruiseMs = Math.max(0, (d - (v * (inMs + outMs)) / 2) / v)
  const scale = d / (v * (inMs / 2 + cruiseMs + outMs / 2))
  stroke('reposition', v * scale, deg, inMs, cruiseMs, outMs)
  hold(300)
}
const circle = (label: string, r: number, periodMs: number, laps: number) => {
  // starts at current point, centre to the right of it
  push(label, periodMs * laps, t => {
    const a = (2 * Math.PI * t) / periodMs
    return [r - r * Math.cos(a), -r * Math.sin(a)]
  })
}

const once = () => {
  cx = 250
  cy = 560
  hold(500, 'settle')
  // Steady drags at three speeds, each eased in and out so only the cruise is a constant speed.
  stroke('steady 0.5', 0.5, 0, 150, 1500, 150)
  hold(300)
  stroke('steady 1.0', 1.0, 180, 150, 700, 150)
  hold(300)
  stroke('steady 2.0', 2.0, 0, 150, 300, 150)
  hold(300)
  // Flicks: snapped and eased stops.
  stroke('flick snapped', 2.6, 180, 100, 200, 80)
  hold(400, 'after flick')
  stroke('flick eased', 2.6, 0, 100, 150, 250)
  hold(400, 'after flick')
  stroke('back', 1.2, 180, 150, 250, 150)
  hold(300)
  // Circles.
  moveTo(500, 520)
  circle('circle', 200, 1200, 3)
  hold(300)
  circle('circle tight', 70, 500, 4)
  hold(300)
  moveTo(500, 700)
  // Square at speed: four sharp right angles, twice.
  for (let lap = 0; lap < 2; lap++)
    for (const deg of [0, -90, 180, 90])
      push('corners', 330, t => {
        const u = Math.cos((deg * Math.PI) / 180),
          w = Math.sin((deg * Math.PI) / 180)
        return [u * 1.2 * t, w * 1.2 * t]
      })
  hold(300)
  moveTo(300, 560)
  // Zigzag, legs alternating up and down at 60 degrees.
  for (let i = 0; i < 8; i++)
    push('zigzag', 160, t => {
      const deg = i % 2 === 0 ? -60 : 60
      return [Math.cos((deg * Math.PI) / 180) * 1.5 * t, Math.sin((deg * Math.PI) / 180) * 1.5 * t]
    })
  hold(300)
  // Stop and go back towards the left.
  moveTo(1000, 400)
  for (let i = 0; i < 6; i++) {
    stroke('stop and go', 1.6, i % 2 ? 0 : 180, 40, 110, 40)
    hold(180, 'stop and go')
  }
  moveTo(300, 700)
  // Slow drag.
  stroke('slow', 0.15, 0, 200, 1800, 200)
  hold(400)
}

const rows: string[] = ['t,x,y,label']
let t0 = 0
const repeats = Number(process.argv[2] ?? 2)
let minX = 1e9,
  maxX = -1e9,
  minY = 1e9,
  maxY = -1e9
for (let r = 0; r < repeats; r++) {
  segs.length = 0
  once()
  for (const s of segs) {
    for (let t = 0; t < s.ms; t++) {
      const [x, y] = s.at(t)
      const X = Math.round(x),
        Y = Math.round(y)
      minX = Math.min(minX, X)
      maxX = Math.max(maxX, X)
      minY = Math.min(minY, Y)
      maxY = Math.max(maxY, Y)
      rows.push(`${t0 + t},${X},${Y},${s.label}`)
    }
    t0 += s.ms
  }
}
await Bun.write(process.argv[3] ?? 'path.csv', rows.join('\n') + '\n')
console.log(`duration ${(t0 / 1000).toFixed(1)}s, x ${minX}..${maxX}, y ${minY}..${maxY}`)
