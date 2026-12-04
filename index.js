/**
 * Host half of Thinking sound.
 *
 * Owns the two things the browser half must not own: the persisted settings
 * document and the audio bytes. The Web page is served from a loopback port
 * that can change between launches and can be loaded by more than one client,
 * so browser storage would silently lose the user's clip; a directory under
 * the DSH home survives both. The browser half only renders controls and plays
 * whatever these routes hand it.
 *
 * Routes (all under {@link ROUTE_BASE}, all same-origin writes only):
 *   GET    /settings     current settings, normalized
 *   POST   /settings     partial patch, returns the saved settings
 *   POST   /reset        defaults for the active clip kind
 *   GET    /audio        the active clip's bytes
 *   POST   /upload       raw MP3/WAV body, becomes the active clip
 *   DELETE /upload       drop the uploaded clip, fall back to the built-in one
 *   POST   /diagnostic   browser-side activity/engine observations
 *   GET    /diagnostic   the recent observations (debug aid, no secrets)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url))
const BUILTIN_CLIP_PATH = path.join(PACKAGE_ROOT, 'assets', 'default.mp3')
const BUILTIN_WIDGET_PATH = path.join(PACKAGE_ROOT, 'assets', 'widget.mp4')
const ROUTE_BASE = '/dsh-thinking-sound'
const UPLOAD_DIRNAME = 'uploads'
const SETTINGS_BASENAME = 'settings.json'
const DIAGNOSTICS_BASENAME = 'diagnostics.json'

/** Accept no browser body larger than this: a clip, not a media library. */
const MAX_BODY_BYTES = 25 * 1024 * 1024
/** The widget clip may be a user's own video, so it gets a larger budget. */
const MAX_WIDGET_BYTES = 40 * 1024 * 1024
const MAX_DIAGNOSTICS = 200

/** The built-in clip is long, so a short turn still gets audible output. */
const BUILTIN_MIN_PLAY_MS = 3000
/** An uploaded clip is the user's own choice of length; never pad it. */
const CUSTOM_MIN_PLAY_MS = 0

const MAX_MIN_PLAY_MS = 600000
const MAX_FADE_MS = 10000

const CLIP_TYPES = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
}

/** Widget clips ship as MP4; an upload may be WebM as well. */
const WIDGET_TYPES = {
  mp4: 'video/mp4',
  webm: 'video/webm',
}

/**
 * The shipped defaults: auto-play on, built-in clip, loop on, fade in 0.5 s,
 * fade out 2 s, pause while the agent waits for the user.
 * @returns {object} a fresh defaults document.
 */
function defaultSettings() {
  return {
    version: 2,
    autoPlay: true,
    clip: 'builtin',
    loop: true,
    volume: 0.5,
    minPlayMs: { builtin: BUILTIN_MIN_PLAY_MS, custom: CUSTOM_MIN_PLAY_MS },
    fade: { mode: 'fade', inMs: 500, outMs: 2000 },
    waitFade: { mode: 'custom', inMs: 1000, outMs: 2000 },
    pauseOnWaiting: true,
    // Whether the sidebar foot shows the plugin's entry beside Settings.
    sidebar: true,
    custom: null,
    spectrum: {
      enabled: true,
      // Vertical span as a share of the conversation column.
      maxHeightPct: 91,
      // Rows and the longest a row may grow (as a share of the window width).
      bars: 49,
      barLengthPct: 10,
      // Nudge from the sidebar's right edge, and up or down the column.
      offsetPx: 0,
      offsetYPx: 38,
      color: '#383838',
      opacity: 0.4,
      // Off by default: the strip stays put and drains when nothing plays.
      followAudio: false,
      // Multiplier on the level, so bars can travel further.
      gain: 2,
      // Fade the far end of the strip (the old "gradient" option).
      softEnd: false,
      // Two-colour gradient along the strip.
      gradient: true,
      gradientDirection: 'middle',
      gradientFrom: '#141414',
      gradientTo: '#5c5c5c',
      // Corner radii of the solid bar: head is the growing end, tail the base.
      radiusHead: 3,
      radiusTail: 3,
    },
    widget: {
      enabled: true,
      // Percentage of the viewport's shorter side: the widget scales with the
      // window instead of being pinned to a pixel size.
      sizePct: 15,
      x: 0.956,
      y: 0.075,
      // Clip aspect (width / height), learned from the video itself.
      aspect: 1,
      // Playback multiplier for the widget clip.
      speed: 1.5,
      flipH: false,
      flipV: false,
      keyed: true,
      video: 'builtin',
      custom: null,
      // Highest opacity the widget may reach.
      opacity: 0.4,
      // Follow the composer's top edge instead of the free position.
      snapToComposer: true,
      snapOffsetX: 783,
      snapOffsetY: -8,
    },
  }
}

