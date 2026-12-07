// Scores a hardware run: every displayed frame against where the hand was when that frame was displayed.
//
//   bun analyse.ts <run dir> [path.csv] [--offset ms]
//
// The hand is the scripted event stream as posted to the OS. The red square is the reported position (no
// guess); the green ring is the predictor at whatever lead the page was opened with. `--offset` shifts the
// moment the hand is read at, for asking what the answer would be if photons arrive later than the
// capture's display timestamp says.
import { readFileSync } from 'node:fs'

const dir = process.argv[2]!
const pathFile =
  process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : `${import.meta.dir}/runs/path.csv`
const offsetArg = process.argv.indexOf('--offset')
const offsetMs = offsetArg > 0 ? Number(process.argv[offsetArg + 1]) : 0
const quiet = process.argv.includes('--quiet')
const json = process.argv.includes('--json')

// Apple Silicon mach ticks: 125/3 ns.
const TICK_NS = 125 / 3
const csv = (file: string) => {
  const [head, ...lines] = readFileSync(file, 'utf8').trim().split('\n')
  const keys = head!.split(',')
  return lines.map(line => {
    const cells = line.split(',')
    return Object.fromEntries(keys.map((k, i) => [k, cells[i] ?? ''])) as Record<string, string>
  })
}

const events = csv(`${dir}/events.csv`).map(e => ({
  t: (Number(e.post_ticks) * TICK_NS) / 1e6,
  x: Number(e.x),
  y: Number(e.y),
}))
const script = csv(pathFile).map(p => ({ t: Number(p.t), x: Number(p.x), y: Number(p.y), label: p.label! }))
const rawFrames = csv(`${dir}/frames.csv`)

// The helper always posts the script's first point, at t=0, and then only changes — so the first event is
// script time zero and everything runs on the posting clock from there.
const startMs = events[0]!.t - script[0]!.t
const labelAt = (ms: number) => {
  const i = Math.round(ms - startMs)
  return i >= 0 && i < script.length ? script[i]!.label : 'outside'
}

// Hand position at a posting-clock time: the last posted position.
let cursor = 0
const handAt = (ms: number) => {
  while (cursor + 1 < events.length && events[cursor + 1]!.t <= ms) cursor++
  while (cursor > 0 && events[cursor]!.t > ms) cursor--
  const e = events[cursor]!
  return e.t <= ms ? { x: e.x, y: e.y } : { x: events[0]!.x, y: events[0]!.y }
}
// Hand velocity in px/ms from the script itself, which is exact.
const velocityAt = (ms: number) => {
  const i = Math.round(ms - startMs)
  const a = script[Math.max(0, Math.min(script.length - 1, i - 8))]!
  const b = script[Math.max(0, Math.min(script.length - 1, i + 8))]!
  const dt = b.t - a.t || 1
  return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt }
}

type Marker = { x: number; y: number } | null
type Frame = {
  t: number
  label: string
  red: Marker
  green: Marker
  blue: Marker
  white: Marker
  hand: { x: number; y: number }
  v: { x: number; y: number }
  complete: boolean
}
const frames: Frame[] = []
let last: Pick<Frame, 'red' | 'green' | 'blue' | 'white'> = { red: null, green: null, blue: null, white: null }
const MIN_PIXELS = 6
const marker = (r: Record<string, string>, k: string): Marker =>
  Number(r[`${k}_n`]) >= MIN_PIXELS ? { x: Number(r[`${k}_x`]), y: Number(r[`${k}_y`]) } : null
let usedPts = 0
for (const r of rawFrames) {
  let ticks = Number(r.display_ticks)
  if (!ticks) {
    ticks = Number(r.pts_ticks)
    usedPts++
  }
  const t = (ticks * TICK_NS) / 1e6
  const complete = r.status === '0'
  if (complete)
    last = { red: marker(r, 'red'), green: marker(r, 'green'), blue: marker(r, 'blue'), white: marker(r, 'white') }
  const at = t + offsetMs
  frames.push({ t, label: labelAt(at), ...last, hand: handAt(at), v: velocityAt(at), complete })
}

const scored = frames.filter(f => f.label !== 'outside' && f.red && f.green)
const err = (m: Marker, f: Frame) => ({ x: m!.x - f.hand.x, y: m!.y - f.hand.y })
const rms = (xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / Math.max(1, xs.length))
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length)

