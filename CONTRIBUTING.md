# Contributing to Lampo

Thanks for helping. Lampo is small on purpose: one engine (`src/`), a CLI, an MCP server, a skill.

## Set up

```bash
git clone https://github.com/bossartemii/lampo && cd lampo && npm install
npm test
```

Node 18+. ffmpeg comes from `ffmpeg-static` or your system.

## What `npm test` checks

- `test/smoke.js`: every effect, loop, transition and sound renders; validation errors stay helpful
- `test/golden.js`: reference frames still look the same (Linux decides; macOS and Windows only report)
- `test/skill.js`: every JSON snippet in the skill references is valid
- `test/cloud.js`: Lampo Cloud (keys, payments with a fake Stripe, media rules)
- the JSON Schema in `docs/schema/` matches the engine

## Adding an effect, loop or transition

1. Write it in `src/effects.js` (a few lines; look at a similar one).
2. Add its "use when" line and intents in `src/hints.js`. The tests fail without it: an effect an agent
   can't choose well doesn't help anyone.
3. `node scripts/build-gallery.js` and `node scripts/build-schema.js`, and commit what they change.
4. Document it in `src/guide.md`, then `./scripts/build-skill.sh`.

## A change that alters how frames look

If the golden test fails and the new look is what you meant: `node test/golden.js --update`, check the PNGs in
`test/golden/`, and say why in the pull request.

## Style

Plain JavaScript (CommonJS), no build step for the engine, no new runtime dependency without a good reason.
Errors are written for an AI agent: say what is wrong and how to fix it.

## Good first issues

Look for the `good first issue` label: new loops, new particle presets, a new sound, docs and examples.
