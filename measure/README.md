# measure

Hardware-in-the-loop measurement of the rig, for macOS. It answers what no clock inside a page can: how far
each marker is from where the hand was when its frame was actually displayed.

1. **Build the helper once:** `./build.sh`. It installs `~/Applications/Hyperpointer Measure.app`. Grant it
   **Screen & System Audio Recording** and **Accessibility** in System Settings → Privacy & Security; if it is
   not listed, add it with **+**. A rebuild changes its ad-hoc signature and needs granting again.
2. **Build the rig:** `bun run build` at the repo root (it serves `example/out`).
3. **Run:** `./run.sh <name> '<rig query>'`, for example
   `./run.sh L2-drain 'camera=1&rezero=280&nocursor=1&lead=2&drain=0.5'`. A Chrome window with an empty
   profile fills the screen and the cursor moves on its own for about a minute. Leave the mouse alone.
4. **Score:** `bun analyse.ts runs/<name>`. `--offset -17.5` reads the hand a refresh earlier, which is where
   the OS cursor was in the recordings, to score against the cursor instead.

How it works: `path.ts` writes a script of strokes, flicks, circles, corners, zigzags and stops that fits a
1470×956pt screen. The helper posts it as 1kHz mouse-moved events, so the cursor, the browser and the
compositor all see what a wired mouse would give them, and records the screen with ScreenCaptureKit,
finding the red square and green ring in each frame by colour. Events and frames share one clock, so every
frame is scored against the hand at the moment the frame was displayed.

**The machine's latency is not one number.** Read `red lag` before comparing runs: on the MacBook Air the
reported position trailed the hand by 35, 52 or 69ms depending on the run. Compare runs at the same lag.