type Row = {
  label: string
  frames: number
  backPx: number
  backWorst: number
  cursorLagMs: number
  cursorPx: number
  red: number
  green: number
  gain: number
  redLagMs: number
  greenLagMs: number
  jitterRed: number
  jitterGreen: number
  stillGreen: number
}
const group = (label: string, fs: Frame[]): Row => {
  const moving = fs.filter(f => Math.hypot(f.v.x, f.v.y) > 0.05)
  const still = fs.filter(f => Math.hypot(f.v.x, f.v.y) <= 0.01)
  const along = (m: 'red' | 'green') =>
    moving.map(f => {
      const e = err(f[m], f)
      const s = Math.hypot(f.v.x, f.v.y)
      return (e.x * f.v.x + e.y * f.v.y) / s / s // ms ahead (+) or behind (-)
    })
  // Frame-to-frame unevenness: how much the error changes between consecutive complete frames, which is
  // what the eye sees as stutter on a hand moving steadily.
  const jitter = (m: 'red' | 'green') => {
    const steps: number[] = []
    for (let i = 1; i < fs.length; i++) {
      if (!fs[i]!.complete || fs[i]!.t - fs[i - 1]!.t > 25) continue
      const a = err(fs[i - 1]![m], fs[i - 1]!),
        b = err(fs[i]![m], fs[i]!)
      steps.push(Math.hypot(b.x - a.x, b.y - a.y))
    }
    return rms(steps)
  }
  const withCursor = fs.filter(f => f.white)
  const cursorAlong = withCursor
    .filter(f => Math.hypot(f.v.x, f.v.y) > 0.05)
    .map(f => {
      const e = err(f.white, f)
      const s = Math.hypot(f.v.x, f.v.y)
      return (e.x * f.v.x + e.y * f.v.y) / s / s
    })
  // How far the green marker stepped against the way the hand was going, frame to frame: the one artefact
  // a camera cannot hide.
  // Measured against the way the red square itself moved that frame — the reported motion — so a hand
  // turning a corner while the screen still shows the old heading is not counted as the camera going back.
  let backPx = 0
  let backWorst = 0
  for (let i = 1; i < fs.length; i++) {
    const a = fs[i - 1]!,
      b = fs[i]!
    if (!b.complete || b.t - a.t > 25) continue
    const rx = b.red!.x - a.red!.x,
      ry = b.red!.y - a.red!.y
    const r = Math.hypot(rx, ry)
    if (r < 0.5) continue
    // The rig's own re-zeroing snaps the kept lead onto the reported position: not the camera's doing.
    const offBefore = Math.hypot(a.green!.x - a.red!.x, a.green!.y - a.red!.y)
    const offAfter = Math.hypot(b.green!.x - b.red!.x, b.green!.y - b.red!.y)
    if (offAfter < 1 && offBefore > 3) continue
    const forward = ((b.green!.x - a.green!.x) * rx + (b.green!.y - a.green!.y) * ry) / r
    if (forward < -0.3) {
      backPx += -forward
      backWorst = Math.max(backWorst, -forward)
    }
  }
  const red = rms(fs.map(f => Math.hypot(err(f.red, f).x, err(f.red, f).y)))
  const green = rms(fs.map(f => Math.hypot(err(f.green, f).x, err(f.green, f).y)))
  return {
    label,
    frames: fs.length,
    backPx,
    backWorst,
    cursorLagMs: -mean(cursorAlong),
    cursorPx: rms(withCursor.map(f => Math.hypot(err(f.white, f).x, err(f.white, f).y))),
    red,
    green,
    gain: green / red,
    redLagMs: -mean(along('red')),
    greenLagMs: -mean(along('green')),
    jitterRed: jitter('red'),
    jitterGreen: jitter('green'),
    stillGreen: rms(still.map(f => Math.hypot(err(f.green, f).x, err(f.green, f).y))),
  }
}

const labels = [...new Set(scored.map(f => f.label))]
const rows = [
  group(
    'ALL',
    scored.filter(f => f.label !== 'settle'),
  ),
  ...labels.map(l =>
    group(
      l,
      scored.filter(f => f.label === l),
    ),
  ),
]
const intervals = frames.slice(1).map((f, i) => f.t - frames[i]!.t)
const meta = {
  frames: frames.length,
  complete: frames.filter(f => f.complete).length,
  scored: scored.length,
  usedPts,
  medianFrameMs: intervals.toSorted((a, b) => a - b)[Math.floor(intervals.length / 2)],
  missingGreen: frames.filter(f => f.label !== 'outside' && !f.green).length,
}
if (json) {
  console.log(JSON.stringify({ meta, rows }))
} else {
  if (!quiet) console.log(meta)
  console.log(
    'shape'.padEnd(16) +
      ['frames', 'cur lag', 'red px', 'green px', 'gain', 'red lag', 'green lag', 'jit red', 'jit grn', 'still']
        .map(s => s.padStart(9))
        .join(''),
  )
  for (const r of rows)
    console.log(
      r.label.padEnd(16) +
        [
          r.frames,
          r.cursorLagMs.toFixed(1),
          r.red.toFixed(1),
          r.green.toFixed(1),
          r.gain.toFixed(3),
          r.redLagMs.toFixed(1),
          r.greenLagMs.toFixed(1),
          r.jitterRed.toFixed(2),
          r.jitterGreen.toFixed(2),
          r.stillGreen.toFixed(2),
        ]
          .map(s => String(s).padStart(9))
          .join(''),
    )
}
