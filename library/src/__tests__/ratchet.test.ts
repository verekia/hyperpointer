import { beforeEach, describe, expect, test } from 'bun:test'

import { createLeadRatchet } from '../ratchet.js'

describe('lead ratchet', () => {
  let ratchet = createLeadRatchet()
  beforeEach(() => {
    ratchet = createLeadRatchet()
  })

  test('a growing lead is applied one step at a time, and the steps add up to it', () => {
    expect(ratchet.step({ x: 4, y: 0 }).x).toBe(4)
    expect(ratchet.step({ x: 10, y: 0 }).x).toBe(6)
    expect(ratchet.step({ x: 12, y: 0 }).x).toBe(2)
  })

  test('a shrinking lead gives nothing back', () => {
    // The whole reason this exists. A locked pointer has no true heading to correct against, so handing
    // the offset back reads as the camera settling backwards after the hand has already stopped.
    ratchet.step({ x: 20, y: 0 })
    expect(ratchet.step({ x: 12, y: 0 }).x).toBe(0)
    expect(ratchet.step({ x: 3, y: 0 }).x).toBe(0)
    expect(ratchet.step({ x: 0, y: 0 }).x).toBe(0)
  })

  test('a lead that comes back the other way is counted from zero, not from where it was', () => {
    // Otherwise the first frame of a reversal pays for the whole distance between the old lead and the new
    // one, which is a visible kick the samples never asked for.
    ratchet.step({ x: 20, y: 0 })
    expect(ratchet.step({ x: -5, y: 0 }).x).toBe(0)
    expect(ratchet.step({ x: -9, y: 0 }).x).toBe(-4)
  })

  test('the axes ratchet independently, so a turn does not stall the axis that is still growing', () => {
    ratchet.step({ x: 10, y: 10 })
    const step = ratchet.step({ x: 4, y: 18 })
    expect(step.x).toBe(0)
    expect(step.y).toBe(8)
  })

  test('a reset makes the next lead start from nothing rather than arrive all at once', () => {
    ratchet.step({ x: 30, y: -30 })
    ratchet.reset()

    // Without the reset this frame would apply nothing at all, having already "spent" 30 — and after a gap
    // the camera it was spent on is long gone.
    const step = ratchet.step({ x: 5, y: -5 })
    expect(step.x).toBe(5)
    expect(step.y).toBe(-5)
  })

  test('a lead that never shrinks is applied in full, exactly once', () => {
    let applied = 0
    for (const lead of [1, 3, 6, 10, 15]) applied += ratchet.step({ x: lead, y: 0 }).x
    expect(applied).toBe(15)
  })
})

describe('lead ratchet, given the frame motion', () => {
  const still = { x: 0, y: 0 }

  test('lead given up is paid back out of the hand travelling the same way, half of it at a time', () => {
    const ratchet = createLeadRatchet()
    ratchet.step({ x: 20, y: 0 }, { x: 10, y: 0 })
    // The lead falls by 8 while the hand moves 10 more the same way: 5 of the 8 come back this frame, so
    // the view still goes forwards by 5 where the hand went 10.
    expect(ratchet.step({ x: 12, y: 0 }, { x: 10, y: 0 }).x).toBe(-5)
    // And the remaining 3 on the next frame that travels.
    expect(ratchet.step({ x: 12, y: 0 }, { x: 10, y: 0 }).x).toBe(-3)
    expect(ratchet.step({ x: 12, y: 0 }, { x: 10, y: 0 }).x).toBe(0)
  })

  test('nothing is paid back on a still frame, or against the way the hand is going', () => {
    // The whole promise of the ratchet: the view never turns against the hand. A debt waits for a frame
    // that travels towards it.
    const ratchet = createLeadRatchet()
    ratchet.step({ x: 20, y: 0 }, { x: 10, y: 0 })
    expect(ratchet.step({ x: 0, y: 0 }, still).x).toBe(0)
    // The hand turns back: its new lead grows as it always did, and the old debt is not touched.
    expect(ratchet.step({ x: -4, y: 0 }, { x: -6, y: 0 }).x).toBe(-4)
    // Going the debt's way again, it is paid out of that travel — the 20 given up, less the 4 the other side
    // has since given up too, at half of the 8 travelled.
    expect(ratchet.step({ x: 0, y: 0 }, { x: 8, y: 0 }).x).toBe(-4)
  })

  test('a frame never pays back more than its share of the travel, so the view never steps back', () => {
    const ratchet = createLeadRatchet({ drain: 0.5 })
    let moved = 0
    let shown = 0
    for (const [lead, travel] of [
      [40, 12],
      [30, 6],
      [10, 3],
      [0, 1],
      [0, 0.2],
    ] as const) {
      const step = ratchet.step({ x: lead, y: 0 }, { x: travel, y: 0 }).x
      expect(travel + step).toBeGreaterThanOrEqual(travel * 0.5 - 1e-9)
      moved += travel
      shown += travel + step
    }
    // And over the whole movement the view ends nearer where the hand did than the pure ratchet's 40 past.
    expect(shown - moved).toBeLessThan(40)
  })

  test('without the motion, or with no drain, it is the pure ratchet', () => {
    const unmoved = createLeadRatchet()
    unmoved.step({ x: 20, y: 0 })
    expect(unmoved.step({ x: 12, y: 0 }).x).toBe(0)
    const pure = createLeadRatchet({ drain: 0 })
    pure.step({ x: 20, y: 0 }, { x: 10, y: 0 })
    expect(pure.step({ x: 12, y: 0 }, { x: 10, y: 0 }).x).toBe(0)
  })

  test('a reset forgets what was owed', () => {
    const ratchet = createLeadRatchet()
    ratchet.step({ x: 20, y: 0 }, { x: 10, y: 0 })
    ratchet.step({ x: 0, y: 0 }, still)
    ratchet.reset()
    expect(ratchet.step({ x: 0, y: 0 }, { x: 10, y: 0 }).x).toBe(0)
  })
})
