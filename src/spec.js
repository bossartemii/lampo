'use strict';
// Normalizes and validates the video spec. Errors are written for an AI agent:
// they say what is wrong and how to fix it, so it gets fixed on the first retry.

const fs = require('fs');
const path = require('path');
const { enter, loop, transitions } = require('./effects');
const { easings } = require('./easing');
const { SOUND_NAMES } = require('./sfx');
const { PRESETS, ICONS } = require('./shapes');
const { CAMERA_MOVES, PARTICLE_PRESETS } = require('./cinema');

const FORMATS = {
  '9:16': [1080, 1920], reel: [1080, 1920], story: [1080, 1920], tiktok: [1080, 1920],
  '1:1': [1080, 1080], square: [1080, 1080],
  '4:5': [1080, 1350], post: [1080, 1350],
  '16:9': [1920, 1080], youtube: [1920, 1080], landscape: [1920, 1080],
};

const QUALITY = {
  draft:    { scale: 0.5, crf: 28, preset: 'ultrafast' },
  standard: { scale: 1,   crf: 20, preset: 'veryfast' },
  high:     { scale: 1,   crf: 16, preset: 'medium' },
};

const LAYER_TYPES = ['text', 'rect', 'circle', 'image', 'video', 'counter', 'line', 'path', 'icon', 'spinner', 'group', 'phone', 'cursor', 'particles'];

// Keys the engine reads. Anything else is reported as a warning (never an error), with the closest key,
// so a typo like "siz" or "colour" doesn't silently do nothing.
const SPEC_KEYS = ['$schema', 'version', 'name', 'title', 'description', 'format', 'width', 'height', 'fps', 'quality', 'scale', 'crf', 'theme', 'fonts', 'audio', 'sfx', 'sounds', 'scenes', 'layers', 'vignette', 'look', 'motionBlur', 'captions', 'bpm', 'loudness', 'baseDir', 'duration', 'outScale', 'outWidth', 'outHeight', 'encode', 'totalFrames'];
const SCENE_KEYS = ['name', 'id', 'note', 'duration', 'background', 'backgroundDepth', 'camera', 'transition', 'layers', 'sfx', 'vignette', 'start', 'end', 'heroes'];
const LAYER_KEYS = ['name', 'id', 'note', 'type', 'x', 'y', 'w', 'h', 'r', 'anchor', 'start', 'end', 'in', 'out', 'loop', 'keyframes', 'depth', 'opacity', 'scale', 'rotate', 'skew', 'color', 'colors', 'fill', 'stroke', 'strokeWidth', 'radius', 'shadow', 'glow', 'bg', 'clip', 'sfx', 'blend', 'matte', 'hero',
  'text', 'size', 'weight', 'font', 'italic', 'align', 'lineHeight', 'letterSpacing', 'maxWidth', 'wrap', 'fit', 'accent', 'caret', 'caretColor', 'icon', 'iconColor', 'iconDraw', 'iconDrawDuration', 'iconScale', 'iconWeight', 'rgbColors',
  'from', 'to', 'decimals', 'prefix', 'suffix', 'locale', 'grouping', 'countDelay', 'countDuration',
  'src', 'rate', 'overlay', 'trim', 'volume', 'muted', 'clipLoop', 'kenburns',
  'shape', 'd', 'viewBox', 'path', 'taps', 'style', 'rippleColor', 'track', 'border', 'edgeColor', 'layers', 'screen', 'statusBar', 'statusColor', 'time', 'frameColor', 'preset', 'count', 'speed', 'seed', 'dur', 'duration'];

// "rize" → rise: the closest name by edit distance, if it is close enough to be a typo
function closest(word, list) {
  const d = (a, b) => {
    a = a.toLowerCase(); b = b.toLowerCase();
    const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) m[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return m[a.length][b.length];
  };
  let best = null, bd = Infinity;
  for (const c of list) { const x = d(String(word), c); if (x < bd) { bd = x; best = c; } }
  return best && bd <= Math.max(2, Math.floor(String(word).length / 3)) ? best : null;
}

// adds "Did you mean …?" to the messages that list the valid names
function withSuggestions(problems) {
  return problems.map((p) => {
    const m = /"([^"]+)" does not exist\. [A-Za-z ]+: ([^(]+)/.exec(p);
    if (!m) return p;
    const best = closest(m[1], m[2].split(',').map((x) => x.trim()).filter(Boolean));
    return best ? `${p} Did you mean "${best}"?` : p;
  });
}

