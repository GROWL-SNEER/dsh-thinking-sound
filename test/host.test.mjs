/**
 * Direct test of the Thinking sound Host half.
 *
 * The running Web server refuses cookie-less HTTP requests ("Browser access is
 * disabled"), which blocks curl-style verification of every plugin route. This
 * harness drives the real `apply()` instead: it captures the registered routes
 * and calls them with fake Node request/response objects, so the settings
 * document, the upload validation and the audio bytes are all exercised for
 * real against a throwaway data root.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const PACKAGE_DIR = process.argv[2]
const moduleUrl = pathToFileURL(path.join(PACKAGE_DIR, 'index.js')).href
const { apply } = await import(moduleUrl)

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-sound-test-'))
const results = []
let failures = 0

/**
 * Run one assertion and record its outcome.
 * @param {string} name assertion label.
 * @param {boolean} condition outcome.
 * @param {string} [detail] extra context printed on failure.
 */
function check(name, condition, detail = '') {
  results.push(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || detail === '' ? '' : `  -> ${detail}`}`)
  if (!condition) failures += 1
}

/**
 * Activate the Host half and capture its routes.
 * @param {string} [root] data directory to use instead of the suite's own.
 * @returns {{routes: Map<string, Function>, warnings: string[], effects: Function[]}} captured surface.
 */
function activate(root) {
  const routes = new Map()
  const warnings = []
  const effects = []
  const ctx = {
    logger: { warn: (message) => warnings.push(String(message)) },
    effect(factory) {
      const dispose = factory()
      effects.push(dispose)
      return dispose
    },
    inject(deps, callback) {
      callback({
        webServer: {
          register(route) {
            routes.set(route.path, route.handler)
            return () => routes.delete(route.path)
          },
          getOrigin() {
            return ORIGIN
          },
        },
        effect(factory) {
          const dispose = factory()
          effects.push(dispose)
          return dispose
        },
      })
    },
  }
  apply(ctx, { dataRoot: root === undefined ? dataRoot : root })
  return { routes, warnings, effects }
}

/**
 * Activate against a scratch data root and read the settings it loads.
 * @param {string} root data directory holding a settings.json.
 * @returns {{settings: object}} the loaded document.
 */
function loadWith(root) {
  const captured = activate(root)
  return { settings: JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')) }
}

/**
 * Build a fake IncomingMessage.
 * @param {'GET' | 'POST' | 'DELETE'} method HTTP method.
 * @param {Record<string, string>} headers request headers.
 * @param {Buffer | null} body payload.
 * @returns {object} a request-shaped async iterable.
 */
const ORIGIN = 'http://127.0.0.1:55748'
const HOST = '127.0.0.1:55748'

function request(method, headers = {}, body = null) {
  // A browser always sends Origin on a non-GET request, so the default request
  // stands in for one; pass `origin: null` to model a request without it.
  const merged = { ...headers }
  if (method !== 'GET' && method !== 'HEAD' && merged.origin === undefined) {
    merged.origin = ORIGIN
    if (merged.host === undefined) merged.host = HOST
  }
  if (merged.origin === null) delete merged.origin
  return {
    method,
    headers: merged,
    [Symbol.asyncIterator]() {
      const chunks = body === null ? [] : [body]
      let index = 0
      return {
        next: async () => (index < chunks.length
          ? { value: chunks[index++], done: false }
          : { value: undefined, done: true }),
      }
    },
  }
}

/**
 * Call one captured route.
 * @param {Map<string, Function>} routes captured handlers.
 * @param {string} suffix path below the plugin prefix.
 * @param {object} req fake request.
 * @returns {Promise<{status: number, headers: Record<string, unknown>, body: Buffer}>} the response.
 */
async function call(routes, suffix, req) {
  const handler = routes.get(`/dsh-thinking-sound${suffix}`)
  if (handler === undefined) throw new Error(`route not registered: ${suffix}`)
  let status = 0
  const headers = {}
  const chunks = []
  const response = {
    headersSent: false,
    writeHead(code, extra) {
      status = code
      this.headersSent = true
      Object.assign(headers, extra ?? {})
    },
    end(buffer) {
      if (buffer !== undefined) chunks.push(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer))
    },
  }
  await handler(req, response)
  return { status, headers, body: Buffer.concat(chunks) }
}

/**
 * Minimal 16-bit PCM WAV with a single silent sample.
 * @returns {Buffer} a valid WAV file.
 */
function tinyWav() {
  const data = Buffer.alloc(4)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'latin1')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'latin1')
  header.write('fmt ', 12, 'latin1')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(8000, 24)
  header.writeUInt32LE(16000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'latin1')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

const json = (result) => JSON.parse(result.body.toString('utf8'))

// ── 1. defaults on first activation ─────────────────────────────────────
let { routes, warnings } = activate()
check('registers 7 routes', routes.size === 7, `got ${routes.size}: ${[...routes.keys()].join(',')}`)

let settings = json(await call(routes, '/settings', request('GET')))
check('autoPlay defaults on', settings.autoPlay === true)
check('clip defaults to builtin', settings.clip === 'builtin')
check('loop defaults on', settings.loop === true)
check('min play builtin = 3000ms', settings.minPlayMs.builtin === 3000)
check('min play custom = 0ms', settings.minPlayMs.custom === 0)
check('fade mode defaults to fade', settings.fade.mode === 'fade')
check('fade in = 500ms', settings.fade.inMs === 500)
check('fade out = 2000ms', settings.fade.outMs === 2000)
check('waiting fade uses its own times by default', settings.waitFade.mode === 'custom')
check('waiting fade keeps its own defaults', settings.waitFade.inMs === 1000 && settings.waitFade.outMs === 2000)
check('volume defaults to half', settings.volume === 0.5, String(settings.volume))
check('the sidebar entry is shown by default', settings.sidebar === true)
check('widget is shown by default', settings.widget.enabled === true)
check('widget size defaults to 15% of the window', settings.widget.sizePct === 15, String(settings.widget.sizePct))
check('widget keeps its shipped default position', Math.abs(settings.widget.x - 0.956) < 1e-6 && Math.abs(settings.widget.y - 0.075) < 1e-6)
check('widget records the clip aspect', Math.abs(settings.widget.aspect - 1) < 0.01, String(settings.widget.aspect))
check('widget plays at 1.5x by default', settings.widget.speed === 1.5, String(settings.widget.speed))
check('widget keys its background by default', settings.widget.keyed === true)
check('widget uses the built-in video', settings.widget.video === 'builtin')
check('widget starts unflipped', settings.widget.flipH === false && settings.widget.flipV === false)
check('the spectrum is shown by default', settings.spectrum.enabled === true)
check('spectrum height defaults to 91%', settings.spectrum.maxHeightPct === 91, String(settings.spectrum.maxHeightPct))
check('spectrum offset defaults to zero', settings.spectrum.offsetPx === 0, String(settings.spectrum.offsetPx))
check('spectrum vertical offset defaults to 38', settings.spectrum.offsetYPx === 38, String(settings.spectrum.offsetYPx))
check('spectrum rows default to 49', settings.spectrum.bars === 49, String(settings.spectrum.bars))
check('spectrum bar length defaults to 10%', settings.spectrum.barLengthPct === 10, String(settings.spectrum.barLengthPct))
check('the spectrum is shaded by default', settings.spectrum.gradient === true)
check('spectrum colour defaults to grey', settings.spectrum.color === '#383838', settings.spectrum.color)
check('spectrum opacity defaults to 40%', Math.abs(settings.spectrum.opacity - 0.4) < 1e-9, String(settings.spectrum.opacity))
check('the spectrum does not follow the audio by default', settings.spectrum.followAudio === false)

const builtinAudio = await call(routes, '/audio', request('GET'))
check('audio serves the built-in mp3', builtinAudio.body.length === 2587924, `${builtinAudio.body.length} bytes`)
check('audio content type is audio/mpeg', builtinAudio.headers['content-type'] === 'audio/mpeg', String(builtinAudio.headers['content-type']))
check('audio reports builtin clip', builtinAudio.headers['x-thinking-sound-clip'] === 'builtin')
check('audio etag present', typeof builtinAudio.headers.etag === 'string' && builtinAudio.headers.etag.startsWith('"builtin-'))
check('audio is real mp3 data', builtinAudio.body.toString('latin1', 0, 3) === 'ID3')

// ── 2. patching and clamping ────────────────────────────────────────────
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  autoPlay: false,
  loop: false,
  volume: 5,
  fade: { mode: 'cut', outMs: 99999 },
  minPlayMs: { builtin: 6500 },
})))))
check('patch turns autoPlay off', settings.autoPlay === false)
check('patch turns loop off', settings.loop === false)
check('volume clamps to 1', settings.volume === 1, String(settings.volume))
// A fraction must survive the round trip; rounding it made the slider binary.
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ volume: 0.35 })))))
check('volume keeps fractional values', Math.abs(settings.volume - 0.35) < 1e-9, String(settings.volume))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ volume: 0.07 })))))
check('volume keeps a small fraction', Math.abs(settings.volume - 0.07) < 1e-9, String(settings.volume))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ volume: 0 })))))
check('volume can be silence', settings.volume === 0, String(settings.volume))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ volume: 0.62 })))))
check('volume is stored as given', Math.abs(settings.volume - 0.62) < 1e-9, String(settings.volume))
check('fade mode switches to cut', settings.fade.mode === 'cut')
check('fade out clamps to 10000ms', settings.fade.outMs === 10000, String(settings.fade.outMs))
check('fade in keeps its previous value', settings.fade.inMs === 500, String(settings.fade.inMs))
check('min play patch keeps custom value', settings.minPlayMs.custom === 0)
check('min play patch applies builtin value', settings.minPlayMs.builtin === 6500)

settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  waitFade: { mode: 'custom', inMs: 900, outMs: 3500 },
})))))
check('waiting fade mode is stored', settings.waitFade.mode === 'custom')
check('waiting fade in is stored', settings.waitFade.inMs === 900, String(settings.waitFade.inMs))
check('waiting fade out is stored', settings.waitFade.outMs === 3500, String(settings.waitFade.outMs))
check('waiting fade does not disturb the clip fade', settings.fade.outMs === 10000, String(settings.fade.outMs))

settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ sidebar: false })))))
check('the sidebar entry can be turned off', settings.sidebar === false)
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ sidebar: true })))))
check('the sidebar entry can be turned back on', settings.sidebar === true)

settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  spectrum: { maxHeightPct: 999, offsetPx: 900, color: '#ABCDEF', opacity: 0.25 },
})))))
check('spectrum height clamps to 100%', settings.spectrum.maxHeightPct === 100, String(settings.spectrum.maxHeightPct))
check('spectrum offset clamps to 400', settings.spectrum.offsetPx === 400, String(settings.spectrum.offsetPx))
check('spectrum colour is lowercased and kept', settings.spectrum.color === '#abcdef', settings.spectrum.color)
check('spectrum opacity keeps a fraction', Math.abs(settings.spectrum.opacity - 0.25) < 1e-9, String(settings.spectrum.opacity))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  spectrum: { bars: 999, barLengthPct: 1, gradient: true },
})))))
check('spectrum rows clamp to 64', settings.spectrum.bars === 64, String(settings.spectrum.bars))
check('spectrum bar length clamps to 1%', settings.spectrum.barLengthPct === 1, String(settings.spectrum.barLengthPct))
check('the gradient can be turned on', settings.spectrum.gradient === true)
check('the gradient direction is stored', settings.spectrum.gradientDirection === 'middle', settings.spectrum.gradientDirection)
check('the gradient colours default to the shipped pair',
  settings.spectrum.gradientFrom === '#141414' && settings.spectrum.gradientTo === '#5c5c5c',
  `${settings.spectrum.gradientFrom} -> ${settings.spectrum.gradientTo}`)
check('both corner radii default to 3px',
  settings.spectrum.radiusHead === 3 && settings.spectrum.radiusTail === 3,
  `${settings.spectrum.radiusHead}/${settings.spectrum.radiusTail}`)
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  spectrum: { radiusHead: 99, radiusTail: -5, gradientDirection: 'sideways' },
})))))
check('the head radius clamps to 24', settings.spectrum.radiusHead === 24, String(settings.spectrum.radiusHead))
check('the tail radius clamps to 0', settings.spectrum.radiusTail === 0, String(settings.spectrum.radiusTail))
check('an unknown gradient direction falls back', settings.spectrum.gradientDirection === 'middle', settings.spectrum.gradientDirection)
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  widget: { snapToComposer: true, snapOffsetX: 9999, snapOffsetY: -9999 },
})))))
check('the widget opacity ceiling defaults to 40%', Math.abs(settings.widget.opacity - 0.4) < 1e-9, String(settings.widget.opacity))
check('the spectrum amplitude defaults to 2', settings.spectrum.gain === 2, String(settings.spectrum.gain))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  widget: { opacity: 0.5 },
  spectrum: { gain: 99 },
})))))
check('the widget opacity keeps a fraction', Math.abs(settings.widget.opacity - 0.5) < 1e-9, String(settings.widget.opacity))
check('the spectrum amplitude clamps to 3', settings.spectrum.gain === 3, String(settings.spectrum.gain))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ spectrum: { gain: 0.01 } })))))
check('the spectrum amplitude clamps to 0.3', settings.spectrum.gain === 0.3, String(settings.spectrum.gain))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ spectrum: { gain: 1.234 } })))))
check('the spectrum amplitude keeps two decimals', settings.spectrum.gain === 1.23, String(settings.spectrum.gain))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  widget: { snapToComposer: true },
})))))
check('the widget can snap to the composer', settings.widget.snapToComposer === true)
check('the snap offset clamps to 2400', settings.widget.snapOffsetX === 2400, String(settings.widget.snapOffsetX))
check('the snap offset clamps to -2400', settings.widget.snapOffsetY === -2400, String(settings.widget.snapOffsetY))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  spectrum: { bars: 0, barLengthPct: 9999 },
})))))
check('spectrum rows clamp to 6', settings.spectrum.bars === 6, String(settings.spectrum.bars))
check('spectrum bar length clamps to 25%', settings.spectrum.barLengthPct === 25, String(settings.spectrum.barLengthPct))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  spectrum: { maxHeightPct: 0, offsetPx: -999, color: 'red' },
})))))
check('spectrum height clamps to 5%', settings.spectrum.maxHeightPct === 5, String(settings.spectrum.maxHeightPct))
check('spectrum offset clamps to -200', settings.spectrum.offsetPx === -200, String(settings.spectrum.offsetPx))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ spectrum: { offsetYPx: 9999 } })))))
check('spectrum vertical offset clamps to 400', settings.spectrum.offsetYPx === 400, String(settings.spectrum.offsetYPx))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ spectrum: { offsetYPx: -9999 } })))))
check('spectrum vertical offset clamps to -400', settings.spectrum.offsetYPx === -400, String(settings.spectrum.offsetYPx))
check('an invalid colour falls back to the default', settings.spectrum.color === '#383838', settings.spectrum.color)
check('a partial spectrum patch keeps the opacity', Math.abs(settings.spectrum.opacity - 0.25) < 1e-9, String(settings.spectrum.opacity))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ spectrum: { enabled: false, followAudio: true } })))))
check('the spectrum can be turned off', settings.spectrum.enabled === false)
check('the spectrum can follow the audio', settings.spectrum.followAudio === true)
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ spectrum: { color: '#123456' } })))))
check('a colour patch keeps the follow flag', settings.spectrum.followAudio === true)

// ── restart keeps everything the user set ───────────────────────────────
;({ routes, warnings } = activate())
settings = json(await call(routes, '/settings', request('GET')))
check('restart keeps autoPlay off', settings.autoPlay === false)
check('restart keeps the fade mode', settings.fade.mode === 'cut')
check('restart keeps min play builtin', settings.minPlayMs.builtin === 6500)
check('restart keeps the waiting fade', settings.waitFade.mode === 'custom' && settings.waitFade.outMs === 3500, JSON.stringify(settings.waitFade))
check('activation produced no warnings', warnings.length === 0, warnings.join(';'))

// ── 4. upload validation ────────────────────────────────────────────────
const junk = await call(routes, '/upload', request('POST', { 'x-thinking-sound-name': encodeURIComponent('notes.txt') }, Buffer.from('not audio at all, sorry')))
check('rejects a non-audio body with 400', junk.status === 400, String(junk.status))
check('rejects with unsupported-format', json(junk).error === 'unsupported-format', JSON.stringify(json(junk)))

const wav = tinyWav()
const uploaded = await call(routes, '/upload', request('POST', { 'x-thinking-sound-name': encodeURIComponent('我的音频.wav') }, wav))
check('accepts a wav upload', uploaded.status === 200, String(uploaded.status))
settings = json(uploaded)
check('upload switches clip to custom', settings.clip === 'custom')
check('upload records the format', settings.custom !== null && settings.custom.ext === 'wav', JSON.stringify(settings.custom))
check('upload keeps the display name', settings.custom !== null && settings.custom.name === '我的音频.wav', String(settings.custom && settings.custom.name))
check('upload stores the size', settings.custom !== null && settings.custom.size === wav.length)

const uploadedAudio = await call(routes, '/audio', request('GET'))
check('audio now serves the upload', uploadedAudio.body.equals(wav))
check('audio content type follows the clip', uploadedAudio.headers['content-type'] === 'audio/wav', String(uploadedAudio.headers['content-type']))
check('audio reports custom clip', uploadedAudio.headers['x-thinking-sound-clip'] === 'custom')
check('uploaded file exists on disk', fs.existsSync(path.join(dataRoot, 'uploads', 'clip.wav')))

// ── 5. stub uploads plus conditional GET ────────────────────────────────
const notModified = await call(routes, '/audio', request('GET', { 'if-none-match': String(uploadedAudio.headers.etag) }))
check('conditional GET returns 304', notModified.status === 304, String(notModified.status))
check('304 carries no body', notModified.body.length === 0)

// ── 6. cross-origin writes are refused ──────────────────────────────────
const foreign = await call(routes, '/settings', request('POST', { origin: 'http://evil.example' }, Buffer.from('{"autoPlay":true}')))
check('cross-origin POST is refused with 403', foreign.status === 403, String(foreign.status))
const noOrigin = await call(routes, '/settings', request('POST', { origin: null }, Buffer.from('{"autoPlay":true}')))
check('a write without an Origin header is refused', noOrigin.status === 403, String(noOrigin.status))
const nullOrigin = await call(routes, '/settings', request('POST', { origin: 'null' }, Buffer.from('{"autoPlay":true}')))
check('an opaque Origin is refused', nullOrigin.status === 403, String(nullOrigin.status))
const crossSite = await call(routes, '/settings', request('POST', { 'sec-fetch-site': 'cross-site' }, Buffer.from('{"autoPlay":true}')))
check('a cross-site fetch is refused', crossSite.status === 403, String(crossSite.status))
const otherPort = await call(routes, '/settings', request('POST', { origin: 'http://127.0.0.1:9', host: '127.0.0.1:9' }, Buffer.from('{"autoPlay":true}')))
check('another port on this machine is still cross-origin', otherPort.status === 403, String(otherPort.status))
const sameOrigin = await call(routes, '/settings', request('POST', {
  origin: 'http://127.0.0.1:55748',
  host: '127.0.0.1:55748',
}, Buffer.from('{"autoPlay":false}')))
check('same-origin POST is accepted', sameOrigin.status === 200, String(sameOrigin.status))

// ── 7. reset, then remove the upload ────────────────────────────────────
settings = json(await call(routes, '/reset', request('POST')))
check('reset restores autoPlay on', settings.autoPlay === true)
check('reset restores loop on', settings.loop === true)
check('reset restores fade mode', settings.fade.mode === 'fade')
check('reset restores fade in 500ms', settings.fade.inMs === 500)
check('reset restores fade out 2000ms', settings.fade.outMs === 2000)
check('reset restores min play 3000ms', settings.minPlayMs.builtin === 3000)
check('reset restores the waiting fade mode', settings.waitFade.mode === 'custom')
check('reset restores the waiting fade durations', settings.waitFade.inMs === 1000 && settings.waitFade.outMs === 2000)
check('reset restores the volume', settings.volume === 0.5, String(settings.volume))
check('reset restores the spectrum', settings.spectrum.enabled === true && settings.spectrum.maxHeightPct === 91,
  `${settings.spectrum.enabled} / ${settings.spectrum.maxHeightPct}`)
check('reset restores the spectrum offset', settings.spectrum.offsetPx === 0, String(settings.spectrum.offsetPx))
check('reset restores the vertical offset', settings.spectrum.offsetYPx === 38, String(settings.spectrum.offsetYPx))
check('reset restores the spectrum colour', settings.spectrum.color === '#383838', settings.spectrum.color)
check('reset turns the follow flag back off', settings.spectrum.followAudio === false)
check('reset restores the spectrum rows', settings.spectrum.bars === 49, String(settings.spectrum.bars))
check('reset restores the bar length', settings.spectrum.barLengthPct === 10, String(settings.spectrum.barLengthPct))
check('reset restores the gradient', settings.spectrum.gradient === true)
check('reset restores the corner radii', settings.spectrum.radiusHead === 3 && settings.spectrum.radiusTail === 3)
check('reset keeps the composer snap on', settings.widget.snapToComposer === true)
check('reset restores the widget opacity ceiling', Math.abs(settings.widget.opacity - 0.4) < 1e-9, String(settings.widget.opacity))
check('reset restores the spectrum amplitude', settings.spectrum.gain === 2, String(settings.spectrum.gain))
check('reset restores the widget size', settings.widget.sizePct === 15, String(settings.widget.sizePct))
check('reset restores the widget speed', settings.widget.speed === 1.5, String(settings.widget.speed))
check('reset returns to the built-in clip', settings.clip === 'builtin', String(settings.clip))
check('reset keeps the uploaded file selectable', settings.custom !== null, JSON.stringify(settings.custom))

settings = json(await call(routes, '/upload', request('DELETE')))
check('delete falls back to the built-in clip', settings.clip === 'builtin')
check('delete clears the clip metadata', settings.custom === null)
check('delete removes the file', !fs.existsSync(path.join(dataRoot, 'uploads', 'clip.wav')))

const afterDelete = await call(routes, '/audio', request('GET'))
check('audio returns the built-in clip again', afterDelete.body.length === 2587924)

// ── 8. widget settings and video routes ─────────────────────────────────
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({
  widget: { enabled: true, sizePct: 999, x: 2, y: -1, flipH: true },
})))))
check('widget enables through a partial patch', settings.widget.enabled === true)
check('widget size clamps to 60%', settings.widget.sizePct === 60, String(settings.widget.sizePct))
check('widget x clamps to 1', settings.widget.x === 1, String(settings.widget.x))
check('widget y clamps to 0', settings.widget.y === 0, String(settings.widget.y))
check('widget flip applies', settings.widget.flipH === true)

settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ widget: { speed: 99 } })))))
check('widget speed clamps to 3x', settings.widget.speed === 3, String(settings.widget.speed))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ widget: { speed: 0.01 } })))))
check('widget speed clamps to 0.25x', settings.widget.speed === 0.25, String(settings.widget.speed))
settings = json(await call(routes, '/settings', request('POST', { 'content-type': 'application/json' }, Buffer.from(JSON.stringify({ widget: { speed: 1.5 } })))))
check('widget speed keeps two decimals', settings.widget.speed === 1.5, String(settings.widget.speed))
check('a partial patch keeps the widget video choice', settings.widget.video === 'builtin')
check('a partial patch keeps the audio clip', settings.clip === 'builtin')

const builtinWidget = await call(routes, '/widget', request('GET'))
check('widget serves the built-in video', builtinWidget.headers['content-type'] === 'video/mp4', String(builtinWidget.headers['content-type']))
check('widget advertises byte ranges', builtinWidget.headers['accept-ranges'] === 'bytes')
check('widget body is an ISO media file', builtinWidget.body.toString('latin1', 4, 8) === 'ftyp', builtinWidget.body.toString('latin1', 0, 12))
check('widget body is small enough to ship', builtinWidget.body.length > 10000 && builtinWidget.body.length < 5 * 1024 * 1024, `${builtinWidget.body.length} bytes`)

const ranged = await call(routes, '/widget', request('GET', { range: 'bytes=0-99' }))
check('range request answers 206', ranged.status === 206, String(ranged.status))
check('range request returns the asked slice', ranged.body.length === 100, String(ranged.body.length))
check('range request reports the range', String(ranged.headers['content-range']).startsWith('bytes 0-99/'), String(ranged.headers['content-range']))

const badRange = await call(routes, '/widget', request('GET', { range: 'bytes=99999999-' }))
check('out-of-range request answers 416', badRange.status === 416, String(badRange.status))

const junkWidget = await call(routes, '/widget-upload', request('POST', {}, Buffer.from('this is not a video')))
check('rejects a non-video widget upload', junkWidget.status === 400, String(junkWidget.status))
check('rejects with unsupported-format', json(junkWidget).error === 'unsupported-format', JSON.stringify(json(junkWidget)))

const fakeMp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom', 'latin1'), Buffer.alloc(2048, 7)])
const uploadedWidget = await call(routes, '/widget-upload', request('POST', { 'x-thinking-sound-name': encodeURIComponent('我的挂件.mp4') }, fakeMp4))
check('accepts a video upload', uploadedWidget.status === 200, String(uploadedWidget.status))
const widgetSettings = json(uploadedWidget).settings
check('upload switches the widget to custom', widgetSettings.widget.video === 'custom')
check('upload records the video name', widgetSettings.widget.custom.name === '我的挂件.mp4', String(widgetSettings.widget.custom && widgetSettings.widget.custom.name))
check('upload keeps the audio settings', widgetSettings.clip === 'builtin' && widgetSettings.widget.enabled === true)

const customWidget = await call(routes, '/widget', request('GET'))
check('widget now serves the upload', customWidget.body.equals(fakeMp4))

const deletedWidget = await call(routes, '/widget-upload', request('DELETE'))
check('deleting the widget falls back to built-in', json(deletedWidget).settings.widget.video === 'builtin')
check('deleting the widget removes the file', !fs.existsSync(path.join(dataRoot, 'uploads', 'widget.mp4')))
check('deleting the widget keeps the audio clip', json(deletedWidget).settings.clip === 'builtin')

// ── 9. diagnostics channel ──────────────────────────────────────────────
const posted = await call(routes, '/diagnostic', request('POST', {}, Buffer.from(JSON.stringify({
  mainId: 'session-test', running: true, waiting: false, action: 'start', audioState: 'running',
}))))
check('diagnostic accepts a record', posted.status === 200, String(posted.status))
const diagnostics = json(await call(routes, '/diagnostic', request('GET')))
check('diagnostic reads the record back', Array.isArray(diagnostics.recent) && diagnostics.recent.some((row) => row.mainId === 'session-test'))
check('diagnostic records the data root', typeof diagnostics.dataRoot === 'string' && diagnostics.dataRoot.length > 0)

// ── 10. a v1 document is migrated to the new widget shape ───────────────
{
  const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-sound-v1-'))
  fs.writeFileSync(path.join(legacyRoot, 'settings.json'), JSON.stringify({
    version: 1,
    autoPlay: true,
    clip: 'builtin',
    loop: true,
    volume: 1,
    minPlayMs: { builtin: 3000, custom: 0 },
    fade: { mode: 'fade', inMs: 500, outMs: 2000 },
    waitFade: { mode: 'follow', inMs: 500, outMs: 2000 },
    pauseOnWaiting: true,
    custom: null,
    widget: { enabled: false, size: 220, x: 0.3, y: 0.5, flipH: false, flipV: false, keyed: true, video: 'builtin', custom: null },
  }), 'utf8')

  const migrated = loadWith(legacyRoot)
  check('migration turns the widget on', migrated.settings.widget.enabled === true)
  check('migration converts the pixel size to a percentage', migrated.settings.widget.sizePct === 24, String(migrated.settings.widget.sizePct))
  check('migration keeps the stored position', Math.abs(migrated.settings.widget.x - 0.3) < 0.001, String(migrated.settings.widget.x))
  check('migration writes version 2 back', migrated.settings.version === 2, String(migrated.settings.version))
  fs.rmSync(legacyRoot, { recursive: true, force: true })
}

// ── report ──────────────────────────────────────────────────────────────
for (const line of results) console.log(line)
console.log(`\nHEADLESS ${JSON.stringify({ failures, passed: results.length - failures, total: results.length, dataRoot })}`)
fs.rmSync(dataRoot, { recursive: true, force: true })
process.exit(failures === 0 ? 0 : 1)