/** Widget size bounds, as a percentage of the viewport's shorter side. */
const MIN_WIDGET_PCT = 2
const MAX_WIDGET_PCT = 60
/** The spectrum strip spans this share of the conversation column. */
const MIN_SPECTRUM_PCT = 5
const MAX_SPECTRUM_PCT = 100
/** Row count and bar length of the spectrum strip. */
const MIN_SPECTRUM_BARS = 6
const MAX_SPECTRUM_BARS = 64
const MIN_SPECTRUM_BAR_LENGTH = 1
const MAX_SPECTRUM_BAR_LENGTH = 25
/** Corner radii, step count and vertical/horizontal nudges. */
const MIN_SPECTRUM_RADIUS = 0
const MAX_SPECTRUM_RADIUS = 24
/** Nudge from the sidebar edge, in CSS pixels. */
const MIN_SPECTRUM_OFFSET = -200
const MAX_SPECTRUM_OFFSET = 400
const MIN_SPECTRUM_OFFSET_Y = -400
const MAX_SPECTRUM_OFFSET_Y = 400
/** Spectrum amplitude multiplier: how far a bar may travel. */
const MIN_SPECTRUM_GAIN = 0.3
const MAX_SPECTRUM_GAIN = 3
/** Composer snap offsets, in CSS pixels. */
const MIN_SNAP_OFFSET = -2400
const MAX_SNAP_OFFSET = 2400
/** How the gradient runs across the strip. */
const GRADIENT_DIRECTIONS = ['down', 'up', 'middle']
/** Only six-digit hex colours are stored; anything else falls back to default. */
const COLOR_PATTERN = /^#[0-9a-f]{6}$/

/**
 * Widget playback speed bounds.
 *
 * Browsers accept roughly 0.0625–16, but the clip is 30 fps: below a quarter
 * speed it reads as a slideshow, and above triple speed the motion is gone, so
 * the range is bounded to what actually looks usable.
 */
const MIN_WIDGET_SPEED = 0.25
const MAX_WIDGET_SPEED = 3

/**
 * Clamp a playback speed, keeping two decimals.
 * @param {unknown} value candidate multiplier.
 * @param {number} fallback value used when the candidate is unusable.
 * @returns {number} a speed in range.
 */
/**
 * Clamp to a range and round to two decimals.
 * @param {unknown} value candidate number.
 * @param {number} min lower bound.
 * @param {number} max upper bound.
 * @param {number} fallback value used when the candidate is unusable.
 * @returns {number} the coerced number.
 */
function clampStep(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.round(Math.min(max, Math.max(min, number)) * 100) / 100
}

function clampSpeed(value, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.min(MAX_WIDGET_SPEED, Math.max(MIN_WIDGET_SPEED, Math.round(number * 100) / 100))
}

/**
 * Keep a stored colour usable by the canvas.
 * @param {unknown} value candidate `#rrggbb` string.
 * @param {string} fallback the default colour.
 * @returns {string} a six-digit lowercase hex colour.
 */
function normalizeColor(value, fallback) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim().toLowerCase()
  return COLOR_PATTERN.test(trimmed) ? trimmed : fallback
}

/**
 * Convert a legacy pixel size into the percentage the new shape stores.
 * @param {unknown} legacySize former `widget.size` in CSS pixels.
 * @returns {number} percentage of the viewport's shorter side, defaulting to 22.
 */
function base2Percent(legacySize) {
  const pixels = typeof legacySize === 'number' ? legacySize : Number(legacySize)
  if (!Number.isFinite(pixels) || pixels <= 0) return 22
  // A 900px-tall window is the reference; the percentage stays a sensible
  // starting point on other sizes and the user can adjust it.
  return Math.min(MAX_WIDGET_PCT, Math.max(MIN_WIDGET_PCT, Math.round((pixels / 900) * 100)))
}

/**
 * Clamp one position fraction into the viewport-safe range.
 * @param {unknown} value candidate.
 * @param {number} fallback value used when the candidate is unusable.
 * @returns {number} a finite fraction in 0..1.
 */
function clampFraction(value, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(1, Math.max(0, number))
}

/**
 * Clamp one numeric field into range, ignoring non-finite input.
 * @param {unknown} value candidate.
 * @param {number} min lower bound.
 * @param {number} max upper bound.
 * @param {number} fallback value used when the candidate is unusable.
 * @returns {number} a finite in-range number.
 */
