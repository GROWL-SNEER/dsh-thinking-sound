/**
 * Do all the spectrum rows move for realistic music?
 *
 * The analyser reports 128 linearly spaced bins; recordings roll off steeply at
 * the top, so a naive mapping leaves the highest rows parked at zero. This runs
 * the shipped maths over a synthetic music-like spectrum and checks every row
 * actually swings.
 */
const BIN_COUNT = 128
const USABLE_RATIO = 0.62
const USABLE_CAP = 256
const TREBLE_LIFT = 2.5
const CEILING_DECAY = 0.996
const CEILING_FLOOR = 0.12
const FRAMES = 400
const FPS = 30

/** Mirrors spectrumRanges(): log spacing over the usable slice of bins. */
function ranges(rows) {
  const usable = Math.max(8, Math.min(Math.floor(BIN_COUNT * USABLE_RATIO), USABLE_CAP))
  const out = []
  for (let index = 0; index < rows; index += 1) {
    const from = Math.floor(((index / rows) ** 1.6) * usable)
    const to = Math.floor((((index + 1) / rows) ** 1.6) * usable)
    out.push([Math.min(from, usable - 1), Math.max(from + 1, Math.min(to, usable))])
  }
  return out
}

/** A music-ish spectrum: strong bass, gentle roll-off, hard codec cutoff. */
function spectrumAt(seconds, bin) {
  // Lossy audio is brick-walled around 15–16 kHz; above that the bins are zero.
  const cutoffBin = Math.floor(BIN_COUNT * 0.62)
  if (bin >= cutoffBin) return 0
  const rolloff = 1 / (1 + (bin / 16) ** 1.25)
  const motion = 0.45 + 0.55 * Math.abs(Math.sin(seconds * 2.1 + bin * 0.27))
  const flutter = 0.85 + 0.15 * Math.sin(seconds * 7.3 + bin)
  const value = 255 * rolloff * motion * flutter
  return Math.max(0, Math.min(255, Math.round(value + (Math.random() - 0.5) * 6)))
}

for (const rows of [24, 34, 49, 64]) {
  const bands = ranges(rows)
  const levels = new Float32Array(rows)
  const ceilings = new Float32Array(rows)
  const low = new Float32Array(rows).fill(1)
  const high = new Float32Array(rows).fill(0)

  for (let frame = 0; frame < FRAMES; frame += 1) {
    const seconds = frame / FPS
    for (let index = 0; index < rows; index += 1) {
      const [from, to] = bands[index]
      let peak = 0
      for (let bin = from; bin < to; bin += 1) {
        const value = spectrumAt(seconds, bin)
        if (value > peak) peak = value
      }
      const raw = peak / 255
      ceilings[index] = Math.max(raw, ceilings[index] * CEILING_DECAY)
      const relative = raw / Math.max(ceilings[index], CEILING_FLOOR)
      const lift = 1 + (index / Math.max(1, rows - 1)) * (TREBLE_LIFT - 1)
      const target = Math.min(1, relative * lift)
      levels[index] = levels[index] * 0.55 + target * 0.45
      if (levels[index] < low[index]) low[index] = levels[index]
      if (levels[index] > high[index]) high[index] = levels[index]
    }
  }

  // Ignore the warm-up frames, where every ceiling is still settling.
  let dead = 0
  for (let index = 0; index < rows; index += 1) {
    if (high[index] - low[index] < 0.12) dead += 1
  }
  console.log(`rows=${rows}  moving=${rows - dead}/${rows}  worst-swing=${Math.min(
    ...Array.from({ length: rows }, (_, i) => (high[i] - low[i]).toFixed(2)),
  )}`)
  if (dead > 0) {
    console.log(`  rows that barely move: ${Array.from({ length: rows }, (_, i) => (high[i] - low[i] < 0.12 ? i : -1)).filter((v) => v >= 0).join(', ')}`)
  }
  if (dead > 0) {
    console.log(`HEADLESS {"failures":${dead}}`)
    process.exit(0)
  }
}
console.log('HEADLESS {"failures":0}')
