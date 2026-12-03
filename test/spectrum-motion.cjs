/**
 * The spectrum must bounce: peaks reach the top, ordinary passages fall to rest.
 *
 * Two questions, run against the shipped maths:
 *   1. Capability — a sweep across the band must lift every row (no dead bars).
 *   2. Bounce — under music, every row should travel a large part of its length,
 *      while the strip spends most of its time low instead of pinned at the top.
 */
const BIN_COUNT = 128
const USABLE_RATIO = 0.62
const USABLE_CAP = 256
const HOLD_DECAY = 0.999
const GATE_BASE = 0.5
const GATE_PER_GAIN = 0.12
const FALL_BASE = 0.6
const FALL_PER_GAIN = 0.1
const RISE = 0.55
const FPS = 30

const MIN_SWING = 0.6
const MAX_MEDIAN = 0.65
const MIN_P90 = 0.85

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

function sweepBins(frame, frames) {
  const usable = Math.floor(BIN_COUNT * USABLE_RATIO)
  const position = (frame / frames) * (usable - 1)
  const bins = new Array(BIN_COUNT).fill(0)
  for (let bin = 0; bin < usable; bin += 1) {
    const distance = Math.abs(bin - position)
    if (distance <= 2.5) bins[bin] = Math.round(255 * (1 - distance / 3))
  }
  return bins
}

function musicBins(frame) {
  const seconds = frame / FPS
  const usable = Math.floor(BIN_COUNT * USABLE_RATIO)
  const bins = new Array(BIN_COUNT).fill(0)
  for (let bin = 0; bin < usable; bin += 1) {
    const rolloff = 1 / (1 + (bin / 16) ** 1.25)
    const motion = 0.45 + 0.55 * Math.abs(Math.sin(seconds * 2.1 + bin * 0.27))
    const flutter = 0.85 + 0.15 * Math.sin(seconds * 7.3 + bin)
    bins[bin] = Math.max(0, Math.min(255, Math.round(255 * rolloff * motion * flutter)))
  }
  return bins
}

function simulate(rows, frames, source, gain) {
  const bands = ranges(rows)
  const levels = new Float32Array(rows)
  const holds = new Float32Array(rows)
  const low = new Float32Array(rows).fill(1)
  const high = new Float32Array(rows).fill(0)
  const peaks = new Float32Array(rows)
  const samples = []
  const gate = Math.min(0.85, Math.max(0.15, GATE_BASE + (gain - 1) * GATE_PER_GAIN))
  const fall = Math.min(0.9, Math.max(0.4, FALL_BASE + (gain - 1) * FALL_PER_GAIN))
  const span = Math.max(1e-6, 1 - gate)

  for (let frame = 0; frame < frames; frame += 1) {
    const bins = source(frame, frames)
    for (let index = 0; index < rows; index += 1) {
      const [from, to] = bands[index]
      let peak = 0
      for (let bin = from; bin < to; bin += 1) {
        if (bins[bin] > peak) peak = bins[bin]
      }
      const raw = peak / 255
      holds[index] = Math.max(raw, holds[index] * HOLD_DECAY)
      const relative = raw / Math.max(holds[index], 0.1)
      const target = Math.min(1, Math.max(0, (relative - gate) / span))
      const rate = target > levels[index] ? RISE : fall
      levels[index] = levels[index] * (1 - rate) + target * rate
      if (levels[index] > peaks[index]) peaks[index] = levels[index]
      if (frame >= 90) {
        if (levels[index] < low[index]) low[index] = levels[index]
        if (levels[index] > high[index]) high[index] = levels[index]
        samples.push(levels[index])
      }
    }
  }
  samples.sort((a, b) => a - b)
  const swing = Array.from({ length: rows }, (_, i) => high[i] - low[i])
  return {
    capable: Array.from(peaks).filter((value) => value >= 0.5).length,
    worstPeak: Math.min(...Array.from(peaks)),
    averageSwing: swing.reduce((sum, value) => sum + value, 0) / rows,
    median: samples[Math.floor(samples.length / 2)],
    p90: samples[Math.floor(samples.length * 0.9)],
  }
}

let failures = 0
for (const rows of [24, 34, 49, 64]) {
  const sweep = simulate(rows, 600, sweepBins, 1)
  const music = simulate(rows, 900, musicBins, 1)
  const okay = sweep.capable === rows
    && music.averageSwing >= MIN_SWING
    && music.median <= MAX_MEDIAN
    && music.p90 >= MIN_P90
  if (!okay) failures += 1
  console.log(
    `rows=${rows}  capable=${sweep.capable}/${rows} (weakest peak ${sweep.worstPeak.toFixed(2)})`
    + `  swing=${music.averageSwing.toFixed(2)}  median=${music.median.toFixed(2)}`
    + `  p90=${music.p90.toFixed(2)}  ${okay ? 'ok' : 'FAIL'}`,
  )
}

console.log(failures === 0 ? 'HEADLESS {"failures":0}' : `HEADLESS {"failures":${failures}}`)
process.exit(0)
