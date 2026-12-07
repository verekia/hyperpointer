// A lead is an absolute offset from where the input actually is, so applying it needs somewhere to apply
// it *to*. A rig drawing a marker has that: the true cursor position keeps arriving, so the whole lead can
// be added to it every frame and an over-eager guess is simply corrected by the next sample.
//
// A locked pointer has no such thing. There is no true heading to add an offset to, only a camera that has
// already been turned. Handing it the absolute lead every frame would give the lead back as soon as it
// shrank — which reads as the camera settling backwards after the hand has already stopped, and that is a
// worse artefact than the wrong heading it corrects. A wrong heading under a locked pointer is not even
// observable; a camera creeping the other way is.
//
// So the lead ratchets: its growth pulls the camera further along the way the hand is going, and nothing ever
// turns it back. Kept whole, that is a permanent per-turn gain error — every movement that ends leaves the
// camera past where the hand stopped. Given the frame's motion, the ratchet drains it instead: lead no longer
// wanted is paid back out of a share of the hand's own travel the same way, so the camera eases rather than
// overshoots, and nothing on screen ever moves against the hand.

import type { Vector2 } from './types.js'

export type LeadRatchet = ReturnType<typeof createLeadRatchet>

// How much of the hand's own travel, along the way it is going, may be spent paying back lead that is no
// longer wanted. Under a half the view still moves forwards on every frame the hand does, only more slowly;
// at the whole of it the view can stand still for a frame, and per axis a diagonal can then tip it back by
// a fraction of a pixel. See `step`.
export const DEFAULT_RATCHET_DRAIN = 0.5

export type LeadRatchetOptions = {
  /** Share of the frame's motion that may pay back lead the predictor has given up, while the hand is still
   * going that way. 0 keeps everything, as a pure ratchet does. Only applies when `step` is given the
   * frame's motion. */
  drain?: number
}

// Growth only, and only towards the same side. A lead that shrinks, or crosses zero on its way the other
// way, contributes nothing: the far side's growth is counted from zero once it gets there.
const growth = (lead: number, applied: number) =>
  lead * applied >= 0 && Math.abs(lead) > Math.abs(applied) ? lead - applied : 0

// What giving up lead leaves owing. A lead that shrinks on the same side owes what it shrank by; one that
// falls to nothing or crosses over owes the whole of the old side, because none of it is wanted any more.
const owing = (lead: number, applied: number) =>
  lead * applied > 0
    ? Math.abs(lead) < Math.abs(applied)
      ? applied - lead
      : 0
    : lead * applied < 0 || lead === 0
      ? applied
      : 0

/** One ratchet per consumer: how far it has already been led is state. */
export const createLeadRatchet = (options: LeadRatchetOptions = {}) => {
  const drain = Math.max(0, Math.min(1, options.drain ?? DEFAULT_RATCHET_DRAIN))
  let appliedX = 0
  let appliedY = 0
  // Lead that was applied and that the predictor no longer asks for: what the camera is ahead of where it
  // should be, per axis, signed the way it is ahead.
  let owedX = 0
  let owedY = 0
  const out: Vector2 = { x: 0, y: 0 }

  // Paid back only out of travel the same way, and only a share of it, so the view slows and never turns
  // back. A debt the hand is not travelling towards waits for a frame that is.
  const repay = (owed: number, moved: number) =>
    owed * moved > 0 ? Math.sign(owed) * Math.min(Math.abs(owed), drain * Math.abs(moved)) : 0

  /**
   * How much to add this frame, given the lead the predictor is asking for. Call it once per frame with
   * every lead, including shrinking ones — it is the frames it returns zero for that make it a ratchet.
   *
   * Pass the frame's own motion as well and the lead that turned out not to be needed is not kept for good.
   * A pure ratchet keeps every pixel a lead ever grew by, so every movement that ends leaves the view past
   * where the hand stopped — measured at 3% of every movement through the shipped predictor, and the larger
   * the lead the larger the share. With the motion, that excess is paid back while the hand is still going
   * the same way, out of a share of its own travel: the view turns a little less than the hand on those
   * frames, which reads as the turn easing, where handing it back on a still frame reads as the camera
   * settling backwards. Without the motion this is the pure ratchet, unchanged.
   *
   * The returned object is reused every call — read it, do not keep it.
   */
  const step = (lead: Vector2, moved?: Vector2): Vector2 => {
    out.x = growth(lead.x, appliedX)
    out.y = growth(lead.y, appliedY)
    if (moved && drain > 0) {
      owedX += owing(lead.x, appliedX)
      owedY += owing(lead.y, appliedY)
      const paidX = repay(owedX, moved.x)
      const paidY = repay(owedY, moved.y)
      owedX -= paidX
      owedY -= paidY
      out.x -= paidX
      out.y -= paidY
    }
    appliedX = lead.x
    appliedY = lead.y
    return out
  }

  /** Forgets how far it has led. Pair it with the predictor's own `reset`, or the first frame back applies
   * the whole standing lead as one frame of growth. */
  const reset = () => {
    appliedX = 0
    appliedY = 0
    owedX = 0
    owedY = 0
  }

  return { step, reset }
}
