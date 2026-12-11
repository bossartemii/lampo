#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const lampo = require('..');

const HELP = `Lampo — fast videos from JSON, no browser

  lampo render  <spec.json> [-o video.mp4] [-q draft|standard|high] [-w workers]
  lampo preview <spec.json> [-o preview.png]       keyframe contact sheet + layout check (cut, overlapping, tiny text)
        [--safe-zone tiktok|reels|shorts|social|none] [--report]   draw the app UI bands · print text boxes as JSON
  lampo still   <spec.json> <seconds> [-o f.png]   one full-resolution frame
  lampo validate <spec.json>                       check a spec
  lampo captions <spec.json> [-o output.json] [--audio file] [--model model.bin]
  lampo effects [--intent hook]                    effects, loops, transitions with when to use them
                                                   intents: hook reveal emphasis support tech calm exit ambient cut-soft cut-hard
  lampo guide [topic]                              reference: spec | routes | styles | blueprints | motion | review | all
  lampo init [name]                                create a starter spec
  lampo mcp [--http 3333]                          start the MCP server
`;

function arg(flags, def) {
  for (const f of flags) { const i = process.argv.indexOf(f); if (i >= 0) return process.argv[i + 1]; }
  return def;
}

function readSpec(file) {
  if (!file) { console.error('Missing spec file.\n\n' + HELP); process.exit(1); }
  return { text: fs.readFileSync(file, 'utf8'), baseDir: path.dirname(path.resolve(file)) };
}

function bar(p) {
  if (!process.stderr.isTTY) return;
  const n = 28, f = Math.round(p * n);
  process.stderr.write(`\r  [${'█'.repeat(f)}${'░'.repeat(n - f)}] ${(p * 100).toFixed(0).padStart(3)}%`);
}

(async () => {
  const [cmd, a1, a2] = process.argv.slice(2);
  switch (cmd) {
    case 'render': {
      const { text, baseDir } = readSpec(a1);
      const out = arg(['-o', '--out'], a1.replace(/\.json$/i, '') + '.mp4');
      const r = await lampo.render(text, out, { baseDir, quality: arg(['-q', '--quality']), workers: arg(['-w', '--workers']) ? Number(arg(['-w', '--workers'])) : undefined, onProgress: bar });
      if (process.stderr.isTTY) process.stderr.write('\n');
      console.log(`✓ ${r.file}\n  ${r.width}x${r.height} · ${r.duration}s · ${r.frames} frames · ${r.workers} workers · rendered in ${r.renderSeconds}s (${r.speed}x real time) · ${r.sizeKB} KB`);
      break;
    }
    case 'preview': {
      const { text, baseDir } = readSpec(a1);
      const r = await lampo.preview(text, arg(['-o', '--out'], a1.replace(/\.json$/i, '') + '.preview.png'), { baseDir, safeZone: arg(['--safe-zone', '-z']) });
      console.log(`✓ ${r.file}  (keyframes at ${r.times.join(', ')}s)`);
      if (process.argv.includes('--report')) console.log(JSON.stringify(r.layout, null, 2));
      else for (const i of r.layout.issues) console.log(`⚠ ${i}`);
      break;
    }
    case 'still': {
      const { text, baseDir } = readSpec(a1);
      const r = await lampo.still(text, arg(['-o', '--out'], `frame-${a2}.png`), Number(a2) || 0, { baseDir });
      console.log(`✓ ${r.file}`);
      break;
    }
    case 'captions': {
      const { text, baseDir } = readSpec(a1);
      const { parseLoose } = require('../src/spec');
      const { transcribeAudio, buildCaptionLayers } = require('../src/captions');
      const spec = parseLoose(text);

      const audioArg = arg(['--audio']);
      const audioSrc = audioArg || (
        typeof spec.audio === 'string' ? spec.audio : spec.audio && spec.audio.src
      );

      if (!audioSrc) {
        throw new Error('No audio source. Add "audio" to the spec or pass --audio file.mp3');
      }
      if (/^(https?:|data:)/i.test(audioSrc)) {
        throw new Error('Use a local audio file for offline captions');
      }

      const audioFile = path.resolve(audioArg ? process.cwd() : baseDir, audioSrc);
      const modelArg = arg(['--model']);
      const model = modelArg ? path.resolve(modelArg) : process.env.LAMPO_WHISPER_MODEL;
      const whisper = arg(['--whisper']) || process.env.LAMPO_WHISPER_CLI;

      const defaultOut = a1.replace(/\.json$/i, '') + '-captioned.json';
      const out = path.resolve(arg(['-o', '--out'], defaultOut));

      if (out === path.resolve(a1)) {
        throw new Error('Output must be different from the input spec file');
      }
      if (spec.layers != null && !Array.isArray(spec.layers)) {
        throw new Error('Spec "layers" must be an array to add captions');
      }

      const segments = transcribeAudio(audioFile, { model, whisper });
      spec.layers = [...(spec.layers || []), ...buildCaptionLayers(segments)];
      fs.writeFileSync(out, JSON.stringify(spec, null, 2) + '\n', 'utf8');

      console.log('✓ ' + out + '\n  ' + segments.length + ' caption segments');
      break;
    }
    case 'validate': {
      const { text, baseDir } = readSpec(a1);
      const s = lampo.validate(text, { baseDir });
      console.log(`✓ valid: ${s.scenes.length} scenes, ${s.duration.toFixed(2)}s, ${s.outWidth}x${s.outHeight}`);
      for (const w of s.warnings || []) console.log(`⚠ ${w}`);
      break;
    }
    case 'version': case '--version': case '-v': {
      // also proves the engine works here: the canvas binary loads and ffmpeg runs
      require('@napi-rs/canvas').createCanvas(2, 2);
      const ff = require('../src/ffmpeg').ffmpegPath();
      console.log(`lampo ${require('../package.json').version} · canvas ok · ffmpeg ${ff === 'ffmpeg' ? 'system' : 'bundled'}`);
      break;
    }
    case 'effects': {
      const intent = arg(['--intent', '-i']);
      const { INTENTS } = require('../src/hints');
      if (intent && !INTENTS.includes(intent)) { console.error(`intent "${intent}" does not exist. Intents: ${INTENTS.join(', ')}`); process.exit(1); }
      console.log(JSON.stringify(require('../src/effects').describe(intent), null, 2));
      break;
    }
    case 'guide':
      console.log(require('../src/guide').guide(a1 || 'spec'));
      break;
    case 'init': {
      const name = (a1 || 'video').replace(/\.json$/i, '') + '.json';
      fs.copyFileSync(path.join(__dirname, '../examples/starter.json'), name);
      console.log(`✓ created ${name}. Next: lampo preview ${name}`);
      break;
    }
    case 'mcp': {
      const srv = require('../mcp/server');
      const i = process.argv.indexOf('--http');
      if (i >= 0) srv.startHttp(Number(process.argv[i + 1]) || 3333); else srv.startStdio();
      break;
    }
    default:
      console.log(HELP);
  }
})().catch((e) => { console.error('\n✗ ' + e.message); process.exit(1); });
