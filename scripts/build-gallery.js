'use strict';
// The effect gallery (docs/effects/): every enter effect, loop and transition as a 2-second clip rendered
// by Lampo itself, with when to use it and its intents. Rebuild after adding an effect:
//   node scripts/build-gallery.js
const fs = require('fs');
const path = require('path');
const lampo = require('..');
const { describe } = require('../src/effects');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs/effects');
const CLIPS = path.join(OUT, 'clips');
const fx = describe();
const BG = { type: 'glow', base: '#0b0b10', colors: ['#2f5bff', '#ffe14d'], intensity: 0.22, speed: 0.3 };
const base = { format: '1:1', fps: 30, sfx: false, scale: 1 / 3, crf: 30, theme: { font: 'Inter', color: '#ffffff', accent: '#ffe14d' } };

// the subject each effect is shown on: text effects on words, the others on a card
const subject = (e) => (e.textOnly
  ? { text: e.splitBy === 'char' ? 'Lampo' : e.name === 'typewriter' ? 'make it move' : 'Make it\n**move**', size: 150, weight: 800 }
  : { type: 'group', w: 520, h: 300, bg: '#ffe14d', radius: 36, layers: [{ text: e.name, size: 72, weight: 800, color: '#000000' }] });

const clips = [];
for (const e of fx.enter) {
  clips.push({ kind: 'enter', ...e, spec: { ...base, scenes: [{ duration: 2.4, background: BG, layers: [{ ...subject(e), in: { effect: e.name, delay: 0.25 }, out: { effect: e.name, duration: 0.35 }, end: 2.3 }] }] } });
}
for (const l of fx.loop) {
  clips.push({ kind: 'loop', ...l, spec: { ...base, scenes: [{ duration: 2.4, background: BG, layers: [{ ...subject({ name: l.name }), loop: { effect: l.name } }] }] } });
}
for (const t of fx.transitions) {
  const card = (label, color, ink) => ({ type: 'group', w: 520, h: 300, bg: color, radius: 36, layers: [{ text: label, size: 72, weight: 800, color: ink }] });
  clips.push({ kind: 'transition', ...t, spec: { ...base, scenes: [
    { duration: 1.3, background: '#0b0b10', layers: [card('A', '#ffffff', '#000000')] },
    { duration: 1.5, transition: { type: t.name, duration: 0.6 }, background: '#2f5bff', layers: [card(t.name, '#ffe14d', '#000000')] },
  ] } });
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const usage = (c) => (c.kind === 'enter' ? `"in": "${c.name}"` : c.kind === 'loop' ? `"loop": "${c.name}"` : `"transition": "${c.name}"`);

function page() {
  const cards = clips.map((c) => `
    <article class="card" data-kind="${c.kind}" data-intents="${c.intents.join(' ')}" data-name="${c.name.toLowerCase()}">
      <video src="clips/${c.kind}-${c.name}.mp4" poster="clips/${c.kind}-${c.name}.jpg" muted loop playsinline preload="none" aria-label="${esc(c.name)} ${c.kind} preview"></video>
      <h3>${esc(c.name)}${c.textOnly ? ' <span class="tag">text</span>' : ''}</h3>
      <p>${esc(c.use)}</p>
      <code>${esc(usage(c))}</code>
      <div class="intents">${c.intents.map((i) => `<span>${i}</span>`).join('')}</div>
    </article>`).join('');
  const chips = ['all', ...fx.intents].map((i) => `<button type="button" data-intent="${i}" aria-pressed="${i === 'all'}">${i}</button>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lampo effects — every effect, loop and transition</title>
<meta name="description" content="${clips.length} Lampo effects rendered by the engine itself, with when to use each one.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap" rel="stylesheet">
<style>
  :root { --paper: #eef0f3; --ink: #000; --muted: #4a4f5a; --line: #cfd3da; --bolt: #ffe14d; --signal: #2f5bff;
    --sans: "Instrument Sans", system-ui, sans-serif; --mono: "JetBrains Mono", ui-monospace, monospace; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 400 17px/1.5 var(--sans); }
  a { color: var(--signal); text-underline-offset: 3px; }
  .wrap { max-width: 1160px; margin: 0 auto; padding: 0 24px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 22px 0; flex-wrap: wrap; }
  .brand { font-weight: 700; font-size: 22px; color: var(--ink); text-decoration: none; }
  nav { display: flex; gap: 18px; flex-wrap: wrap; } nav a { color: var(--ink); text-decoration: none; } nav a:hover { text-decoration: underline; }
  h1 { font-size: clamp(36px, 6vw, 64px); letter-spacing: -0.04em; line-height: 1; margin: 24px 0 12px; }
  .lede { color: var(--muted); max-width: 62ch; margin: 0 0 24px; }
  .tools { position: sticky; top: 0; background: var(--paper); padding: 12px 0; z-index: 2; display: grid; gap: 10px; border-bottom: 1px solid var(--line); }
  .row { display: flex; flex-wrap: wrap; gap: 8px; }
  .row button { font: 600 14px var(--sans); border: 1.5px solid var(--ink); background: #fff; border-radius: 999px; padding: 6px 12px; cursor: pointer; }
  .row button[aria-pressed="true"] { background: var(--bolt); }
  input[type=search] { font: 16px var(--sans); padding: 10px 14px; border: 1.5px solid var(--ink); border-radius: 10px; width: min(100%, 360px); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 18px; padding: 24px 0 64px; }
  .card { background: #fff; border: 1px solid var(--line); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; }
  .card[hidden] { display: none; }
  .card video { width: 100%; aspect-ratio: 1; display: block; background: #0b0b10; }
  .card h3 { margin: 12px 14px 2px; font-size: 18px; }
  .card p { margin: 0 14px 8px; color: var(--muted); font-size: 15px; flex: 1; }
  .card code { margin: 0 14px 8px; font: 13px var(--mono); background: var(--paper); border-radius: 6px; padding: 4px 8px; overflow-wrap: anywhere; }
  .intents { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 14px 14px; }
  .intents span, .tag { font: 600 12px var(--mono); border: 1px solid var(--line); border-radius: 999px; padding: 1px 8px; color: var(--muted); }
  .tag { vertical-align: middle; }
  .empty { color: var(--muted); padding: 24px 0; }
  @media (max-width: 520px) { .tools { position: static; } .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; } .card p { font-size: 14px; } }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <a class="brand" href="../">⚡ Lampo</a>
    <nav aria-label="Main"><a href="../">Home</a><a href="../playground/">Playground</a><a href="https://github.com/bossartemii/lampo/blob/main/src/guide.md">Docs</a><a href="https://github.com/bossartemii/lampo">GitHub</a></nav>
  </header>
  <h1>Effects</h1>
  <p class="lede">${fx.enter.length} enter effects (every one also works as <code>"out"</code>), ${fx.loop.length} loops and ${fx.transitions.length} transitions, each rendered by Lampo itself. Pick by intent: agents can do the same with <code>lampo effects --intent hook</code>.</p>
  <div class="tools">
    <div class="row" role="group" aria-label="Kind">${['all', 'enter', 'loop', 'transition'].map((k) => `<button type="button" data-kind="${k}" aria-pressed="${k === 'all'}">${k}</button>`).join('')}</div>
    <div class="row" role="group" aria-label="Intent">${chips}</div>
    <input type="search" placeholder="Search an effect" aria-label="Search an effect">
  </div>
  <main class="grid">${cards}
  </main>
  <p class="empty" hidden>No effect matches.</p>
</div>
<script>
  const state = { kind: 'all', intent: 'all', q: '' };
  const cards = [...document.querySelectorAll('.card')];
  function apply() {
    let shown = 0;
    for (const c of cards) {
      const ok = (state.kind === 'all' || c.dataset.kind === state.kind) && (state.intent === 'all' || c.dataset.intents.split(' ').includes(state.intent)) && c.dataset.name.includes(state.q);
      c.hidden = !ok; if (ok) shown++;
    }
    document.querySelector('.empty').hidden = shown > 0;
  }
  for (const [attr, key] of [['data-kind', 'kind'], ['data-intent', 'intent']]) {
    const btns = document.querySelectorAll('.row button[' + attr + ']');
    btns.forEach((b) => b.addEventListener('click', () => { state[key] = b.getAttribute(attr); btns.forEach((x) => x.setAttribute('aria-pressed', x === b)); apply(); }));
  }
  document.querySelector('input[type=search]').addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); apply(); });
  // play clips only while they are on screen
  const io = new IntersectionObserver((entries) => entries.forEach((en) => { const v = en.target; if (en.isIntersecting) { v.preload = 'auto'; v.play().catch(() => {}); } else v.pause(); }), { rootMargin: '200px' });
  document.querySelectorAll('video').forEach((v) => io.observe(v));
</script>
</body>
</html>
`;
}

(async () => {
  fs.mkdirSync(CLIPS, { recursive: true });
  const t0 = Date.now();
  for (const c of clips) {
    const file = path.join(CLIPS, `${c.kind}-${c.name}.mp4`);
    await lampo.render(c.spec, file, { workers: 2 });
    await lampo.still(c.spec, file.replace(/\.mp4$/, '.png'), c.kind === 'transition' ? 1.9 : 1.2);
  }
  // posters as small JPEGs
  const { ffmpegPath } = require('../src/ffmpeg');
  const { execFileSync } = require('child_process');
  for (const c of clips) {
    const png = path.join(CLIPS, `${c.kind}-${c.name}.png`);
    execFileSync(ffmpegPath(), ['-loglevel', 'error', '-y', '-i', png, '-vf', 'scale=360:-1', '-q:v', '5', png.replace(/\.png$/, '.jpg')]);
    fs.rmSync(png);
  }
  fs.writeFileSync(path.join(OUT, 'index.html'), page());
  const size = fs.readdirSync(CLIPS).reduce((a, f) => a + fs.statSync(path.join(CLIPS, f)).size, 0);
  console.log(`✓ docs/effects: ${clips.length} clips, ${(size / 1024 / 1024).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
})().catch((e) => { console.error(e); process.exit(1); });
