import { describe, expect, test } from 'bun:test'

import { DEFAULT_DECAY_MS, DEFAULT_LEAD_FRAMES, DEFAULT_MAX_LEAD_PX } from '../predictor.js'
import { createLeadRatchet, DEFAULT_RATCHET_DRAIN } from '../ratchet.js'
import { DEVICES, FRAME, replay, SCENARIOS } from './harness.js'

// Every other suite scores the guess as though the lead were exactly as deep as the machine's present
// queue, because the board is about how good the guess is over a horizon it is told. This one asks what
// ships, of the caller it ships for: a locked-pointer camera that applies the lead through
// `createLeadRatchet`, so whatever the ratchet keeps is kept for good.
//
// How deep the queue is was measured rather than assumed, on a MacBook Air at 60Hz in Chrome. The real
// cursor was driven along a script by posted 1kHz mouse events and every displayed frame recorded with
// ScreenCaptureKit, so each marker was read off against where the hand was when its frame was displayed.
// Events are about 10ms old when a frame starts, and the frame is displayed about 42ms after that — two
// and a half refreshes. Not always: across eighteen runs the whole pipeline also sat a refresh shallower
// and a refresh deeper, so both two and a half and three and a half are asked here. No setting follows it
// between them; what ships has to be the best across them.
//
// Through the pure ratchet one frame was right: a second removed seventeen milliseconds more lateness while
// the hand moved and kept everything it overshot by, so a flick ended 92px past where the hand stopped
// where one frame left 49. With the ratchet draining what is no longer wanted out of the hand's own forward
// travel, most of that overshoot is paid back before the hand stops, and two frames win. Measured on the
// rig as a camera, against the hand: 0.795 of the error of not guessing where the shipped camera before
// this was at 0.894 with the pipeline at its usual depth, and 0.816 against 0.915 a refresh shallower;
// 29ms late while turning where it was 38, and 31-34px past the stop after a flick where it was 42.
const MEASURED_PRESENT_FRAMES = [2.5, 3.5] as const

const camera = (leadFrames: number, presentFrames: number, drain: number, maxLeadPx = DEFAULT_MAX_LEAD_PX) => {
  let error = 0
  let without = 0
  let movingError = 0
  let movingWithout = 0
  let lateMs = 0
  let lateFrames = 0
  const keptShare: number[] = []
  for (const scenario of SCENARIOS) {
    for (const device of DEVICES) {
      const ratchet = createLeadRatchet({ drain })
      let reportedX = 0
      let reportedY = 0
      const from = scenario.scoreAfterMs ?? 600
      let keptX = 0
      let keptY = 0
      let travel = 0
      let previous: { x: number; y: number } | null = null
      replay({
        path: scenario.path,
        device,
        durationMs: scenario.durationMs,
        scoreAfterMs: scenario.scoreAfterMs,
        leadFrames,
        maxLeadPx,
        decayMs: DEFAULT_DECAY_MS,
        presentFrames,
        onFrame: frame => {
          if (leadFrames > 0) {
            const grown = ratchet.step(frame.lead, { x: frame.reported.x - reportedX, y: frame.reported.y - reportedY })
            keptX += grown.x
            keptY += grown.y
          }
          reportedX = frame.reported.x
          reportedY = frame.reported.y
          const truth = scenario.path(frame.frameAt + presentFrames * FRAME)
          if (frame.frameAt < from) {
            previous = truth
            return
          }
          const ex = frame.reported.x + keptX - truth.x
          const ey = frame.reported.y + keptY - truth.y
          const nx = frame.reported.x - truth.x
          const ny = frame.reported.y - truth.y
          error += ex * ex + ey * ey
          without += nx * nx + ny * ny
          if (previous) {
            const stepX = truth.x - previous.x
            const stepY = truth.y - previous.y
            const step = Math.hypot(stepX, stepY)
            travel += step
            if (step > 0.5) {
              movingError += ex * ex + ey * ey
              movingWithout += nx * nx + ny * ny
              // How many milliseconds of the hand's own travel the camera is short by, along the way it goes.
              lateMs += -((ex * stepX + ey * stepY) / step) / (step / FRAME)
              lateFrames++
            }
          }
          previous = truth
        },
      })
      if (travel > 50) keptShare.push(Math.hypot(keptX, keptY) / travel)
    }
  }
  return {
    gain: Math.sqrt(error / without),
    moving: Math.sqrt(movingError / movingWithout),
    lateMs: lateMs / lateFrames,
    keptPercent: (keptShare.reduce((sum, share) => sum + share, 0) / keptShare.length) * 100,
  }
}

const SHIPPED = (presentFrames: number) => camera(DEFAULT_LEAD_FRAMES, presentFrames, DEFAULT_RATCHET_DRAIN)
const BEFORE = (presentFrames: number) => camera(1, presentFrames, 0)

describe('a locked-pointer camera, at the latency measured on hardware', () => {
  for (const presentFrames of MEASURED_PRESENT_FRAMES) {
    test(`what ships beats what shipped before, and every neighbour, ${presentFrames} refreshes deep`, () => {
      const shipped = SHIPPED(presentFrames)
      const before = BEFORE(presentFrames)
      expect(shipped.gain).toBeLessThan(before.gain)
      expect(shipped.moving).toBeLessThan(before.moving)
      expect(shipped.lateMs).toBeLessThan(before.lateMs)
      expect(shipped.keptPercent).toBeLessThan(before.keptPercent)
      // A frame less, the pure ratchet at the same lead, and a drain that keeps less. Not a frame more: the
      // model puts three frames level with two at the usual depth, 0.672 against 0.677, and the hardware
      // did not — 0.836 and 0.863 against 0.792, on both runs. Where they disagree the hardware wins.
      for (const other of [
        camera(DEFAULT_LEAD_FRAMES - 1, presentFrames, DEFAULT_RATCHET_DRAIN),
        camera(DEFAULT_LEAD_FRAMES, presentFrames, 0),
        camera(DEFAULT_LEAD_FRAMES, presentFrames, DEFAULT_RATCHET_DRAIN / 2),
      ]) {
        expect(shipped.gain).toBeLessThan(other.gain)
      }
    })
  }

  test('what the shipped camera is worth, pinned at the usual depth', () => {
    // Measured: 0.677 of the no-guess error overall, 0.656 while the hand moves, 28.1ms of lateness left of
    // 48.9 with no guess, and 2.8% of every movement kept as extra rotation — against 0.815, 0.766, 30.3ms
    // and 3.1% for one frame through the pure ratchet. Given room on the margins as the board is.
    const shipped = SHIPPED(2.5)
    expect(shipped.gain).toBeLessThan(0.7)
    expect(shipped.moving).toBeLessThan(0.68)
    expect(shipped.lateMs).toBeLessThan(30)
    expect(shipped.keptPercent).toBeLessThan(3.1)
  })
})