function clampNumber(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/**
 * Coerce a candidate settings document into the stored shape, clamping every
 * numeric field so a hand-edited or stale file cannot break playback.
 * @param {unknown} input candidate document.
 * @param {object | null} customClip uploaded-clip metadata that exists on disk.
 * @param {object | null} customWidget uploaded widget-video metadata, if any.
 * @returns {object} a normalized settings document.
 */
function normalizeSettings(input, customClip, customWidget) {
  const base = defaultSettings()
  const source = input !== null && typeof input === 'object' ? input : {}
  const fadeIn = source.fade !== null && typeof source.fade === 'object' ? source.fade : {}
  const waitFade = source.waitFade !== null && typeof source.waitFade === 'object' ? source.waitFade : {}
  const minPlay = source.minPlayMs !== null && typeof source.minPlayMs === 'object' ? source.minPlayMs : {}
  const widget = source.widget !== null && typeof source.widget === 'object' ? source.widget : {}
  const spectrum = source.spectrum !== null && typeof source.spectrum === 'object' ? source.spectrum : {}
  const clip = source.clip === 'custom' && customClip !== null ? 'custom' : 'builtin'
  return {
    version: 2,
    autoPlay: typeof source.autoPlay === 'boolean' ? source.autoPlay : base.autoPlay,
    clip,
    loop: typeof source.loop === 'boolean' ? source.loop : base.loop,
    // Volume is a 0..1 fraction, so it must not go through the rounding clamp:
    // rounding turned every value below half into silence and the rest into full.
    volume: clampFraction(source.volume, base.volume),
    minPlayMs: {
      builtin: clampNumber(minPlay.builtin, 0, MAX_MIN_PLAY_MS, BUILTIN_MIN_PLAY_MS),
      custom: clampNumber(minPlay.custom, 0, MAX_MIN_PLAY_MS, CUSTOM_MIN_PLAY_MS),
    },
    fade: {
      mode: fadeIn.mode === 'cut' ? 'cut' : 'fade',
      inMs: clampNumber(fadeIn.inMs, 0, MAX_FADE_MS, base.fade.inMs),
      outMs: clampNumber(fadeIn.outMs, 0, MAX_FADE_MS, base.fade.outMs),
    },
    waitFade: {
      mode: waitFade.mode === 'custom' ? 'custom' : 'follow',
      inMs: clampNumber(waitFade.inMs, 0, MAX_FADE_MS, base.waitFade.inMs),
      outMs: clampNumber(waitFade.outMs, 0, MAX_FADE_MS, base.waitFade.outMs),
    },
    pauseOnWaiting: typeof source.pauseOnWaiting === 'boolean' ? source.pauseOnWaiting : base.pauseOnWaiting,
    sidebar: typeof source.sidebar === 'boolean' ? source.sidebar : base.sidebar,
    custom: customClip,
    spectrum: {
      enabled: typeof spectrum.enabled === 'boolean' ? spectrum.enabled : base.spectrum.enabled,
      maxHeightPct: clampNumber(spectrum.maxHeightPct, MIN_SPECTRUM_PCT, MAX_SPECTRUM_PCT, base.spectrum.maxHeightPct),
      offsetPx: clampNumber(spectrum.offsetPx, MIN_SPECTRUM_OFFSET, MAX_SPECTRUM_OFFSET, base.spectrum.offsetPx),
      offsetYPx: clampNumber(spectrum.offsetYPx, MIN_SPECTRUM_OFFSET_Y, MAX_SPECTRUM_OFFSET_Y, base.spectrum.offsetYPx),
      bars: clampNumber(spectrum.bars, MIN_SPECTRUM_BARS, MAX_SPECTRUM_BARS, base.spectrum.bars),
      // Bar length is a share of the window width, so the strip scales with it.
      barLengthPct: clampNumber(spectrum.barLengthPct, MIN_SPECTRUM_BAR_LENGTH, MAX_SPECTRUM_BAR_LENGTH, base.spectrum.barLengthPct),
      color: normalizeColor(spectrum.color, base.spectrum.color),
      // Opacity is a fraction, so it must not be rounded to 0 or 1.
      opacity: clampFraction(spectrum.opacity, base.spectrum.opacity),
      followAudio: spectrum.followAudio === true,
      gain: clampStep(spectrum.gain, MIN_SPECTRUM_GAIN, MAX_SPECTRUM_GAIN, base.spectrum.gain),
      softEnd: spectrum.softEnd === true,
      gradient: spectrum.gradient === true,
      gradientDirection: GRADIENT_DIRECTIONS.includes(spectrum.gradientDirection)
        ? spectrum.gradientDirection
        : base.spectrum.gradientDirection,
      gradientFrom: normalizeColor(spectrum.gradientFrom, base.spectrum.gradientFrom),
      gradientTo: normalizeColor(spectrum.gradientTo, base.spectrum.gradientTo),
      radiusHead: clampNumber(spectrum.radiusHead, MIN_SPECTRUM_RADIUS, MAX_SPECTRUM_RADIUS, base.spectrum.radiusHead),
      radiusTail: clampNumber(spectrum.radiusTail, MIN_SPECTRUM_RADIUS, MAX_SPECTRUM_RADIUS, base.spectrum.radiusTail),
    },
    widget: {
      enabled: typeof widget.enabled === 'boolean' ? widget.enabled : base.widget.enabled,
      sizePct: clampNumber(widget.sizePct, MIN_WIDGET_PCT, MAX_WIDGET_PCT, base.widget.sizePct),
      x: clampFraction(widget.x, base.widget.x),
      y: clampFraction(widget.y, base.widget.y),
      aspect: Math.min(5, Math.max(0.2, typeof widget.aspect === 'number' && Number.isFinite(widget.aspect) ? widget.aspect : base.widget.aspect)),
      speed: clampSpeed(widget.speed, base.widget.speed),
      flipH: widget.flipH === true,
      flipV: widget.flipV === true,
      keyed: widget.keyed !== false,
      video: widget.video === 'custom' && customWidget !== null ? 'custom' : 'builtin',
      custom: customWidget,
      // A ceiling on the widget's own fade, so it can be made subtle.
      opacity: clampFraction(widget.opacity, base.widget.opacity),
      snapToComposer: widget.snapToComposer === true,
      snapOffsetX: clampNumber(widget.snapOffsetX, MIN_SNAP_OFFSET, MAX_SNAP_OFFSET, base.widget.snapOffsetX),
      snapOffsetY: clampNumber(widget.snapOffsetY, MIN_SNAP_OFFSET, MAX_SNAP_OFFSET, base.widget.snapOffsetY),
    },
  }
}

/**
 * Pick a writable per-user data directory.
 *
 * `config.dataRoot` wins so a deployment can redirect it; otherwise the DSH
 * home is derived from the environment the profile launch already exports,
 * with the OS home as the last resort.
 * @param {object | undefined} config the row's configuration.
 * @returns {string} an existing, writable directory.
 */
function resolveDataRoot(config) {
  /** @type {string[]} */
  const candidates = []
  if (config !== undefined && config !== null && typeof config.dataRoot === 'string' && config.dataRoot.trim() !== '') {
    candidates.push(path.resolve(config.dataRoot))
  }
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : undefined
  if (home !== undefined) candidates.push(path.join(home, 'thinking-sound'))
  const profile = process.env.DSH_PROFILE_DIR
  if (typeof profile === 'string' && profile !== '') {
    candidates.push(path.join(path.dirname(path.dirname(profile)), 'thinking-sound'))
  }
  candidates.push(path.join(os.homedir(), '.dsh', 'thinking-sound'))
  for (const directory of candidates) {
    try {
      fs.mkdirSync(directory, { recursive: true })
      fs.accessSync(directory, fs.constants.W_OK)
      return directory
    } catch {
      // Try the next candidate; a read-only home must not fail activation.
    }
  }
  throw new Error('thinking-sound: no writable data directory; set config.dataRoot in the profile patch')
}

/**
 * Detect the clip format from its leading bytes rather than trusting a name.
 * @param {Buffer} bytes candidate payload.
 * @returns {'mp3' | 'wav' | null} the detected format.
 */
function detectClipFormat(bytes) {
  if (bytes.length >= 12
    && bytes.toString('latin1', 0, 4) === 'RIFF'
    && bytes.toString('latin1', 8, 12) === 'WAVE') return 'wav'
  if (bytes.length >= 3 && bytes.toString('latin1', 0, 3) === 'ID3') return 'mp3'
  // A bare MPEG audio frame: 11 set sync bits, then a Layer III/II/I bit pair.
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0x00) return 'mp3'
  return null
}