function unknownKeys(obj, known, where, warnings) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  for (const k of Object.keys(obj)) {
    if (known.includes(k) || k.startsWith('_') || k.startsWith('$')) continue;
    const best = closest(k, known);
    warnings.push(`${where ? where + '.' : ''}${k}: unknown key, ignored.${best ? ` Did you mean "${best}"?` : ''}`);
  }
}

class SpecError extends Error {
  constructor(problems) {
    super('Invalid spec:\n- ' + problems.join('\n- '));
    this.problems = problems;
  }
}

// musical time: with "bpm" at the top level, any time can be written in beats ("2b") or bars of 4/4 ("1bar")
const TIME_KEYS = new Set(['duration', 'start', 'end', 'delay', 'at', 't', 'stagger', 'countDelay', 'countDuration', 'iconDrawDuration', 'fadeIn', 'fadeOut', 'period']);
const BEATS = /^\s*(-?\d+(?:\.\d+)?)\s*(b|beat|beats|bar|bars)\s*$/i;
function beatsToSeconds(node, bpm, problems, where = '') {
  if (Array.isArray(node)) { node.forEach((x, i) => beatsToSeconds(x, bpm, problems, `${where}[${i}]`)); return; }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) {
    const m = typeof v === 'string' && TIME_KEYS.has(k) ? BEATS.exec(v) : null;
    if (m) {
      if (!bpm) { problems.push(`${where ? where + '.' : ''}${k}: "${v}" is in beats, so the spec needs "bpm" (e.g. "bpm": 120)`); continue; }
      node[k] = +((parseFloat(m[1]) * (/^bar/i.test(m[2]) ? 4 : 1) * 60) / bpm).toFixed(4);
    } else if (v && typeof v === 'object') beatsToSeconds(v, bpm, problems, where ? `${where}.${k}` : k);
  }
}

const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'colorDodge', 'colorBurn', 'hardLight', 'softLight', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'add', 'plus'];

// motion grammar: warnings a senior motion designer would give (never errors)
function motionLint(spec, warnings) {
  spec.scenes.forEach((S, i) => {
    const where = `scenes[${i}]`;
    const entering = S.layers.filter((L) => L.in);
    const starts = new Map();
    for (const L of entering) { const k = ((L.start ?? 0) + (L.in.delay ?? 0)).toFixed(2); starts.set(k, (starts.get(k) || 0) + 1); }
    for (const [k, n] of starts) if (n >= 4) warnings.push(`motion: ${where}: ${n} layers enter at the same time (${k}s). Give them a hierarchy: hero first, then support, 0.1–0.2s apart ("delay").`);
    for (const [j, L] of S.layers.entries()) for (const ph of ['in', 'out']) {
      if (L.type === 'text' && L[ph] && L[ph].easing === 'linear' && L[ph].effect !== 'typewriter') warnings.push(`motion: ${where}.layers[${j}].${ph}: linear easing on text looks mechanical. Use "snappy", "apple" or "whip".`);
    }
    const alive = S.camera || S.layers.some((L) => (L.loop && L.loop.length) || (L.keyframes && L.keyframes.length) || L.type === 'video' || L.type === 'particles' || L.type === 'cursor' || L.type === 'spinner' || L.type === 'counter')
      || (S.background && typeof S.background === 'object' && !Array.isArray(S.background) && (S.background.src || S.background.animate || ['video', 'glow'].includes(S.background.type)))
      || (spec.look && spec.look.lightLeak);
    if (!alive && S.duration >= 2.5) {
      const settle = Math.max(0, ...S.layers.map((L) => (L.start ?? 0) + (L.in ? (L.in.delay ?? 0) + (L.in.duration ?? enter[L.in.effect]?.duration ?? 0.6) : 0)));
      if (S.duration - settle > 1.2) warnings.push(`motion: ${where}: nothing moves for the last ${(S.duration - settle).toFixed(1)}s. Add a camera move ("camera": "pushIn"), a loop, or shorten the scene.`);
    }
  });
}

function fxOpts(v, kind) {
  if (v == null || v === false) return null;
  if (typeof v === 'string') return { effect: v };
  if (typeof v === 'object') return { ...v, effect: v.effect || v.name || v.type };
  throw new Error(`${kind} must be a string or an object`);
}

