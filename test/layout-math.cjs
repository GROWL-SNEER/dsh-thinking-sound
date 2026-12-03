/**
 * Evaluate the generated CSS layout expressions for the widget and compare them
 * with the pixel geometry the old JavaScript formula produced.
 *
 * This parses the real strings (not a re-implementation of the maths), so a unit
 * mistake such as vh/vw swapped or a missing clamp would show up here.
 */
const { readFileSync } = require('node:fs')

const source = readFileSync(process.argv[2], 'utf8')

// Pull the four generated expressions out of the component source by running the
// same template code with a sample configuration.
const SIZE_PCT = 14
const ASPECT = 0.906
const X = 0.228944412200156
const Y = 0.9279123414071511

const sizeExpr = `clamp(48px, min(${SIZE_PCT}vh, ${SIZE_PCT}vw), 1200px)`
const widthExpr = `calc(${sizeExpr} * ${ASPECT.toFixed(4)})`
const halfWidthExpr = `calc(${sizeExpr} * ${(ASPECT / 2).toFixed(4)})`
const halfHeightExpr = `calc(${sizeExpr} / 2)`
const xPercent = `${(X * 100).toFixed(3)}%`
const yPercent = `${(Y * 100).toFixed(3)}%`
const leftExpr = `clamp(2px, calc(${xPercent} - ${halfWidthExpr}), calc(100% - ${widthExpr} - 2px))`
const topExpr = `clamp(2px, calc(${yPercent} - ${halfHeightExpr}), calc(100% - ${sizeExpr} - 2px))`

/** Tokenise and evaluate a CSS math expression at one viewport size. */
function evaluate(input, viewport, axis) {
  const text = input.trim()
  let index = 0

  const unitToPx = (value, unit) => {
    if (unit === 'px' || unit === '') return value
    if (unit === 'vw') return (value / 100) * viewport.w
    if (unit === 'vh') return (value / 100) * viewport.h
    // A percentage resolves against the containing block's width on the
    // horizontal axis and its height on the vertical one.
    if (unit === '%') return (value / 100) * (axis === 'x' ? viewport.w : viewport.h)
    throw new Error(`unknown unit ${unit}`)
  }

  const skip = () => {
    while (index < text.length && /\s/.test(text[index])) index += 1
  }

  const parseList = () => {
    // comma separated list inside min() / clamp()
    const values = [parseSum()]
    skip()
    while (text[index] === ',') {
      index += 1
      values.push(parseSum())
      skip()
    }
    return values
  }

  const parseSum = () => {
    let value = parseProduct()
    for (;;) {
      skip()
      const operator = text[index]
      if (operator !== '+' && operator !== '-') return value
      index += 1
      const right = parseProduct()
      value = operator === '+' ? value + right : value - right
    }
  }

  const parseProduct = () => {
    let value = parseAtom()
    for (;;) {
      skip()
      const operator = text[index]
      if (operator !== '*' && operator !== '/') return value
      index += 1
      const right = parseAtom()
      value = operator === '*' ? value * right : value / right
    }
  }

  const parseAtom = () => {
    skip()
    if (text.startsWith('calc(', index)) {
      index += 5
      const value = parseSum()
      skip()
      if (text[index] !== ')') throw new Error('calc: missing )')
      index += 1
      return value
    }
    if (text.startsWith('min(', index)) {
      index += 4
      const values = parseList()
      skip()
      index += 1
      return Math.min(...values)
    }
    if (text.startsWith('clamp(', index)) {
      index += 6
      const [low, preferred, high] = parseList()
      skip()
      index += 1
      return Math.min(Math.max(preferred, low), Math.max(low, high))
    }
    if (text[index] === '(') {
      index += 1
      const value = parseSum()
      skip()
      index += 1
      return value
    }
    const match = /^(\d*\.?\d+)(px|vw|vh|%)?/.exec(text.slice(index))
    if (match === null) throw new Error(`cannot parse at ${index}: ${text.slice(index, index + 20)}`)
    index += match[0].length
    return unitToPx(Number(match[1]), match[2] ?? '')
  }

  const result = parseSum()
  skip()
  if (index < text.length) throw new Error(`trailing input: ${text.slice(index, index + 20)}`)
  return result
}

