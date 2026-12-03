/**
 * Two different questions about the spectrum bars.
 *
 * 1. Capability — can every bar move? A sweep that walks a tone from the lowest
 *    to the highest audible bin must make every row rise. This catches the bug
 *    where the band mapping left the top rows with an empty bin range.
 * 2. Restraint — does the strip rest low? Under music, the typical bar should be
 *    short and only transients should reach full length.
 *
 * It deliberately does NOT require every bar to be moving all the time: a band
 * with no energy is supposed to look quiet.
 */
const BIN_COUNT = 128
const USABLE_RATIO = 0.62
const USABLE_CAP = 256
const RESPONSE_GAMMA = 1.2
const SMOOTHING = 0.55
const FPS = 30

const CAPABLE_HEIGHT = 0.3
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

/** A single tone walking across the usable bins. */
function sweepBins(frame, frames) {
  const position = (frame / frames) * (Math.floor(BIN_COUNT * USABLE_RATIO) - 1)
  const bins = new Array(BIN_COUNT).fill(0)
  for (let bin = 0; bin < Math.floor(BIN_COUNT * USABLE_RATIO); bin += 1) {
    const distance = Math.abs(bin - position)
    if (distance <= 2.5) bins[bin] = Math.round(255 * (1 - distance / 3))
  }
  return bins
}

/** A music-like spectrum with a hard codec cutoff. */
function musicBins(frame) {
  const seconds = frame / FPS
  const bins = new Array(BIN_COUNT).fill(0)
  for (let bin = 0; bin < Math.floor(BIN_COUNT * USABLE_RATIO); bin += 1) {
    const rolloff = 1 / (1 + (bin / 16) ** 1.25)
    const motion = 0.45 + 0.55 * Math.abs(Math.sin(seconds * 2.1 + bin * 0.27))
    const flutter = 0.85 + 0.15 * Math.sin(seconds * 7.3 + bin)
    bins[bin] = Math.max(0, Math.min(255, Math.round(255 * rolloff * motion * flutter)))
  }
  return bins
}

function simulate(rows, frames, source, collect) {
  const bands = ranges(rows)
  const levels = new Float32Array(rows)
  const peaks = new Float32Array(rows)
  const samples = []
  let pinned = 0
  for (let frame = 0; frame < frames; frame += 1) {
    const bins = source(frame, frames)
    for (let index = 0; index < rows; index += 1) {
      const [from, to] = bands[index]
      let peak = 0
      for (let bin = from; bin < to; bin += 1) {
        if (bins[bin] > peak) peak = bins[bin]
      }
      const target = (peak / 255) ** RESPONSE_GAMMA
      levels[index] = levels[index] * SMOOTHING + target * (1 - SMOOTHING)
      if (levels[index] > peaks[index]) peaks[index] = levels[index]
      if (collect && frame >= 60) {
        samples.push(levels[index])
        if (levels[index] > 0.95) pinned += 1
      }
    }
  }
  samples.sort((a, b) => a - b)
  return {
    peaks,
    median: samples.length === 0 ? 0 : samples[Math.floor(samples.length / 2)] || 0,
    pinnedRatio: samples.length === 0 ? 0 : (100 * pinned) / samples.length,
  }
}

let failures = 0
for (const rows of [24, 34, 49, 64]) {
  const sweep = simulate(rows, 600, sweepBins, false)
  const capable = Array.from(sweep.peaks).filter((value) => value >= CAPABLE_HEIGHT)
  const music = simulate(rows, 900, musicBins, true)
  const okay = capable.length === rows && music.pinnedRatio <= MAX_PINNED && music.median <= MAX_MEDIAN
  if (!okay) failures += 1
  console.log(
    `rows=${rows}  capable=${capable.length}/${rows} (weakest ${Math.min(
      ...Array.from(sweep.peaks),
    ).toFixed(2)})  median=${music.median.toFixed(2)}  pinned=${music.pinnedRatio.toFixed(1)}%  `
    + `${okay ? 'ok' : 'FAIL'}`,
  )
}

console.log(failures === 0 ? 'HEADLESS {"failures":0}' : `HEADLESS {"failures":${failures}}`)
process.exit(0)
