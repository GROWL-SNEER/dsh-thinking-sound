/**
 * Regression test for the browser half's audio engine.
 *
 * It reproduces the two defects observed in the live page:
 *
 *  1. a client hot replacement re-evaluated the module, so a second engine was
 *     created while the previous one kept looping;
 *  2. a second observation arriving during the decode gap stacked a second
 *     source on top of the first.
 *
 * The module is loaded for real (its `window.__ModuleLoader__` entry is
 * captured), Web Audio is stubbed, and the engine is reached through its
 * page-wide slot so the assertions run against production code.
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const CLIENT = process.argv[2]
const results = []
let failures = 0

/**
 * @param {string} name assertion label.
 * @param {boolean} condition outcome.
 * @param {string} [detail] printed on failure.
 */
function check(name, condition, detail = '') {
  results.push(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || detail === '' ? '' : `  -> ${detail}`}`)
  if (!condition) failures += 1
}

/**
 * @param {number} ms delay.
 * @returns {Promise<void>} completion.
 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ── stubbed Web Audio ───────────────────────────────────────────────────
const created = []
const contexts = []
/** Every analyser the production code built, newest last. */
const analysers = []
/** Gain ramps scheduled by production code, for fade-duration assertions. */
const ramps = []

class FakeGain {
  constructor() {
    this.gain = {
      value: 1,
      setValueAtTime(){ return this },
      linearRampToValueAtTime(target, time){ ramps.push({ target, time }); return this },
      cancelScheduledValues(){ return this },
      cancelAndHoldAtTime(){ return this },
    }
  }
  connect(){}
  disconnect(){}
}

/** Stand-in for AnalyserNode: reports a fixed ramp so bars have something to draw. */
class FakeAnalyser {
  constructor() {
    this.fftSize = 2048
    this.smoothingTimeConstant = 0.8
    this.reads = 0
    this.connected = false
  }
  connect(){ this.connected = true }
  disconnect(){ this.connected = false }
  getByteFrequencyData(array){
    this.reads += 1
    for (let index = 0; index < array.length; index += 1) {
      array[index] = index % 8 === 0 ? 0 : Math.min(255, 40 + index)
    }
    return array
  }
}

class FakeSource {
  constructor() {
    this.buffer = null
    this.loop = false
    this.onended = null
    this.started = false
    this.stopped = false
    this.offset = 0
    created.push(this)
  }
  connect(){}
  start(when, offset){
    this.started = true
    this.startedAt = when
    this.offset = typeof offset === 'number' && Number.isFinite(offset) ? offset : 0
  }
  stop(){ this.stopped = true }
}

class FakeContext {
  constructor() {
    this.state = 'running'
    // A clock that advances with real time, so a hand-off position is non-zero
    // after the engine has actually been playing for a moment.
    this.t0 = Date.now()
    this.destination = {}
    contexts.push(this)
  }
  get currentTime(){ return (Date.now() - this.t0) / 1000 }
  createGain(){ return new FakeGain() }
  createAnalyser(){ const analyser = new FakeAnalyser(); analysers.push(analyser); return analyser }
  createBufferSource(){ return new FakeSource() }
  async resume(){ this.state = 'running' }
  async close(){ this.state = 'closed' }
  decodeAudioData(_bytes, done){ setTimeout(() => done({ duration: 30 }), 5) }
}

/**
 * @returns {number} sources created and not stopped.
 */
function liveSources() {
  return created.filter((source) => source.started && !source.stopped).length
}

// ── window + module capture ─────────────────────────────────────────────
const generations = []
globalThis.window = {
  AudioContext: FakeContext,
  webkitAudioContext: undefined,
  addEventListener(){},
  removeEventListener(){},
  __ModuleLoader__: {
    load(entry){ generations.push(entry) },
  },
}

const React = {
  createElement(){ return null },
  Fragment(){ return null },
  useCallback: (fn) => fn,
  useEffect(){},
  useRef: (value) => ({ current: value }),
  useState: (value) => [value, () => {}],
}
/** Slot registrations made by the plugin, so the UI surface can be asserted. */
const registrations = []
const fakeRequire = (name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
}

// ── fetch stub ──────────────────────────────────────────────────────────
const settingsDoc = {
  version: 1,
  autoPlay: true,
  clip: 'builtin',
  loop: true,
  volume: 1,
  minPlayMs: { builtin: 0, custom: 0 },
  fade: { mode: 'cut', inMs: 0, outMs: 0 },
  pauseOnWaiting: true,
  custom: null,
}
globalThis.fetch = async (url, init) => {
  const target = String(url)
  const method = init && init.method ? init.method : 'GET'
  if (target.endsWith('/audio')) {
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(32) }
  }
  if (target.endsWith('/diagnostic')) {
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  return { ok: true, status: 200, json: async () => (method === 'GET' ? settingsDoc : JSON.parse(init.body)) }
}

/**
 * Evaluate the client module once and activate its plugin object.
 * @param {string} suffix URL suffix that forces a distinct module instance.
 * @returns {Promise<object>} the captured engine for that generation.
 */
async function bootGeneration(suffix) {
  const before = generations.length
  await import(`${pathToFileURL(path.join(CLIENT)).href}${suffix}`)
  const entry = generations[before]
  if (entry === undefined) throw new Error('module did not register a loader entry')
  const plugin = entry.factory(fakeRequire)
  plugin.apply({
    effect(fn){ fn(); return () => {} },
    get(){ return undefined },
    slots: {
      inject(_key, register){ register(); return () => {} },
      register(options){ registrations.push(options); return () => {} },
    },
    locale: { register(){ return () => {} } },
    logger: { warn(){} },
  })
  return globalThis.window.__dshThinkingSoundEngine
}

const observation = (running, waiting = false) => ({
  settings: settingsDoc,
  running,
  waiting,
  mainId: 'session-test',
})

// ── 1. a single observation starts exactly one source ───────────────────
const engine = await bootGeneration('?gen=1')
check('engine is published on the page', engine !== undefined && typeof engine.sync === 'function')
check('registers a Sound Set action beside Settings', registrations.some((entry) => entry.name === 'sidebar.footer.action' && entry.id === 'thinking-sound.soundset'))
check('labels that action Sound Set', registrations.some((entry) => entry.name === 'sidebar.footer.action' && typeof entry.label === 'function' && entry.label() === 'Sound Set'))
check('registers the Sound Set dialog in the frame overlay', registrations.some((entry) => entry.name === 'shell.overlay' && entry.id === 'thinking-sound.soundset'))
check('registers the spectrum layer', registrations.some((entry) => entry.name === 'shell.overlay' && entry.id === 'thinking-sound.spectrum'))
check('still registers the widget layer and tracker', registrations.some((entry) => entry.id === 'thinking-sound.widget') && registrations.some((entry) => entry.id === 'thinking-sound.tracker'))
check('still registers the bundle configuration page', registrations.some((entry) => entry.name === 'plugins.bundle.config' && entry.key === 'dsh-thinking-sound'))

// ── 1b. the conversation anchor decides what "on screen" means ──────────
check('registers the anchor inside the conversation panel', registrations.some((entry) => entry.name === 'conversation.input.left' && entry.id === 'thinking-sound.anchor'))
const anchor = globalThis.window.__dshThinkingSoundAnchor
check('the anchor is published on the page', anchor !== undefined && typeof anchor.enter === 'function')

anchor.reset()
const anchorTrace = []
const stopAnchorTrace = anchor.subscribe(() => { anchorTrace.push(anchor.snapshot()) })
anchor.enter('session-a')
check('the anchor reports the displayed Session', anchor.snapshot().visible === true && anchor.snapshot().sessionId === 'session-a', JSON.stringify(anchor.snapshot()))
anchor.retarget('session-b')
check('switching Session keeps the view on screen', anchor.snapshot().visible === true && anchor.snapshot().sessionId === 'session-b', JSON.stringify(anchor.snapshot()))

// A switch that remounts the composer must not pass through an invisible frame.
anchor.reset()
anchor.subscribe(() => {})
const blinkTrace = []
const stopBlink = anchor.subscribe(() => { blinkTrace.push(anchor.snapshot().visible) })
anchor.enter('session-c')
anchor.leave()
anchor.enter('session-d')
await wait(700)
stopBlink()
check('a quick switch never reports the view as gone', blinkTrace.every((value) => value === true), JSON.stringify(blinkTrace))
check('the quick switch lands on the new Session', anchor.snapshot().visible === true && anchor.snapshot().sessionId === 'session-d', JSON.stringify(anchor.snapshot()))

// Actually leaving — the plugins page — must release the view.
anchor.reset()
anchor.enter('session-e')
anchor.leave()
check('leaving is not instant during the grace window', anchor.snapshot().visible === true)
await wait(700)
check('leaving releases the view after the grace window', anchor.snapshot().visible === false, JSON.stringify(anchor.snapshot()))
check('the released view names no Session', anchor.snapshot().sessionId === '')
anchor.enter('session-f')
check('coming back re-acquires the view', anchor.snapshot().visible === true && anchor.snapshot().sessionId === 'session-f')
stopAnchorTrace()
anchor.reset()
check('silent engine reports level 0', engine.currentLevel() === 0)
let observed = 0
const stopObserving = engine.observe(() => { observed += 1 })
engine.sync(observation(true))
await wait(40)
check('running true starts one source', created.filter((s) => s.started).length === 1, `${created.length} created`)
check('engine reports playing', engine.playing === true)
check('audible engine reports a level the widget can mirror', engine.currentLevel() > 0.9, String(engine.currentLevel()))
// The spectrum reads the analyser the engine keeps after the gain node.
const bins = new Uint8Array(engine.binCount())
check('the analyser has 128 bins', engine.binCount() === 128, String(engine.binCount()))
engine.spectrumInto(bins)
check('a playing engine reports a spectrum', bins.some((value) => value > 0), `${bins.filter((value) => value > 0).length} bins`)
check('the analyser is wired into the graph', analysers.length > 0 && analysers[analysers.length - 1].connected === true)
check('the analyser reads at the configured size', analysers[analysers.length - 1].fftSize === 256, String(analysers[analysers.length - 1].fftSize))
check('state transitions reach observers', observed > 0, String(observed))
stopObserving()
check('audio context was created once', contexts.length === 1, `${contexts.length} contexts`)

// ── 1b. a quiet volume must not cap the widget's opacity ───────────────
const quiet = { ...settingsDoc, volume: 0.4 }
engine.sync(observation(false))
await wait(20)
engine.sync({ settings: quiet, running: true, waiting: false, mainId: 'session-test' })
await wait(40)
check('a quiet clip plays at its configured gain', Math.abs(engine.currentLevel() - 0.4) < 0.02, String(engine.currentLevel()))
check('the fade envelope still reaches full opacity at 40%', engine.envelope(0.4) > 0.97, String(engine.envelope(0.4)))
engine.sync({ settings: quiet, running: false, waiting: false, mainId: 'session-test' })
await wait(30)
check('a silent engine has no envelope', engine.envelope(0.4) === 0, String(engine.envelope(0.4)))

// ── 2. repeated observations during the decode gap never stack ──────────
created.length = 0
engine.sync(observation(false))
await wait(20)
engine.sync(observation(true))
engine.sync(observation(true))
engine.sync(observation(true))
engine.sync(observation(true))
await wait(60)
check('re-entrant starts create one source', created.filter((s) => s.started).length === 1, `${created.filter((s) => s.started).length} started`)
check('only one source is audible', liveSources() === 1, `${liveSources()} live`)

// ── 3. turn end releases the source ─────────────────────────────────────
engine.sync(observation(false))
await wait(30)
check('running false stops playback', engine.playing === false)
check('no source is left audible', liveSources() === 0, `${liveSources()} live`)
engine.spectrumInto(bins)
check('a stopped engine reports no spectrum', bins.every((value) => value === 0))

// ── 4. a hot replacement silences the previous generation ───────────────
engine.sync(observation(true))
await wait(40)
check('previous generation is playing before replacement', engine.playing === true)
const beforeContext = engine.context
const beforeBuffer = engine.buffer
const beforeAnalyser = engine.analyser
const beforeContexts = contexts.length
const replaced = await bootGeneration('?gen=2')
check('replacement publishes a new engine', replaced !== engine)
check('replacement reuses the audio graph instead of rebuilding it', contexts.length === beforeContexts, `${contexts.length} contexts vs ${beforeContexts}`)
check('replacement keeps the analyser so the spectrum survives', replaced.analyser === beforeAnalyser)
check('replacement keeps the same context', replaced.context === beforeContext)
check('replacement reuses the decoded buffer', replaced.buffer === beforeBuffer)
check('replacement keeps the audible level', replaced.gainLevel > 0.5, String(replaced.gainLevel))
check('previous generation was disposed', engine.disposed === true)
check('previous generation released its handles', engine.context === null)
check('no source survives the replacement', liveSources() === 0, `${liveSources()} live`)
check('replacement engine is silent', replaced.playing === false)

// ── 5. a stop during the decode gap cancels the pending start ───────────
created.length = 0
replaced.sync(observation(true))
replaced.hardStop()
await wait(60)
check('a cancelled start creates no source', created.filter((s) => s.started).length === 0, `${created.filter((s) => s.started).length} started`)
check('engine stays silent after the cancellation', replaced.playing === false)

// ── 6. dispose releases everything ──────────────────────────────────────
replaced.sync(observation(true))
await wait(40)
check('replacement plays again', replaced.playing === true)
replaced.dispose()
check('dispose stops playback', replaced.playing === false)
check('dispose releases the context', replaced.context === null)
check('dispose leaves nothing audible', liveSources() === 0, `${liveSources()} live`)

// ── 7. the waiting pause uses its own fade and is never cut short ───────
const fadeSettings = {
  ...settingsDoc,
  fade: { mode: 'fade', inMs: 500, outMs: 2000 },
  waitFade: { mode: 'custom', inMs: 900, outMs: 3500 },
}
const fadeEngine = await bootGeneration('?gen=3')
fadeEngine.sync({ settings: fadeSettings, running: true, waiting: false, mainId: 'session-test' })
await wait(40)
check('fade clip is playing', fadeEngine.playing === true)

ramps.length = 0
fadeEngine.sync({ settings: fadeSettings, running: true, waiting: true, mainId: 'session-test' })
check('waiting pauses playback', fadeEngine.paused === true)
const pauseRamp = ramps[ramps.length - 1]
check('waiting pause uses the separate wait-out duration', pauseRamp !== undefined && Math.abs(pauseRamp.time - fadeEngine.context.currentTime - 3.5) < 0.05, JSON.stringify(pauseRamp))

// The agent goes idle while still waiting: this used to hard-stop the source
// and truncate the fade, which is what the user heard as an abrupt cut.
const liveBefore = created.filter((source) => source.started && !source.stopped).length
fadeEngine.sync({ settings: fadeSettings, running: false, waiting: true, mainId: 'session-test' })
const liveAfter = created.filter((source) => source.started && !source.stopped).length
check('a waiting session that goes idle does not cut the pause fade', liveAfter === liveBefore, `${liveBefore} -> ${liveAfter}`)
check('the paused clip keeps its position', fadeEngine.playing === true && fadeEngine.paused === true)

ramps.length = 0
fadeEngine.sync({ settings: fadeSettings, running: true, waiting: false, mainId: 'session-test' })
check('answering resumes instead of restarting', fadeEngine.paused === false)
const resumeRamp = ramps[ramps.length - 1]
check('resume uses the separate wait-in duration', resumeRamp !== undefined && Math.abs(resumeRamp.time - fadeEngine.context.currentTime - 0.9) < 0.05, JSON.stringify(resumeRamp))

// ── 8. following mode reuses the clip's own fade ────────────────────────
const followSettings = { ...fadeSettings, waitFade: { mode: 'follow', inMs: 900, outMs: 3500 } }
ramps.length = 0
fadeEngine.sync({ settings: followSettings, running: true, waiting: true, mainId: 'session-test' })
const followRamp = ramps[ramps.length - 1]
check('follow mode uses the clip fade-out', followRamp !== undefined && Math.abs(followRamp.time - fadeEngine.context.currentTime - 2) < 0.05, JSON.stringify(followRamp))

// ── 9. a hot replacement continues from the carried position ────────────
fadeEngine.sync({ settings: followSettings, running: true, waiting: false, mainId: 'session-test' })
await wait(60)
check('the generation to be replaced is playing', fadeEngine.playing === true)
created.length = 0
const carried = await bootGeneration('?gen=4')
carried.sync({ settings: settingsDoc, running: true, waiting: false, mainId: 'session-test' })
await wait(60)
const carriedSource = created.filter((source) => source.started)[0]
check('replacement resumes at the carried position', carriedSource !== undefined && carriedSource.offset > 0.02, carriedSource === undefined ? 'no source' : String(carriedSource.offset))
check('replacement does not restart from zero', carriedSource !== undefined && carriedSource.offset < 1, carriedSource === undefined ? 'no source' : String(carriedSource.offset))

// The hand-off is consumed once: a later turn starts at the top again.
created.length = 0
carried.hardStop()
carried.sync({ settings: settingsDoc, running: true, waiting: false, mainId: 'session-test' })
await wait(60)
const freshSource = created.filter((source) => source.started)[0]
check('a later start begins at zero', freshSource !== undefined && freshSource.offset === 0, freshSource === undefined ? 'no source' : String(freshSource.offset))

// ── 10. a stopped clip never hands its position to the next turn ────────
carried.sync({ settings: settingsDoc, running: false, waiting: false, mainId: 'session-test' })
await wait(40)
check('the clip is stopped before the replacement', carried.playing === false)
const silentBuffer = carried.buffer
created.length = 0
const afterStop = await bootGeneration('?gen=5')
afterStop.sync({ settings: settingsDoc, running: true, waiting: false, mainId: 'session-test' })
await wait(60)
const afterStopSource = created.filter((source) => source.started)[0]
check('a new turn still starts at the top after a silent replacement', afterStopSource !== undefined && afterStopSource.offset === 0, afterStopSource === undefined ? 'no source' : String(afterStopSource.offset))
check('a silent replacement still keeps the decoded buffer', afterStop.buffer === silentBuffer)

for (const line of results) console.log(line)
console.log(`\nHEADLESS ${JSON.stringify({ failures, passed: results.length - failures, total: results.length })}`)
// The engines hold watchdog intervals, so the harness must end the process.
process.exit(failures === 0 ? 0 : 1)