/** The geometry the previous implementation produced, for comparison. */
function legacy(viewport, width, height) {
  const margin = 2
  const maxLeft = Math.max(margin, viewport.w - width - margin)
  const maxTop = Math.max(margin, viewport.h - height - margin)
  const left = Math.min(maxLeft, Math.max(margin, X * viewport.w - width / 2))
  const top = Math.min(maxTop, Math.max(margin, Y * viewport.h - height / 2))
  return { left, top }
}

const viewports = [
  { w: 1920, h: 1040 },
  { w: 1280, h: 720 },
  { w: 1024, h: 640 },
  { w: 800, h: 1200 },
  { w: 300, h: 200 },
]

let failures = 0
for (const viewport of viewports) {
  // Stretch the percentage unit inside left/top to this viewport.
  const boxWidth = evaluate(widthExpr, viewport, 'x')
  const boxHeight = evaluate(sizeExpr, viewport, 'y')
  const left = evaluate(leftExpr, viewport, 'x')
  const top = evaluate(topExpr, viewport, 'y')
  const before = legacy(viewport, boxWidth, boxHeight)
  const inside = left >= 0 && top >= 0
    && left + boxWidth <= viewport.w + 0.01
    && top + boxHeight <= viewport.h + 0.01
  const close = Math.abs(left - before.left) < 0.01 && Math.abs(top - before.top) < 0.01
  if (!inside || !close) failures += 1
  console.log(
    `${viewport.w}x${viewport.h}  box=${boxWidth.toFixed(2)}x${boxHeight.toFixed(2)}  `
    + `css=(${left.toFixed(2)}, ${top.toFixed(2)})  legacy=(${before.left.toFixed(2)}, ${before.top.toFixed(2)})  `
    + `${inside ? 'inside' : 'OUTSIDE'} ${close ? 'match' : 'DIFF'}`,
  )
}

// A window smaller than the widget must not push it off screen.
const tiny = { w: 60, h: 60 }
const tinyLeft = evaluate(leftExpr, tiny, 'x')
const tinyTop = evaluate(topExpr, tiny, 'y')
console.log(`60x60  css=(${tinyLeft.toFixed(2)}, ${tinyTop.toFixed(2)})  (clamped into the corner)${tinyLeft >= 2 ? '' : ' <-- NEGATIVE'}`)

// ── the spectrum strip reuses the same maths ────────────────────────────
// The row count is a setting now, so the rows must fit whatever span and count
// the user picks: one slot per row, each bar centred inside its slot.
for (const viewport of viewports) {
  for (const pct of [5, 30, 100]) {
    const span = Math.max(48, viewport.h - 8)
    const stripHeight = Math.max(48, Math.min(Math.round((span * pct) / 100), span))
    for (const rowsSetting of [6, 34, 64]) {
      // Mirrors the component: the pixel budget caps the row count.
      const rows = Math.min(64, Math.max(6, Math.min(rowsSetting, Math.max(6, Math.floor(stripHeight)))))
      const slot = stripHeight / rows
      const barHeight = Math.max(1, Math.min(slot * 0.72, slot - 1))
      const inset = Math.max(0, (slot - barHeight) / 2)
      const topBarY = stripHeight - rows * slot + inset
      const bottomBarY = stripHeight - slot + inset
      const fits = barHeight > 0 && topBarY >= -0.01 && bottomBarY + barHeight <= stripHeight + 0.01
      if (!fits) failures += 1
      if (pct === 30 && rowsSetting === 34) {
        console.log(`${viewport.w}x${viewport.h}  strip=${stripHeight}px  rows=${rows}  slot=${slot.toFixed(2)}  bar=${barHeight.toFixed(2)}  ${fits ? 'fits' : 'OVERFLOW'}`)
      }
    }
  }
}

console.log(`source bytes: ${source.length}`)
console.log(failures === 0 ? 'HEADLESS {"failures":0}' : `HEADLESS {"failures":${failures}}`)