/**
 * Detect a widget video's container from its leading bytes.
 *
 * An ISO base media file (MP4/MOV) carries an `ftyp` box at offset 4; a WebM or
 * Matroska file starts with the EBML magic. The name is not trusted.
 * @param {Buffer} bytes candidate payload.
 * @returns {'mp4' | 'webm' | null} the detected format.
 */
function detectVideoFormat(bytes) {
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') return 'mp4'
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm'
  return null
}

/**
 * Keep only a display-safe base name from a caller-supplied file name.
 * @param {unknown} raw file name from a header or query.
 * @returns {string} a short display name.
 */
function displayName(raw) {
  const text = typeof raw === 'string' ? raw : ''
  const base = path.basename(text.replace(/\\/g, '/')).trim()
  return base === '' ? 'uploaded clip' : base.slice(0, 120)
}

/**
 * Write a file so a crash leaves either the old or the new content.
 * @param {string} target destination file.
 * @param {Buffer | string} content payload.
 */
function writeAtomic(target, content) {
  const temporary = `${target}.${process.pid}.tmp`
  fs.writeFileSync(temporary, content)
  fs.renameSync(temporary, target)
}

/**
 * Read a request body fully, refusing anything above the clip budget.
 * @param {import('node:http').IncomingMessage} request the request.
 * @param {number} limit maximum accepted bytes.
 * @returns {Promise<Buffer>} the body.
 */
async function readBody(request, limit) {
  /** @type {Buffer[]} */
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error('body too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

/**
 * Reject a state-changing request that did not come from this page's origin.
 *
 * `webServer` offers no access check for a named route — the handler receives a
 * raw request — so the check has to happen here. The host does offer
 * `getOrigin()`, its own canonical origin, which beats comparing against the
 * request's `Host` header: that header is attacker-controlled, a value the host
 * computes is not.
 *
 *   - `Sec-Fetch-Site` must be absent or name this page, never another site;
 *   - a write must carry an `Origin`, and it must equal the host's own origin.
 *     A browser always sends `Origin` on a non-GET request, so requiring it
 *     costs nothing real and refuses everything that is not a page on this
 *     server: a local process, a leaked port on the LAN, a form on another site;
 *   - `Origin: null` (sandboxed frame, some file:// pages) is refused outright.
 *
 * Reads stay open: a GET has no side effect here, and the browser's same-origin
 * policy already stops another page from reading the response.
 * @param {import('node:http').IncomingMessage} request the request.
 * @param {string | null} expectedOrigin the host's canonical origin, when known.
 * @returns {string | null} the rejection reason, or null when allowed.
 */
function rejectForeignWrite(request, expectedOrigin) {
  const site = request.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return 'cross-site request rejected'
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin === '' || origin === 'null') {
    return 'writes must come from this page (same-origin Origin header required)'
  }
  if (expectedOrigin !== null) {
    return origin === expectedOrigin ? null : 'cross-origin request rejected'
  }
  // Before the listener names its origin there is nothing better to compare
  // against than the request's own Host header; keep that as the fallback.
  try {
    return new URL(origin).host === request.headers.host ? null : 'cross-origin request rejected'
  } catch {
    return 'malformed origin rejected'
  }
}

/**
 * @param {import('node:http').ServerResponse} response the response.
 * @param {number} status HTTP status.
 * @param {unknown} value JSON-serializable payload.
 * @param {Record<string, string>} [headers] extra headers.
 */
function sendJson(response, status, value, headers = {}) {
  const body = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8')
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    ...headers,
  })
  response.end(body)
}

/**
 * @param {import('node:http').ServerResponse} response the response.
 * @param {number} status HTTP status.
 * @param {Buffer} body payload.
 * @param {Record<string, string>} headers response headers.
 */
function sendBytes(response, status, body, headers) {
  response.writeHead(status, { ...headers, 'content-length': String(body.length) })
  response.end(body)
}

/**
 * Write a media body, honouring a single `Range` request.
 *
 * A `<video>` element asks for byte ranges; answering only 200 makes seeking
 * and looping unreliable in some browsers, so ranges are served properly.
 * @param {import('node:http').IncomingMessage} request the request.
 * @param {import('node:http').ServerResponse} response the response.
 * @param {Buffer} body complete payload.
 * @param {string} mime media type.
 * @param {string} etag validator.
 * @param {boolean} headOnly answer headers without a body.
 */