// Lenient JSON: accepts // and /* */ comments and trailing commas, common LLM mistakes
function parseLoose(text) {
  try { return JSON.parse(text); } catch (first) {
    let out = '', i = 0, inStr = false;
    while (i < text.length) {
      const c = text[i], n = text[i + 1];
      if (inStr) { out += c; if (c === '\\') { out += n; i += 2; continue; } if (c === '"') inStr = false; i++; continue; }
      if (c === '"') { inStr = true; out += c; i++; continue; }
      if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
      if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
      out += c; i++;
    }
    out = out.replace(/,(\s*[}\]])/g, '$1');
    try { return JSON.parse(out); } catch { throw new SpecError([`Invalid JSON: ${first.message}`]); }
  }
}

function normalize(input, { baseDir = process.cwd() } = {}) {
  if (typeof input !== 'string' &&
      (!input || typeof input !== 'object' || Array.isArray(input))) {
    throw new SpecError(['spec must be a JSON object']);
  }
  const spec = typeof input === 'string' ? parseLoose(input) : JSON.parse(JSON.stringify(input));
  const problems = [];
  const warnings = [];
  unknownKeys(spec, SPEC_KEYS, '', warnings);
  if (spec.bpm != null && !(typeof spec.bpm === 'number' && spec.bpm >= 20 && spec.bpm <= 300)) problems.push('bpm must be a number from 20 to 300 (beats per minute)');
  if (spec.loudness != null && spec.loudness !== false && !(typeof spec.loudness === 'number' && spec.loudness >= -40 && spec.loudness <= -5)) problems.push('loudness must be a LUFS target from -40 to -5 (default -14), or false');
  beatsToSeconds(spec, typeof spec.bpm === 'number' ? spec.bpm : null, problems);

  let [w, h] = FORMATS[spec.format || '9:16'] || [];
  if (!w) {
    problems.push(`unknown format "${spec.format}". Use one of: ${Object.keys(FORMATS).join(', ')} (or width/height)`);
    [w, h] = FORMATS['9:16'];
  }
  spec.width = spec.width ?? w;
  spec.height = spec.height ?? h;
  spec.fps = spec.fps ?? 30;

  if (typeof spec.width !== 'number' || !Number.isFinite(spec.width) || spec.width <= 0) {
    problems.push('width must be a positive finite number');
  }
  if (typeof spec.height !== 'number' || !Number.isFinite(spec.height) || spec.height <= 0) {
    problems.push('height must be a positive finite number');
  }
  if (typeof spec.fps !== 'number' || !Number.isFinite(spec.fps) || spec.fps < 1 || spec.fps > 120) {
    problems.push('fps must be a number between 1 and 120');
  }
  spec.quality = spec.quality || 'standard';
  if (!QUALITY[spec.quality]) problems.push('quality must be draft, standard or high');
  if (spec.scale != null &&
      (typeof spec.scale !== 'number' || !Number.isFinite(spec.scale) || spec.scale <= 0)) {
    problems.push('scale must be a positive finite number');
  }
  spec.theme = { font: 'Inter', color: '#ffffff', accent: '#0A84FF', background: '#000000', ...(spec.theme || {}) };
  if (spec.look != null) {
    if (typeof spec.look !== 'object' || Array.isArray(spec.look)) problems.push('look must be an object: { "grain": 0.06, "lightLeak": true, "letterbox": true }');
    else for (const k of Object.keys(spec.look)) if (!['grain', 'lightLeak', 'letterbox', 'letterboxColor'].includes(k)) problems.push(`look.${k} does not exist. Use: grain, lightLeak, letterbox, letterboxColor`);
  }
  if (spec.motionBlur != null && typeof spec.motionBlur !== 'boolean' && (typeof spec.motionBlur !== 'object' || Array.isArray(spec.motionBlur))) problems.push('motionBlur must be true or { "samples": 6, "shutter": 0.5 }');
  spec.baseDir = spec.baseDir || baseDir;
  const resolve = (p) => (!p || /^(data:|https?:)/.test(p) || path.isAbsolute(p) ? p : path.resolve(spec.baseDir, p));
  spec.fonts = (spec.fonts || []).map((f) => ({ ...f, path: resolve(f.path) }));
  if (spec.audio) spec.audio = typeof spec.audio === 'string' ? { src: resolve(spec.audio) } : { ...spec.audio, src: resolve(spec.audio.src) };

  if (!Array.isArray(spec.scenes) || spec.scenes.length === 0) {
    problems.push('at least one scene is required: "scenes": [{ "duration": 3, "layers": [...] }]');
    spec.scenes = [];
  }

  const checkFile = (f, where) => {
    if (f && !/^(data:|https?:)/.test(f) && !fs.existsSync(f)) problems.push(`${where}: file not found: ${f}`);
  };
  const checkSound = (v, where) => {
    if (v == null || typeof v === 'boolean' || v === 'auto') return;
    const name = typeof v === 'string' ? v : v.sound || v.name || v.effect;
    if (!SOUND_NAMES.includes(name)) problems.push(`${where}: sound "${name}" does not exist. Sounds: ${SOUND_NAMES.join(', ')}`);
  };
  checkSound(spec.sfx && typeof spec.sfx === 'object' ? null : spec.sfx, 'sfx');
  spec.sounds = spec.sounds || [];
  spec.sounds.forEach((x, i) => { checkSound(x, `sounds[${i}]`); if (!(x.at >= 0)) problems.push(`sounds[${i}]: "at" (seconds) is required`); });

  const checkLayer = (L, where) => {
    if (!L || typeof L !== 'object' || Array.isArray(L)) { problems.push(`${where}: a layer must be an object`); return; }
    unknownKeys(L, LAYER_KEYS, where, warnings);
    if (!L.type) L.type = L.text != null ? 'text' : L.path || L.taps ? 'cursor' : L.shape || L.d ? 'path' : L.layers ? 'group' : L.src ? (/\.(mp4|mov|m4v|webm|mkv|avi)(\?|$)/i.test(L.src) ? 'video' : 'image') : 'rect';
    if (!LAYER_TYPES.includes(L.type)) problems.push(`${where}: type "${L.type}" does not exist. Types: ${LAYER_TYPES.join(', ')}`);
    if (L.type === 'text' && (L.text == null || L.text === '')) problems.push(`${where}: a text layer needs "text"`);
    if (L.type === 'particles' && !PARTICLE_PRESETS.includes(L.preset)) problems.push(`${where}: particles need "preset": ${PARTICLE_PRESETS.join(', ')}`);
    if (L.depth != null && !(typeof L.depth === 'number' && L.depth >= 0 && L.depth <= 3)) problems.push(`${where}: "depth" (parallax) must be a number from 0 to 3`);
    if (L.type === 'image' || L.type === 'video') {
      if (!L.src) problems.push(`${where}: an ${L.type} layer needs "src"`);
      else { L.src = resolve(L.src); checkFile(L.src, where); }
    }
    if (L.type === 'video' && L.rate != null && !(L.rate > 0)) problems.push(`${where}: "rate" must be > 0 (0.5 = slow motion, 2 = double speed)`);
    if (L.type === 'counter' && L.to == null) problems.push(`${where}: a counter needs "to" (and optionally "from")`);
    if (L.type === 'path') {
      if (!L.d && !L.shape) problems.push(`${where}: a path needs "shape" (${Object.keys(PRESETS).join(', ')}) or an SVG "d"`);
      if (L.shape && !PRESETS[L.shape]) problems.push(`${where}: shape "${L.shape}" does not exist. Shapes: ${Object.keys(PRESETS).join(', ')}`);
    }
    if (L.type === 'icon' && !ICONS[L.name || L.icon]) problems.push(`${where}: icon "${L.name || L.icon}" does not exist. Icons: ${Object.keys(ICONS).join(', ')}`);
    if (L.type === 'text' && L.icon && !ICONS[L.icon]) problems.push(`${where}.icon: "${L.icon}" does not exist. Icons: ${Object.keys(ICONS).join(', ')}`);
    if (L.type === 'cursor') {
      const pts = L.path || L.taps;
      if (!Array.isArray(pts) || !pts.length) problems.push(`${where}: a cursor needs "path": [{ "t": 0, "x": 200, "y": 400 }, { "t": 0.8, "x": 300, "y": 500, "tap": true }]`);
      else pts.forEach((pt, k) => { if (pt.x == null || pt.y == null) problems.push(`${where}.path[${k}]: needs "x" and "y"`); });
    }
    if (L.blend != null && !BLENDS.includes(L.blend)) problems.push(`${where}.blend: "${L.blend}" does not exist. Blend modes: ${BLENDS.join(', ')}`);
    if (L.matte != null) {
      const m = L.matte;
      if (!m || typeof m !== 'object' || Array.isArray(m) || !m.layer || typeof m.layer !== 'object') problems.push(`${where}.matte: needs a "layer" (the shape that reveals this layer): { "layer": { "type": "text", "text": "SALE", "size": 300 }, "mode": "alpha" }`);
      else {
        if (m.mode != null && !['alpha', 'invert', 'luma'].includes(m.mode)) problems.push(`${where}.matte.mode: "${m.mode}" does not exist. Use: alpha, invert, luma`);
        checkLayer(m.layer, `${where}.matte.layer`);
      }
    }
    if (L.hero != null && typeof L.hero !== 'string') problems.push(`${where}.hero: must be a name (string), the same in two consecutive scenes`);
    if (L.type === 'phone' && L.src) { L.src = resolve(L.src); checkFile(L.src, where); }
    if (Array.isArray(L.keyframes)) L.keyframes.forEach((k, j) => { if (k.t == null) problems.push(`${where}.keyframes[${j}]: needs "t" (seconds from the layer start)`); });
    if (L.type === 'group' || L.type === 'phone') {
      L.layers = L.layers || [];
      L.layers.forEach((C, j) => checkLayer(C, `${where}.layers[${j}]`));
    }
    for (const k of ['in', 'out']) {
      try { L[k] = fxOpts(L[k], k); } catch (e) { problems.push(`${where}.${k}: ${e.message}`); L[k] = null; }
      if (L[k] && !enter[L[k].effect]) problems.push(`${where}.${k}: effect "${L[k].effect}" does not exist. Effects: ${Object.keys(enter).join(', ')}`);
      if (L[k] && enter[L[k].effect]?.split && !['text', 'counter'].includes(L.type)) problems.push(`${where}.${k}: "${L[k].effect}" only works on text and counter layers`);
      if (L[k] && L[k].easing && typeof L[k].easing === 'string' && !easings[L[k].easing]) problems.push(`${where}.${k}: easing "${L[k].easing}" does not exist. Use: ${Object.keys(easings).join(', ')}`);
      if (L[k] && L[k].by != null && !['char', 'word', 'line'].includes(L[k].by)) problems.push(`${where}.${k}.by: must be char, word or line`);
      if (L[k] && L[k].order != null && !['forward', 'reverse', 'center', 'edges', 'random'].includes(L[k].order)) problems.push(`${where}.${k}.order: must be forward, reverse, center, edges or random`);
      if (L[k] && L[k].from != null && (typeof L[k].from !== 'object' || Array.isArray(L[k].from))) problems.push(`${where}.${k}.from: must be an object like { "y": 60, "opacity": 0, "blur": 8, "rotate": -8, "scale": 0.6, "tracking": 20 }`);
    }
    // on a video, "loop": true/false means "repeat the clip", not a loop animation
    if (L.type === 'video' && typeof L.loop === 'boolean') { L.clipLoop = L.loop; delete L.loop; }
    checkSound(L.sfx, `${where}.sfx`);
    const loops = L.loop == null ? [] : Array.isArray(L.loop) ? L.loop : [L.loop];
    L.loop = loops.map((x) => fxOpts(x, 'loop'));
    for (const lp of L.loop) if (!loop[lp.effect]) problems.push(`${where}.loop: "${lp.effect}" does not exist. Loops: ${Object.keys(loop).join(', ')}`);
  };

  // timeline: scenes play in order; the next scene's transition overlaps
  let cursor = 0;
  spec.scenes.forEach((S, i) => {
    const where = `scenes[${i}]`;
    unknownKeys(S, SCENE_KEYS, where, warnings);
    if (typeof S.duration !== 'number' || !Number.isFinite(S.duration) || S.duration <= 0) {
      problems.push(`${where}: "duration" must be a positive finite number of seconds`);
    }
    S.duration = typeof S.duration === 'number' && Number.isFinite(S.duration) && S.duration > 0 ? S.duration : 1;
    if (S.camera != null) {
      for (const m of Array.isArray(S.camera) ? S.camera : [S.camera]) {
        const name = typeof m === 'string' ? m : m && m.move;
        if (!CAMERA_MOVES.includes(name)) problems.push(`${where}.camera: move "${name}" does not exist. Moves: ${CAMERA_MOVES.join(', ')} (string, { "move", "amount", "start", "duration", "easing" }, or an array)`);
      }
    }
    let tr = S.transition == null ? null : typeof S.transition === 'string' ? { type: S.transition } : { ...S.transition };
    if (tr && !transitions.includes(tr.type)) {
      problems.push(`${where}.transition: "${tr.type}" does not exist. Use: ${transitions.join(', ')}`);
      tr = null;
    }
    if (tr && tr.duration != null &&
        (typeof tr.duration !== 'number' || !Number.isFinite(tr.duration) || tr.duration < 0)) {
      problems.push(`${where}.transition: duration must be a finite number >= 0`);
      tr = null;
    }
    // hero layers: the same "hero" name in this scene and the previous one glides across the cut
    const prev = spec.scenes[i - 1];
    const heroes = [];
    if (prev && Array.isArray(S.layers) && Array.isArray(prev.layers)) {
      S.layers.forEach((LB, ib) => {
        if (!LB || typeof LB.hero !== 'string') return;
        const ia = prev.layers.findIndex((LA) => LA && LA.hero === LB.hero);
        if (ia < 0) return;
        const LA = prev.layers[ia];
        if ((LB.start ?? 0) > 0) { warnings.push(`${where}.layers[${ib}]: hero "${LB.hero}" starts at ${LB.start}s, so it cannot continue from the previous scene. Remove its "start".`); return; }
        if (LA.end != null || LA.duration != null) { warnings.push(`scenes[${i - 1}]: hero "${LB.hero}" has an end, so it cannot continue into the next scene. Remove its "end"/"duration".`); return; }
        heroes.push([ia, ib]);
      });
    }
    if (heroes.length && (!tr || tr.type === 'none')) {
      tr = { type: 'fade', duration: 0.6 };
      warnings.push(`${where}: hero "${S.layers[heroes[0][1]].hero}" glides during a transition, so "transition": { "type": "fade", "duration": 0.6 } was added. Set one yourself to choose.`);
    }
    if (i === 0 || !tr || tr.type === 'none') tr = null;
    else tr.duration = Math.min(tr.duration ?? 0.6, S.duration * 0.5, spec.scenes[i - 1].duration * 0.5);
    S.transition = tr;
    S.start = Math.max(0, cursor - (tr ? tr.duration : 0));
    S.end = S.start + S.duration;
    cursor = S.end;
    checkSound(S.sfx, `${where}.sfx`);
    if (S.background && typeof S.background === 'object' && !Array.isArray(S.background) && S.background.src) { S.background = { ...S.background, src: resolve(S.background.src) }; checkFile(S.background.src, `${where}.background`); }
    S.layers = S.layers || [];
    S.layers.forEach((L, j) => checkLayer(L, `${where}.layers[${j}]`));
    // the hero arrives from the previous scene: no exit there, no entrance here
    if (tr && heroes.length) { S.heroes = heroes; for (const [ia, ib] of heroes) { prev.layers[ia].out = null; S.layers[ib].in = null; } }
    else delete S.heroes;
  });
  spec.duration = cursor;
  if (spec.duration > 600) problems.push('maximum duration is 600 seconds');

  // global layers (logo, watermark, captions): absolute times over the whole video
  spec.layers = spec.layers || [];
  spec.layers.forEach((L, j) => checkLayer(L, `layers[${j}]`));

  if (problems.length) throw new SpecError(withSuggestions(problems));
  motionLint(spec, warnings);
  Object.defineProperty(spec, 'warnings', { value: warnings, enumerable: false });
  const q = QUALITY[spec.quality];
  spec.outScale = spec.scale ?? q.scale;
  spec.outWidth = Math.round((spec.width * spec.outScale) / 2) * 2;
  spec.outHeight = Math.round((spec.height * spec.outScale) / 2) * 2;
  spec.encode = { crf: spec.crf ?? q.crf, preset: q.preset };
  spec.totalFrames = Math.max(1, Math.round(spec.duration * spec.fps));
  return spec;
}

module.exports = { normalize, parseLoose, SpecError, FORMATS, QUALITY, LAYER_TYPES, SPEC_KEYS, SCENE_KEYS, LAYER_KEYS, closest };
