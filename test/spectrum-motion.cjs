/**
 * Does the spectrum rest low, with only transients reaching full length?
 *
 * The analyser reports 128 linearly spaced bins; recordings are brick-walled
 * around 15–16 kHz, so bins above that are exactly zero. This runs the shipped
 * maths over a synthetic music spectrum and checks three properties:
 *   - no row is dead (every bar swings at all),
 *   - the strip is not parked at the ceiling,
 *   - the typical level is low (bars rest, peaks spike).
 */
const BIN_COUNT = 128
const USABLE_RATIO = 0.62
const USABLE_CAP = 256
const TREBLE_LIFT = 4
const LIFT_EXPONENT = 2
const RESPONSE_GAMMA = 1.8
const SMOOTHING = 0.55
const FRAMES = 900
const WARMUP = 60
const FPS = 30
const MIN_SWING = 0.1
const MAX_PINNED = 2
const MAX_MEDIAN = 0.35

/** Mirrors spectrumRanges(). */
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

/** A music-ish spectrum with a hard codec cutoff. */
function spectrumAt(seconds, bin) {
  if (bin >= Math.floor(BIN_COUNT * USABLE_RATIO)) return 0
  const rolloff = 1 / (1 + (bin / 16) ** 1.25)
  const motion = 0.45 + 0.55 * Math.abs(Math.sin(seconds * 2.1 + bin * 0.27))
  const flutter = 0.85 + 0.15 * Math.sin(seconds * 7.3 + bin)
  return Math.max(0, Math.min(255, Math.round(255 * rolloff * motion * flutter)))
}

let failures = 0
for (const rows of [24, 34, 49, 64]) {
  const bands = ranges(rows)
  const levels = new Float32Array(rows)
  const low = new Float32Array(rows).fill(1)
  const high = new Float32Array(rows).fill(0)
  const samples = []
  let pinnedFrames = 0

  for (let frame = 0; frame < FRAMES; frame += 1) {
    const seconds = frame / FPS
    for (let index = 0; index < rows; index += 1) {
      const [from, to] = bands[index]
      let peak = 0
      for (let bin = from; bin < to; bin += 1) {
        const value = spectrumAt(seconds, bin)
        if (value > peak) peak = value
      }
      const lift = 1 + ((index / Math.max(1, rows - 1)) ** LIFT_EXPONENT) * (TREBLE_LIFT - 1)
      const target = Math.min(1, (peak / 255) * lift) ** RESPONSE_GAMMA
      levels[index] = levels[index] * SMOOTHING + target * (1 - SMOOTHING)
      if (frame >= WARMUP) {
        if (levels[index] < low[index]) low[index] = levels[index]
        if (levels[index] > high[index]) high[index] = levels[index]
        if (levels[index] > 0.95) pinnedFrames += 1
        samples.push(levels[index])
      }
    }
  }

  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  const dead = []
  for (let index = 0; index < rows; index += 1) {
    if (high[index] - low[index] < MIN_SWING) dead.push(index)
  }
  const pinnedRatio = (100 * pinnedFrames) / samples.length
  const okay = dead.length === 0 && pinnedRatio <= MAX_PINNED && median <= MAX_MEDIAN
  if (!okay) failures += 1
  console.log(
    `rows=${rows}  dead=${dead.length}${dead.length > 0 ? ` (${dead.join(',')})` : ''}`
    + `  median=${median.toFixed(2)}  pinned=${pinnedRatio.toFixed(1)}%  ${okay ? 'ok' : 'FAIL'}`,
  )
}

console.log(failures === 0 ? 'HEADLESS {"failures":0}' : `HEADLESS {"failures":${failures}}`)
process.exit(0)