function sendMedia(request, response, body, mime, etag, headOnly) {
  const total = body.length
  const common = {
    'content-type': mime,
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
    etag,
  }
  const header = request.headers.range
  if (typeof header === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
    if (match !== null) {
      const rawStart = match[1]
      const rawEnd = match[2]
      let start
      let end
      if (rawStart === '') {
        const suffix = Number(rawEnd)
        if (!Number.isFinite(suffix) || suffix <= 0) {
          response.writeHead(416, { ...common, 'content-range': `bytes */${total}` })
          response.end()
          return
        }
        start = Math.max(0, total - suffix)
        end = total - 1
      } else {
        start = Number(rawStart)
        end = rawEnd === '' ? total - 1 : Number(rawEnd)
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
        response.writeHead(416, { ...common, 'content-range': `bytes */${total}` })
        response.end()
        return
      }
      const boundedEnd = Math.min(end, total - 1)
      const chunk = body.subarray(start, boundedEnd + 1)
      response.writeHead(206, {
        ...common,
        'content-range': `bytes ${start}-${boundedEnd}/${total}`,
        'content-length': String(chunk.length),
      })
      response.end(headOnly ? undefined : chunk)
      return
    }
  }
  response.writeHead(200, { ...common, 'content-length': String(total) })
  response.end(headOnly ? undefined : body)
}

/**
 * Host-side state and route registration for one activation.
 * @param {import('@deepseek-ai/cordis').Context} ctx owning context.
 * @param {object | undefined} config the row's configuration.
 */
