# Test and asset tooling

Nothing here ships to npm (`package.json.files` excludes `test/`), but every
script that produced a shipped asset is kept so the assets stay reproducible.

| File | Purpose |
|---|---|
| `host.test.mjs` | Drives the real Host half: settings document, validation and clamping, persistence across activation, uploads, byte ranges, the v1→v2 migration. Run: `node test/host.test.mjs .` |
| `client.engine.test.mjs` | Loads the real browser module with stubbed Web Audio and asserts the engine invariants: one source at a time, graph hand-over on a hot replacement, fades, minimum play time, watchdog. Run: `node test/client.engine.test.mjs client.js` |
| `layout-math.cjs` | Parses the widget's generated CSS (`min()`/`clamp()`/`calc()` with `vh`/`vw`/`%`) and evaluates it at several viewport sizes, asserting the box stays on screen and matches the pixel geometry the old JavaScript layout produced. It also checks that the spectrum's 22 rows fill their strip at any allowed height. Run: `node test/layout-math.cjs client.js` |
| `locale-check.cjs` | Parses the locale bundles and asserts each carries a non-empty `meta.title` and `meta.description`. Run: `node test/locale-check.cjs locale/zh.json locale/en.json` |
| `apply-icon.py` | Renders `assets/icon.webp` and `icon-180.webp` from the source artwork (rounded, WebP because a 512px PNG exceeds the 256 KiB icon budget). |
| `measure-widget-bbox.py` | Measures the transparent padding around the widget clip; its output set the crop in the next script. |
| `crop-widget-clip.py` | Re-cuts the source video to its visible bounds and encodes `assets/widget.mp4`. |

Both Python scripts need Pillow and `imageio-ffmpeg`. They expect the original
artwork and video paths at the top of each file; edit those if you regenerate.

The experiments that led to the current encoding choices (why VP8/VP9 alpha was
dropped, how the colour key thresholds were tuned) were one-off probes and are
not kept: the shipped results are fixed in `assets/`, and their parameters live
in `client.js`.
