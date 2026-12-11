'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { createCanvas } = require('@napi-rs/canvas');
const { normalize, parseLoose } = require('./spec');
const { createRenderer, setProbe } = require('./frame');
const { run, ffmpegPath, loudness } = require('./ffmpeg');
const sfx = require('./sfx');
const video = require('./video');
const { isVideoSrc } = require('./frame');

function runWorker(spec, from, to, out, onProgress) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'worker.js'), { workerData: { spec, from, to, out } });
    w.on('message', (m) => {
      if (m.type === 'progress') onProgress(m.done);
      else if (m.type === 'done') resolve();
      else if (m.type === 'error') reject(new Error(m.message));
    });
    w.on('error', reject);
    w.on('exit', (code) => { if (code !== 0) reject(new Error(`worker exited with code ${code}`)); });
  });
}

/**
 * Render a video. The timeline is split into chunks; each chunk is rendered
 * and encoded in parallel, then the parts are joined without re-encoding.
 */
async function render(input, out, opts = {}) {
  const t0 = Date.now();
  const parsed = typeof input === 'string' ? parseLoose(input) : input;
  const spec = normalize(opts.quality ? { ...parsed, quality: opts.quality } : parsed, { baseDir: opts.baseDir });
  ffmpegPath();
  out = path.resolve(out || 'video.mp4');
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const frames = spec.totalFrames;
  // a chunk is only worth it with at least ~1 second of frames
  const maxW = opts.workers ?? Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length);
  const n = Math.max(1, Math.min(maxW, Math.floor(frames / spec.fps) || 1));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lampo-'));
  const withSfx = sfx.hasSfx(spec);
  // clips that should be heard: "audio": true or a "volume" on a video layer / background
  const clipAudio = [];
  const wantAudio = (o) => o.audio === true || (typeof o.volume === 'number' && o.volume > 0);
  for (const S of spec.scenes) {
    const bg = S.background;
    if (bg && typeof bg === 'object' && !Array.isArray(bg) && bg.src && (bg.type === 'video' || isVideoSrc(bg.src)) && wantAudio(bg)) clipAudio.push({ o: bg, at: S.start, dur: S.duration });
    for (const L of S.layers) if (L.type === 'video' && wantAudio(L)) { const st = L.start ?? 0; const end = L.end ?? (L.duration != null ? st + L.duration : S.duration); clipAudio.push({ o: L, at: S.start + st, dur: end - st }); }
  }
  for (const L of spec.layers) if (L.type === 'video' && wantAudio(L)) { const st = L.start ?? 0; clipAudio.push({ o: L, at: st, dur: (L.end ?? (L.duration != null ? st + L.duration : spec.duration)) - st }); }
  const heard = clipAudio.filter((c) => video.probe(c.o.src).hasAudio);
  const silentOut = spec.audio || withSfx || heard.length ? path.join(tmp, 'video.mp4') : out;

  const done = new Array(n).fill(0);
  const report = () => opts.onProgress && opts.onProgress(done.reduce((a, b) => a + b, 0) / frames);

  try {
    if (n === 1) {
      await runWorker(spec, 0, frames, silentOut, (d) => { done[0] = d; report(); });
    } else {
      const per = Math.ceil(frames / n);
      const parts = [];
      for (let i = 0; i < n; i++) {
        const from = i * per, to = Math.min(frames, from + per);
        if (from >= to) break;
        parts.push({ from, to, file: path.join(tmp, `part${i}.mp4`), i });
      }
      await Promise.all(parts.map((p) => runWorker(spec, p.from, p.to, p.file, (d) => { done[p.i] = d; report(); })));
      const list = path.join(tmp, 'list.txt');
      fs.writeFileSync(list, parts.map((p) => `file '${p.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
      await run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', silentOut]);
    }
    if (spec.audio || withSfx || heard.length) {
      const inputs = ['-i', silentOut];
      const chains = [];
      const labels = [];
      if (spec.audio) {
        const a = spec.audio;
        const fade = a.fadeOut ?? 1;
        inputs.push('-ss', String(a.start ?? 0), '-i', a.src);
        chains.push(`[${inputs.filter((x) => x === '-i').length - 1}:a]afade=t=in:st=0:d=${a.fadeIn ?? 0.3},afade=t=out:st=${Math.max(0, spec.duration - fade)}:d=${fade},volume=${a.volume ?? 1}[music]`);
        labels.push('[music]');
      }
      heard.forEach((c, k) => {
        const info = video.probe(c.o.src);
        const trim = c.o.trim ?? 0;
        const len = Math.max(0.05, Math.min(c.dur, info.duration != null ? info.duration - trim : c.dur));
        inputs.push('-ss', String(trim), '-t', len.toFixed(3), '-i', c.o.src);
        const idx = inputs.filter((x) => x === '-i').length - 1;
        const ms = Math.round(c.at * 1000);
        chains.push(`[${idx}:a]aresample=44100,adelay=${ms}|${ms},volume=${c.o.volume ?? 1}[clip${k}]`);
        labels.push(`[clip${k}]`);
      });
      // ducking: music drops under the clips' own audio (voice, dialogue), like a sidechain compressor
      if (spec.audio && heard.length && spec.audio.duck !== false) {
        const clips = labels.splice(1);
        const amt = typeof spec.audio.duck === 'number' ? spec.audio.duck : 8;
        chains.push(`${clips.join('')}${clips.length > 1 ? `amix=inputs=${clips.length}:normalize=0,` : ''}asplit=2[voicekey][voice]`);
        chains.push(`[music][voicekey]sidechaincompress=threshold=0.02:ratio=${Math.max(1, amt).toFixed(1)}:attack=20:release=400[ducked]`);
        labels.splice(0, 1, '[ducked]', '[voice]');
      }
      if (withSfx) {
        const wav = path.join(tmp, 'sfx.wav');
        fs.writeFileSync(wav, sfx.renderTrack(spec, sfx.buildEvents(spec)));
        inputs.push('-i', wav);
        labels.push(`[${inputs.filter((x) => x === '-i').length - 1}:a]`);
      }
      // loudness: -14 LUFS by default, what TikTok, Reels, YouTube and Spotify normalize to ("loudness": false keeps the raw mix)
      // measured, then one linear gain + a true-peak limiter (a silent mix is left as it is)
      const lufs = spec.loudness === false ? null : typeof spec.loudness === 'number' ? spec.loudness : -14;
      const mixed = lufs == null ? out : path.join(tmp, 'mixed.mp4');
      const filter = chains.concat(labels.length > 1 ? [`${labels.join('')}amix=inputs=${labels.length}:normalize=0:duration=longest[aout]`] : [`${labels[0]}anull[aout]`]).join(';');
      await run([...inputs, '-filter_complex', filter, '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', String(spec.duration), '-movflags', '+faststart', mixed]);
      if (lufs != null) {
        const m = await loudness(mixed);
        if (m && Number.isFinite(m.i) && m.i > -70) {
          const gain = Math.max(-30, Math.min(30, lufs - m.i));
          await run(['-i', mixed, '-map', '0:v', '-map', '0:a', '-c:v', 'copy', '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:level=false,aresample=44100`, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
        } else fs.copyFileSync(mixed, out);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const seconds = (Date.now() - t0) / 1000;
  return {
    file: out,
    duration: +spec.duration.toFixed(2),
    frames,
    width: spec.outWidth,
    height: spec.outHeight,
    fps: spec.fps,
    workers: n,
    renderSeconds: +seconds.toFixed(2),
    speed: +(spec.duration / seconds).toFixed(2),
    sizeKB: Math.round(fs.statSync(out).size / 1024),
  };
}

/**
 * Fast preview: one image with N keyframes in a grid.
 * Lets the agent "look" at the video before the final render.
 */
// Where vertical-video apps cover the frame with their own UI (buttons, caption, progress, header), in pixels
// of a 1080×1920 frame. Approximate: the apps change them; keep text out of these bands.
const SAFE_ZONES = {
  tiktok: { top: 160, bottom: 480, left: 60, right: 150 },
  reels: { top: 220, bottom: 420, left: 60, right: 130 },
  shorts: { top: 240, bottom: 440, left: 60, right: 150 },
};
SAFE_ZONES.social = Object.fromEntries(['top', 'bottom', 'left', 'right'].map((k) => [k, Math.max(...['tiktok', 'reels', 'shorts'].map((z) => SAFE_ZONES[z][k]))]));

function zoneFor(spec, name) {
  if (!name || name === 'none') return null;
  const z = SAFE_ZONES[name];
  if (!z) throw new Error(`safeZone "${name}" does not exist. Use: ${Object.keys(SAFE_ZONES).join(', ')}, none`);
  const k = spec.height / 1920;
  return { name, top: z.top * k, bottom: spec.height - z.bottom * k, left: z.left * k, right: spec.width - z.right * k };
}

// Numbers the agent can't read off a small preview: text the auto-fit shrank, text off the frame, overlapping
// texts, text too small for a phone, text under the app UI. One entry per problem, with the time.
function layoutReport(spec, samples, zone) {
  const issues = [];
  const seen = new Set();
  const add = (key, msg) => { if (!seen.has(key)) { seen.add(key); issues.push(msg); } };
  const minSize = spec.width * 0.026; // ~28 px on a 1080-wide frame
  const name = (x) => `"${x.text.length > 28 ? x.text.slice(0, 27) + '…' : x.text}"`.replace(/\n/g, ' ');
  const texts = [];
  const tol = spec.width * 0.02; // a few pixels into a band is not worth a warning
  for (const { t, items, settled } of samples) {
    const vis = items.filter((x) => x.alpha > 0.5 && x.x1 > x.x0);
    for (const x of vis) {
      const at = `${t.toFixed(2)}s`;
      // early in a scene things are still flying in from the edges: judge positions once the scene has settled
      if (!settled) continue;
      if (x.fitSize && x.fitSize < x.size * 0.97) add(`fit${x.text}`, `${at} ${name(x)}: auto-fit shrank it to ${Math.round((x.fitSize / x.size) * 100)}% (size ${x.size} → ${Math.round(x.fitSize)}). Shorten it, break the line, or lower "size".`);
      const out = Math.max(0, -x.x0, x.x1 - spec.width, -x.y0, x.y1 - spec.height);
      if (out > tol) add(`out${x.text}`, `${at} ${name(x)}: ${Math.round(out)} px outside the frame.`);
      if (x.onScreen < minSize) add(`small${x.text}`, `${at} ${name(x)}: ${Math.round(x.onScreen)} px tall on a ${spec.width} px frame, too small to read on a phone (use ${Math.ceil(minSize)}+).`);
      if (zone) {
        const where = [x.y0 < zone.top - tol && 'top', x.y1 > zone.bottom + tol && 'bottom', x.x0 < zone.left - tol && 'left', x.x1 > zone.right + tol && x.y1 > spec.height * 0.5 + tol && 'right'].filter(Boolean);
        if (where.length) add(`zone${x.text}`, `${at} ${name(x)}: under the ${zone.name} UI (${where.join(', ')} band). Keep text between y ${Math.round(zone.top)} and ${Math.round(zone.bottom)}, from x ${Math.round(zone.left)}, and left of x ${Math.round(zone.right)} in the lower half (the buttons).`);
      }
    }
    if (settled) for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
      const a = vis[i], b = vis[j];
      if (a.scene !== b.scene) continue; // two scenes inside a transition
      const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (w <= 0 || h <= 0) continue;
      const share = (w * h) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
      // a label on its own pill is a design, not a collision
      if (share > 0.2 && !(a.pill && b.pill)) add(`ov${a.text}|${b.text}`, `${t.toFixed(2)}s ${name(a)} and ${name(b)} overlap (${Math.round(share * 100)}% of the smaller one).`);
    }
    texts.push({ t: +t.toFixed(2), texts: vis.map((x) => ({ text: x.text.slice(0, 40), box: [x.x0, x.y0, x.x1 - x.x0, x.y1 - x.y0].map(Math.round), ...(x.fitSize ? { fit: +(x.fitSize / x.size).toFixed(2) } : {}) })) });
  }
  return { ok: issues.length === 0, issues, ...(zone ? { safeZone: zone.name } : {}), frames: texts };
}

async function preview(input, out, opts = {}) {
  const spec = normalize({ ...(typeof input === 'string' ? parseLoose(input) : input), quality: 'draft' }, { baseDir: opts.baseDir });
  spec.outScale = opts.scale ?? 0.3;
  spec.outWidth = Math.round(spec.width * spec.outScale);
  spec.outHeight = Math.round(spec.height * spec.outScale);
  const r = await createRenderer(spec);
  let times = opts.times;
  if (!times) {
    // per scene: early, middle, near the end
    times = [];
    for (const S of spec.scenes) times.push(S.start + Math.min(0.35, S.duration * 0.15), S.start + S.duration * 0.55, S.end - 0.05);
  }
  times = times.map((t) => Math.max(0, Math.min(spec.duration, t)));
  const cols = opts.cols ?? Math.min(times.length, spec.width > spec.height ? 3 : 6);
  const rows = Math.ceil(times.length / cols);
  const gap = 8, label = 26;
  const sheet = createCanvas(cols * (r.width + gap) + gap, rows * (r.height + gap + label) + gap);
  const sx = sheet.getContext('2d');
  sx.fillStyle = '#18181b';
  sx.fillRect(0, 0, sheet.width, sheet.height);
  sx.font = '600 16px "Inter"';
  const zone = zoneFor(spec, opts.safeZone ?? (spec.height > spec.width ? 'social' : null));
  const samples = [];
  for (const [i, t] of times.entries()) {
    if (r.hasVideo) await r.prepare(t);
    const items = [];
    setProbe(items);
    try { r.renderAt(t); } finally { setProbe(null); }
    // motion blur draws a frame several times: keep the last sample of each text (the frame's own time)
    const last = new Map();
    for (const it of items) last.set(`${it.text}|${it.size}|${spec.scenes.indexOf(it.scene)}`, it);
    // settled: the frame is in the second half of its scene (explicit times always count)
    // inside a transition both scenes are drawn (one of them partly hidden): don't judge those frames
    const inTransition = spec.scenes.some((sc) => sc.transition && t >= sc.start && t <= sc.start + sc.transition.duration);
    const S = [...spec.scenes].reverse().find((sc) => t >= sc.start) || spec.scenes[0];
    samples.push({ t, items: [...last.values()], settled: !inTransition && (!!opts.times || t - S.start >= S.duration * 0.45) });
    const x = gap + (i % cols) * (r.width + gap);
    const y = gap + Math.floor(i / cols) * (r.height + gap + label);
    sx.drawImage(r.canvas, x, y + label);
    if (zone && opts.safeZone && opts.safeZone !== 'none') {
      // only on the preview, never in the video: the bands the app covers
      const k = r.width / spec.width;
      sx.save();
      sx.fillStyle = 'rgba(255,40,80,0.28)';
      sx.fillRect(x, y + label, r.width, zone.top * k);
      sx.fillRect(x, y + label + zone.bottom * k, r.width, r.height - zone.bottom * k);
      sx.fillRect(x, y + label + zone.top * k, zone.left * k, (zone.bottom - zone.top) * k);
      // the right column of buttons sits in the lower half
      sx.fillRect(x + zone.right * k, y + label + r.height * 0.5, r.width - zone.right * k, zone.bottom * k - r.height * 0.5);
      sx.restore();
    }
    sx.fillStyle = '#a1a1aa';
    sx.fillText(`${t.toFixed(2)}s`, x + 2, y + 18);
  }
  r.close();
  out = path.resolve(out || 'preview.png');
  fs.writeFileSync(out, await sheet.encode('png'));
  return { file: out, times: times.map((t) => +t.toFixed(2)), duration: +spec.duration.toFixed(2), layout: layoutReport(spec, samples, zone) };
}

/** A single full-resolution frame, as PNG. */
async function still(input, out, t, opts = {}) {
  const spec = normalize(input, { baseDir: opts.baseDir });
  const r = await createRenderer(spec);
  const tt = Math.max(0, Math.min(spec.duration, t));
  if (r.hasVideo) await r.prepare(tt);
  r.renderAt(tt);
  r.close();
  out = path.resolve(out || 'frame.png');
  fs.writeFileSync(out, await r.canvas.encode('png'));
  return { file: out, time: t };
}

module.exports = { render, preview, still, SAFE_ZONES };