export function apply(ctx, config) {
  const dataRoot = resolveDataRoot(config)
  const uploadDir = path.join(dataRoot, UPLOAD_DIRNAME)
  const settingsPath = path.join(dataRoot, SETTINGS_BASENAME)
  const diagnosticsPath = path.join(dataRoot, DIAGNOSTICS_BASENAME)
  fs.mkdirSync(uploadDir, { recursive: true })

  /**
   * Locate the uploaded clip on disk, if the settings claim one exists.
   * @returns {{ ext: 'mp3' | 'wav', file: string, size: number, mtimeMs: number } | null} clip facts.
   */
  function findCustomClip() {
    for (const ext of Object.keys(CLIP_TYPES)) {
      const file = path.join(uploadDir, `clip.${ext}`)
      try {
        const stat = fs.statSync(file)
        if (stat.isFile() && stat.size > 0) return { ext, file, size: stat.size, mtimeMs: stat.mtimeMs }
      } catch {
        // Absent formats are simply not the active clip.
      }
    }
    return null
  }

  /**
   * Describe the uploaded clip for the settings document.
   * @param {'mp3' | 'wav'} ext detected format.
   * @param {string} name original file name.
   * @param {number} size payload size.
   * @returns {object} the stored metadata.
   */
  function customMeta(ext, name, size) {
    return { name, ext, size, mime: CLIP_TYPES[ext], savedAt: new Date().toISOString() }
  }

  /**
   * Locate the uploaded widget video on disk.
   * @returns {{ ext: 'mp4' | 'webm', file: string, size: number, mtimeMs: number } | null} video facts.
   */
  function findCustomWidget() {
    for (const ext of Object.keys(WIDGET_TYPES)) {
      const file = path.join(uploadDir, `widget.${ext}`)
      try {
        const stat = fs.statSync(file)
        if (stat.isFile() && stat.size > 0) return { ext, file, size: stat.size, mtimeMs: stat.mtimeMs }
      } catch {
        // Absent formats are simply not the active video.
      }
    }
    return null
  }

  /**
   * Describe the uploaded widget video for the settings document.
   * @param {'mp4' | 'webm'} ext detected format.
   * @param {string} name original file name.
   * @param {number} size payload size.
   * @returns {object} the stored metadata.
   */
  function widgetMeta(ext, name, size) {
    return { name, ext, size, mime: WIDGET_TYPES[ext], savedAt: new Date().toISOString() }
  }

  /**
   * Current widget-video metadata, read from disk each time so a replaced file
   * is described by its real size rather than a stale record.
   * @returns {object | null} the metadata the settings should carry.
   */
  function currentWidgetMeta() {
    const found = findCustomWidget()
    if (found === null) return null
    const previous = settings !== undefined && settings.widget !== null && settings.widget !== undefined
      ? settings.widget.custom
      : null
    const name = previous !== null && previous !== undefined && typeof previous.name === 'string'
      ? displayName(previous.name)
      : 'uploaded video'
    return widgetMeta(found.ext, name, found.size)
  }

  /**
   * Read the persisted settings, migrating anything missing or stale.
   * @returns {object} the normalized settings.
   */
  function loadSettings() {
    let stored
    try {
      stored = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    } catch {
      stored = defaultSettings()
    }
    // v1 shipped the widget hidden and sized in pixels. The new shape shows it
    // by default and sizes it relative to the viewport, so a stored v1 document
    // is migrated once instead of keeping the old defaults forever.
    if (stored !== null && typeof stored === 'object' && (typeof stored.version !== 'number' || stored.version < 2)) {
      const previousWidget = stored.widget !== null && typeof stored.widget === 'object' ? stored.widget : {}
      stored = {
        ...stored,
        version: 2,
        widget: { ...previousWidget, enabled: true, sizePct: base2Percent(previousWidget.size) },
      }
    }
    const clip = findCustomClip()
    const previous = stored !== null && typeof stored === 'object' ? stored.custom : null
    const custom = clip === null ? null : customMeta(
      clip.ext,
      previous !== null && typeof previous === 'object' ? displayName(previous.name) : 'uploaded clip',
      clip.size,
    )
    const video = findCustomWidget()
    const storedWidget = stored !== null && typeof stored === 'object' && stored.widget !== null && typeof stored.widget === 'object'
      ? stored.widget.custom
      : null
    const customWidget = video === null ? null : widgetMeta(
      video.ext,
      storedWidget !== null && typeof storedWidget === 'object' ? displayName(storedWidget.name) : 'uploaded video',
      video.size,
    )
    const settings = normalizeSettings(stored, custom, customWidget)
    try {
      writeAtomic(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
    } catch (error) {
      ctx.logger?.warn(`thinking-sound: could not persist normalized settings: ${String(error)}`)
    }
    return settings
  }

  let settings = loadSettings()

  /**
   * Record which build of this file the running process actually loaded.
   *
   * The Host half is only re-read on a process restart, while the browser half
   * hot-replaces itself, so an edit can be on disk yet not in effect. Writing the
   * digest of the loaded file makes that difference readable from disk: compare
   * `build` here with the digest of index.js on disk.
   */
  try {
    const selfPath = fileURLToPath(import.meta.url)
    const build = createHash('sha256').update(fs.readFileSync(selfPath)).digest('hex').slice(0, 12)
    writeAtomic(path.join(dataRoot, 'host-state.json'), `${JSON.stringify({
      build,
      loadedAt: new Date().toISOString(),
    }, null, 2)}\n`)
  } catch (error) {
    ctx.logger?.warn(`thinking-sound: could not record the loaded build: ${String(error)}`)
  }

  /**
   * Persist the current settings.
   * @returns {boolean} whether the write succeeded.
   */
  function persist() {
    try {
      writeAtomic(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
      return true
    } catch (error) {
      ctx.logger?.warn(`thinking-sound: could not save settings: ${String(error)}`)
      return false
    }
  }

  /** @type {object[]} */
  let diagnostics = []
  try {
    const stored = JSON.parse(fs.readFileSync(diagnosticsPath, 'utf8'))
    if (Array.isArray(stored)) diagnostics = stored.slice(-MAX_DIAGNOSTICS)
  } catch {
    diagnostics = []
  }
  let diagnosticsDirty = false
  /**
   * Persist observations at most once per tick, keeping the tail.
   */
  function flushDiagnostics() {
    if (!diagnosticsDirty) return
    diagnosticsDirty = false
    try {
      writeAtomic(diagnosticsPath, JSON.stringify(diagnostics.slice(-MAX_DIAGNOSTICS)))
    } catch {
      // Diagnostics are a debug aid; losing them must never affect playback.
    }
  }
  const flushTimer = setInterval(flushDiagnostics, 2000)
  flushTimer.unref?.()

  /**
   * Resolve the bytes of the active clip, falling back to the built-in one.
   * @returns {{ body: Buffer, mime: string, etag: string, kind: 'builtin' | 'custom' }} the clip.
   */
  function activeClip() {
    if (settings.clip === 'custom') {
      const clip = findCustomClip()
      if (clip !== null) {
        return {
          body: fs.readFileSync(clip.file),
          mime: CLIP_TYPES[clip.ext],
          etag: `"${clip.ext}-${clip.size}-${Math.round(clip.mtimeMs)}"`,
          kind: 'custom',
        }
      }
      settings = normalizeSettings({ ...settings, clip: 'builtin' }, null, currentWidgetMeta())
      persist()
    }
    const stat = fs.statSync(BUILTIN_CLIP_PATH)
    return {
      body: fs.readFileSync(BUILTIN_CLIP_PATH),
      mime: CLIP_TYPES.mp3,
      etag: `"builtin-${stat.size}-${Math.round(stat.mtimeMs)}"`,
      kind: 'builtin',
    }
  }

  /**
   * Audio-clip metadata for the file currently on disk.
   * @returns {object | null} the metadata the settings should carry.
   */
  function currentClipMeta() {
    const found = findCustomClip()
    if (found === null) return null
    const previous = settings !== undefined && settings.custom !== null && settings.custom !== undefined
      ? settings.custom.name
      : null
    return customMeta(found.ext, previous === null ? 'uploaded clip' : displayName(previous), found.size)
  }

  /**
   * Resolve the bytes of the active widget video, falling back to the built-in
   * clip if the uploaded file vanished.
   * @returns {{ body: Buffer, mime: string, etag: string, kind: 'builtin' | 'custom' }} the video.
   */
  function activeWidget() {
    if (settings.widget !== null && settings.widget !== undefined && settings.widget.video === 'custom') {
      const found = findCustomWidget()
      if (found !== null) {
        return {
          body: fs.readFileSync(found.file),
          mime: WIDGET_TYPES[found.ext],
          etag: `"widget-${found.ext}-${found.size}-${Math.round(found.mtimeMs)}"`,
          kind: 'custom',
        }
      }
      settings = normalizeSettings(
        { ...settings, widget: { ...settings.widget, video: 'builtin' } },
        currentClipMeta(),
        null,
      )
      persist()
    }
    const stat = fs.statSync(BUILTIN_WIDGET_PATH)
    return {
      body: fs.readFileSync(BUILTIN_WIDGET_PATH),
      mime: WIDGET_TYPES.mp4,
      etag: `"widget-builtin-${stat.size}-${Math.round(stat.mtimeMs)}"`,
      kind: 'builtin',
    }
  }

  ctx.effect(() => () => {
    clearInterval(flushTimer)
    flushDiagnostics()
  })
  ctx.inject(['webServer'], (scoped) => {
    /** @type {Array<() => void>} */
    const disposers = []

    /**
     * Register one exact route and keep its disposer.
     * @param {string} suffix path below {@link ROUTE_BASE}.
     * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => unknown} handler route body.
     */
    function route(suffix, handler) {
      disposers.push(scoped.webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}${suffix}`,
        handler: async (request, response) => {
          try {
            await handler(request, response)
          } catch (error) {
            const message = String(error && error.message ? error.message : error)
            if (response.headersSent) {
              response.end()
            } else if (message === 'body too large') {
              sendJson(response, 413, { error: 'payload-too-large', message: 'Clips are limited to 25 MB' })
            } else {
              sendJson(response, 500, { error: 'thinking-sound', message })
            }
          }
        },
      }))
    }

    /** The host's canonical origin, resolved once the listener is bound. */
    let expectedOrigin
    function hostOrigin() {
      if (expectedOrigin !== undefined) return expectedOrigin
      try {
        const value = scoped.webServer.getOrigin()
        expectedOrigin = typeof value === 'string' && value !== '' ? value : null
      } catch {
        // Before `listen` binds a port the host cannot name its origin; fall back
        // to the Host comparison rather than refusing every write.
        expectedOrigin = null
      }
      return expectedOrigin
    }

    /**
     * Answer a write request whose origin check failed.
     * @param {import('node:http').IncomingMessage} request the request.
     * @param {import('node:http').ServerResponse} response the response.
     * @returns {boolean} whether the request was rejected.
     */
    function rejected(request, response) {
      const reason = rejectForeignWrite(request, hostOrigin())
      if (reason === null) return false
      sendJson(response, 403, { error: 'forbidden', message: reason })
      return true
    }

    route('/settings', async (request, response) => {
      if (request.method === 'GET') {
        sendJson(response, 200, settings)
        return
      }
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'method-not-allowed' }, { allow: 'GET, POST' })
        return
      }
      if (rejected(request, response)) return
      const body = await readBody(request, 64 * 1024)
      let patch
      try {
        patch = JSON.parse(body.toString('utf8') || '{}')
      } catch {
        sendJson(response, 400, { error: 'invalid-json' })
        return
      }
      if (patch === null || typeof patch !== 'object') {
        sendJson(response, 400, { error: 'invalid-settings' })
        return
      }
      // Keep the exact value the browser sent, so a value that arrives right and
      // gets stored wrong (or the reverse) can be told apart from disk.
      if (patch.volume !== undefined) {
        try {
          writeAtomic(path.join(dataRoot, 'last-save.json'), `${JSON.stringify({
            at: new Date().toISOString(),
            volume: patch.volume,
          }, null, 2)}\n`)
        } catch {
          // Diagnostics only; never fail a save over it.
        }
      }
      const merged = {
        ...settings,
        ...patch,
        minPlayMs: { ...settings.minPlayMs, ...(patch.minPlayMs ?? {}) },
        fade: { ...settings.fade, ...(patch.fade ?? {}) },
        waitFade: { ...settings.waitFade, ...(patch.waitFade ?? {}) },
        // A drag sends only the position, so the widget merges instead of
        // replacing the size, flips and video choice along with it.
        widget: { ...settings.widget, ...(patch.widget ?? {}) },
        // Same for the spectrum: a colour change must not reset the height.
        spectrum: { ...settings.spectrum, ...(patch.spectrum ?? {}) },
      }
      const clip = findCustomClip()
      const custom = clip === null ? null : customMeta(clip.ext, settings.custom?.name ?? 'uploaded clip', clip.size)
      settings = normalizeSettings(merged, custom, currentWidgetMeta())
      const saved = persist()
      sendJson(response, saved ? 200 : 500, saved ? settings : { error: 'save-failed', settings })
    })

    route('/reset', async (request, response) => {
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'method-not-allowed' }, { allow: 'POST' })
        return
      }
      if (rejected(request, response)) return
      const clip = findCustomClip()
      const custom = clip === null ? null : customMeta(clip.ext, settings.custom?.name ?? 'uploaded clip', clip.size)
      settings = normalizeSettings(defaultSettings(), custom, currentWidgetMeta())
      const saved = persist()
      sendJson(response, saved ? 200 : 500, saved ? settings : { error: 'save-failed', settings })
    })

    route('/audio', async (request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
        return
      }
      const clip = activeClip()
      const headers = {
        'content-type': clip.mime,
        'cache-control': 'no-cache',
        etag: clip.etag,
        'x-thinking-sound-clip': clip.kind,
      }
      if (request.method === 'HEAD') {
        response.writeHead(200, { ...headers, 'content-length': String(clip.body.length) })
        response.end()
        return
      }
      if (request.headers['if-none-match'] === clip.etag) {
        response.writeHead(304, { 'cache-control': 'no-cache', etag: clip.etag })
        response.end()
        return
      }
      sendBytes(response, 200, clip.body, headers)
    })

    route('/upload', async (request, response) => {
      if (request.method === 'DELETE') {
        if (rejected(request, response)) return
        for (const ext of Object.keys(CLIP_TYPES)) {
          try {
            fs.rmSync(path.join(uploadDir, `clip.${ext}`), { force: true })
          } catch {
            // A clip that is already gone needs no cleanup.
          }
        }
        settings = normalizeSettings({ ...settings, clip: 'builtin' }, null, currentWidgetMeta())
        const saved = persist()
        sendJson(response, saved ? 200 : 500, saved ? settings : { error: 'save-failed', settings })
        return
      }
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'method-not-allowed' }, { allow: 'POST, DELETE' })
        return
      }
      if (rejected(request, response)) return
      const body = await readBody(request, MAX_BODY_BYTES)
      if (body.length === 0) {
        sendJson(response, 400, { error: 'empty-body' })
        return
      }
      const format = detectClipFormat(body)
      if (format === null) {
        sendJson(response, 400, {
          error: 'unsupported-format',
          message: 'Only MP3 and WAV clips are accepted (detected from the file bytes, not the name)',
        })
        return
      }
      const nameHeader = request.headers['x-thinking-sound-name']
      let decodedName = ''
      if (typeof nameHeader === 'string') {
        try {
          decodedName = decodeURIComponent(nameHeader)
        } catch {
          decodedName = nameHeader
        }
      }
      const name = displayName(decodedName)
      for (const ext of Object.keys(CLIP_TYPES)) {
        if (ext === format) continue
        try {
          fs.rmSync(path.join(uploadDir, `clip.${ext}`), { force: true })
        } catch {
          // No previous clip of the other format.
        }
      }
      const target = path.join(uploadDir, `clip.${format}`)
      writeAtomic(target, body)
      const custom = customMeta(format, name, body.length)
      settings = normalizeSettings({ ...settings, clip: 'custom', custom }, custom, currentWidgetMeta())
      const saved = persist()
      sendJson(response, saved ? 200 : 500, saved ? settings : { error: 'save-failed', settings })
    })

    route('/widget', async (request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
        return
      }
      const video = activeWidget()
      sendMedia(request, response, video.body, video.mime, video.etag, request.method === 'HEAD')
    })

    route('/widget-upload', async (request, response) => {
      if (request.method === 'DELETE') {
        if (rejected(request, response)) return
        for (const ext of Object.keys(WIDGET_TYPES)) {
          try {
            fs.rmSync(path.join(uploadDir, `widget.${ext}`), { force: true })
          } catch {
            // A video that is already gone needs no cleanup.
          }
        }
        settings = normalizeSettings(
          { ...settings, widget: { ...settings.widget, video: 'builtin' } },
          currentClipMeta(),
          null,
        )
        const saved = persist()
        sendJson(response, saved ? 200 : 500, saved ? { settings } : { error: 'save-failed', settings })
        return
      }
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'method-not-allowed' }, { allow: 'POST, DELETE' })
        return
      }
      if (rejected(request, response)) return
      const body = await readBody(request, MAX_WIDGET_BYTES)
      if (body.length === 0) {
        sendJson(response, 400, { error: 'empty-body' })
        return
      }
      const format = detectVideoFormat(body)
      if (format === null) {
        sendJson(response, 400, {
          error: 'unsupported-format',
          message: 'Only MP4/MOV and WebM videos are accepted (detected from the file bytes)',
        })
        return
      }
      const nameHeader = request.headers['x-thinking-sound-name']
      let decodedName = ''
      if (typeof nameHeader === 'string') {
        try {
          decodedName = decodeURIComponent(nameHeader)
        } catch {
          decodedName = nameHeader
        }
      }
      for (const ext of Object.keys(WIDGET_TYPES)) {
        if (ext === format) continue
        try {
          fs.rmSync(path.join(uploadDir, `widget.${ext}`), { force: true })
        } catch {
          // No previous video of the other format.
        }
      }
      writeAtomic(path.join(uploadDir, `widget.${format}`), body)
      const custom = widgetMeta(format, displayName(decodedName), body.length)
      settings = normalizeSettings(
        { ...settings, widget: { ...settings.widget, video: 'custom' } },
        currentClipMeta(),
        custom,
      )
      const saved = persist()
      sendJson(response, saved ? 200 : 500, saved ? { settings } : { error: 'save-failed', settings })
    })

    route('/diagnostic', async (request, response) => {
      if (request.method === 'GET') {
        sendJson(response, 200, { dataRoot, clipKind: settings.clip, recent: diagnostics.slice(-40) })
        return
      }
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'method-not-allowed' }, { allow: 'GET, POST' })
        return
      }
      if (rejected(request, response)) return
      const body = await readBody(request, 8 * 1024)
      let record
      try {
        record = JSON.parse(body.toString('utf8') || '{}')
      } catch {
        sendJson(response, 400, { error: 'invalid-json' })
        return
      }
      if (record === null || typeof record !== 'object') {
        sendJson(response, 400, { error: 'invalid-record' })
        return
      }
      diagnostics.push({
        at: new Date().toISOString(),
        mainId: typeof record.mainId === 'string' ? record.mainId.slice(0, 64) : '',
        running: record.running === true,
        waiting: record.waiting === true,
        action: typeof record.action === 'string' ? record.action.slice(0, 48) : '',
        audioState: typeof record.audioState === 'string' ? record.audioState.slice(0, 24) : '',
        instance: typeof record.instance === 'string' ? record.instance.slice(0, 16) : '',
      })
      if (diagnostics.length > MAX_DIAGNOSTICS) diagnostics = diagnostics.slice(-MAX_DIAGNOSTICS)
      diagnosticsDirty = true
      sendJson(response, 200, { ok: true })
    })

    scoped.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // A route already gone needs no second removal.
        }
      }
    })
  })
}
