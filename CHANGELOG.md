# Changelog

Lampo follows [semantic versioning](https://semver.org). Until 1.0, a minor version may change the JS API;
the spec format stays backward compatible (a spec that rendered keeps rendering).

## 0.7.0 · 2026-12-11

- **Layout check in preview.** `preview` (JS, CLI, `lampo_preview`) measures every text it draws and reports:
  texts that auto-fit shrank below 97%, texts outside the frame or too small to read, overlaps in the same scene,
  and texts under the social UI. Only settled frames count (second half of a scene, outside transitions).
- **Safe zones** for TikTok, Reels and Shorts (`safeZone`, CLI `-z`); 9:16 videos are checked against `social`,
  the union of the three. An explicit zone draws the UI bands on the contact sheet. `--report` prints the JSON,
  `boxes: true` returns every text box per frame. `lampo.SAFE_ZONES` exports the numbers.

## 0.6.0 · 2026-12-11

- **Effects say when to use them.** Every enter effect, loop and transition has a "use when" line and intents
  (hook, reveal, emphasis, support, tech, calm, exit, ambient, cut-soft, cut-hard): `lampo effects --intent hook`.
- **Effect gallery** at `docs/effects/`, every clip rendered by Lampo (`node scripts/build-gallery.js`).
- **JSON Schema** of the spec, generated from the engine: `docs/schema/lampo.schema.json`.
- **Validation**: "Did you mean …?" on unknown effects, loops, transitions, sounds, camera moves and types;
  warnings for keys the engine ignores (`"siz"` → `"size"`), in `lampo validate` and the `lampo_validate` tool.
- **Color**: MP4s are converted with the BT.709 matrix and tagged BT.709. Before, colors were converted as
  BT.601 and untagged, so players showed them slightly shifted (an orange #C2652A played back as #CA6A25).
- **Lampo Cloud**: the server downloads remote media itself, with a 40 MB cap (`LAMPO_MEDIA_MAX_MB`),
  a 20 s timeout, at most 4 redirects, and private addresses refused at connect time on every hop.
- **Tests**: golden frames (`test/golden.js`), CI on Node 18/20/22/24 (Linux), macOS, and Windows (not blocking yet).
- README: a reproducible benchmark with machine and command, a limits section, the ffmpeg GPL note.
- **API change**: `lampo.effects()` now returns `loop` and `transitions` as objects (`{ name, use, intents }`),
  like `enter`. Read `.name` where you used the string.

## 0.5.0 · 2026-11-19

Cinematic layer (camera moves with parallax depth, motion blur, particles, film look, spring easing, shine),
Lampo Cloud on Hugging Face with Stripe payments, keys and AI videos, the browser playground, the
director skill (routes, styles, blueprints, review loop, pro cinematography), 42 synthesized sounds.

## 0.4.0 · 2026-10-12

App and website demos: phone mockup, groups, touch cursor with taps, keyframes, self-drawing paths, stamp.
Then shape morphing, circle iris transition, glitch and rush, 25 line icons, spinner.

## 0.3.0 · 2026-10-12

Video clips as layers and b-roll backgrounds: trim, slow motion, loop, clip audio.

## 0.2.0 · 2026-10-12

Synthesized sound effects, synced to the animations.

## 0.1.0 · 2026-10-12

First release: motion graphics from JSON for AI agents, Skia renderer, parallel encoding, MCP server.
