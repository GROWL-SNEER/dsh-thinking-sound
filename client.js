/**
 * Browser half of Thinking sound.
 *
 * Three pieces live here:
 *
 *  - a settings mirror that reads and writes the Host document over the
 *    plugin's own routes, so the clip and its settings survive a restart even
 *    though the Web page origin can change;
 *  - an audio engine on Web Audio (AudioContext -> GainNode -> BufferSource)
 *    because gain automation is what makes a real fade in/out possible;
 *  - two slot entries: an invisible tracker in `shell.overlay` that watches the
 *    open Session's run state, and the configuration section on the bundle's
 *    page in the Plugins panel.
 *
 * The tracker sits in a root-scoped slot on purpose: a Session-scoped host such
 * as the composer unmounts when another main panel opens, which would cut the
 * sound in the middle of a turn.
 */
window.__ModuleLoader__.load({
  id: 'dsh-thinking-sound',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { Fragment, useCallback, useEffect, useRef, useState } = React

    const NS = 'thinkingSound'
    const BASE = '/dsh-thinking-sound'
    const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
    /** Window slot holding the conversation anchor, shared across generations. */
    const ANCHOR_KEY = '__dshThinkingSoundAnchor'
    /**
     * How long the conversation may be absent before playback is released.
     *
     * Switching Sessions, opening a dialog or swapping the main panel all unmount
     * and remount the composer subtree for a moment. Stopping on the first frame
     * of absence would cut the clip during a switch between two working Sessions,
     * so the anchor waits out this window before it reports the view as gone.
     */
    const CONVERSATION_GRACE_MS = 450
    /** Window slot holding the live engine, shared across module generations. */
    const ENGINE_KEY = '__dshThinkingSoundEngine'
    /** Where a replaced generation leaves its playback position for the next. */
    const HANDOFF_KEY = '__dshThinkingSoundHandoff'
    /** A carried position older than this is treated as stale and dropped. */
    const HANDOFF_MAX_AGE_MS = 15000

    // ---- locale ----

    const en = {
      title: 'Thinking song(dsh-thinking-sound)',
      autoPlay: 'Play automatically',
      autoPlayHint: 'Start the clip when the agent begins thinking and working; leaving the conversation fades it out.',
      generalSection: 'Audio control',
      sidebarEntry: 'Sidebar entry',
      sidebarEntryHint: 'Show the Sound Set entry beside Settings in the left column.',
      spectrumSection: 'Spectrum control',
      spectrumEnabled: 'Show the spectrum',
      spectrumEnabledHint: 'A strip beside the conversation that follows the playing clip.',
      spectrumGain: 'Amplitude',
      spectrumGainHint: 'Higher values make the bars fall deeper and faster after each peak.',
      spectrumBars: 'Rows',
      spectrumBarsHint: 'How many bars the strip holds; more rows fill the column more densely.',
      spectrumBarWidth: 'Bar length',
      spectrumBarWidthHint: 'How far a bar may grow, as a share of the window width.',
      spectrumSoftEnd: 'Fade towards the far end',
      spectrumSoftEndHint: 'Softens the far end of the strip instead of ending it with a hard line.',
      spectrumGradient: 'Colour gradient',
      spectrumGradientHint: 'Blend two colours along the strip.',
      spectrumGradientDirection: 'Gradient direction',
      spectrumGradientDirectionHint: 'Where the two colours meet.',
      spectrumGradientDown: 'Top to bottom',
      spectrumGradientUp: 'Bottom to top',
      spectrumGradientMiddle: 'Edges to middle',
      spectrumGradientColors: 'Gradient colours',
      spectrumGradientColorsHint: 'The colour at each end of the gradient.',
      spectrumGradientFrom: 'First colour',
      spectrumGradientTo: 'Second colour',
      spectrumRadiusHead: 'Head corner radius',
      spectrumRadiusHeadHint: 'Rounding at the growing end of a bar.',
      spectrumRadiusTail: 'Tail corner radius',
      spectrumRadiusTailHint: 'Rounding at the end that sits against the sidebar.',
      spectrumFollow: 'Fade with the audio',
      spectrumFollowHint: 'When off, the strip stays visible and drains to rest while nothing plays.',
      spectrumPreview: 'Preview spectrum',
      spectrumPreviewOff: 'Stop preview',
      spectrumHeight: 'Vertical span',
      spectrumHeightHint: 'How far the strip reaches from top to bottom, as a share of the conversation column.',
      spectrumOffset: 'Horizontal offset',
      spectrumOffsetHint: 'Nudge the strip right or left from the edge of the sidebar.',
      spectrumOffsetY: 'Vertical offset',
      spectrumOffsetYHint: 'Move the strip down or up inside the conversation column.',
      spectrumColor: 'Colour',
      spectrumColorHint: 'Bar colour; white is barely visible on a light theme.',
      spectrumOpacity: 'Opacity',
      spectrumOpacityHint: 'How strongly the bars stand out.',
      clip: 'Audio clip',
      useBuiltin: 'Use the built-in clip',
      clipCustom: 'My clip',
      upload: 'Choose file',
      replace: 'Replace file',
      remove: 'Remove',
      preview: 'Preview',
      stopPreview: 'Stop preview',
      loop: 'Loop',
      loopHint: 'Repeat the clip until the turn ends. Off plays it once.',
      minPlay: 'Minimum play time',
      minPlayHint: 'Keep the sound going at least this long when a turn ends almost immediately.',
      stopStyle: 'Stop style',
      stopFade: 'Fade in / out',
      stopCut: 'Cut immediately',
      fadeIn: 'Fade in',
      fadeOut: 'Fade out',
      fadeHint: 'Fade in applies when the sound starts; fade out when it stops.',
      waitFadeTitle: 'Waiting fade',
      waitFadeHint: 'Fade times used when the agent waits for your answer or approval.',
      waitFadeFollow: 'Follow the clip',
      waitFadeCustom: 'Separate times',
      waitIn: 'Wait fade in',
      waitOut: 'Wait fade out',
      volume: 'Volume',
      pauseOnWaiting: 'Pause while waiting for me',
      pauseOnWaitingHint: 'Fade out when the agent asks a question or waits for approval, then fade back in.',
      widgetSection: 'Video widget',
      widgetEnabled: 'Show widget',
      widgetEnabledHint: 'Show the video widget while the clip plays, fading with the sound.',
      widgetSize: 'Widget size',
      widgetSizeHint: 'A share of the window, so it keeps its proportion when the window changes.',
      widgetX: 'Horizontal position',
      widgetY: 'Vertical position',
      widgetPosHint: 'You can also drag the widget on the page; the spot is remembered.',
      widgetVideo: 'Widget video',
      widgetBuiltin: 'Built-in video',
      widgetCustomNote: 'Uploaded video',
      widgetUpload: 'Choose video',
      widgetUseBuiltin: 'Use the built-in video',
      widgetKeyed: 'Key out the background',
      widgetKeyedHint: 'Uses the clip corner colour as transparent; turn off to show it as recorded.',
      widgetFlipH: 'Flip horizontally',
      widgetFlipV: 'Flip vertically',
      widgetOpacity: 'Max opacity',
      widgetOpacityHint: 'How solid the widget becomes at full fade-in.',
      widgetSnap: 'Snap to the composer',
      widgetSnapHint: 'Keep the widget just above the input box instead of at a free position.',
      widgetSnapX: 'Snap offset right',
      widgetSnapXHint: 'Shift right from the input box’s left edge.',
      widgetSnapY: 'Snap offset up',
      widgetSnapYHint: 'Raise the widget above the input box; negative values tuck it down.',
      widgetSpeed: 'Playback speed',
      widgetSpeedHint: 'How fast the widget clip plays; the audio is unaffected.',
      widgetPreview: 'Preview widget',
      widgetPreviewOff: 'Stop preview',
      widgetInvalidFile: 'Only MP4, MOV and WebM videos are accepted.',
      widgetTooLarge: 'That video is larger than 40 MB.',
      hostStale: 'That change did not stick: the plugin backend is still the previous build. Restart DSH once.',
      reset: 'Reset to defaults',
      resetConfirm: 'Reset every setting to its default?',
      saved: 'Settings saved',
      saving: 'Saving…',
      saveFailed: 'Could not save the settings',
      loadFailed: 'Could not reach the plugin backend',
      blocked: 'The browser blocked automatic playback. Click anywhere in the page once, then send a message again.',
      unsupported: 'This browser has no Web Audio support, so the clip cannot play.',
      decodeFailed: 'The clip could not be decoded. Try another MP3 or WAV file.',
      seconds: 's',
      percent: '%',
      builtinNote: 'Audio',
      customNote: 'Uploaded clip',
      invalidFile: 'Only MP3 and WAV files are accepted.',
      tooLarge: 'That file is larger than 25 MB.',
      summaryOn: 'Automatic',
      summaryOff: 'Off',
    }

    const zh = {
      title: '思考时歌唱(dsh-thinking-sound)',
      autoPlay: '自动播放',
      autoPlayHint: '智能体开始思考与工作时自动播放音频；离开会话页时会淡出停止。',
      sidebarEntry: '左侧栏入口',
      sidebarEntryHint: '在左侧栏「设置」旁显示 Sound Set 入口。',
      generalSection: '音频控制',
      spectrumSection: '频谱控制',
      spectrumEnabled: '显示频谱',
      spectrumEnabledHint: '在对话左侧显示一条随音频跳动的频谱条。',
      spectrumGain: '振幅',
      spectrumGainHint: '数值越大，柱体在峰值之后回落得越深、越快。',
      spectrumBars: '柱体数量',
      spectrumBarsHint: '频谱包含多少根柱子；越多越密，可铺满左侧。',
      spectrumBarWidth: '柱体长度',
      spectrumBarWidthHint: '满幅时一根柱子能伸出的最大长度，按窗口宽度的百分比。',
      spectrumSoftEnd: '远端渐隐',
      spectrumSoftEndHint: '让频谱的远端柔和收尾，而不是一条硬边。',
      spectrumGradient: '颜色渐变',
      spectrumGradientHint: '沿频谱方向混合两种颜色。',
      spectrumGradientDirection: '渐变方向',
      spectrumGradientDirectionHint: '两种颜色在哪里交汇。',
      spectrumGradientDown: '由上至下',
      spectrumGradientUp: '由下至上',
      spectrumGradientMiddle: '由上下至中间',
      spectrumGradientColors: '渐变颜色',
      spectrumGradientColorsHint: '渐变两端的颜色。',
      spectrumGradientFrom: '第一种颜色',
      spectrumGradientTo: '第二种颜色',
      spectrumRadiusHead: '头部圆角',
      spectrumRadiusHeadHint: '柱体伸出那一端的圆角。',
      spectrumRadiusTail: '尾部圆角',
      spectrumRadiusTailHint: '贴靠侧栏那一端的圆角。',
      spectrumFollow: '跟随音频渐入渐出',
      spectrumFollowHint: '关闭时频谱常驻，音频不播放时回落到最低。',
      spectrumPreview: '预览频谱',
      spectrumPreviewOff: '关闭预览',
      spectrumHeight: '竖向长度',
      spectrumHeightHint: '频谱条由上到下占用的高度，按会话区域高度的百分比。',
      spectrumOffset: '水平偏移',
      spectrumOffsetHint: '以侧栏右边缘为基准，向右或向左微调。',
      spectrumOffsetY: '垂直偏移',
      spectrumOffsetYHint: '在会话区域内向下或向上移动频谱条。',
      spectrumColor: '频谱颜色',
      spectrumColorHint: '柱子的颜色；浅色主题下白色几乎看不见。',
      spectrumOpacity: '不透明度',
      spectrumOpacityHint: '柱子的明显程度。',
      clip: '音频片段',
      useBuiltin: '改用内置音频',
      clipCustom: '我的音频',
      upload: '选择文件',
      replace: '更换文件',
      remove: '删除',
      preview: '试听',
      stopPreview: '停止试听',
      loop: '循环播放',
      loopHint: '在工作结束前重复播放这段音频；关闭则只播一遍。',
      minPlay: '最短播放时长',
      minPlayHint: '一轮工作很快就结束时，声音至少持续这么久。',
      stopStyle: '停止方式',
      stopFade: '淡入淡出',
      stopCut: '直接停止',
      fadeIn: '淡入时长',
      fadeOut: '淡出时长',
      fadeHint: '淡入在开始播放时生效，淡出在停止播放时生效。',
      waitFadeTitle: '等待时淡入淡出',
      waitFadeHint: '智能体提问或等待审批时使用的淡出与淡入时长。',
      waitFadeFollow: '跟随音频',
      waitFadeCustom: '单独设置',
      waitIn: '等待淡入',
      waitOut: '等待淡出',
      volume: '音量',
      pauseOnWaiting: '等待我输入时暂停',
      pauseOnWaitingHint: '智能体提问或等待审批时淡出暂停，继续工作后淡入续播。',
      widgetSection: '视频挂件',
      widgetEnabled: '显示挂件',
      widgetEnabledHint: '播放音频时在页面上显示视频挂件，随声音一起淡入淡出。',
      widgetSize: '挂件大小',
      widgetSizeHint: '按窗口较短边的百分比缩放，窗口大小变化时保持比例。',
      widgetX: '水平位置',
      widgetY: '垂直位置',
      widgetPosHint: '也可以直接在页面上拖动挂件，位置会自动记住。',
      widgetVideo: '挂件视频',
      widgetBuiltin: '内置视频',
      widgetCustomNote: '已上传视频',
      widgetUpload: '选择视频',
      widgetUseBuiltin: '改用内置视频',
      widgetKeyed: '自动抠除背景',
      widgetKeyedHint: '按视频四角的背景色抠成透明；关闭则按原样显示。',
      widgetFlipH: '左右翻转',
      widgetFlipV: '上下翻转',
      widgetOpacity: '最大不透明度',
      widgetOpacityHint: '挂件完全显现时的不透明程度。',
      widgetSnap: '吸附输入框',
      widgetSnapHint: '让挂件底边贴着输入框上沿，而不是停在自由位置。',
      widgetSnapX: '吸附左右偏移',
      widgetSnapXHint: '以输入框左边缘为基准向右偏移。',
      widgetSnapY: '吸附上下偏移',
      widgetSnapYHint: '正值把挂件抬离输入框，负值向下压。',
      widgetSpeed: '播放速度',
      widgetSpeedHint: '挂件视频的播放速度；不影响背景音频。',
      widgetPreview: '预览挂件',
      widgetPreviewOff: '关闭预览',
      widgetInvalidFile: '只接受 MP4、MOV 和 WebM 视频。',
      widgetTooLarge: '视频超过 40 MB。',
      hostStale: '这项设置没能保存：插件后端还是旧版本，重启一次 DSH 后生效。',
      reset: '重置为默认设置',
      resetConfirm: '要把所有设置恢复为默认值吗？',
      saved: '设置已保存',
      saving: '保存中…',
      saveFailed: '设置保存失败',
      loadFailed: '无法连接插件后端',
      blocked: '浏览器拦截了自动播放。请在页面上点一下，再重新发送消息。',
      unsupported: '当前浏览器不支持 Web Audio，无法播放音频。',
      decodeFailed: '音频解码失败，请换一个 MP3 或 WAV 文件。',
      seconds: ' 秒',
      percent: '%',
      builtinNote: '音频',
      customNote: '已上传片段',
      invalidFile: '只接受 MP3 和 WAV 文件。',
      tooLarge: '文件超过 25 MB。',
      summaryOn: '自动',
      summaryOff: '已关闭',
    }

    /**
     * Pick a dictionary without the locale service, for the rare case where a
     * registration has no `t` prop yet.
     * @returns {object} the dictionary for the browser language.
     */
    function fallbackDictionary() {
      const language = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en'
      return language.toLowerCase().startsWith('zh') ? zh : en
    }

    // ---- defaults (mirror of the Host document for the first paint) ----

    const BUILTIN_MIN_PLAY_MS = 3000
    const CUSTOM_MIN_PLAY_MS = 0
    /** 256 samples give 128 bins: enough detail for ~24 drawn bars, cheap to read. */
    const SPECTRUM_FFT_SIZE = 256

    const FALLBACK_SETTINGS = {
      version: 2,
      autoPlay: true,
      clip: 'builtin',
      loop: true,
      volume: 0.5,
      minPlayMs: { builtin: BUILTIN_MIN_PLAY_MS, custom: CUSTOM_MIN_PLAY_MS },
      fade: { mode: 'fade', inMs: 500, outMs: 2000 },
      waitFade: { mode: 'custom', inMs: 1000, outMs: 2000 },
      pauseOnWaiting: true,
      sidebar: true,
      custom: null,
      spectrum: {
        enabled: true,
        maxHeightPct: 91,
        bars: 49,
        barLengthPct: 10,
        offsetPx: 0,
        offsetYPx: 38,
        color: '#383838',
        opacity: 0.4,
        followAudio: false,
        gain: 2,
        softEnd: false,
        gradient: true,
        gradientDirection: 'middle',
        gradientFrom: '#141414',
        gradientTo: '#5c5c5c',
        radiusHead: 3,
        radiusTail: 3,
      },
      widget: {
        enabled: true,
        sizePct: 15,
        x: 0.956,
        y: 0.075,
        aspect: 1,
        speed: 1.5,
        flipH: false,
        flipV: false,
        keyed: true,
        video: 'builtin',
        custom: null,
        opacity: 0.4,
        snapToComposer: true,
        snapOffsetX: 783,
        snapOffsetY: -8,
      },
    }

    /**
     * @param {number} value candidate.
     * @param {number} min lower bound.
     * @param {number} max upper bound.
     * @returns {number} the clamped value.
     */
    function clamp(value, min, max) {
      const number = Number(value)
      if (!Number.isFinite(number)) return min
      return Math.min(max, Math.max(min, number))
    }

    /**
     * @param {object} settings the current settings.
     * @returns {'builtin' | 'custom'} which minimum play time applies.
     */
    function activeKind(settings) {
      return settings.clip === 'custom' && settings.custom !== null ? 'custom' : 'builtin'
    }

    /**
     * @param {object} settings the current settings.
     * @returns {number} the minimum play time in milliseconds.
     */
    function minPlayMs(settings) {
      const value = settings.minPlayMs ? settings.minPlayMs[activeKind(settings)] : 0
      return clamp(value, 0, 600000)
    }

    /**
     * Resolve one fade duration in milliseconds.
     *
     * The waiting pause owns its own edge when the user chose separate times;
     * otherwise it follows the clip's own stop style, so "cut immediately"
     * still cuts and a plain fade still fades.
     * @param {object} settings the current settings.
     * @param {'in' | 'out'} direction which edge is being scheduled.
     * @param {boolean} forWait whether the waiting pause owns this edge.
     * @returns {number} milliseconds, where 0 means an immediate cut.
     */
    function fadeMs(settings, direction, forWait) {
      const main = settings.fade || {}
      const wait = settings.waitFade || {}
      if (forWait && wait.mode === 'custom') {
        return clamp(direction === 'in' ? wait.inMs : wait.outMs, 0, 10000)
      }
      if (main.mode === 'cut') return 0
      return clamp(direction === 'in' ? main.inMs : main.outMs, 0, 10000)
    }

    /**
     * Identify the active clip so a cached decode is dropped when it changes.
     * @param {object} settings the current settings.
     * @returns {string} a stable tag.
     */
    function clipTag(settings) {
      if (activeKind(settings) === 'custom') {
        const custom = settings.custom || {}
        return `custom:${custom.savedAt || ''}:${custom.size || 0}`
      }
      return 'builtin'
    }

    // ---- settings mirror ----

    const store = {
      /** @type {object | null} */
      snapshot: null,
      /** @type {string | null} */
      error: null,
      /** @type {Set<() => void>} */
      listeners: new Set(),
      /** @type {Promise<void> | null} */
      inflight: null,

      /**
       * @param {() => void} listener re-render callback.
       * @returns {() => void} unsubscribe.
       */
      subscribe(listener) {
        this.listeners.add(listener)
        return () => {
          this.listeners.delete(listener)
        }
      },

      /**
       * Replace the snapshot and notify every reader.
       * @param {object | null} next settings document.
       * @param {string | null} error transport or validation failure.
       */
      set(next, error) {
        this.snapshot = next
        this.error = error
        for (const listener of [...this.listeners]) {
          try {
            listener()
          } catch {
            // A crashed reader must not stop the others.
          }
        }
      },

      /**
       * Read the Host document once; concurrent callers share the request.
       * @returns {Promise<void>} completion.
       */
      load() {
        if (this.inflight !== null) return this.inflight
        this.inflight = (async () => {
          try {
            const response = await fetch(`${BASE}/settings`, { cache: 'no-store' })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            this.set(await response.json(), null)
          } catch (error) {
            this.set(this.snapshot, String(error && error.message ? error.message : error))
          } finally {
            this.inflight = null
          }
        })()
        return this.inflight
      },

      /**
       * Send a patch and adopt the Host's normalized answer.
       * @param {object} patch partial settings.
       * @returns {Promise<object>} the accepted settings.
       */
      async save(patch) {
        const response = await fetch(`${BASE}/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const value = await response.json()
        this.set(value, null)
        return value
      },

      /**
       * Restore the shipped defaults.
       * @returns {Promise<object>} the accepted settings.
       */
      async reset() {
        const response = await fetch(`${BASE}/reset`, { method: 'POST' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const value = await response.json()
        this.set(value, null)
        return value
      },

      /**
       * Store an uploaded clip as the active one.
       * @param {File} file the chosen MP3 or WAV file.
       * @returns {Promise<object>} the accepted settings.
       */
      async upload(file) {
        const response = await fetch(`${BASE}/upload`, {
          method: 'POST',
          headers: { 'x-thinking-sound-name': encodeURIComponent(file.name) },
          body: file,
        })
        const value = await response.json().catch(() => null)
        if (!response.ok) throw new Error(value && value.message ? value.message : `HTTP ${response.status}`)
        this.set(value, null)
        return value
      },

      /**
       * Drop the uploaded clip and fall back to the built-in one.
       * @returns {Promise<object>} the accepted settings.
       */
      async removeUpload() {
        const response = await fetch(`${BASE}/upload`, { method: 'DELETE' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const value = await response.json()
        this.set(value, null)
        return value
      },

      /**
       * Store an uploaded widget video as the active one.
       * @param {File} file the chosen video.
       * @returns {Promise<object>} the accepted settings.
       */
      async uploadWidget(file) {
        const response = await fetch(`${BASE}/widget-upload`, {
          method: 'POST',
          headers: { 'x-thinking-sound-name': encodeURIComponent(file.name) },
          body: file,
        })
        const value = await response.json().catch(() => null)
        if (!response.ok) throw new Error(value && value.message ? value.message : `HTTP ${response.status}`)
        const settings = value && value.settings ? value.settings : value
        this.set(settings, null)
        return settings
      },

      /**
       * Drop the uploaded widget video and fall back to the built-in clip.
       * @returns {Promise<object>} the accepted settings.
       */
      async removeWidget() {
        const response = await fetch(`${BASE}/widget-upload`, { method: 'DELETE' })
        const value = await response.json().catch(() => null)
        if (!response.ok) throw new Error(value && value.message ? value.message : `HTTP ${response.status}`)
        const settings = value && value.settings ? value.settings : value
        this.set(settings, null)
        return settings
      },
    }

    /**
     * Subscribe one component to the settings mirror and load it once.
     * @returns {{settings: object | null, error: string | null}} the current state.
     */
    function useSettings() {
      const [state, setState] = useState({ settings: store.snapshot, error: store.error })
      useEffect(() => {
        const unsubscribe = store.subscribe(() => {
          setState({ settings: store.snapshot, error: store.error })
        })
        void store.load()
        return () => {
          unsubscribe()
        }
      }, [])
      return state
    }

    // ---- audio engine ----

    /**
     * Build one engine instance. Instances are adopted through the page-wide
     * slot below so a hot-replaced module generation can silence its
     * predecessor instead of leaving an orphaned loop running.
     * @returns {object} a fresh engine.
     */
    function createEngine() {
      return {
      /** @type {AudioContext | null} */
      context: null,
      /** @type {GainNode | null} */
      gain: null,
      /** @type {AnalyserNode | null} */
      analyser: null,
      /** @type {AudioBufferSourceNode | null} */
      source: null,
      /** @type {AudioBuffer | null} */
      buffer: null,
      bufferTag: '',
      /** @type {Promise<AudioBuffer | null> | null} */
      decoding: null,
      decodingTag: '',
      playing: false,
      paused: false,
      previewing: false,
      stopping: false,
      startedAt: 0,
      fadeInEndsAt: 0,
      /** @type {ReturnType<typeof setTimeout> | 0} */
      stopTimer: 0,
      /** @type {Promise<string> | null} */
      starting: null,
      /** @type {ReturnType<typeof setInterval> | 0} */
      watchdog: 0,
      lastTouchAt: 0,
      disposed: false,
      instanceId: '',
      /** Last scheduled gain move, tracked here instead of read back. */
      gainTrack: null,
      gainLevel: 0,
      /** Playback position handed over by the generation this one replaced. */
      handoff: null,
      startOffset: 0,
      /** Bumped by every stop, so an in-flight start cannot begin afterwards. */
      generation: 0,
      /** @type {{at: number, action: string} | null} */
      lastReport: null,
      /** @type {((value: string) => void) | null} */
      noticeSink: null,
      /** @type {Set<() => void>} */
      observers: new Set(),

      /**
       * Watch engine state transitions (the widget follows them).
       * @param {() => void} listener callback.
       * @returns {() => void} unsubscribe.
       */
      observe(listener) {
        this.observers.add(listener)
        return () => {
          this.observers.delete(listener)
        }
      },

      /** Tell observers something audible changed. */
      notify() {
        for (const listener of [...this.observers]) {
          try {
            listener()
          } catch {
            // A crashed observer must never interrupt playback.
          }
        }
      },

      /**
       * The gain this engine is producing right now, 0..1.
       * The widget mirrors it so its fade matches the sound.
       * @returns {number} the current audible level.
       */
      currentLevel() {
        if (!this.playing || this.paused || this.context === null) return 0
        return Math.min(1, Math.max(0, this.levelAt(this.context.currentTime)))
      },

      /**
       * Fill a byte array with the current spectrum, 0..255 per bin.
       *
       * The analyser sits after the gain node, so a faded-out clip reads as
       * silence and the bars fall with the sound they belong to.
       * @param {Uint8Array} target array sized to {@link binCount}.
       * @returns {Uint8Array} the same array, filled.
       */
      spectrumInto(target) {
        const analyser = this.analyser
        if (analyser === null || !this.playing || this.paused) {
          target.fill(0)
          return target
        }
        try {
          analyser.getByteFrequencyData(target)
        } catch {
          target.fill(0)
        }
        return target
      },

      /**
       * Number of frequency bins the analyser reports.
       * @returns {number} bin count.
       */
      binCount() {
        return SPECTRUM_FFT_SIZE / 2
      },

      /**
       * The audible envelope, 0..1, independent of the volume setting.
       *
       * The raw gain tops out at `volume`, so mirroring it directly made the
       * widget stop at that opacity — a 40% volume left it permanently 40%
       * transparent. Dividing by the configured volume keeps the fade *curve*
       * while a fully faded-in clip reaches full opacity.
       * @param {number} volume configured volume, 0..1.
       * @returns {number} relative envelope, where 1 means fully faded in.
       */
      envelope(volume) {
        const level = this.currentLevel()
        const configured = typeof volume === 'number' && Number.isFinite(volume) ? volume : 1
        const scale = Math.max(0.02, Math.min(1, configured))
        return Math.max(0, Math.min(1, level / scale))
      },

      /**
       * @returns {AudioContext | null} the shared context, created on demand.
       */
      ensureContext() {
        if (this.context !== null) return this.context
        const Ctor = window.AudioContext || window.webkitAudioContext
        if (typeof Ctor !== 'function') return null
        try {
          this.context = new Ctor()
          this.disposed = false
          // Surface browser-level interruptions (device switch, focus policy) so
          // an audible stall can be told apart from a playback decision.
          this.context.onstatechange = () => {
            if (this.context === null) return
            this.report(null, `ctx-${this.context.state}`)
          }
        } catch {
          return null
        }
        return this.context
      },

      /**
       * Resume a context that the autoplay policy suspended.
       * @returns {Promise<string>} the resulting context state.
       */
      async unlock() {
        const context = this.ensureContext()
        if (context === null) return 'unsupported'
        if (context.state === 'suspended') {
          try {
            await context.resume()
          } catch {
            return context.state
          }
        }
        return context.state
      },

      /**
       * Fetch and decode the active clip, caching by clip identity.
       * @param {object} settings the current settings.
       * @returns {Promise<AudioBuffer | null>} the decoded audio.
       */
      async ensureBuffer(settings) {
        const tag = clipTag(settings)
        if (this.buffer !== null && this.bufferTag === tag) return this.buffer
        if (this.decoding !== null && this.decodingTag === tag) return this.decoding
        const context = this.ensureContext()
        if (context === null) return null
        this.decodingTag = tag
        const task = (async () => {
          const response = await fetch(`${BASE}/audio`, { cache: 'no-store' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const bytes = await response.arrayBuffer()
          const decoded = await new Promise((resolve, reject) => {
            let settled = false
            const done = (value) => {
              if (settled) return
              settled = true
              resolve(value)
            }
            const fail = (error) => {
              if (settled) return
              settled = true
              reject(error)
            }
            try {
              const promise = context.decodeAudioData(bytes, done, fail)
              if (promise !== undefined && typeof promise.then === 'function') promise.then(done, fail)
            } catch (error) {
              fail(error)
            }
          })
          this.buffer = decoded
          this.bufferTag = tag
          return decoded
        })()
        this.decoding = task
        try {
          return await task
        } finally {
          if (this.decoding === task) {
            this.decoding = null
            this.decodingTag = ''
          }
        }
      },

      /**
       * Report a state observation to the Host debug channel and to the UI.
       * @param {object} settings the current settings.
       * @param {string} action what the engine decided.
       * @param {string} [mainId] the tracked Session.
       * @param {boolean} [running] the observed run state.
       * @param {boolean} [waiting] whether the Session waits for the user.
       */
      report(settings, action, mainId, running, waiting) {
        const now = Date.now()
        if (this.lastReport !== null && this.lastReport.action === action && now - this.lastReport.at < 150) return
        this.lastReport = { at: now, action }
        if (action === 'blocked' && typeof this.noticeSink === 'function') {
          try {
            this.noticeSink('blocked')
          } catch {
            // A UI that already unmounted needs no notice.
          }
        }
        try {
          const body = JSON.stringify({
            mainId: typeof mainId === 'string' ? mainId : '',
            running: running === true,
            waiting: waiting === true,
            action,
            audioState: this.context === null ? 'none' : this.context.state,
            instance: this.instanceId,
          })
          void fetch(`${BASE}/diagnostic`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
            keepalive: true,
          }).catch(() => {})
        } catch {
          // Diagnostics must never interrupt playback.
        }
      },

      /**
       * Take the playback position a replaced generation left behind, if it
       * still describes the clip this engine is about to play.
       * @returns {{offset: number} | null} the position to resume at.
       */
      consumeHandoff() {
        const handoff = this.handoff
        this.handoff = null
        if (handoff === null || handoff === undefined || typeof handoff !== 'object') return null
        if (typeof handoff.offset !== 'number' || !Number.isFinite(handoff.offset)) return null
        if (typeof handoff.at !== 'number' || Date.now() - handoff.at > HANDOFF_MAX_AGE_MS) return null
        if (handoff.paused === true) return null
        if (handoff.tag !== this.bufferTag) return null
        return handoff
      },

      /**
       * Start the clip from the beginning with the configured fade in.
       * @param {object} settings the current settings.
       * @returns {Promise<string>} the outcome, for callers that report it.
       */
      async start(settings) {
        if (this.starting !== null) return 'busy'
        this.starting = this.startInner(settings)
        try {
          return await this.starting
        } finally {
          this.starting = null
        }
      },

      /**
       * Build and start exactly one source. Only {@link start} reaches this, so
       * a second observation during the decode gap cannot stack a second clip
       * on top of the first.
       * @param {object} settings the current settings.
       * @returns {Promise<string>} the outcome, for callers that report it.
       */
      async startInner(settings) {
        const generation = this.generation
        const state = await this.unlock()
        if (generation !== this.generation) return 'cancelled'
        if (state === 'unsupported') return 'unsupported'
        if (state !== 'running') return 'blocked'
        const context = this.context
        if (context === null) return 'unsupported'
        let buffer = null
        try {
          buffer = await this.ensureBuffer(settings)
        } catch {
          return 'decode-failed'
        }
        if (generation !== this.generation) return 'cancelled'
        if (buffer === null) return 'decode-failed'
        const now = context.currentTime
        if (this.gain === null) {
          this.gain = context.createGain()
          // The analyser sits after the gain, so the spectrum follows the fade
          // envelope instead of showing a full-scale signal while faded out.
          this.analyser = context.createAnalyser()
          this.analyser.fftSize = SPECTRUM_FFT_SIZE
          this.analyser.smoothingTimeConstant = 0.75
          this.gain.connect(this.analyser)
          this.analyser.connect(context.destination)
        }
        // Release anything still sounding before the replacement begins, so a
        // stale source can never overlap the new one.
        const previous = this.source
        this.source = null
        if (previous !== null) {
          try {
            previous.stop()
          } catch {
            // Already stopped.
          }
        }
        const volume = clamp(settings.volume, 0, 1)
        // A hot replacement hands its playback position over, so the clip
        // continues where it was heard instead of restarting from the top.
        const handoff = this.consumeHandoff()
        const duration = Number(buffer.duration) || 0
        const offset = handoff === null || duration <= 0
          ? 0
          : Math.max(0, Math.min(handoff.offset % duration, Math.max(0, duration - 0.08)))
        const configuredFade = fadeMs(settings, 'in', false)
        const fadeIn = offset > 0 ? Math.min(configuredFade, 250) : configuredFade
        this.rampGain(volume, fadeIn / 1000)
        const source = context.createBufferSource()
        source.buffer = buffer
        source.loop = settings.loop === true
        source.connect(this.gain)
        source.onended = () => {
          if (this.source === source) {
            this.source = null
            this.playing = false
            this.paused = false
          }
        }
        try {
          source.start(now, offset)
        } catch {
          return 'decode-failed'
        }
        this.source = source
        this.playing = true
        this.paused = false
        this.stopping = false
        this.startedAt = now
        this.startOffset = offset
        this.fadeInEndsAt = now + fadeIn / 1000
        this.notify()
        return 'start'
      },

      /**
       * The gain this engine's own schedule implies at a context time.
       *
       * Reading `AudioParam.value` back is not reliable across browsers while a
       * ramp is in flight, so the engine interpolates the ramp it scheduled
       * itself; a wrong read here would start every fade from silence and be
       * heard as an abrupt cut.
       * @param {number} now context time.
       * @returns {number} the implied gain.
       */
      levelAt(now) {
        const track = this.gainTrack
        if (track === null) return this.gainLevel
        if (now <= track.startAt) return track.from
        if (now >= track.endAt) return track.to
        const span = track.endAt - track.startAt
        if (span <= 0) return track.to
        return track.from + (track.to - track.from) * ((now - track.startAt) / span)
      },

      /**
       * Schedule one gain move from the level the previous schedule implies.
       * @param {number} target destination gain, 0..1.
       * @param {number} seconds transition length; 0 moves at once.
       * @returns {boolean} whether the move was scheduled.
       */
      rampGain(target, seconds) {
        const context = this.context
        const gain = this.gain
        if (context === null || gain === null) return false
        const now = context.currentTime
        const param = gain.gain
        const from = Math.min(1, Math.max(0, this.levelAt(now)))
        const to = Math.min(1, Math.max(0, target))
        try {
          param.cancelScheduledValues(now)
          param.setValueAtTime(from, now)
          if (seconds > 0) param.linearRampToValueAtTime(to, now + seconds)
          else param.setValueAtTime(to, now)
          this.gainTrack = { from, to, startAt: now, endAt: now + Math.max(0, seconds) }
          this.gainLevel = to
          return true
        } catch {
          return false
        }
      },

      /**
       * Ramp the gain to zero and release the source.
       * @param {object} settings the current settings.
       */
      fadeOut(settings) {
        const context = this.context
        if (context === null || this.source === null || this.gain === null) {
          this.hardStop()
          return
        }
        const now = context.currentTime
        const fadeOut = fadeMs(settings, 'out', false)
        if (fadeOut <= 0) {
          this.hardStop()
          return
        }
        if (!this.rampGain(0, fadeOut / 1000)) {
          this.hardStop()
          return
        }
        try {
          this.source.stop(now + fadeOut / 1000 + 0.03)
        } catch {
          // A source that already ended needs no stop call.
        }
        this.stopping = true
        this.notify()
      },

      /** Release the source at once and silence the gain. */
      hardStop() {
        this.generation += 1
        if (this.stopTimer !== 0) {
          clearTimeout(this.stopTimer)
          this.stopTimer = 0
        }
        const source = this.source
        this.source = null
        this.playing = false
        this.paused = false
        this.previewing = false
        this.stopping = false
        if (this.gain !== null && this.context !== null) {
          try {
            this.gain.gain.cancelScheduledValues(this.context.currentTime)
            this.gain.gain.setValueAtTime(0, this.context.currentTime)
          } catch {
            // A detached context needs no cleanup.
          }
        }
        this.gainTrack = null
        this.gainLevel = 0
        if (source !== null) {
          try {
            source.stop()
          } catch {
            // Already stopped.
          }
        }
        this.notify()
      },

      /**
       * Stop honouring the minimum play time of the active clip.
       * @param {object} settings the current settings.
       * @param {string} [mainId] the tracked Session.
       */
      stop(settings, mainId) {
        if (!this.playing) return
        const context = this.context
        if (context === null) {
          this.hardStop()
          return
        }
        const elapsed = (context.currentTime - this.startedAt) * 1000
        const remaining = minPlayMs(settings) - elapsed
        if (remaining > 0 && this.stopTimer === 0) {
          this.report(settings, 'defer-stop', mainId)
          this.stopTimer = setTimeout(() => {
            this.stopTimer = 0
            this.fadeOut(settings)
          }, remaining)
          return
        }
        this.fadeOut(settings)
      },

      /**
       * Fade to silence without releasing the source, so playback can resume.
       * @param {object} settings the current settings.
       * @param {string} [mainId] the tracked Session.
       */
      pause(settings, mainId, running, waiting) {
        if (!this.playing || this.paused || this.source === null || this.gain === null || this.context === null) return
        const fadeOut = fadeMs(settings, 'out', true)
        const measured = Number(this.gain.gain.value)
        const implied = this.levelAt(this.context.currentTime)
        if (!this.rampGain(0, fadeOut / 1000)) return
        this.paused = true
        // The numbers travel in the action so a "no fade" report can be
        // checked against what was actually scheduled in this browser.
        this.report(
          settings,
          `pause m${(Number.isFinite(measured) ? measured : -1).toFixed(2)} i${implied.toFixed(2)} f${(fadeOut / 1000).toFixed(1)}s`,
          mainId,
          running,
          waiting,
        )
        this.notify()
      },

      /**
       * Bring a paused clip back up to the configured volume.
       * @param {object} settings the current settings.
       * @param {string} [mainId] the tracked Session.
       */
      resume(settings, mainId, running, waiting) {
        if (!this.playing || !this.paused || this.gain === null || this.context === null) return
        const now = this.context.currentTime
        const fadeIn = fadeMs(settings, 'in', true)
        const volume = clamp(settings.volume, 0, 1)
        if (!this.rampGain(volume, fadeIn / 1000)) return
        this.paused = false
        this.fadeInEndsAt = now + fadeIn / 1000
        this.report(settings, `resume f${(fadeIn / 1000).toFixed(1)}s`, mainId, running, waiting)
        this.notify()
      },

      /**
       * Apply a volume change to an already audible clip.
       * @param {object} settings the current settings.
       */
      applyVolume(settings) {
        if (!this.playing || this.paused || this.gain === null || this.context === null) return
        if (this.context.currentTime < this.fadeInEndsAt) return
        this.rampGain(clamp(settings.volume, 0, 1), 0.06)
      },

      /**
       * Drive the engine from one observation of Session activity.
       * @param {{settings: object, running: boolean, waiting: boolean, mainId: string}} input the observation.
       */
      sync(input) {
        const { settings, running, waiting, mainId } = input
        this.touch()
        const tag = clipTag(settings)
        if (this.playing && this.bufferTag !== tag) this.hardStop()
        const auto = settings.autoPlay === true
        const holdForUser = waiting === true && settings.pauseOnWaiting !== false
        const audible = auto && running === true && !holdForUser
        if (this.previewing) {
          // A preview owns the output until the user stops it or a turn begins.
          if (audible) this.previewing = false
          else return
        }
        if (this.stopTimer !== 0 && audible) {
          clearTimeout(this.stopTimer)
          this.stopTimer = 0
        }
        if (audible) {
          if (this.stopping) this.hardStop()
          if (!this.playing) {
            void this.start(settings).then((outcome) => {
              if (outcome === 'busy' || outcome === 'cancelled') return
              // The offset is carried into the log so a hand-off after a hot
              // replacement can be told apart from a genuine restart.
              const detail = outcome === 'start' && this.startOffset > 0.01
                ? `start@${this.startOffset.toFixed(1)}s`
                : outcome
              this.report(settings, detail, mainId, running, waiting)
            })
          } else if (this.paused) {
            this.resume(settings, mainId, running, waiting)
          } else {
            this.applyVolume(settings)
          }
          return
        }
        // Silent from here on, for one of two different reasons.
        if (auto && holdForUser) {
          // The agent is waiting for the user: pause softly and keep the
          // position. Running may drop to false while it waits, and that must
          // not turn the pause's fade into an abrupt cut.
          if (this.playing && !this.paused) this.pause(settings, mainId, running, waiting)
          return
        }
        // Automatic playback is off, or the turn is over: release the source.
        if (this.playing) {
          this.stop(settings, mainId)
          this.report(settings, 'stop', mainId, running, waiting)
        }
      },

      /**
       * Play the active clip once, ignoring Session activity.
       * @param {object} settings the current settings.
       * @returns {Promise<string>} the outcome.
       */
      async preview(settings) {
        if (this.playing) this.hardStop()
        this.previewing = true
        const outcome = await this.start(settings)
        if (outcome !== 'start' && outcome !== 'busy') {
          this.previewing = false
          this.report(settings, outcome)
        }
        return outcome === 'busy' ? 'start' : outcome
      },

      /**
       * Stop a preview, and only a preview: leaving the configuration section
       * must never cut the sound that a running turn owns.
       */
      stopPreview() {
        if (!this.previewing) return
        this.previewing = false
        this.hardStop()
      },

      /** Record that a live tracker still observes this engine. */
      touch() {
        this.lastTouchAt = Date.now()
      },

      /**
       * Release every resource.
       *
       * A replaced generation hands its whole audio graph to its successor
       * context, gain node, decoded buffer and playback position. Rebuilding it
       * instead meant re-downloading the clip and decoding it again on every
       * hot replacement, and that gap was audible as a stall.
       * @param {'unload' | 'replaced'} [reason] why this generation is stopping.
       */
      dispose(reason) {
        const liveContext = this.context
        const liveGain = this.gain
        const liveBuffer = this.buffer
        const liveTag = this.bufferTag
        let carried = null
        if (liveContext !== null
          && liveGain !== null
          && liveBuffer !== null
          && liveTag !== ''
          && liveContext.state !== 'closed') {
          const now = liveContext.currentTime
          const duration = Number(liveBuffer.duration) || 0
          const elapsed = now - this.startedAt + this.startOffset
          const offset = duration > 0 ? ((elapsed % duration) + duration) % duration : Math.max(0, elapsed)
          // Only a genuinely audible clip carries its position; a stopped or
          // paused one hands over the graph alone so the next turn still starts
          // at the top.
          const audibleNow = this.playing && !this.paused && !this.stopping
          carried = {
            tag: liveTag,
            offset: audibleNow ? offset : 0,
            paused: !audibleNow,
            at: Date.now(),
            context: liveContext,
            gain: liveGain,
            buffer: liveBuffer,
            analyser: this.analyser,
            // Keeping the audible level lets the successor start from it, so a
            // replacement is not heard as a dip to silence.
            level: audibleNow ? Math.min(1, Math.max(0, this.levelAt(now))) : 0,
          }
        }
        try {
          this.hardStop()
        } catch {
          // A partially built instance needs no cleanup.
        }
        if (this.watchdog !== 0) {
          clearInterval(this.watchdog)
          this.watchdog = 0
        }
        if (carried !== null) {
          try {
            if (typeof window === 'object' && window !== null) window[HANDOFF_KEY] = carried
          } catch {
            // A frozen window only costs the hand-off, not the cleanup.
          }
          // hardStop zeroed the shared gain; restore the audible level for the
          // successor so the hand-over has no dip.
          try {
            carried.gain.gain.setValueAtTime(carried.level, carried.context.currentTime)
          } catch {
            // A context closed by a racing teardown needs no restore.
          }
          // Ownership moved to the successor; this generation must not close it.
          this.context = null
          this.gain = null
          this.buffer = null
          this.detached = true
          // Teardown runs *before* the successor module evaluates, so closing
          // here would defeat every hand-over; close only if nothing adopted it
          // within the grace window (a real unload rather than a replacement).
          const published = carried
          const closer = setTimeout(() => {
            try {
              if (typeof window === 'object' && window !== null && window[HANDOFF_KEY] === published) {
                delete window[HANDOFF_KEY]
                published.context.close()
              }
            } catch {
              // Nothing left to release.
            }
          }, HANDOFF_MAX_AGE_MS)
          if (typeof closer.unref === 'function') closer.unref()
        } else if (liveContext !== null) {
          try {
            liveContext.close()
          } catch {
            // Already closed.
          }
          this.context = null
          this.gain = null
          this.buffer = null
        }
        this.bufferTag = ''
        this.decoding = null
        this.disposed = true
      },

      /**
       * Fail-safe for a lost tracker: while the engine is audible, a generation
       * whose UI stopped reporting stops itself instead of looping forever.
       */
      startWatchdog() {
        if (this.watchdog !== 0) return
        this.watchdog = setInterval(() => {
          if (!this.playing || this.previewing || this.disposed) return
          if (Date.now() - this.lastTouchAt > 12000) {
            this.hardStop()
            this.report(null, 'watchdog-stop')
          }
        }, 4000)
      },
      }
    }

    /**
     * Adopt the page-wide engine, disposing whatever generation was live.
     *
     * The module is re-evaluated on every client hot replacement; without this
     * hand-off each generation kept its own AudioContext and looping source, so
     * several clips played at once and none of them answered the turn's end.
     * @returns {object} the engine this generation owns.
     */
    function adoptEngine() {
      const host = typeof window === 'object' && window !== null ? window : null
      const previous = host === null ? undefined : host[ENGINE_KEY]
      if (previous !== undefined && previous !== null && typeof previous.dispose === 'function') {
        try {
          previous.dispose('replaced')
        } catch {
          // A half-initialized predecessor cannot be cleaned further.
        }
      }
      const next = createEngine()
      next.instanceId = Math.random().toString(36).slice(2, 8)
      if (host !== null) {
        try {
          const carried = host[HANDOFF_KEY]
          if (carried !== undefined && carried !== null) {
            next.handoff = carried
            // Adopt the predecessor's graph so the clip neither re-downloads
            // nor re-decodes: the successor starts from the carried position in
            // one tick instead of after a decode-sized gap.
            if (carried.context !== undefined && carried.context !== null
              && carried.gain !== undefined && carried.gain !== null
              && carried.buffer !== undefined && carried.buffer !== null
              && typeof carried.tag === 'string') {
              next.context = carried.context
              next.gain = carried.gain
              next.buffer = carried.buffer
              next.bufferTag = carried.tag
              // The analyser lives in the carried context's graph, so the
              // spectrum keeps drawing through a hot replacement.
              next.analyser = carried.analyser !== undefined && carried.analyser !== null
                ? carried.analyser
                : null
              if (next.analyser === null && typeof next.gain.connect === 'function') {
                try {
                  next.analyser = next.context.createAnalyser()
                  next.analyser.fftSize = SPECTRUM_FFT_SIZE
                  next.analyser.smoothingTimeConstant = 0.75
                  next.gain.disconnect()
                  next.gain.connect(next.analyser)
                  next.analyser.connect(next.context.destination)
                } catch {
                  next.analyser = null
                }
              }
              next.gainTrack = null
              next.gainLevel = typeof carried.level === 'number' && Number.isFinite(carried.level)
                ? Math.min(1, Math.max(0, carried.level))
                : 0
            }
            delete host[HANDOFF_KEY]
          }
        } catch {
          // Without the hand-off the new generation simply starts over.
        }
      }
      next.touch()
      next.startWatchdog()
      if (host !== null) {
        try {
          host[ENGINE_KEY] = next
        } catch {
          // A frozen window only costs the hand-off, not playback.
        }
      }
      return next
    }

    const engine = adoptEngine()

    // ---- conversation anchor ----

    /**
     * Tracks whether a Session's conversation is actually on screen.
     *
     * The shell keeps a Session retained after you navigate away, so retention
     * alone cannot tell "this Session is displayed" from "this Session still
     * exists". A zero-render anchor registered inside the conversation panel
     * reports its own mount state instead: it mounts with the composer, receives
     * the displayed `sessionId`, and unmounts when another main panel is shown.
     *
     * The grace window is what keeps a Session switch seamless: the anchor may
     * unmount and remount within a few frames, and playback must not notice.
     */
    function createConversationAnchor() {
      const state = { visible: false, sessionId: '', seen: false }
      const listeners = new Set()
      let timer = 0

      const publish = (visible, sessionId, seen) => {
        if (state.visible === visible && state.sessionId === sessionId && state.seen === seen) return
        state.visible = visible
        state.sessionId = sessionId
        state.seen = seen
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch {
            // A broken subscriber must not freeze the audio state machine.
          }
        }
      }

      const store = {
        /** @returns {{visible: boolean, sessionId: string, seen: boolean}} the current state. */
        snapshot() {
          return { visible: state.visible, sessionId: state.sessionId, seen: state.seen }
        },
        /** @param {() => void} listener called on every change. @returns {() => void} unsubscribe. */
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        /** The conversation subtree mounted: it is on screen from this moment. */
        enter(sessionId) {
          if (timer !== 0) {
            clearTimeout(timer)
            timer = 0
          }
          publish(true, typeof sessionId === 'string' ? sessionId : '', true)
        },
        /** The composer re-rendered for another Session: same view, new subject. */
        retarget(sessionId) {
          if (!state.visible) return
          const next = typeof sessionId === 'string' ? sessionId : ''
          if (next === '' || next === state.sessionId) return
          publish(true, next, true)
        },
        /** The subtree unmounted: the view is gone once the grace window passes. */
        leave() {
          if (timer !== 0) clearTimeout(timer)
          timer = setTimeout(() => {
            timer = 0
            publish(false, '', state.seen)
          }, CONVERSATION_GRACE_MS)
        },
        /** Test seam: drop timers and return to the untouched state. */
        reset() {
          if (timer !== 0) {
            clearTimeout(timer)
            timer = 0
          }
          state.visible = false
          state.sessionId = ''
          state.seen = false
          listeners.clear()
        },
      }
      return store
    }

    const conversationAnchor = (() => {
      const existing = window[ANCHOR_KEY]
      if (existing !== undefined && typeof existing.enter === 'function') return existing
      const created = createConversationAnchor()
      window[ANCHOR_KEY] = created
      return created
    })()

    /**
     * Subscribe a component to the anchor state.
     * @returns {{visible: boolean, sessionId: string, seen: boolean}} the state.
     */
    function useConversationAnchor() {
      const [state, setState] = useState(() => conversationAnchor.snapshot())
      useEffect(() => {
        const sync = () => setState(conversationAnchor.snapshot())
        sync()
        return conversationAnchor.subscribe(sync)
      }, [])
      return state
    }

    /**
     * Which Session is on screen, with a fallback for Hosts that never mount the
     * composer slot this anchor lives in.
     *
     * Once the anchor has been seen, it is authoritative. Before that — an older
     * shell, or a page that has not opened a conversation yet — the retained
     * Session is used, which is what the plugin did before the anchor existed.
     * @param {object} props slot props carrying the Session selectors.
     * @returns {{visible: boolean, sessionId: string}} the resolved subject.
     */
    function useConversationSubject(props) {
      const anchor = useConversationAnchor()
      const retainedId = props.useSessions((list) => {
        const byId = list && list.byId ? list.byId : null
        if (byId === null) return ''
        for (const key of Object.keys(byId)) {
          const row = byId[key]
          const held = row && row.retainedBy ? row.retainedBy.mainView : 0
          if (typeof held === 'number' && held > 0) return String(row.id === undefined ? key : row.id)
        }
        return ''
      })
      if (anchor.seen) return { visible: anchor.visible, sessionId: anchor.sessionId }
      return { visible: retainedId !== '', sessionId: retainedId }
    }

    /**
     * Zero-render anchor inside the conversation panel.
     *
     * Mounting is the signal: while it is mounted a Session's conversation is on
     * screen, and its `sessionId` names that Session.
     * @param {object} props slot props, including the displayed `sessionId`.
     * @returns {null} renders nothing.
     */
    function ConversationAnchor(props) {
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      useEffect(() => {
        conversationAnchor.enter(sessionId)
        return () => conversationAnchor.leave()
      }, [])
      useEffect(() => {
        conversationAnchor.retarget(sessionId)
      }, [sessionId])
      return null
    }

    // ---- tracker ----

    /**
     * Invisible entry that turns the open Session's run state into playback.
     * @param {object} props slot props, including the global status selectors.
     * @returns {null} renders nothing.
     */
    function ActivityTracker(props) {
      const { settings } = useSettings()
      // The displayed Session comes from the conversation anchor, not from
      // retention: a Session stays retained after you navigate away, and audio
      // must not keep playing over the Plugins page.
      const subject = useConversationSubject(props)
      const mainId = subject.sessionId
      const running = props.useSessionStatus((statuses) => {
        if (mainId === '' || !subject.visible) return false
        const status = statuses.get(mainId)
        return status !== undefined && status.running === true
      })
      const waiting = props.useSessionStatus((statuses) => {
        if (mainId === '') return false
        const status = statuses.get(mainId)
        return status !== undefined && status.pendingInteraction !== undefined
      })
      useEffect(() => {
        if (settings === null) return
        // `running` already carries the visibility gate, so leaving the
        // conversation releases the clip through the normal stop path: the
        // configured fade still applies, and a switch between two working
        // Sessions never passes through a stopped state.
        engine.sync({ settings, running, waiting, mainId })
      }, [settings, running, waiting, mainId])
      useEffect(() => {
        // Liveness for the engine watchdog: while this tracker exists the engine
        // may stay audible; once it is gone, the engine stops itself instead of
        // looping forever with nothing left to tell it about the turn.
        engine.touch()
        const heartbeat = setInterval(() => engine.touch(), 3000)
        return () => clearInterval(heartbeat)
      }, [])
      return null
    }

    // ---- widget ----

    /**
     * The widget's size as a percentage of the window.
     *
     * A Host that predates the percentage field still reports the legacy pixel
     * size; deriving the percentage from it keeps the widget at its old size
     * instead of collapsing to the minimum while the Host is out of date.
     * @param {object} config the widget configuration.
     * @returns {number} a percentage in 2..60.
     */
    function widgetSizePct(config) {
      const source = config === null || config === undefined ? {} : config
      if (typeof source.sizePct === 'number' && Number.isFinite(source.sizePct)) {
        return clamp(Math.round(source.sizePct), 2, 60)
      }
      if (typeof source.size === 'number' && Number.isFinite(source.size) && source.size > 0) {
        // 900px is the reference height the Host migration uses as well.
        return clamp(Math.round((source.size / 900) * 100), 2, 60)
      }
      return 22
    }

    /**
     * The widget clip's playback speed, clamped to the range the clip holds up
     * at (30 fps source: below a quarter speed it reads as a slideshow).
     * @param {object} config the widget configuration.
     * @returns {number} a multiplier in 0.25..3.
     */
    function widgetSpeedOf(config) {
      const source = config === null || config === undefined ? {} : config
      const value = typeof source.speed === 'number' ? source.speed : Number(source.speed)
      if (!Number.isFinite(value) || value <= 0) return 1
      return clamp(value, 0.25, 3)
    }

    /**
     * Build a page-wide preview flag.
     *
     * The settings page owns it so a widget or strip can be shown while no
     * audio is playing. Never persisted.
     * @returns {{ value: boolean, set: (next: boolean) => void, subscribe: (listener: () => void) => () => void }}
     */
    function createPreviewFlag() {
      return {
        value: false,
        /** @type {Set<() => void>} */
        listeners: new Set(),
        /**
         * @param {boolean} next preview state.
         */
        set(next) {
          if (this.value === next) return
          this.value = next
          for (const listener of [...this.listeners]) {
            try {
              listener()
            } catch {
              // A crashed reader must not stop the others.
            }
          }
        },
        /**
         * @param {() => void} listener re-render callback.
         * @returns {() => void} unsubscribe.
         */
        subscribe(listener) {
          this.listeners.add(listener)
          return () => {
            this.listeners.delete(listener)
          }
        },
      }
    }

    /** Preview flag owned by the settings page so the widget can be placed
     * while no audio is playing. Not persisted. */
    const widgetPreview = createPreviewFlag()
    /** Same idea for the spectrum strip. */
    const spectrumPreview = createPreviewFlag()

    /**
     * Subscribe a component to a preview flag.
     * @param {{ value: boolean, subscribe: (listener: () => void) => () => void }} flag the flag.
     * @returns {boolean} whether the preview is on.
     */
    function usePreviewFlag(flag) {
      const [value, setValue] = useState(flag.value)
      useEffect(() => {
        const unsubscribe = flag.subscribe(() => setValue(flag.value))
        return () => {
          unsubscribe()
        }
      }, [flag])
      return value
    }

    /**
     * @returns {boolean} whether the settings page asked for a widget preview.
     */
    function useWidgetPreview() {
      return usePreviewFlag(widgetPreview)
    }

    /**
     * @returns {boolean} whether the settings page asked for a spectrum preview.
     */
    function useSpectrumPreview() {
      return usePreviewFlag(spectrumPreview)
    }

    /** Distance below which a pixel is treated as background. */
    const KEY_LOW = 16
    /** Distance above which a pixel is fully kept. */
    const KEY_HIGH = 68
    /** Squared forms, so the per-pixel loop avoids a square root. */
    const KEY_LOW_SQ = KEY_LOW * KEY_LOW
    const KEY_HIGH_SQ = KEY_HIGH * KEY_HIGH
    /**
     * Upper bound on the pixels keyed per repaint.
     *
     * Keying reads back, walks and writes the whole surface in JS. A large
     * widget at device resolution reached hundreds of thousands of pixels per
     * frame, which is what made the clip look choppy; above this budget the
     * buffer is processed smaller and scaled up, trading a little edge detail
     * for a steady frame rate.
     */
    const MAX_PROCESS_PIXELS = 200000
    /** The source is ~30 fps, so repainting faster than this gains nothing. */
    const PAINT_MIN_INTERVAL_MS = 1000 / 40

    /**
     * Learn the background colour from the clip's four corners.
     * @param {Uint8ClampedArray} data RGBA pixels.
     * @param {number} width frame width.
     * @param {number} height frame height.
     * @returns {{r: number, g: number, b: number} | null} the modal corner colour.
     */
    function sampleKeyColor(data, width, height) {
      const points = [[2, 2], [width - 3, 2], [2, height - 3], [width - 3, height - 3]]
      const counts = new Map()
      for (const [x, y] of points) {
        const index = (y * width + x) * 4
        const key = `${data[index] >> 3}:${data[index + 1] >> 3}:${data[index + 2] >> 3}`
        const found = counts.get(key)
        if (found === undefined) counts.set(key, { r: data[index], g: data[index + 1], b: data[index + 2], n: 1 })
        else found.n += 1
      }
      let best = null
      for (const candidate of counts.values()) {
        if (best === null || candidate.n > best.n) best = candidate
      }
      return best
    }

    /**
     * Turn the sampled background colour transparent, feathering the edge so
     * the glow around the artwork survives instead of being cut off.
     * @param {Uint8ClampedArray} data RGBA pixels, modified in place.
     * @param {{r: number, g: number, b: number}} key background colour.
     */
    function applyKeyColor(data, key) {
      for (let index = 0; index < data.length; index += 4) {
        const dr = data[index] - key.r
        const dg = data[index + 1] - key.g
        const db = data[index + 2] - key.b
        const distanceSq = dr * dr + dg * dg + db * db
        if (distanceSq <= KEY_LOW_SQ) {
          data[index + 3] = 0
        } else if (distanceSq < KEY_HIGH_SQ) {
          // Only edge pixels take the square root; the flat background and the
          // solid artwork skip it entirely.
          const distance = Math.sqrt(distanceSq)
          data[index + 3] = Math.round(data[index + 3] * ((distance - KEY_LOW) / (KEY_HIGH - KEY_LOW)))
        }
      }
    }

    /**
     * The draggable video widget. It sits in the frame-wide overlay, takes
     * pointer events only while it is visible, and mirrors the engine's gain so
     * its fade matches the sound exactly.
     * @param {object} props slot props.
     * @returns {object | null} the widget, or null when the user keeps it off.
     */
    function WidgetLayer(props) {
      const { settings } = useSettings()
      const preview = useWidgetPreview()
      const widget = settings !== null && settings.widget !== null && settings.widget !== undefined
        ? settings.widget
        : null
      const enabled = widget !== null && widget.enabled === true
      const sizePct = widgetSizePct(widget)
      const keyed = widget === null ? true : widget.keyed !== false
      const flipH = widget !== null && widget.flipH === true
      const flipV = widget !== null && widget.flipV === true
      const configuredAspect = widget === null ? 0.906 : clamp(widget.aspect, 0.2, 5)
      const speed = widgetSpeedOf(widget)
      // The widget normalises the fade curve against this, so its steady state
      // is fully opaque whatever the volume is.
      const volume = settings !== null && typeof settings.volume === 'number'
        ? clamp(settings.volume, 0, 1)
        : 1
      const videoTag = widget !== null && widget.custom !== null && widget.custom !== undefined
        ? `${widget.custom.savedAt}:${widget.custom.size}`
        : 'builtin'
      const snapEnabled = widget !== null && widget.snapToComposer === true
      // Pixel geometry, needed to keep a snapped widget on screen.
      const sizePctForSnap = widgetSizePct(widget)
      const aspectForSnap = widget === null ? 0.906 : clamp(widget.aspect, 0.2, 5)
      const snapHeightPx = clamp((Math.min(window.innerWidth, window.innerHeight) * sizePctForSnap) / 100, 48, 1200)
      const snapWidthPx = snapHeightPx * aspectForSnap
      const storedSnapX = clamp(Math.round(widget === null ? 0 : widget.snapOffsetX), -2400, 2400)
      const snapOffsetY = clamp(Math.round(widget === null ? 0 : widget.snapOffsetY), -600, 600)
      const maxOpacity = clamp(typeof widget === 'object' && widget !== null && typeof widget.opacity === 'number'
        ? widget.opacity
        : 1, 0.05, 1)

      const [measuredAspect, setMeasuredAspect] = useState(null)
      const [dragPos, setDragPos] = useState(null)
      const [canvasSize, setCanvasSize] = useState({ w: 0, h: 0 })
      const [snapBox, setSnapBox] = useState(null)
      /** Horizontal offset while a snapped widget is being dragged. */
      const [dragOffsetX, setDragOffsetX] = useState(null)
      // The reachable horizontal window depends on where the composer sits, so a
      // fixed range cannot express "as far right as the screen goes".
      const snapRange = snapBox === null
        ? { min: -2400, max: 2400 }
        : {
          min: Math.min(-2400, 2 - snapBox.left),
          max: Math.max(2400, window.innerWidth - snapWidthPx - snapBox.left - 2),
        }
      const snapOffsetX = clamp(storedSnapX, snapRange.min, snapRange.max)
      const dragRef = useRef(null)
      const dragPosRef = useRef(null)
      const wrapRef = useRef(null)
      const videoRef = useRef(null)
      const canvasRef = useRef(null)
      const shownRef = useRef(false)
      const aspectRef = useRef(0)

      const aspect = measuredAspect === null ? configuredAspect : measuredAspect
      const baseX = widget === null ? 0.1 : clamp(widget.x, 0, 1)
      const baseY = widget === null ? 0.86 : clamp(widget.y, 0, 1)
      const position = dragPos !== null ? dragPos : { x: baseX, y: baseY }

      // The whole layout is CSS, so a window resize reflows it without any
      // JavaScript: the size is a share of the shorter side, the anchor is a
      // percentage of the viewport, and clamp() keeps the box on screen.
      const sizeExpr = `clamp(48px, min(${sizePct}vh, ${sizePct}vw), 1200px)`
      const widthExpr = `calc(${sizeExpr} * ${aspect.toFixed(4)})`
      const halfWidthExpr = `calc(${sizeExpr} * ${(aspect / 2).toFixed(4)})`
      const halfHeightExpr = `calc(${sizeExpr} / 2)`
      const xPercent = `${(position.x * 100).toFixed(3)}%`
      const yPercent = `${(position.y * 100).toFixed(3)}%`
      const leftExpr = `clamp(2px, calc(${xPercent} - ${halfWidthExpr}), calc(100% - ${widthExpr} - 2px))`
      const topExpr = `clamp(2px, calc(${yPercent} - ${halfHeightExpr}), calc(100% - ${sizeExpr} - 2px))`

      // Only the canvas backing store needs pixel numbers, and it follows the
      // element's rendered size whichever way that size changed.
      useEffect(() => {
        if (!enabled) return undefined
        const wrap = wrapRef.current
        if (wrap === null || typeof ResizeObserver !== 'function') return undefined
        const measure = (width, height) => {
          const scale = Math.max(0.5, Math.min(
            2,
            Math.min(typeof window.devicePixelRatio === 'number' ? window.devicePixelRatio : 1,
              Math.sqrt(MAX_PROCESS_PIXELS / Math.max(1, width * height))),
          ))
          const next = {
            w: Math.max(1, Math.round(width * scale)),
            h: Math.max(1, Math.round(height * scale)),
          }
          setCanvasSize((previous) => (previous.w === next.w && previous.h === next.h ? previous : next))
        }
        const observer = new ResizeObserver((entries) => {
          const entry = entries[0]
          if (entry === undefined) return
          const box = entry.contentRect
          measure(box.width, box.height)
        })
        observer.observe(wrap)
        return () => observer.disconnect()
      }, [enabled])

      // Drives the video, mirrors the audio level into opacity, and repaints the
      // keyed frame, all on one loop, so a paused clip costs nothing.
      useEffect(() => {
        if (!enabled) return undefined
        const video = videoRef.current
        const canvas = canvasRef.current
        const context2d = canvas === null ? null : canvas.getContext('2d', { willReadFrequently: true })
        if (context2d !== null) {
          // Downscaling a 444px clip into a small widget needs real resampling;
          // the default low-quality filter is what made small sizes look mushy.
          context2d.imageSmoothingEnabled = true
          context2d.imageSmoothingQuality = 'high'
        }
        let keyColor = null
        let raf = 0
        let lastPaint = 0
        let lastOpacity = -1
        let lastVisible = null

        const paint = () => {
          if (video === null || canvas === null || context2d === null) return
          if (video.readyState < 2) return
          const width = canvas.width
          const height = canvas.height
          try {
            context2d.clearRect(0, 0, width, height)
            context2d.drawImage(video, 0, 0, width, height)
            if (!keyed) return
            const image = context2d.getImageData(0, 0, width, height)
            if (keyColor === null) keyColor = sampleKeyColor(image.data, width, height)
            if (keyColor !== null) {
              applyKeyColor(image.data, keyColor)
              context2d.putImageData(image, 0, 0)
            }
          } catch {
            // A frame that is not decodable yet is simply skipped.
          }
        }

        /**
         * Repaint at most as often as the source produces frames. Keying costs
         * a readback, a pixel walk and a writeback, so doing it on every
         * animation frame burned the budget without showing new content.
         */
        const paintIfDue = () => {
          const now = typeof performance === 'object' && performance !== null ? performance.now() : Date.now()
          if (now - lastPaint < PAINT_MIN_INTERVAL_MS) return
          lastPaint = now
          paint()
        }

        const tick = () => {
          const wrap = wrapRef.current
          if (wrap !== null) {
            // Follow the fade envelope, not the raw gain: the gain is capped by
            // the volume setting, which would otherwise become the widget's
            // maximum opacity.
            const level = preview ? 1 : engine.envelope(volume)
            const opacity = Math.max(0, Math.min(1, level * maxOpacity))
            // Writing the same value every frame still invalidates style, so
            // only touch the DOM when something actually changed.
            if (Math.abs(opacity - lastOpacity) > 0.005) {
              wrap.style.opacity = String(opacity)
              lastOpacity = opacity
            }
            const visible = opacity > 0.02
            if (visible !== lastVisible) {
              wrap.style.pointerEvents = visible ? 'auto' : 'none'
              lastVisible = visible
            }
            if (video !== null) {
              if (visible) {
                if (video.paused) {
                  // Restart from the first frame each time it appears.
                  if (!shownRef.current) {
                    try {
                      video.currentTime = 0
                    } catch {
                      // A clip that has not loaded yet starts wherever it can.
                    }
                  }
                  void video.play().catch(() => {})
                }
                paintIfDue()
              } else if (!video.paused) {
                video.pause()
              }
            }
            shownRef.current = visible
          }
          raf = requestAnimationFrame(tick)
        }
        raf = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(raf)
      }, [enabled, preview, keyed, canvasSize.w, canvasSize.h, videoTag])

      // Playback speed is set imperatively: React does not manage playbackRate,
      // and a fresh source resets it, so it is re-applied whenever it changes.
      useEffect(() => {
        const video = videoRef.current
        if (video === null) return
        try {
          video.playbackRate = speed
        } catch {
          // A rate outside the browser's support keeps the previous one.
        }
      }, [speed, videoTag])

      const pointerDown = (event) => {
        if (!enabled) return
        const wrap = wrapRef.current
        if (wrap === null) return
        try {
          wrap.setPointerCapture(event.pointerId)
        } catch {
          // Capture is best effort; dragging still works without it.
        }
        // The element knows its own geometry, so the drag never depends on a
        // mirrored copy of the layout.
        const rect = wrap.getBoundingClientRect()
        dragRef.current = {
          pointerId: event.pointerId,
          offsetX: event.clientX - rect.left,
          offsetY: event.clientY - rect.top,
          width: rect.width,
          height: rect.height,
          // Snapped: only the horizontal offset may move.
          snapped: snapBox !== null,
          startX: event.clientX,
          startOffsetX: snapOffsetX,
        }
        dragPosRef.current = { x: position.x, y: position.y }
        setDragPos({ x: position.x, y: position.y })
        event.preventDefault()
      }

      const pointerMove = (event) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        if (drag.snapped === true) {
          const nextOffset = clamp(drag.startOffsetX + (event.clientX - drag.startX), snapRange.min, snapRange.max)
          setDragOffsetX(nextOffset)
          return
        }
        const vw = Math.max(1, window.innerWidth)
        const vh = Math.max(1, window.innerHeight)
        const maxLeft = Math.max(2, vw - drag.width - 2)
        const maxTop = Math.max(2, vh - drag.height - 2)
        const nextLeft = Math.min(maxLeft, Math.max(2, event.clientX - drag.offsetX))
        const nextTop = Math.min(maxTop, Math.max(2, event.clientY - drag.offsetY))
        const next = {
          x: (nextLeft + drag.width / 2) / vw,
          y: (nextTop + drag.height / 2) / vh,
        }
        dragPosRef.current = next
        setDragPos(next)
      }

      const pointerUp = (event) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        const wrap = wrapRef.current
        if (wrap !== null) {
          try {
            wrap.releasePointerCapture(event.pointerId)
          } catch {
            // Capture may already be gone.
          }
        }
        const snapDrag = drag.snapped === true ? dragOffsetX : null
        if (snapDrag !== null && settings !== null) {
          const nextOffset = clamp(snapDrag, snapRange.min, snapRange.max)
          try {
            store.set({
              ...settings,
              widget: { ...settings.widget, snapOffsetX: nextOffset },
            }, null)
          } catch {
            // A frozen store only costs the optimistic frame.
          }
          setDragOffsetX(null)
          void store.save({ widget: { snapOffsetX: nextOffset } }).catch(() => {})
          return
        }
        const settled = dragPosRef.current
        dragPosRef.current = null
        if (settled !== null && settings !== null) {
          const x = clamp(settled.x, 0, 1)
          const y = clamp(settled.y, 0, 1)
          // Write the spot into the snapshot before clearing the drag position,
          // otherwise the widget renders at the old spot until the POST returns
          // and visibly jumps on release.
          try {
            store.set({
              ...settings,
              widget: { ...settings.widget, x, y },
            }, null)
          } catch {
            // A frozen store only costs the optimistic frame.
          }
          setDragPos(null)
          // Saving here is what makes the next launch restore this spot.
          void store.save({ widget: { x, y } }).catch(() => {})
          return
        }
        setDragPos(null)
      }

      // Composer snap: ride the input box's top edge, re-measured on resize and
      // scroll because the composer moves with the conversation.
      useEffect(() => {
        if (!enabled || !snapEnabled) {
          setSnapBox(null)
          setDragOffsetX(null)
          return undefined
        }
        let reported = ''
        const measure = () => {
          const found = findComposerSeat()
          const stamp = found === null ? 'missing' : found.via
          if (stamp !== reported) {
            reported = stamp
            try {
              void fetch(`${BASE}/diagnostic`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: `widget-snap=${stamp}`, instance: 'widget' }),
                keepalive: true,
              }).catch(() => {})
            } catch {
              // Diagnostics must never break the widget.
            }
          }
          if (found === null) {
            setSnapBox(null)
            return
          }
          const rect = found.node.getBoundingClientRect()
          const next = {
            left: Math.round(rect.left),
            bottom: Math.round(window.innerHeight - rect.top),
          }
          setSnapBox((previous) => (previous !== null
            && previous.left === next.left
            && previous.bottom === next.bottom ? previous : next))
        }
        measure()
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        const timer = window.setInterval(measure, 1000)
        return () => {
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
          window.clearInterval(timer)
        }
      }, [enabled, snapEnabled, snapOffsetX, snapOffsetY])

      if (!enabled) return null

      // Snapped to the composer: the bottom edge rides the input box's top edge,
      // so the widget never overlaps the place the user types.
      const snapStyle = snapBox === null
        ? { left: leftExpr, top: topExpr }
        : {
          left: `${snapBox.left + (dragOffsetX === null ? snapOffsetX : dragOffsetX)}px`,
          bottom: `${snapBox.bottom + snapOffsetY}px`,
          top: 'auto',
        }

      return h('div', {
        ref: wrapRef,
        role: 'presentation',
        onPointerDown: pointerDown,
        onPointerMove: pointerMove,
        onPointerUp: pointerUp,
        onPointerCancel: pointerUp,
        style: {
          position: 'fixed',
          ...snapStyle,
          width: widthExpr,
          height: sizeExpr,
          opacity: 0,
          pointerEvents: 'none',
          cursor: snapBox === null ? 'grab' : 'ew-resize',
          touchAction: 'none',
          userSelect: 'none',
          zIndex: 45,
          willChange: 'opacity',
        },
      },
      h('video', {
        ref: videoRef,
        src: `${BASE}/widget?v=${encodeURIComponent(videoTag)}`,
        loop: true,
        muted: true,
        playsInline: true,
        preload: 'auto',
        'aria-hidden': 'true',
        onLoadedMetadata: (event) => {
          const element = event.target
          const nativeWidth = Number(element.videoWidth) || 0
          const nativeHeight = Number(element.videoHeight) || 0
          if (nativeWidth <= 0 || nativeHeight <= 0) return
          const ratio = nativeWidth / nativeHeight
          setMeasuredAspect(ratio)
          try {
            // A new source drops the rate back to 1, so set it again here.
            element.playbackRate = speed
          } catch {
            // Out-of-range rates keep the default speed.
          }
          // Remember the real aspect so the settings page can place the widget
          // against the same box the page uses.
          if (settings !== null && Math.abs(ratio - configuredAspect) > 0.02 && Math.abs(ratio - aspectRef.current) > 0.02) {
            aspectRef.current = ratio
            void store.save({ widget: { aspect: ratio } }).catch(() => {})
          }
        },
        style: {
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          opacity: 0,
          pointerEvents: 'none',
        },
      }),
      h('canvas', {
        ref: canvasRef,
        width: canvasSize.w === 0 ? 1 : canvasSize.w,
        height: canvasSize.h === 0 ? 1 : canvasSize.h,
        'aria-hidden': 'true',
        style: {
          position: 'relative',
          display: 'block',
          width: '100%',
          height: '100%',
          transform: `scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
          pointerEvents: 'none',
        },
      }))
    }

    // ---- spectrum ----

    /** Bounds of the two shape knobs the settings page exposes. */
    const MIN_SPECTRUM_BARS = 6
    const MAX_SPECTRUM_BARS = 64
    const MIN_SPECTRUM_BAR_LENGTH = 1
    const MAX_SPECTRUM_BAR_LENGTH = 25
    /** Repaint ceiling: the bars only need to look alive. */
    const SPECTRUM_MIN_FRAME_MS = 1000 / 30
    /** Bins worth drawing: above ~15 kHz recordings carry almost nothing. */
    const SPECTRUM_USABLE_BINS = 256
    const SPECTRUM_USABLE_RATIO = 0.62
    /**
     * Each band keeps a slow peak hold, and the bar shows where the current level
     * sits between that peak and a gate. Peaks therefore reach full length while
     * ordinary passages fall to rest — the bounce, without pinning every bar at
     * the ceiling. The `amplitude` setting raises the gate and speeds the fall.
     */
    const SPECTRUM_HOLD_DECAY = 0.999
    /** Gate (0..1) and fall rate at amplitude 1.0. */
    const SPECTRUM_GATE_BASE = 0.5
    const SPECTRUM_GATE_PER_GAIN = 0.12
    const SPECTRUM_FALL_BASE = 0.6
    const SPECTRUM_FALL_PER_GAIN = 0.1
    /** Rise is quick and fixed; the drop is what the amplitude setting shapes. */
    const SPECTRUM_RISE = 0.55

    /**
     * Frequency bands, low at the bottom, spaced logarithmically so the bass
     * does not take over the whole strip.
     * @param {number} barCount how many rows the strip currently holds.
     * @returns {Array<[number, number]>} inclusive-exclusive bin ranges per bar.
     */
    function spectrumRanges(barCount, binCount) {
      // Never ask for more bins than the analyser reports.
      const reported = binCount === undefined ? SPECTRUM_USABLE_BINS : binCount
      const usable = Math.max(8, Math.min(
        Math.floor(reported * SPECTRUM_USABLE_RATIO),
        SPECTRUM_USABLE_BINS,
      ))
      // One row per bin at most, so every bar owns a distinct slice.
      const rows = Math.max(1, Math.min(barCount, usable))
      // Round the log curve into bin boundaries, then force them to increase:
      // without this the lowest rows all rounded onto the same bin and moved in
      // lockstep.
      const boundaries = []
      for (let index = 0; index <= rows; index += 1) {
        boundaries.push(Math.round(((index / rows) ** 1.6) * usable))
      }
      for (let index = 1; index <= rows; index += 1) {
        if (boundaries[index] <= boundaries[index - 1]) boundaries[index] = boundaries[index - 1] + 1
      }
      if (boundaries[rows] > usable) {
        boundaries[rows] = usable
        for (let index = rows - 1; index >= 0; index -= 1) {
          if (boundaries[index] >= boundaries[index + 1]) boundaries[index] = boundaries[index + 1] - 1
        }
      }
      const ranges = []
      for (let index = 0; index < rows; index += 1) {
        ranges.push([boundaries[index], boundaries[index + 1]])
      }
      return ranges
    }

    /**
     * The sidebar column, in CSS pixels.
     *
     * The sidebar is a plain `<div>` with a hashed class, so it cannot be
     * selected by name; it does expose `data-sidebar-toggle` and
     * `data-sidebar-scrollport` inside itself, and this footer carries our own
     * entry. From any of those, climb until an ancestor looks like the column:
     * tall, narrower than half the window.
     * @returns {{ right: number, top: number, bottom: number, via: string } | null} the column bounds.
     */
    function findSidebarColumn() {
      let starts = []
      try {
        starts = [
          ['scrollport', document.querySelector('[data-sidebar-scrollport]')],
          ['toggle', document.querySelector('[data-sidebar-toggle]')],
          ['entry', document.querySelector('.sound-set-entry')],
        ]
      } catch {
        return null
      }
      const viewportWidth = window.innerWidth
      const viewportHeight = window.innerHeight
      for (const [via, start] of starts) {
        if (start === null || start === undefined) continue
        let node = start
        let match = null
        // Climb all the way and keep the outermost match: an inner scroll area
        // also looks like a column, and stopping at the first hit made the
        // measured span jump between runs.
        for (let depth = 0; depth < 8 && node !== null; depth += 1) {
          const rect = node.getBoundingClientRect()
          if (rect.width > 40 && rect.height > viewportHeight * 0.5 && rect.width < viewportWidth * 0.5) {
            match = {
              right: Math.round(rect.right),
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              via,
            }
          }
          node = node.parentElement
        }
        if (match !== null) return match
      }
      return null
    }

    /**
     * The input box container, with a fallback chain.
     *
     * `[data-composer-seat]` is what the chat package itself queries, but if it
     * is absent (older shell, different layout) the editor element still gives a
     * usable top edge.
     * @returns {{ node: Element, via: string } | null} the anchor and its hook.
     */
    function findComposerSeat() {
      try {
        const direct = document.querySelector('[data-composer-seat]')
        if (direct !== null) return { node: direct, via: 'seat' }
        const scroller = document.querySelector('[data-conversation-scroll]')
        const inner = scroller === null ? null : scroller.querySelector('[data-composer-seat]')
        if (inner !== null) return { node: inner, via: 'scroll' }
        const editable = document.querySelector('textarea, [contenteditable="true"], [contenteditable=""]')
        if (editable !== null) {
          let node = editable
          for (let depth = 0; depth < 5 && node !== null; depth += 1) {
            const rect = node.getBoundingClientRect()
            if (rect.width > window.innerWidth * 0.25) return { node, via: 'editor' }
            node = node.parentElement
          }
          return { node: editable, via: 'editor' }
        }
      } catch {
        return null
      }
      return null
    }

    /**
     * The spectrum strip living at the left edge of the conversation.
     *
     * It reads the analyser the engine keeps after the gain node, so the bars
     * follow the same fade the sound does, and it is anchored after the sidebar
     * so it sits beside the conversation rather than on top of the navigation.
     * Its rows never extend past the column, so it cannot spill into the header
     * or the composer.
     * @returns {object | null} the strip, or null when disabled.
     */
    function SpectrumLayer(props) {
      const { settings } = useSettings()
      // A strip beside the conversation makes no sense on the blank new-session
      // screen, so it only appears once a Session is open.
      const openSession = useConversationSubject(props).visible
      const fallback = FALLBACK_SETTINGS.spectrum
      const cfg = settings !== null && settings.spectrum !== null && settings.spectrum !== undefined
        ? settings.spectrum
        : fallback
      const enabled = cfg === null || cfg.enabled !== false
      const heightPct = clamp(Math.round(typeof cfg.maxHeightPct === 'number' ? cfg.maxHeightPct : fallback.maxHeightPct), 5, 100)
      const barCount = clamp(Math.round(typeof cfg.bars === 'number' ? cfg.bars : fallback.bars), 6, 64)
      const barLengthPct = clamp(Math.round(typeof cfg.barLengthPct === 'number' ? cfg.barLengthPct : fallback.barLengthPct), 1, 25)
      const softEnd = cfg.softEnd === true
      const gradient = cfg.gradient === true
      const gradientDirection = cfg.gradientDirection === 'up' || cfg.gradientDirection === 'middle'
        ? cfg.gradientDirection
        : 'down'
      const gradientFrom = typeof cfg.gradientFrom === 'string' ? cfg.gradientFrom : '#ffffff'
      const gradientTo = typeof cfg.gradientTo === 'string' ? cfg.gradientTo : '#8ab4ff'
      const radiusHead = clamp(Math.round(typeof cfg.radiusHead === 'number' ? cfg.radiusHead : 3), 0, 24)
      const radiusTail = clamp(Math.round(typeof cfg.radiusTail === 'number' ? cfg.radiusTail : 3), 0, 24)
      const offsetPx = clamp(Math.round(typeof cfg.offsetPx === 'number' ? cfg.offsetPx : 0), -200, 400)
      const offsetYPx = clamp(Math.round(typeof cfg.offsetYPx === 'number' ? cfg.offsetYPx : 0), -400, 400)
      const color = typeof cfg.color === 'string' ? cfg.color : fallback.color
      const alpha = clamp(typeof cfg.opacity === 'number' ? cfg.opacity : fallback.opacity, 0.05, 1)
      const volume = settings !== null && typeof settings.volume === 'number' ? clamp(settings.volume, 0, 1) : 1
      const following = cfg.followAudio === true
      const gain = clamp(typeof cfg.gain === 'number' ? cfg.gain : 1, 0.3, 3)
      const previewOn = useSpectrumPreview()
      useEffect(() => {
        const stamp = `gradient=${gradient} dir=${gradientDirection}`
          + ` rHead=${radiusHead} rTail=${radiusTail} softEnd=${softEnd}`
        if (stamp === lastReported.current) return
        lastReported.current = stamp
        try {
          void fetch(`${BASE}/diagnostic`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: `spectrum-options ${stamp}`, instance: 'spectrum' }),
            keepalive: true,
          }).catch(() => {})
        } catch {
          // Diagnostics must never break the strip.
        }
      }, [gradient, gradientDirection, radiusHead, radiusTail, softEnd])
      // The strip belongs to an open conversation; a preview still has to work
      // from the blank new-session screen, where the user may be setting it up.
      const visible = enabled && (openSession || previewOn)

      const stripRef = useRef(null)
      const canvasRef = useRef(null)
      const [column, setColumn] = useState(null)
      const lastReported = useRef('')
      const [viewport, setViewport] = useState(() => ({
        w: typeof window === 'undefined' ? 1440 : window.innerWidth,
        h: typeof window === 'undefined' ? 900 : window.innerHeight,
      }))
      const right = column === null ? 56 : column.right
      const top = column === null ? 0 : column.top
      const bottom = column === null ? viewport.h : column.bottom
      const span = Math.max(48, bottom - top - 8)
      const stripHeight = Math.max(48, Math.min(Math.round((span * heightPct) / 100), span))
      const centre = top + (bottom - top) / 2
      // The bar length is a share of the window width, so the whole strip scales
      // with the window instead of staying at a fixed pixel size.
      const stripWidth = clamp(Math.round((viewport.w * barLengthPct) / 100), 8, 480)

      // Sit flush against the sidebar's right edge, at the left edge of the
      // conversation. Re-measure on resize and on a slow poll: collapsing the
      // column is animated and does not always fire a resize.
      useEffect(() => {
        if (!visible) return undefined
        let reported = ''
        const measure = () => {
          const found = findSidebarColumn()
          setColumn((previous) => {
            if (previous === null && found === null) return previous
            if (previous !== null && found !== null
              && previous.right === found.right
              && previous.top === found.top
              && previous.bottom === found.bottom) return previous
            return found
          })
          // One record per distinct measurement: enough to tell from disk
          // whether the sidebar was found at all, and by which hook.
          const stamp = found === null ? 'fallback' : `${found.right}x${found.top}..${found.bottom}:${found.via}`
          if (stamp === reported) return
          reported = stamp
          try {
            void fetch(`${BASE}/diagnostic`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: `spectrum-anchor=${stamp}`, instance: 'spectrum' }),
              keepalive: true,
            }).catch(() => {})
          } catch {
            // Diagnostics must never break the strip.
          }
        }
        measure()
        const onResize = () => {
          setViewport((previous) => {
            const w = window.innerWidth
            const h = window.innerHeight
            return previous.w === w && previous.h === h ? previous : { w, h }
          })
          measure()
        }
        onResize()
        window.addEventListener('resize', onResize)
        const timer = window.setInterval(measure, 2000)
        return () => {
          window.removeEventListener('resize', onResize)
          window.clearInterval(timer)
        }
      }, [visible])

      // Draw loop: read the analyser, smooth each band, paint one row per band.
      useEffect(() => {
        if (!visible) return undefined
        const strip = stripRef.current
        const canvas = canvasRef.current
        if (strip === null || canvas === null) return undefined
        const context2d = canvas.getContext('2d')
        if (context2d === null) return undefined

        const bins = new Uint8Array(engine.binCount())
        const levels = new Float32Array(MAX_SPECTRUM_BARS)
        const holds = new Float32Array(MAX_SPECTRUM_BARS)
        let frame = 0
        let lastPaint = 0
        let shownOpacity = -1
        let cachedBars = 0
        let cachedRanges = []
        // Tracks whether the resting frame has already been drawn, so closing a
        // preview paints the drained state once instead of leaving the old one.
        let restPainted = false

        const paint = (stamp) => {
          const rect = strip.getBoundingClientRect()
          const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
          const width = Math.max(1, Math.round(rect.width * dpr))
          const height = Math.max(1, Math.round(rect.height * dpr))
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width
            canvas.height = height
          }
          // Following the audio means the strip appears and disappears with the
          // sound. Left off, it stays on screen at all times.
          const envelope = engine.envelope(volume)
          const opacity = previewOn || !following
            ? alpha
            : Math.round(envelope * alpha * 1000) / 1000
          if (Math.abs(opacity - shownOpacity) > 0.01) {
            shownOpacity = opacity
            strip.style.opacity = String(opacity)
          }
          if (opacity <= 0.01) return

          // Rows are a setting, but a strip shorter than the row count cannot
          // hold them: cap by the pixel budget so bars never overlap.
          const requested = clamp(
            Math.round(barCount),
            MIN_SPECTRUM_BARS,
            Math.min(MAX_SPECTRUM_BARS, Math.max(MIN_SPECTRUM_BARS, Math.floor(height))),
          )
          if (requested !== cachedBars) {
            cachedBars = requested
            cachedRanges = spectrumRanges(requested, bins.length)
          }
          // The mapper may hand back fewer rows than asked for (one row per bin
          // at most), so everything below works off what it actually produced.
          const rows = cachedRanges.length

          // A stopped clip drains the bars to their resting length rather than
          // freezing them. Once the drained frame is on screen there is nothing
          // left to draw until something plays again.
          const playing = previewOn || engine.playing === true
          let highest = 0
          for (let index = 0; index < rows; index += 1) {
            if (levels[index] > highest) highest = levels[index]
          }
          if (!playing && highest < 0.004 && restPainted) return

          if (playing && !previewOn) engine.spectrumInto(bins)
          context2d.clearRect(0, 0, width, height)
          // One slot per row, each bar centred inside it, so the column always
          // fits no matter how many rows the setting asks for.
          const slot = height / rows
          const barHeight = Math.max(1, Math.min(slot * 0.72, slot - 1))
          const inset = Math.max(0, (slot - barHeight) / 2)

          // A flat colour, or a two-stop gradient running along the strip.
          let fill = color
          if (gradient) {
            const upwards = gradientDirection === 'up'
            const stops = upwards
              ? context2d.createLinearGradient(0, height, 0, 0)
              : context2d.createLinearGradient(0, 0, 0, height)
            if (gradientDirection === 'middle') {
              stops.addColorStop(0, gradientFrom)
              stops.addColorStop(0.5, gradientTo)
              stops.addColorStop(1, gradientFrom)
            } else {
              stops.addColorStop(0, gradientFrom)
              stops.addColorStop(1, gradientTo)
            }
            fill = stops
          }
          context2d.fillStyle = fill

          // The head is the growing end (right), the tail sits at the sidebar.
          const headRadius = Math.min(radiusHead * dpr, barHeight / 2)
          const tailRadius = Math.min(radiusTail * dpr, barHeight / 2)
          const barRadius = [tailRadius, headRadius, headRadius, tailRadius]

          for (let index = 0; index < rows; index += 1) {
            let target = 0
            if (playing && previewOn) {
              // Preview has no audio to read, so synthesise a lively pattern
              // that shows what the strip looks like while it is playing.
              const seconds = stamp * 0.001
              target = 0.22 + 0.62 * Math.abs(Math.sin(seconds * 2.1 + index * 0.55))
                * Math.abs(Math.sin(seconds * 0.87 + index * 1.31))
            } else if (playing) {
              const [from, to] = cachedRanges[index]
              let peak = 0
              for (let bin = from; bin < to; bin += 1) {
                const value = bins[bin]
                if (value > peak) peak = value
              }
              // Level relative to this band's own slow peak, then gated: a peak
              // reads full, anything under the gate reads rest.
              const raw = peak / 255
              holds[index] = Math.max(raw, holds[index] * SPECTRUM_HOLD_DECAY)
              const relative = raw / Math.max(holds[index], 0.1)
              const gate = Math.min(0.85, Math.max(0.15,
                SPECTRUM_GATE_BASE + (gain - 1) * SPECTRUM_GATE_PER_GAIN))
              target = Math.min(1, Math.max(0, (relative - gate) / Math.max(1e-6, 1 - gate)))
            }
            // Quick rise, and a fall whose speed follows the amplitude setting.
            const fall = Math.min(0.9, Math.max(0.4, SPECTRUM_FALL_BASE + (gain - 1) * SPECTRUM_FALL_PER_GAIN))
            const rate = target > levels[index] ? SPECTRUM_RISE : fall
            levels[index] = levels[index] * (1 - rate) + target * rate
            const length = Math.max(2, levels[index] * width)
            // Low frequencies at the bottom, like a rotated equaliser.
            const y = height - (index + 1) * slot + inset

            context2d.beginPath()
            if (typeof context2d.roundRect === 'function') {
              try {
                // Per-corner radii: [topLeft, topRight, bottomRight, bottomLeft].
                context2d.roundRect(0, y, length, barHeight, barRadius)
              } catch {
                context2d.rect(0, y, length, barHeight)
              }
            } else {
              context2d.rect(0, y, length, barHeight)
            }
            context2d.fill()
          }
          restPainted = !playing && highest < 0.004
        }

        const tick = (stamp) => {
          frame = window.requestAnimationFrame(tick)
          if (stamp - lastPaint < SPECTRUM_MIN_FRAME_MS) return
          lastPaint = stamp
          try {
            paint(stamp)
          } catch {
            // A failed frame must never stop the loop.
          }
        }
        frame = window.requestAnimationFrame(tick)
        return () => window.cancelAnimationFrame(frame)
      }, [visible, color, alpha, volume, heightPct, previewOn, following, gain, barCount, barLengthPct,
        gradient, gradientDirection, gradientFrom, gradientTo, radiusHead, radiusTail])

      if (!visible) return null

      return h('div', {
        ref: stripRef,
        role: 'presentation',
        'aria-hidden': 'true',
        style: {
          position: 'fixed',
          left: `${right + offsetPx}px`,
          top: `${centre + offsetYPx}px`,
          transform: 'translateY(-50%)',
          width: `${stripWidth}px`,
          // The span is a share of the conversation column, so the rows can
          // never reach into the header or the composer.
          height: `${stripHeight}px`,
          // Optional softening of the far end; off by default.
          maskImage: softEnd ? 'linear-gradient(to top, #000 62%, transparent 100%)' : undefined,
          WebkitMaskImage: softEnd ? 'linear-gradient(to top, #000 62%, transparent 100%)' : undefined,
          opacity: 0,
          pointerEvents: 'none',
          userSelect: 'none',
          zIndex: 44,
          willChange: 'opacity',
        },
      }, h('canvas', {
        ref: canvasRef,
        width: 1,
        height: 1,
        style: {
          display: 'block',
          width: '100%',
          height: '100%',
        },
      }))
    }

    // ---- sidebar entry ----

    /** Open state of the MusicSeek dialog; not persisted. */
    const musicSeek = {
      open: false,
      /** @type {Set<() => void>} */
      listeners: new Set(),
      /**
       * @param {boolean} next open state.
       */
      set(next) {
        if (this.open === next) return
        this.open = next
        for (const listener of [...this.listeners]) {
          try {
            listener()
          } catch {
            // A crashed reader must not stop the others.
          }
        }
      },
      /**
       * @param {() => void} listener re-render callback.
       * @returns {() => void} unsubscribe.
       */
      subscribe(listener) {
        this.listeners.add(listener)
        return () => {
          this.listeners.delete(listener)
        }
      },
    }

    /**
     * @returns {boolean} whether the MusicSeek dialog is open.
     */
    function useMusicSeek() {
      const [value, setValue] = useState(musicSeek.open)
      useEffect(() => {
        const unsubscribe = musicSeek.subscribe(() => setValue(musicSeek.open))
        return () => {
          unsubscribe()
        }
      }, [])
      return value
    }

    /**
     * A monochrome note, so the entry follows the theme's label colour and stays
     * legible in the 56px rail.
     * @returns {object} the icon element.
     */
    function SoundSetIcon() {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        'aria-hidden': 'true',
        style: { flex: '0 0 auto', display: 'block' },
      },
      h('circle', { cx: 8, cy: 17.2, r: 3.2, fill: 'currentColor' }),
      h('rect', { x: 10.2, y: 4.6, width: 2.2, height: 12.9, rx: 1.1, fill: 'currentColor' }),
      h('path', { d: 'M10.2 5.2 19 3.2v3.3l-8.8 2z', fill: 'currentColor' }))
    }

    /** Class carrying the sidebar entry's focus styling. */
    const SOUND_SET_ENTRY_CLASS = 'sound-set-entry'

    /**
     * Sidebar-foot entry beside Settings, hidden when the user turns it off.
     *
     * Its metrics mirror the DeepClear UI entry this slot already hosts (13px /
     * 20px type, a 16px glyph, 10px gap, 7px 10px padding, the same hover and
     * focus tokens) so the two rows read as one list rather than two plugins.
     * @param {{ wide?: boolean }} props owner props: column state.
     * @returns {object | null} the entry, or null when disabled.
     */
    function SoundSetButton(props) {
      const { settings } = useSettings()
      const wide = props.wide !== false
      const [hover, setHover] = useState(false)
      const enabled = settings === null || settings.sidebar !== false
      if (!enabled) return null
      return h('button', {
        type: 'button',
        className: SOUND_SET_ENTRY_CLASS,
        'aria-label': 'Sound Set',
        title: 'Sound Set',
        onClick: () => { musicSeek.set(!musicSeek.open) },
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        style: {
          position: 'relative',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: wide ? 'flex-start' : 'center',
          gap: '10px',
          width: '100%',
          padding: '7px 10px',
          border: 0,
          borderRadius: 'var(--dsw-radius-sm, 6px)',
          background: hover ? 'var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.1))' : 'transparent',
          color: hover ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
          font: 'inherit',
          fontSize: '13px',
          lineHeight: '20px',
          textAlign: 'left',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          // The ring itself lives in the stylesheet so it can tell a mouse click
          // apart from keyboard focus; see SOUND_SET_ENTRY_CLASS.
          outline: 'none',
        },
      },
      h('style', { key: 'css' }, `
        .${SOUND_SET_ENTRY_CLASS}:focus { outline: none; }
        .${SOUND_SET_ENTRY_CLASS}:focus-visible {
          outline: 2px solid var(--dsw-focus-ring-color, #7aaaff);
          outline-offset: 1px;
        }
      `),
      h(SoundSetIcon),
      wide
        ? h('span', {
          style: { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 },
        }, 'Sound Set')
        : null)
    }

    /** Panel surface of the Sound Set dialog: a neutral dark grey. */
    const DIALOG_SURFACE = '#24262b'

    /**
     * Theme tokens redefined inside the dialog so its controls stay legible on
     * that dark surface in either theme. Custom properties inherit, so every
     * row, input and switch inside picks these up without changing the page.
     */
    const DIALOG_TOKENS = {
      '--dsw-alias-bg-overlay': '#24262b',
      '--dsw-alias-bg-layer-1': '#2b2e34',
      '--dsw-alias-bg-layer-2': '#34383f',
      '--dsw-alias-border-l1': 'rgba(255, 255, 255, 0.10)',
      '--dsw-alias-border-l2': 'rgba(255, 255, 255, 0.20)',
      '--dsw-alias-label-primary': '#e8eaee',
      '--dsw-alias-label-secondary': '#a6abb5',
      '--dsw-alias-interactive-bg-hover': 'rgba(255, 255, 255, 0.08)',
      '--dsw-focus-ring-color': '#7aaaff',
    }

    /**
     * The Sound Set dialog: the plugin's own settings, rendered over the app
     * instead of replacing the conversation. Body scrolls so the form fits a
     * short window without the dialog growing past the frame.
     * @returns {object | null} the dialog, or null while closed.
     */
    function SoundSetDialog() {
      const open = useMusicSeek()
      const panelRef = useRef(null)

      useEffect(() => {
        if (!open) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            musicSeek.set(false)
          }
        }
        window.addEventListener('keydown', onKeyDown, true)
        const focusTimer = setTimeout(() => {
          const panel = panelRef.current
          if (panel !== null && typeof panel.focus === 'function') panel.focus()
        }, 0)
        return () => {
          window.removeEventListener('keydown', onKeyDown, true)
          clearTimeout(focusTimer)
        }
      }, [open])

      if (!open) return null

      const close = () => { musicSeek.set(false) }

      return h(Fragment, null,
        h('div', {
          'aria-hidden': 'true',
          onPointerDown: close,
          style: {
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.45)',
            pointerEvents: 'auto',
            zIndex: 90,
          },
        }),
        h('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': 'Sound Set',
          ref: panelRef,
          tabIndex: -1,
          onPointerDown: (event) => { event.stopPropagation() },
          style: {
            position: 'fixed',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            width: 'min(760px, calc(100vw - 48px))',
            maxHeight: 'min(82vh, 900px)',
            display: 'flex',
            flexDirection: 'column',
            // The dialog is dark grey in every theme, so the surface and the text
            // tokens it drives are redefined here instead of inherited.
            background: DIALOG_SURFACE,
            color: 'var(--dsw-alias-label-primary)',
            // Native scrollbars and form chrome follow the surface, not the page.
            colorScheme: 'dark',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: '14px',
            boxShadow: '0 18px 48px rgba(0, 0, 0, 0.38)',
            pointerEvents: 'auto',
            zIndex: 91,
            outline: 'none',
            ...DIALOG_TOKENS,
          },
        },
        h('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '14px 18px',
            borderBottom: '1px solid var(--dsw-alias-border-l1)',
            flex: '0 0 auto',
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '15px' } },
          h(SoundSetIcon),
          h('span', null, 'Sound Set')),
        h('button', {
          type: 'button',
          'aria-label': 'Close',
          title: 'Close',
          onClick: close,
          style: {
            border: 'none',
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: '18px',
            lineHeight: 1,
            cursor: 'pointer',
            padding: '4px 8px',
            borderRadius: '6px',
          },
        }, '×')),
        h('div', { style: { padding: '6px 18px 18px', overflowY: 'auto', flex: '1 1 auto' } },
          h(ThinkingSoundSettings, { view: 'page' })))
      )
    }

    // ---- settings UI ----

    const styles = {
      wrap: {
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '14px',
        lineHeight: '1.5',
      },
      row: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '16px',
        padding: '12px 0',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
      },
      rowStacked: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '12px 0',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
      },
      label: { fontWeight: 500 },
      hint: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '2px' },
      control: { flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: '8px' },
      number: {
        width: '76px',
        padding: '5px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
      },
      range: { width: '160px', accentColor: 'var(--dsw-alias-brand-primary)' },
      colorWell: {
        width: '40px',
        height: '26px',
        padding: '2px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '6px',
        background: 'var(--dsw-alias-bg-layer-1)',
        cursor: 'pointer',
      },
      button: {
        padding: '6px 12px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        cursor: 'pointer',
      },
      buttonDanger: {
        padding: '6px 12px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'transparent',
        color: 'var(--dsw-alias-state-error-primary)',
        font: 'inherit',
        cursor: 'pointer',
      },
      segmented: {
        display: 'inline-flex',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: '7px',
        overflow: 'hidden',
      },
      segment: {
        padding: '5px 12px',
        border: 'none',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit',
        cursor: 'pointer',
      },
      segmentActive: {
        padding: '5px 12px',
        border: 'none',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontWeight: 600,
        cursor: 'pointer',
      },
      fileRow: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        padding: '10px 12px',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      fileName: { fontSize: '13px', wordBreak: 'break-all' },
      muted: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px' },
      ok: { color: 'var(--dsw-alias-state-success-primary)', fontSize: '12px' },
      footer: { display: 'flex', alignItems: 'center', gap: '12px', paddingTop: '14px', flexWrap: 'wrap' },
      /** A rule between component groups. */
      divider: {
        marginTop: '26px',
        marginBottom: '2px',
        borderTop: '1px solid var(--dsw-alias-border-l1)',
      },
      /** The name of a component group: larger than a row label on purpose. */
      sectionTitle: {
        paddingTop: '14px',
        paddingBottom: '12px',
        fontWeight: 700,
        fontSize: '18px',
        letterSpacing: '0.01em',
        lineHeight: '1.35',
        color: 'var(--dsw-alias-label-primary)',
      },
      /** Holds the preview control at the bottom of its own group. */
      groupFooter: {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        paddingTop: '12px',
        flexWrap: 'wrap',
      },
      summary: { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' },
    }

    /**
     * @param {object} props slot props.
     * @returns {(key: string) => string} a translator bound to the registration locale.
     */
    function useTranslator(props) {
      const translate = props && typeof props.t === 'function' ? props.t : null
      return useCallback((key) => {
        if (translate !== null) {
          const text = translate(key)
          if (typeof text === 'string' && text !== '' && text !== key) return text
        }
        const dictionary = fallbackDictionary()
        return dictionary[key] === undefined ? key : dictionary[key]
      }, [translate])
    }

    /**
     * @param {{checked: boolean, onChange: (next: boolean) => void, label: string, disabled?: boolean}} props switch props.
     * @returns {object} the switch element.
     */
    function Switch(props) {
      const checked = props.checked === true
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': props.label,
        disabled: props.disabled === true,
        onClick: () => {
          if (props.disabled === true) return
          props.onChange(!checked)
        },
        style: {
          width: '40px',
          height: '22px',
          borderRadius: '11px',
          border: 'none',
          padding: 0,
          position: 'relative',
          cursor: props.disabled === true ? 'not-allowed' : 'pointer',
          opacity: props.disabled === true ? 0.5 : 1,
          background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
          transition: 'background 150ms ease',
        },
      }, h('span', {
        'aria-hidden': true,
        style: {
          position: 'absolute',
          top: '3px',
          left: checked ? '21px' : '3px',
          width: '16px',
          height: '16px',
          borderRadius: '50%',
          background: 'var(--dsw-alias-bg-base)',
          transition: 'left 150ms ease',
        },
      }))
    }

    /**
     * @param {{value: string, options: Array<{value: string, label: string}>, onChange: (next: string) => void, disabled?: boolean}} props segmented props.
     * @returns {object} the segmented control.
     */
    function Segmented(props) {
      return h('div', { role: 'group', style: styles.segmented }, props.options.map((option) => h('button', {
        key: option.value,
        type: 'button',
        'aria-pressed': option.value === props.value ? 'true' : 'false',
        disabled: props.disabled === true,
        onClick: () => {
          if (props.disabled !== true) props.onChange(option.value)
        },
        style: option.value === props.value ? styles.segmentActive : styles.segment,
      }, option.label)))
    }

    /**
     * A number field. With `onChange` it is a plain input that reports every
     * keystroke; with `onCommit` it renders as a readout that turns into an
     * input when clicked, so a slider's exact value can be typed.
     * @param {{value: number, min: number, max: number, step?: number, suffix?: string, width?: string, onChange?: (next: number) => void, onCommit?: (next: number) => void, disabled?: boolean, label: string}} props field props.
     * @returns {object} the input, or the readout.
     */
    function NumberField(props) {
      const step = props.step === undefined ? 1 : props.step
      const suffix = props.suffix === undefined ? '' : props.suffix
      const [text, setText] = useState(String(props.value))
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')

      useEffect(() => {
        setText(String(props.value))
      }, [props.value])

      if (typeof props.onCommit !== 'function') {
        return h('input', {
          type: 'number',
          'aria-label': props.label,
          min: props.min,
          max: props.max,
          step,
          value: text,
          disabled: props.disabled === true,
          style: { ...styles.number, opacity: props.disabled === true ? 0.5 : 1 },
          onChange: (event) => {
            setText(event.target.value)
            const parsed = Number(event.target.value)
            if (event.target.value === '' || !Number.isFinite(parsed)) return
            props.onChange(parsed)
          },
          onBlur: () => {
            const parsed = Number(text)
            if (text === '' || !Number.isFinite(parsed)) setText(String(props.value))
          },
        })
      }

      const commitDraft = () => {
        const parsed = Number(draft)
        if (draft !== '' && Number.isFinite(parsed)) {
          const stepped = Math.round(parsed / step) * step
          const bounded = Math.min(props.max, Math.max(props.min, stepped))
          if (bounded !== props.value) props.onCommit(bounded)
        }
        setEditing(false)
      }

      if (!editing) {
        return h('button', {
          type: 'button',
          'aria-label': `${props.label}: ${props.value}${suffix}`,
          title: props.label,
          onClick: () => {
            setDraft(String(props.value))
            setEditing(true)
          },
          style: {
            ...styles.muted,
            width: props.width === undefined ? '52px' : props.width,
            textAlign: 'right',
            background: 'transparent',
            border: '1px dashed transparent',
            borderRadius: '6px',
            padding: '2px 4px',
            font: 'inherit',
            color: 'inherit',
            cursor: 'text',
          },
          onMouseEnter: (event) => { event.currentTarget.style.borderColor = 'var(--dsw-alias-border-l2)' },
          onMouseLeave: (event) => { event.currentTarget.style.borderColor = 'transparent' },
        }, `${props.value}${suffix}`)
      }

      return h('input', {
        type: 'number',
        autoFocus: true,
        'aria-label': props.label,
        min: props.min,
        max: props.max,
        step,
        value: draft,
        style: {
          ...styles.number,
          width: props.width === undefined ? '52px' : props.width,
          textAlign: 'right',
        },
        onChange: (event) => { setDraft(event.target.value) },
        onBlur: commitDraft,
        onKeyDown: (event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commitDraft()
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            setEditing(false)
          }
        },
      })
    }

    /**
     * The bundle's configuration section on the Plugins page.
     * @param {object} props slot props: `view`, plus the registration locale.
     * @returns {object | null} the summary line or the full form.
     */
    function ThinkingSoundSettings(props) {
      const t = useTranslator(props)
      const { settings, error } = useSettings()
      const widgetPreviewOn = useWidgetPreview()
      const spectrumPreviewOn = useSpectrumPreview()
      const [status, setStatus] = useState('')
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState(false)
      const [previewing, setPreviewing] = useState(false)
      const fileInput = useRef(null)
      const widgetInput = useRef(null)
      const pendingSave = useRef(null)
      const saveTimer = useRef(0)

      useEffect(() => {
        engine.noticeSink = setNotice
        return () => {
          engine.noticeSink = null
        }
      }, [])

      useEffect(() => () => {
        if (saveTimer.current !== 0) clearTimeout(saveTimer.current)
        engine.stopPreview()
      }, [])

      const flush = useCallback(async () => {
        const patch = pendingSave.current
        if (patch === null) return
        pendingSave.current = null
        setStatus('saving')
        try {
          const accepted = await store.save(patch)
          setStatus('saved')
          // A Host that predates a field drops it silently. Say so, instead of
          // letting the control snap back with no explanation.
          if (patch.widget !== undefined && accepted !== null && accepted !== undefined && accepted.widget !== undefined) {
            const dropped = (patch.widget.sizePct !== undefined && accepted.widget.sizePct !== patch.widget.sizePct)
              || (patch.widget.enabled !== undefined && accepted.widget.enabled !== patch.widget.enabled)
            setNotice(dropped ? t('hostStale') : '')
          }
          // Same guard for the spectrum: an older backend re-stamps its defaults
          // over `bars`/`barLengthPct`/`gradient`, which looked like a snap back.
          if (patch.spectrum !== undefined && accepted !== null && accepted !== undefined && accepted.spectrum !== undefined) {
            const keys = ['bars', 'barLengthPct', 'gradient', 'followAudio']
            const spectrum = accepted.spectrum
            const lost = keys.some((key) => patch.spectrum[key] !== undefined && spectrum[key] !== patch.spectrum[key])
            if (lost) setNotice(t('hostStale'))
            else setNotice('')
          }
        } catch {
          setStatus('failed')
        }
      }, [t])

      /**
       * Apply one edit immediately in the UI and persist it shortly after.
       * @param {object} patch partial settings.
       */
      const commit = useCallback((patch) => {
        const current = store.snapshot
        if (current === null) return
        const next = {
          ...current,
          ...patch,
          minPlayMs: { ...current.minPlayMs, ...(patch.minPlayMs === undefined ? {} : patch.minPlayMs) },
          fade: { ...current.fade, ...(patch.fade === undefined ? {} : patch.fade) },
          waitFade: { ...(current.waitFade || {}), ...(patch.waitFade === undefined ? {} : patch.waitFade) },
          widget: { ...(current.widget || {}), ...(patch.widget === undefined ? {} : patch.widget) },
          // Without this the optimistic snapshot would carry ONLY the patched
          // spectrum key, and every other field of the group would flash its
          // default until the Host's merged answer arrived.
          spectrum: { ...(current.spectrum || {}), ...(patch.spectrum === undefined ? {} : patch.spectrum) },
        }
        store.set(next, null)
        setNotice('')
        pendingSave.current = next
        if (saveTimer.current !== 0) clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(() => {
          saveTimer.current = 0
          void flush()
        }, 320)
      }, [flush])

      if (settings === null) {
        if (props.view === 'summary') return h('span', { style: styles.summary }, error === null ? '…' : t('loadFailed'))
        return h('div', { style: styles.wrap }, h('p', { style: styles.error }, error === null ? '…' : t('loadFailed')))
      }

      const kind = activeKind(settings)
      const fadeMode = settings.fade && settings.fade.mode === 'cut' ? 'cut' : 'fade'
      const waitMode = settings.waitFade && settings.waitFade.mode === 'custom' ? 'custom' : 'follow'
      const widgetCfg = settings.widget !== null && settings.widget !== undefined ? settings.widget : FALLBACK_SETTINGS.widget
      const spectrumCfg = settings.spectrum !== null && settings.spectrum !== undefined
        ? settings.spectrum
        : FALLBACK_SETTINGS.spectrum
      const spectrumPct = clamp(Math.round(typeof spectrumCfg.maxHeightPct === 'number' ? spectrumCfg.maxHeightPct : 30), 5, 100)
      const spectrumBars = clamp(Math.round(typeof spectrumCfg.bars === 'number' ? spectrumCfg.bars : 34), 6, 64)
      const spectrumGain = clamp(Math.round((typeof spectrumCfg.gain === 'number' ? spectrumCfg.gain : 1) * 100), 30, 300)
      const widgetOpacityPct = clamp(Math.round((typeof widgetCfg.opacity === 'number' ? widgetCfg.opacity : 1) * 100), 5, 100)
      const spectrumBarLength = clamp(Math.round(typeof spectrumCfg.barLengthPct === 'number' ? spectrumCfg.barLengthPct : 4), 1, 25)
      const spectrumOffset = clamp(Math.round(typeof spectrumCfg.offsetPx === 'number' ? spectrumCfg.offsetPx : 0), -200, 400)
      const widgetSnapX = clamp(Math.round(typeof widgetCfg.snapOffsetX === 'number' ? widgetCfg.snapOffsetX : 0), -2400, 2400)
      const widgetSnapY = clamp(Math.round(typeof widgetCfg.snapOffsetY === 'number' ? widgetCfg.snapOffsetY : 0), -600, 600)
      const spectrumOffsetY = clamp(Math.round(typeof spectrumCfg.offsetYPx === 'number' ? spectrumCfg.offsetYPx : 0), -400, 400)
      const spectrumGradientDirection = spectrumCfg.gradientDirection === 'up' || spectrumCfg.gradientDirection === 'middle'
        ? spectrumCfg.gradientDirection
        : 'down'
      const spectrumGradientFrom = typeof spectrumCfg.gradientFrom === 'string' ? spectrumCfg.gradientFrom : '#ffffff'
      const spectrumGradientTo = typeof spectrumCfg.gradientTo === 'string' ? spectrumCfg.gradientTo : '#8ab4ff'
      const spectrumRadiusHead = clamp(Math.round(typeof spectrumCfg.radiusHead === 'number' ? spectrumCfg.radiusHead : 3), 0, 24)
      const spectrumRadiusTail = clamp(Math.round(typeof spectrumCfg.radiusTail === 'number' ? spectrumCfg.radiusTail : 3), 0, 24)
      const spectrumColor = typeof spectrumCfg.color === 'string' ? spectrumCfg.color : '#ffffff'
      const spectrumOpacity = Math.round(clamp(typeof spectrumCfg.opacity === 'number' ? spectrumCfg.opacity : 0.7, 0, 1) * 100)
      const widgetVideoName = widgetCfg.video === 'custom'
        ? (widgetCfg.custom !== null && widgetCfg.custom !== undefined && typeof widgetCfg.custom.name === 'string'
          ? widgetCfg.custom.name
          : t('widgetCustomNote'))
        : t('widgetBuiltin')

      // The sliders map onto the range the widget can actually occupy, so 100%
      // means flush against the edge instead of falling outside the viewport.
      const positionViewport = {
        w: typeof window === 'undefined' ? 1400 : window.innerWidth,
        h: typeof window === 'undefined' ? 900 : window.innerHeight,
      }
      const widgetHeightPx = Math.round(clamp((Math.min(positionViewport.w, positionViewport.h) * widgetSizePct(widgetCfg)) / 100, 48, 1200))
      const widgetWidthPx = Math.round(widgetHeightPx * clamp(widgetCfg.aspect, 0.2, 5))
      const minCenterX = widgetWidthPx / 2 / Math.max(1, positionViewport.w)
      const minCenterY = widgetHeightPx / 2 / Math.max(1, positionViewport.h)
      const maxCenterX = 1 - minCenterX
      const maxCenterY = 1 - minCenterY
      const sliderX = maxCenterX > minCenterX
        ? Math.round(((clamp(widgetCfg.x, minCenterX, maxCenterX) - minCenterX) / (maxCenterX - minCenterX)) * 100)
        : 50
      const sliderY = maxCenterY > minCenterY
        ? Math.round(((clamp(widgetCfg.y, minCenterY, maxCenterY) - minCenterY) / (maxCenterY - minCenterY)) * 100)
        : 50
      const fadeDisabled = fadeMode === 'cut'
      const clipName = settings.custom ? settings.custom.name : ''

      if (props.view === 'summary') {
        const parts = [
          settings.autoPlay ? t('summaryOn') : t('summaryOff'),
          kind === 'custom' ? t('customNote') : t('builtinNote'),
        ]
        if (fadeMode === 'fade') parts.push(`${t('stopFade')} ${(settings.fade.inMs / 1000).toFixed(1)}s / ${(settings.fade.outMs / 1000).toFixed(1)}s`)
        else parts.push(t('stopCut'))
        return h('span', { style: styles.summary }, parts.join(' · '))
      }

      /**
       * @param {File | undefined} file chosen file.
       */
      const handleFile = async (file) => {
        if (file === undefined) return
        const lower = String(file.name).toLowerCase()
        if (!lower.endsWith('.mp3') && !lower.endsWith('.wav')) {
          setNotice(t('invalidFile'))
          return
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          setNotice(t('tooLarge'))
          return
        }
        setBusy(true)
        setStatus('saving')
        try {
          await store.upload(file)
          setStatus('saved')
          setNotice('')
        } catch (uploadError) {
          setStatus('failed')
          setNotice(String(uploadError && uploadError.message ? uploadError.message : t('saveFailed')))
        } finally {
          setBusy(false)
          if (fileInput.current !== null && fileInput.current.value !== undefined) fileInput.current.value = ''
        }
      }

      const handleRemove = async () => {
        setBusy(true)
        try {
          await store.removeUpload()
          engine.hardStop()
          setPreviewing(false)
          setStatus('saved')
        } catch {
          setStatus('failed')
        } finally {
          setBusy(false)
        }
      }

      const handlePreview = async () => {
        if (previewing) {
          engine.stopPreview()
          setPreviewing(false)
          return
        }
        setPreviewing(true)
        const outcome = await engine.preview(settings)
        if (outcome !== 'start') setPreviewing(false)
        if (outcome === 'blocked') setNotice(t('blocked'))
        else if (outcome === 'unsupported') setNotice(t('unsupported'))
        else if (outcome === 'decode-failed') setNotice(t('decodeFailed'))
        else setNotice('')
      }

      const handleWidgetFile = async (file) => {
        if (file === undefined) return
        const lower = String(file.name).toLowerCase()
        if (!lower.endsWith('.mp4') && !lower.endsWith('.mov') && !lower.endsWith('.webm')) {
          setNotice(t('widgetInvalidFile'))
          return
        }
        if (file.size > 40 * 1024 * 1024) {
          setNotice(t('widgetTooLarge'))
          return
        }
        setBusy(true)
        setStatus('saving')
        try {
          await store.uploadWidget(file)
          setStatus('saved')
          setNotice('')
        } catch (uploadError) {
          setStatus('failed')
          setNotice(String(uploadError && uploadError.message ? uploadError.message : t('saveFailed')))
        } finally {
          setBusy(false)
          if (widgetInput.current !== null && widgetInput.current.value !== undefined) widgetInput.current.value = ''
        }
      }

      const handleWidgetRemove = async () => {
        setBusy(true)
        try {
          await store.removeWidget()
          setStatus('saved')
        } catch {
          setStatus('failed')
        } finally {
          setBusy(false)
        }
      }

      const handleReset = async () => {
        if (typeof window.confirm === 'function' && window.confirm(t('resetConfirm')) !== true) return
        setBusy(true)
        try {
          await store.reset()
          engine.hardStop()
          setPreviewing(false)
          setStatus('saved')
          setNotice('')
        } catch {
          setStatus('failed')
        } finally {
          setBusy(false)
        }
      }

      const statusText = status === 'saving' ? t('saving') : status === 'saved' ? t('saved') : status === 'failed' ? t('saveFailed') : ''

      return h('div', { style: styles.wrap },
        error !== null ? h('p', { style: styles.error }, `${t('loadFailed')}: ${error}`) : null,
        notice !== '' ? h('p', { style: styles.error }, notice === 'blocked' ? t('blocked') : notice) : null,

        // A plugin-level entry point, not one of the three components.
        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('sidebarEntry')),
            h('div', { style: styles.hint }, t('sidebarEntryHint')),
          ),
          h(Switch, {
            checked: settings.sidebar !== false,
            label: t('sidebarEntry'),
            onChange: (next) => { commit({ sidebar: next }) },
          }),
        ),

        h('div', { style: styles.divider }),
        h('div', { style: styles.sectionTitle }, `=${t('generalSection')}=`),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('autoPlay')),
            h('div', { style: styles.hint }, t('autoPlayHint')),
          ),
          h(Switch, {
            checked: settings.autoPlay === true,
            label: t('autoPlay'),
            onChange: (next) => { commit({ autoPlay: next }) },
          }),
        ),

        h('div', { style: styles.rowStacked },
          h('div', { style: styles.label }, t('clip')),
          h('div', { style: styles.fileRow },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
              h('span', { style: styles.fileName },
                kind === 'custom' ? (clipName === '' ? t('customNote') : clipName) : t('builtinNote')),
              kind === 'custom' && settings.custom
                ? h('span', { style: styles.muted },
                  `${settings.custom.ext.toUpperCase()} · ${Math.max(1, Math.round(settings.custom.size / 1024))} KB`)
                : null,
            ),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled: busy,
              onClick: () => {
                if (fileInput.current !== null) fileInput.current.click()
              },
            }, kind === 'custom' ? t('replace') : t('upload')),
            h('button', {
              type: 'button',
              style: styles.button,
              onClick: () => { void handlePreview() },
            }, previewing ? t('stopPreview') : t('preview')),
            kind === 'custom'
              ? h('button', {
                type: 'button',
                style: styles.button,
                disabled: busy,
                onClick: () => {
                  // Switching back keeps the uploaded file, so the choice is
                  // reversible without re-uploading; delete is the destructive one.
                  commit({ clip: 'builtin' })
                },
              }, t('useBuiltin'))
              : null,
            kind === 'custom'
              ? h('button', {
                type: 'button',
                style: styles.buttonDanger,
                disabled: busy,
                onClick: () => { void handleRemove() },
              }, t('remove'))
              : null,
            h('input', {
              ref: fileInput,
              type: 'file',
              accept: '.mp3,.wav,audio/mpeg,audio/wav',
              style: { display: 'none' },
              onChange: (event) => { void handleFile(event.target.files && event.target.files[0]) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('loop')),
            h('div', { style: styles.hint }, t('loopHint')),
          ),
          h(Switch, {
            checked: settings.loop === true,
            label: t('loop'),
            onChange: (next) => { commit({ loop: next }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('minPlay')),
            h('div', { style: styles.hint }, t('minPlayHint')),
          ),
          h('div', { style: styles.control },
            h(NumberField, {
              label: t('minPlay'),
              value: Number((minPlayMs(settings) / 1000).toFixed(1)),
              min: 0,
              max: 600,
              step: 0.5,
              onChange: (next) => {
                const clamped = clamp(Math.round(next * 1000), 0, 600000)
                commit({ minPlayMs: { [kind]: clamped } })
              },
            }),
            h('span', { style: styles.muted }, t('seconds')),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('stopStyle')),
            h('div', { style: styles.hint }, t('fadeHint')),
          ),
          h(Segmented, {
            value: fadeMode,
            options: [
              { value: 'fade', label: t('stopFade') },
              { value: 'cut', label: t('stopCut') },
            ],
            onChange: (next) => { commit({ fade: { mode: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null, h('div', { style: styles.label }, t('fadeIn'))),
          h('div', { style: styles.control },
            h(NumberField, {
              label: t('fadeIn'),
              value: Number((settings.fade.inMs / 1000).toFixed(1)),
              min: 0,
              max: 10,
              step: 0.1,
              disabled: fadeDisabled,
              onChange: (next) => { commit({ fade: { inMs: clamp(Math.round(next * 1000), 0, 10000) } }) },
            }),
            h('span', { style: styles.muted }, t('seconds')),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null, h('div', { style: styles.label }, t('fadeOut'))),
          h('div', { style: styles.control },
            h(NumberField, {
              label: t('fadeOut'),
              value: Number((settings.fade.outMs / 1000).toFixed(1)),
              min: 0,
              max: 10,
              step: 0.1,
              disabled: fadeDisabled,
              onChange: (next) => { commit({ fade: { outMs: clamp(Math.round(next * 1000), 0, 10000) } }) },
            }),
            h('span', { style: styles.muted }, t('seconds')),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('waitFadeTitle')),
            h('div', { style: styles.hint }, t('waitFadeHint')),
          ),
          h(Segmented, {
            value: waitMode,
            options: [
              { value: 'follow', label: t('waitFadeFollow') },
              { value: 'custom', label: t('waitFadeCustom') },
            ],
            onChange: (next) => { commit({ waitFade: { mode: next } }) },
          }),
        ),

        waitMode === 'custom'
          ? h('div', { style: styles.row },
            h('div', null, h('div', { style: styles.label }, t('waitOut'))),
            h('div', { style: styles.control },
              h(NumberField, {
                label: t('waitOut'),
                value: Number((settings.waitFade.outMs / 1000).toFixed(1)),
                min: 0,
                max: 10,
                step: 0.1,
                onChange: (next) => { commit({ waitFade: { outMs: clamp(Math.round(next * 1000), 0, 10000) } }) },
              }),
              h('span', { style: styles.muted }, t('seconds')),
            ),
          )
          : null,

        waitMode === 'custom'
          ? h('div', { style: styles.row },
            h('div', null, h('div', { style: styles.label }, t('waitIn'))),
            h('div', { style: styles.control },
              h(NumberField, {
                label: t('waitIn'),
                value: Number((settings.waitFade.inMs / 1000).toFixed(1)),
                min: 0,
                max: 10,
                step: 0.1,
                onChange: (next) => { commit({ waitFade: { inMs: clamp(Math.round(next * 1000), 0, 10000) } }) },
              }),
              h('span', { style: styles.muted }, t('seconds')),
            ),
          )
          : null,

        h('div', { style: styles.row },
          h('div', { style: styles.label }, t('volume')),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('volume'),
              min: 0,
              max: 100,
              step: 1,
              value: Math.round(clamp(settings.volume, 0, 1) * 100),
              style: styles.range,
              onChange: (event) => { commit({ volume: clamp(Number(event.target.value) / 100, 0, 1) }) },
            }),
            h(NumberField, {
              value: Math.round(clamp(settings.volume, 0, 1) * 100),
              min: 0,
              max: 100,
              width: '40px',
              suffix: t('percent'),
              label: t('volume'),
              onCommit: (next) => { commit({ volume: clamp(next / 100, 0, 1) }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('pauseOnWaiting')),
            h('div', { style: styles.hint }, t('pauseOnWaitingHint')),
          ),
          h(Switch, {
            checked: settings.pauseOnWaiting !== false,
            label: t('pauseOnWaiting'),
            onChange: (next) => { commit({ pauseOnWaiting: next }) },
          }),
        ),

        h('div', { style: styles.divider }),
        h('div', { style: styles.sectionTitle }, `=${t('widgetSection')}=`),

        h('div', { style: styles.groupFooter },
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: widgetCfg.enabled !== true,
            onClick: () => { widgetPreview.set(!widgetPreviewOn) },
          }, widgetPreviewOn ? t('widgetPreviewOff') : t('widgetPreview')),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetEnabled')),
            h('div', { style: styles.hint }, t('widgetEnabledHint')),
          ),
          h(Switch, {
            checked: widgetCfg.enabled === true,
            label: t('widgetEnabled'),
            onChange: (next) => {
              commit({ widget: { enabled: next } })
              if (!next) widgetPreview.set(false)
            },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetSize')),
            h('div', { style: styles.hint }, t('widgetSizeHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('widgetSize'),
              min: 2,
              max: 60,
              step: 1,
              value: widgetSizePct(widgetCfg),
              style: styles.range,
              onChange: (event) => {
                // Keep the bottom-left corner put: growing a centre-anchored box
                // moves every edge, which read as "the position changed".
                const next = clamp(Number(event.target.value), 2, 60)
                const previous = widgetSizePct(widgetCfg)
                if (next === previous) return
                const px = (pct) => clamp((Math.min(positionViewport.w, positionViewport.h) * pct) / 100, 48, 1200)
                const oldHeight = px(previous)
                const newHeight = px(next)
                const aspect = widgetCfg.aspect === undefined ? 1 : clamp(widgetCfg.aspect, 0.2, 5)
                const dx = ((newHeight - oldHeight) * aspect) / 2 / Math.max(1, positionViewport.w)
                const dy = -((newHeight - oldHeight) / 2) / Math.max(1, positionViewport.h)
                commit({
                  widget: {
                    sizePct: next,
                    x: clamp(widgetCfg.x + dx, 0, 1),
                    y: clamp(widgetCfg.y + dy, 0, 1),
                  },
                })
              },
            }),
            h(NumberField, {
              value: widgetSizePct(widgetCfg),
              min: 2,
              max: 60,
              width: '52px',
              suffix: t('percent'),
              label: t('widgetSize'),
              onCommit: (next) => { commit({ widget: { sizePct: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetX')),
            h('div', { style: styles.hint }, t('widgetPosHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('widgetX'),
              min: 0,
              max: 100,
              step: 1,
              value: sliderX,
              style: styles.range,
              onChange: (event) => {
                const fraction = clamp(Number(event.target.value), 0, 100) / 100
                commit({ widget: { x: minCenterX + fraction * (maxCenterX - minCenterX) } })
              },
            }),
            h(NumberField, {
              value: sliderX,
              min: 0,
              max: 100,
              width: '40px',
              suffix: t('percent'),
              label: t('widgetX'),
              onCommit: (next) => {
                const fraction = clamp(next, 0, 100) / 100
                commit({ widget: { x: minCenterX + fraction * (maxCenterX - minCenterX) } })
              },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null, h('div', { style: styles.label }, t('widgetY'))),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('widgetY'),
              min: 0,
              max: 100,
              step: 1,
              value: sliderY,
              style: styles.range,
              onChange: (event) => {
                const fraction = clamp(Number(event.target.value), 0, 100) / 100
                commit({ widget: { y: minCenterY + fraction * (maxCenterY - minCenterY) } })
              },
            }),
            h(NumberField, {
              value: sliderY,
              min: 0,
              max: 100,
              width: '40px',
              suffix: t('percent'),
              label: t('widgetY'),
              onCommit: (next) => {
                const fraction = clamp(next, 0, 100) / 100
                commit({ widget: { y: minCenterY + fraction * (maxCenterY - minCenterY) } })
              },
            }),
          ),
        ),

        h('div', { style: styles.rowStacked },
          h('div', { style: styles.label }, t('widgetVideo')),
          h('div', { style: styles.fileRow },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
              h('span', { style: styles.fileName }, widgetVideoName),
              widgetCfg.custom !== null && widgetCfg.custom !== undefined
                ? h('span', { style: styles.muted },
                  `${String(widgetCfg.custom.ext).toUpperCase()} · ${Math.max(1, Math.round(widgetCfg.custom.size / 1024))} KB`)
                : null,
            ),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled: busy,
              onClick: () => {
                if (widgetInput.current !== null) widgetInput.current.click()
              },
            }, widgetCfg.video === 'custom' ? t('replace') : t('widgetUpload')),
            widgetCfg.video === 'custom'
              ? h('button', {
                type: 'button',
                style: styles.button,
                disabled: busy,
                onClick: () => { commit({ widget: { video: 'builtin' } }) },
              }, t('widgetUseBuiltin'))
              : null,
            widgetCfg.custom !== null && widgetCfg.custom !== undefined
              ? h('button', {
                type: 'button',
                style: styles.buttonDanger,
                disabled: busy,
                onClick: () => { void handleWidgetRemove() },
              }, t('remove'))
              : null,
            h('input', {
              ref: widgetInput,
              type: 'file',
              accept: '.mp4,.mov,.webm,video/mp4,video/webm,video/quicktime',
              style: { display: 'none' },
              onChange: (event) => { void handleWidgetFile(event.target.files && event.target.files[0]) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetKeyed')),
            h('div', { style: styles.hint }, t('widgetKeyedHint')),
          ),
          h(Switch, {
            checked: widgetCfg.keyed !== false,
            label: t('widgetKeyed'),
            onChange: (next) => { commit({ widget: { keyed: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', { style: styles.label }, t('widgetFlipH')),
          h(Switch, {
            checked: widgetCfg.flipH === true,
            label: t('widgetFlipH'),
            onChange: (next) => { commit({ widget: { flipH: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', { style: styles.label }, t('widgetFlipV')),
          h(Switch, {
            checked: widgetCfg.flipV === true,
            label: t('widgetFlipV'),
            onChange: (next) => { commit({ widget: { flipV: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetSpeed')),
            h('div', { style: styles.hint }, t('widgetSpeedHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('widgetSpeed'),
              min: 25,
              max: 300,
              step: 5,
              value: Math.round(widgetSpeedOf(widgetCfg) * 100),
              style: styles.range,
              onChange: (event) => {
                commit({ widget: { speed: clamp(Number(event.target.value) / 100, 0.25, 3) } })
              },
            }),
            h(NumberField, {
              value: widgetSpeedOf(widgetCfg),
              min: 0.25,
              max: 3,
              step: 0.05,
              width: '52px',
              suffix: '×',
              label: t('widgetSpeed'),
              onCommit: (next) => { commit({ widget: { speed: clamp(next, 0.25, 3) } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetSnap')),
            h('div', { style: styles.hint }, t('widgetSnapHint')),
          ),
          h(Switch, {
            checked: widgetCfg.snapToComposer === true,
            label: t('widgetSnap'),
            onChange: (next) => { commit({ widget: { snapToComposer: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetSnapX')),
            h('div', { style: styles.hint }, t('widgetSnapXHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('widgetSnapX'),
              min: -2400,
              max: 2400,
              step: 5,
              value: widgetSnapX,
              disabled: widgetCfg.snapToComposer !== true,
              style: styles.range,
              onChange: (event) => {
                commit({ widget: { snapOffsetX: clamp(Math.round(Number(event.target.value)), -2400, 2400) } })
              },
            }),
            h(NumberField, {
              value: widgetSnapX,
              min: -2400,
              max: 2400,
              width: '52px',
              suffix: 'px',
              disabled: widgetCfg.snapToComposer !== true,
              label: t('widgetSnapX'),
              onCommit: (next) => { commit({ widget: { snapOffsetX: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetSnapY')),
            h('div', { style: styles.hint }, t('widgetSnapYHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('widgetSnapY'),
              min: -600,
              max: 600,
              step: 1,
              value: widgetSnapY,
              disabled: widgetCfg.snapToComposer !== true,
              style: styles.range,
              onChange: (event) => {
                commit({ widget: { snapOffsetY: clamp(Math.round(Number(event.target.value)), -600, 600) } })
              },
            }),
            h(NumberField, {
              value: widgetSnapY,
              min: -600,
              max: 600,
              width: '52px',
              suffix: 'px',
              disabled: widgetCfg.snapToComposer !== true,
              label: t('widgetSnapY'),
              onCommit: (next) => { commit({ widget: { snapOffsetY: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('widgetOpacity')),
            h('div', { style: styles.hint }, t('widgetOpacityHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('widgetOpacity'),
              min: 5,
              max: 100,
              step: 1,
              value: widgetOpacityPct,
              style: styles.range,
              onChange: (event) => {
                commit({ widget: { opacity: clamp(Number(event.target.value) / 100, 0.05, 1) } })
              },
            }),
            h(NumberField, {
              value: widgetOpacityPct,
              min: 5,
              max: 100,
              width: '44px',
              suffix: t('percent'),
              label: t('widgetOpacity'),
              onCommit: (next) => { commit({ widget: { opacity: clamp(next / 100, 0.05, 1) } }) },
            }),
          ),
        ),


        h('div', { style: styles.divider }),
        h('div', { style: styles.sectionTitle }, `=${t('spectrumSection')}=`),

        h('div', { style: styles.groupFooter },
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: spectrumCfg.enabled === false,
            onClick: () => { spectrumPreview.set(!spectrumPreviewOn) },
          }, spectrumPreviewOn ? t('spectrumPreviewOff') : t('spectrumPreview')),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumEnabled')),
            h('div', { style: styles.hint }, t('spectrumEnabledHint')),
          ),
          h(Switch, {
            checked: spectrumCfg.enabled !== false,
            label: t('spectrumEnabled'),
            onChange: (next) => {
              commit({ spectrum: { enabled: next } })
              if (!next) spectrumPreview.set(false)
            },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumHeight')),
            h('div', { style: styles.hint }, t('spectrumHeightHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumHeight'),
              min: 5,
              max: 100,
              step: 1,
              value: spectrumPct,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { maxHeightPct: clamp(Math.round(Number(event.target.value)), 5, 100) } })
              },
            }),
            h(NumberField, {
              value: spectrumPct,
              min: 5,
              max: 100,
              width: '40px',
              suffix: t('percent'),
              label: t('spectrumHeight'),
              onCommit: (next) => { commit({ spectrum: { maxHeightPct: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumBars')),
            h('div', { style: styles.hint }, t('spectrumBarsHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumBars'),
              min: 6,
              max: 64,
              step: 1,
              value: spectrumBars,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { bars: clamp(Math.round(Number(event.target.value)), 6, 64) } })
              },
            }),
            h(NumberField, {
              value: spectrumBars,
              min: 6,
              max: 64,
              width: '40px',
              label: t('spectrumBars'),
              onCommit: (next) => { commit({ spectrum: { bars: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumBarWidth')),
            h('div', { style: styles.hint }, t('spectrumBarWidthHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumBarWidth'),
              min: 1,
              max: 25,
              step: 1,
              value: spectrumBarLength,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { barLengthPct: clamp(Math.round(Number(event.target.value)), 1, 25) } })
              },
            }),
            h(NumberField, {
              value: spectrumBarLength,
              min: 1,
              max: 25,
              width: '52px',
              suffix: t('percent'),
              label: t('spectrumBarWidth'),
              onCommit: (next) => { commit({ spectrum: { barLengthPct: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumGain')),
            h('div', { style: styles.hint }, t('spectrumGainHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumGain'),
              min: 30,
              max: 300,
              step: 5,
              value: spectrumGain,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { gain: clamp(Math.round(Number(event.target.value)) / 100, 0.3, 3) } })
              },
            }),
            h(NumberField, {
              value: spectrumGain / 100,
              min: 0.3,
              max: 3,
              step: 0.05,
              width: '48px',
              suffix: '×',
              label: t('spectrumGain'),
              onCommit: (next) => { commit({ spectrum: { gain: clamp(next, 0.3, 3) } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumOffset')),
            h('div', { style: styles.hint }, t('spectrumOffsetHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumOffset'),
              min: -200,
              max: 400,
              step: 1,
              value: spectrumOffset,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { offsetPx: clamp(Math.round(Number(event.target.value)), -200, 400) } })
              },
            }),
            h(NumberField, {
              value: spectrumOffset,
              min: -200,
              max: 400,
              width: '52px',
              suffix: 'px',
              label: t('spectrumOffset'),
              onCommit: (next) => { commit({ spectrum: { offsetPx: next } }) },
            }),
          ),
        ),


        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumOffsetY')),
            h('div', { style: styles.hint }, t('spectrumOffsetYHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumOffsetY'),
              min: -400,
              max: 400,
              step: 1,
              value: spectrumOffsetY,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { offsetYPx: clamp(Math.round(Number(event.target.value)), -400, 400) } })
              },
            }),
            h(NumberField, {
              value: spectrumOffsetY,
              min: -400,
              max: 400,
              width: '52px',
              suffix: 'px',
              label: t('spectrumOffsetY'),
              onCommit: (next) => { commit({ spectrum: { offsetYPx: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumColor')),
            h('div', { style: styles.hint }, t('spectrumColorHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'color',
              'aria-label': t('spectrumColor'),
              value: spectrumColor,
              style: styles.colorWell,
              onChange: (event) => {
                commit({ spectrum: { color: String(event.target.value).toLowerCase() } })
              },
            }),
            h('span', { style: styles.muted }, spectrumColor.toUpperCase()),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumOpacity')),
            h('div', { style: styles.hint }, t('spectrumOpacityHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumOpacity'),
              min: 10,
              max: 100,
              step: 5,
              value: spectrumOpacity,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { opacity: clamp(Number(event.target.value) / 100, 0.1, 1) } })
              },
            }),
            h(NumberField, {
              value: spectrumOpacity,
              min: 10,
              max: 100,
              step: 5,
              width: '40px',
              suffix: t('percent'),
              label: t('spectrumOpacity'),
              onCommit: (next) => { commit({ spectrum: { opacity: clamp(next / 100, 0.1, 1) } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumSoftEnd')),
            h('div', { style: styles.hint }, t('spectrumSoftEndHint')),
          ),
          h(Switch, {
            checked: spectrumCfg.softEnd === true,
            label: t('spectrumSoftEnd'),
            onChange: (next) => { commit({ spectrum: { softEnd: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumGradient')),
            h('div', { style: styles.hint }, t('spectrumGradientHint')),
          ),
          h(Switch, {
            checked: spectrumCfg.gradient === true,
            label: t('spectrumGradient'),
            onChange: (next) => { commit({ spectrum: { gradient: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumGradientDirection')),
            h('div', { style: styles.hint }, t('spectrumGradientDirectionHint')),
          ),
          h(Segmented, {
            value: spectrumGradientDirection,
            disabled: spectrumCfg.gradient !== true,
            label: t('spectrumGradientDirection'),
            options: [
              { value: 'down', label: t('spectrumGradientDown') },
              { value: 'up', label: t('spectrumGradientUp') },
              { value: 'middle', label: t('spectrumGradientMiddle') },
            ],
            onChange: (next) => { commit({ spectrum: { gradientDirection: next } }) },
          }),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumGradientColors')),
            h('div', { style: styles.hint }, t('spectrumGradientColorsHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'color',
              'aria-label': t('spectrumGradientFrom'),
              value: spectrumGradientFrom,
              disabled: spectrumCfg.gradient !== true,
              style: styles.colorWell,
              onChange: (event) => {
                commit({ spectrum: { gradientFrom: String(event.target.value).toLowerCase() } })
              },
            }),
            h('span', { style: styles.muted }, '→'),
            h('input', {
              type: 'color',
              'aria-label': t('spectrumGradientTo'),
              value: spectrumGradientTo,
              disabled: spectrumCfg.gradient !== true,
              style: styles.colorWell,
              onChange: (event) => {
                commit({ spectrum: { gradientTo: String(event.target.value).toLowerCase() } })
              },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumRadiusHead')),
            h('div', { style: styles.hint }, t('spectrumRadiusHeadHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumRadiusHead'),
              min: 0,
              max: 24,
              step: 1,
              value: spectrumRadiusHead,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { radiusHead: clamp(Math.round(Number(event.target.value)), 0, 24) } })
              },
            }),
            h(NumberField, {
              value: spectrumRadiusHead,
              min: 0,
              max: 24,
              width: '44px',
              suffix: 'px',
              label: t('spectrumRadiusHead'),
              onCommit: (next) => { commit({ spectrum: { radiusHead: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumRadiusTail')),
            h('div', { style: styles.hint }, t('spectrumRadiusTailHint')),
          ),
          h('div', { style: styles.control },
            h('input', {
              type: 'range',
              'aria-label': t('spectrumRadiusTail'),
              min: 0,
              max: 24,
              step: 1,
              value: spectrumRadiusTail,
              style: styles.range,
              onChange: (event) => {
                commit({ spectrum: { radiusTail: clamp(Math.round(Number(event.target.value)), 0, 24) } })
              },
            }),
            h(NumberField, {
              value: spectrumRadiusTail,
              min: 0,
              max: 24,
              width: '44px',
              suffix: 'px',
              label: t('spectrumRadiusTail'),
              onCommit: (next) => { commit({ spectrum: { radiusTail: next } }) },
            }),
          ),
        ),

        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.label }, t('spectrumFollow')),
            h('div', { style: styles.hint }, t('spectrumFollowHint')),
          ),
          h(Switch, {
            checked: spectrumCfg.followAudio === true,
            label: t('spectrumFollow'),
            onChange: (next) => { commit({ spectrum: { followAudio: next } }) },
          }),
        ),


        h('div', { style: styles.divider }),
        h('div', { style: styles.footer },
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: busy,
            onClick: () => { void handleReset() },
          }, t('reset')),
          statusText === ''
            ? null
            : h('span', {
              role: 'status',
              style: status === 'failed' ? styles.error : styles.ok,
            }, statusText),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }))
        // A generation that is replaced must silence itself: the plugin fiber's
        // teardown is the last moment anybody can still reach this engine.
        ctx.effect(() => () => {
          engine.dispose('unload')
        })
        ctx.effect(() => {
          const onHide = () => {
            engine.dispose('unload')
          }
          window.addEventListener('pagehide', onHide)
          return () => {
            window.removeEventListener('pagehide', onHide)
          }
        })
        engine.startWatchdog()
        // The first gesture of the page is what lets the browser start audio
        // without a second click, so unlock the context as early as possible.
        ctx.effect(() => {
          const unlock = () => {
            void engine.unlock()
          }
          window.addEventListener('pointerdown', unlock, { passive: true })
          window.addEventListener('keydown', unlock, { passive: true })
          return () => {
            window.removeEventListener('pointerdown', unlock)
            window.removeEventListener('keydown', unlock)
          }
        })
        void store.load()
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'thinking-sound.tracker',
          order: 30,
        }, ActivityTracker))
        // Lives inside the conversation panel: its mount state is the only
        // reliable "this Session is on screen" signal the shell offers.
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'thinking-sound.anchor',
        }, ConversationAnchor))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'thinking-sound.widget',
          order: 25,
        }, WidgetLayer))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'thinking-sound.spectrum',
          order: 26,
        }, SpectrumLayer))
        // The sidebar entry sits beside Settings; the dialog it opens lives in
        // the frame-wide overlay so it is not clipped by the column.
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'thinking-sound.soundset',
          order: 20,
          label: () => 'Sound Set',
        }, SoundSetButton))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'thinking-sound.soundset',
          order: 60,
        }, SoundSetDialog))
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-thinking-sound',
          locale: NS,
        }, ThinkingSoundSettings))
      },
    }
  },
})
