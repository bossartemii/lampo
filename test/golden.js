'use strict';
// Golden frames: a fixed spec rendered at fixed times and compared with reference PNGs, so a refactor
// that changes how effects, camera, particles or motion blur look fails here instead of in someone's video.
// No text on purpose: system fonts differ between machines, shapes and gradients don't.
//   node test/golden.js            compare (part of npm test)
//   node test/golden.js --update   accept the current look as the new reference
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const lampo = require('..');

const DIR = path.join(__dirname, 'golden');
const UPDATE = process.argv.includes('--update');
// references are made on Linux; macOS and Windows may antialias a little differently, so there it only reports
const STRICT = process.platform === 'linux' || process.env.LAMPO_GOLDEN_STRICT === '1';
// per frame: mean absolute difference per channel (0–255) and share of pixels that differ by more than 24
const MAX_MEAN = 1.5;
const MAX_CHANGED = 0.01;

const spec = {
  width: 360, height: 360, fps: 30, sfx: false, motionBlur: true, look: { grain: 0 },
  scenes: [
    { duration: 1.2, camera: [{ move: 'pushIn', amount: 0.1 }], background: { type: 'gradient', colors: ['#101820', '#2f5bff'], angle: 30 }, layers: [
      { type: 'rect', w: 200, h: 120, radius: 24, color: '#ffe14d', depth: 1.2, in: { effect: 'popIn', duration: 0.5 } },
      { type: 'circle', r: 30, color: '#ff3b6b', x: '25%', y: '25%', depth: 2, in: { effect: 'drop', delay: 0.2 }, loop: { effect: 'pulse' } },
      { type: 'path', shape: 'spark', w: 70, h: 70, x: '78%', y: '72%', color: '#ffffff', in: 'draw' },
      { type: 'particles', preset: 'sparks', count: 30, seed: 7 },
    ] },
    { duration: 1.2, transition: { type: 'circle', duration: 0.5 }, background: '#ffe14d', layers: [
      { type: 'line', w: 240, h: 10, color: '#000000', y: '60%', in: { effect: 'grow', duration: 0.6 } },
      { type: 'rect', w: 120, h: 120, radius: 60, color: '#2f5bff', keyframes: [{ t: 0, rotate: 0, scale: 0.6 }, { t: 1, rotate: 90, scale: 1 }] },
    ] },
  ],
};
const TIMES = [0.25, 0.6, 1.0, 1.15, 1.6, 2.1];

async function pixels(file) {
  const img = await loadImage(fs.readFileSync(file));
  const c = createCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  return c.getContext('2d').getImageData(0, 0, img.width, img.height).data;
}

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lampo-golden-'));
  const report = [];
  for (const t of TIMES) {
    const name = `frame-${t.toFixed(2)}.png`;
    const now = path.join(tmp, name);
    await lampo.still(spec, now, t);
    const ref = path.join(DIR, name);
    if (UPDATE || !fs.existsSync(ref)) { fs.copyFileSync(now, ref); report.push(`${name}: reference written`); continue; }
    const a = await pixels(now), b = await pixels(ref);
    assert.strictEqual(a.length, b.length, `${name}: size changed`);
    let sum = 0, changed = 0;
    for (let i = 0; i < a.length; i += 4) {
      let px = 0;
      for (let k = 0; k < 3; k++) { const d = Math.abs(a[i + k] - b[i + k]); sum += d; px = Math.max(px, d); }
      if (px > 24) changed++;
    }
    const mean = sum / ((a.length / 4) * 3), share = changed / (a.length / 4);
    report.push(`${name}: mean ${mean.toFixed(2)}, changed ${(share * 100).toFixed(2)}%`);
    if ((mean > MAX_MEAN || share > MAX_CHANGED) && !STRICT) { report.push(`${name}: differs on ${process.platform} (not failing)`); continue; }
    if (mean > MAX_MEAN || share > MAX_CHANGED) {
      const keep = path.join(os.tmpdir(), `lampo-golden-fail-${name}`);
      fs.copyFileSync(now, keep);
      assert.fail(`${name} differs from test/golden/${name} (mean ${mean.toFixed(2)} > ${MAX_MEAN} or ${(share * 100).toFixed(2)}% pixels changed > ${MAX_CHANGED * 100}%). New frame: ${keep}. If the change is intended: node test/golden.js --update`);
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`ok · golden frames: ${report.join(' · ')}`);
})().catch((e) => { console.error(e.message || e); process.exit(1); });
