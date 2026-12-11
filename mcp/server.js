#!/usr/bin/env node
'use strict';
// Lampo MCP server, zero dependencies.
//   stdio (Claude Code, Claude Desktop, Gemini CLI, Codex):  node mcp/server.js
//   HTTP  (ChatGPT, remote clients):                           node mcp/server.js --http 3333
// Protocol: JSON-RPC 2.0, MCP 2025-06-18.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { render, preview, still } = require('../src/render');
const { normalize, parseLoose, SpecError } = require('../src/spec');
const { watermark } = require('../src/watermark');
// stable id of a spec (what a payment unlocks)
const specHash = (spec) => crypto.createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 32);
const { describe } = require('../src/effects');
const { SOUND_NAMES } = require('../src/sfx');

const VERSION = require('../package.json').version;
const { guide, TOPICS } = require('../src/guide');
const OUT_DIR = path.resolve(process.env.LAMPO_OUT || path.join(process.cwd(), 'lampo-out'));
// public HTTPS base URL; on Hugging Face Spaces it is read from SPACE_HOST
const PUBLIC_URL = process.env.LAMPO_PUBLIC_URL || (process.env.SPACE_HOST ? `https://${process.env.SPACE_HOST}` : null);
// signs download links; without one, a random secret per start (links only live 15 minutes anyway)
const FILE_SECRET = process.env.LAMPO_FILE_SECRET || (process.argv.includes('--http') ? crypto.randomBytes(32).toString('hex') : '');
const KEYS_FILE = path.resolve(process.env.LAMPO_KEYS_FILE || path.join(process.cwd(), 'keys.json'));
const INLINE_MAX = 8 * 1024 * 1024; // lampo_render inline: biggest MP4 returned in the response

// Pay per video: renders without credits carry the Lampo watermark; Stripe Checkout unlocks the clean one.
const STRIPE_KEY = process.env.STRIPE_SECRET_KEY || '';
const STRIPE_API = (process.env.LAMPO_STRIPE_API || 'https://api.stripe.com').replace(/\/$/, '');
const PRICE_CENTS = Number(process.env.LAMPO_PRICE_CENTS || 299);
const CURRENCY = (process.env.LAMPO_CURRENCY || 'eur').toLowerCase();
// pages allowed to get the buyer back after paying (the playground)
const RETURN_ORIGINS = (process.env.LAMPO_RETURN_ORIGINS || 'https://bossartemii.github.io').split(',').map((x) => x.trim()).filter(Boolean);
// Stripe Managed Payments (on by default on new accounts) needs a product tax code:
// txcd_10103000 = SaaS, personal use (Stripe's code for online software). LAMPO_STRIPE_MANAGED=false turns it off.
const STRIPE_TAX_CODE = process.env.LAMPO_STRIPE_TAX_CODE || 'txcd_10103000';
const STRIPE_MANAGED = process.env.LAMPO_STRIPE_MANAGED;
const ANON_PER_HOUR = Number(process.env.LAMPO_ANON_PER_HOUR || 20);
const SPECS_DIR = path.join(OUT_DIR, 'specs');
const money = (cents) => new Intl.NumberFormat('en', { style: 'currency', currency: CURRENCY.toUpperCase() }).format(cents / 100);
const priceLabel = () => money(PRICE_CENTS);
// what Lampo Cloud sells
const PRODUCTS = {
  clean: { cents: PRICE_CENTS, name: 'Lampo video without watermark' },
  lifetime: { cents: Number(process.env.LAMPO_LIFETIME_CENTS || 39900), name: 'Lampo Key (lifetime): unlimited clean renders' },
  ai: { cents: Number(process.env.LAMPO_AI_CENTS || 800), name: 'Lampo AI video' },
  ai_sub: { cents: Number(process.env.LAMPO_AI_SUB_CENTS || 2500), name: 'Lampo AI (monthly): AI videos and clean renders', monthly: true },
};
const AI_ON = !!process.env.ANTHROPIC_API_KEY;
const AI_SUB_PER_DAY = Number(process.env.LAMPO_AI_SUB_PER_DAY || 30);
const BILLING_URL = process.env.LAMPO_BILLING_URL || 'https://github.com/sponsors/bossartemii';

function loadKeys() {
  try { return JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')); }
  catch { return {}; }
}
// Hosts without a persistent disk (Hugging Face Spaces free tier): client keys come from the
// LAMPO_KEYS secret, JSON like {"lk_…": {"label": "Mario", "credits": 50}}, added at every start
// if the keys file doesn't have them. Credits spent are kept until the next restart.
function seedKeys() {
  if (!process.env.LAMPO_KEYS) return 0;
  let seed;
  try { seed = JSON.parse(process.env.LAMPO_KEYS); } catch { throw new Error('LAMPO_KEYS must be JSON: {"lk_...": {"label": "...", "credits": 50}}'); }
  const keys = loadKeys();
  let added = 0;
  for (const [k, v] of Object.entries(seed)) {
    if (k.length < 32) throw new Error(`LAMPO_KEYS: key "${k.slice(0, 6)}…" is shorter than 32 characters`);
    if (!keys[k]) { keys[k] = { label: v.label || 'client', credits: Number(v.credits ?? 10), used: 0, createdAt: new Date().toISOString() }; added++; }
  }
  fs.mkdirSync(path.dirname(KEYS_FILE), { recursive: true });
  saveKeys(keys);
  return added;
}

function saveKeys(keys) {
  fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2) + '\n');
}
function cleanOldFiles(maxAgeSec = 1800) {
  if (!fs.existsSync(OUT_DIR)) return;
  const now = Date.now();
  if (fs.existsSync(SPECS_DIR)) for (const f of fs.readdirSync(SPECS_DIR)) {
    const full = path.join(SPECS_DIR, f);
    try { if (now - fs.statSync(full).mtimeMs > 7 * 86400 * 1000) fs.rmSync(full, { force: true }); } catch {}
  }
  for (const f of fs.readdirSync(OUT_DIR)) {
    if (!f.endsWith('.mp4')) continue;
    const full = path.join(OUT_DIR, f);
    try {
      if (now - fs.statSync(full).mtimeMs > maxAgeSec * 1000) fs.rmSync(full, { force: true });
    } catch {}
  }
}

const specProp = {
  description: 'The video spec as a JSON object (see lampo_guide). A JSON string is also accepted.',
  oneOf: [{ type: 'object' }, { type: 'string' }],
};

const TOOLS = [
  {
    name: 'lampo_guide',
    description: 'Read this first. Without topic: the full Lampo spec reference (formats, layers, effects, transitions, sound). Topics for directing a great video: routes (video types), styles (visual styles), blueprints (ready shot templates with JSON), motion (motion-design rules), pro (cinematography: camera, depth, finish, cinematic recipes), review (checklist and fixes), all.',
    inputSchema: { type: 'object', properties: { topic: { type: 'string', enum: TOPICS, description: 'Default: spec' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'lampo_preview',
    description: 'Fast low-res contact sheet of keyframes (3 per scene) returned as an image, so you can look at the video before rendering, plus a layout check in numbers: text the auto-fit shrank, text off the frame, overlapping text, text too small for a phone, and (vertical videos) text under the TikTok/Reels/Shorts UI. Fix every listed issue before rendering. Takes ~1s.',
    inputSchema: { type: 'object', properties: { spec: specProp, times: { type: 'array', items: { type: 'number' }, description: 'Optional exact seconds to show' }, safeZone: { type: 'string', enum: ['tiktok', 'reels', 'shorts', 'social', 'none'], description: 'Draw the bands that app covers on the sheet (never in the video) and check text against them. Vertical videos are checked against "social" (all three) by default.' }, boxes: { type: 'boolean', description: 'Also return every text box per keyframe [x, y, w, h] in frame pixels' } }, required: ['spec'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'lampo_still',
    description: 'Render one full-resolution frame at a given second, returned as an image. Use it to check details.',
    inputSchema: { type: 'object', properties: { spec: specProp, time: { type: 'number' } }, required: ['spec', 'time'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'lampo_render',
    description: 'Render the spec to an MP4 file (H.264). Returns the file path (and a download URL in HTTP mode) plus render stats. On Lampo Cloud without credits the video carries a Lampo watermark and the result has a link to buy the clean version: give that link to the user.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: specProp,
        output: { type: 'string', description: 'Output file name or path, e.g. "coffee-ad.mp4". Default: video-<timestamp>.mp4' },
        quality: { type: 'string', enum: ['draft', 'standard', 'high'] },
        inline: { type: 'boolean', description: 'Also return the MP4 itself in the response (embedded resource, base64), for agents that cannot download from the server. Up to 8 MB; use quality "draft" to keep it small.' },
      },
      required: ['spec'],
    },
  },
  {
    name: 'lampo_validate',
    description: 'Check a spec without rendering. Returns the problems with how to fix them, or the total duration if valid.',
    inputSchema: { type: 'object', properties: { spec: specProp }, required: ['spec'] },
    annotations: { readOnlyHint: true },
  },
];

const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });
const toSpec = (s) => (typeof s === 'string' ? s : JSON.stringify(s));

function outPath(name, ext) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const base = name ? path.basename(String(name)) : `video-${Date.now()}${ext}`;
  // stdio mode may write anywhere; HTTP mode only inside the output folder
  if (name && !httpMode && path.isAbsolute(name)) return name;
  return path.join(OUT_DIR, base.endsWith(ext) ? base : base + ext);
}

let httpMode = false;
let cloudBusy = false;

function validateCloudSpec(input, baseDir) {
  const s = normalize(toSpec(input), { baseDir });

  if (s.duration > 60) throw new Error('Cloud beta: durata massima 60 secondi.');
  if (s.fps > 30) throw new Error('Cloud beta: massimo 30 FPS.');
  if (s.scenes.length > 50) throw new Error('Cloud beta: massimo 50 scene.');
  if (!Number.isFinite(s.width) || !Number.isFinite(s.height) ||
      s.width > 1920 || s.height > 1920 ||
      !Number.isFinite(s.outWidth) || !Number.isFinite(s.outHeight) ||
      s.outWidth > 1920 || s.outHeight > 1920) {
    throw new Error('Cloud beta: dimensioni massime 1920 x 1920.');
  }

  let layers = 0;
  function countLayers(items) {
    for (const layer of items || []) {
      layers++;
      if (layers > 300) throw new Error('Cloud beta: massimo 300 livelli complessivi.');
      if (Array.isArray(layer.layers)) countLayers(layer.layers);
    }
  }
  for (const scene of s.scenes) countLayers(scene.layers);
  countLayers(s.layers);

  return s;
}

// On a public server a spec may only use media from the internet (https) or data: URIs:
// no files from the server's disk, and no addresses inside the server's network.
function mediaRefs(s) {
  const refs = [];
  const add = (src, where) => { if (src) refs.push({ src: String(src), where }); };
  const walk = (layers, where) => (layers || []).forEach((L, i) => {
    if (['image', 'video', 'phone'].includes(L.type)) add(L.src, `${where}[${i}]`);
    if (L.layers) walk(L.layers, `${where}[${i}].layers`);
  });
  s.scenes.forEach((S, i) => {
    const bg = S.background;
    if (bg && typeof bg === 'object' && !Array.isArray(bg)) add(bg.src, `scenes[${i}].background`);
    walk(S.layers, `scenes[${i}].layers`);
  });
  walk(s.layers, 'layers');
  if (s.audio) add(s.audio.src, 'audio');
  (s.fonts || []).forEach((f, i) => add(f.path, `fonts[${i}]`));
  return refs;
}

function privateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateAddress(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

async function assertSafeMedia(s) {
  for (const { src, where } of mediaRefs(s)) {
    if (src.startsWith('data:')) continue;
    let u;
    try { u = new URL(src); } catch { u = null; }
    if (!u || u.protocol !== 'https:') throw new Error(`${where}: on Lampo Cloud media must be an https:// URL or a data: URI (got "${src.slice(0, 80)}")`);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!addrs.length) throw new Error(`${where}: cannot resolve ${host}`);
    if (addrs.some(privateAddress)) throw new Error(`${where}: ${host} is a private address`);
  }
}

// Remote media is downloaded by the server itself, never by the renderer: a size cap, a timeout, at most
// 4 redirects, https only, and the address checked at connect time on every hop (so a redirect or a DNS
// answer that changes after the check can't reach the server's own network). The spec then points to the
// local copy.
const MEDIA_MAX = Number(process.env.LAMPO_MEDIA_MAX_MB || 40) * 1048576;
const MEDIA_DIR = path.join(os.tmpdir(), 'lampo-media');
function safeLookup(host, opts, cb) {
  require('dns').lookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => privateAddress(a.address))) return cb(Object.assign(new Error(`${host} is a private address`), { code: 'EPRIVATE' }));
    if (opts && opts.all) cb(null, addrs); else cb(null, addrs[0].address, addrs[0].family);
  });
}
function download(url, file, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') return reject(new Error(`media must be https:// (got ${u.protocol})`));
    // an IP literal never goes through `lookup`, so it is checked here (on every redirect too)
    const literal = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(literal) && privateAddress(literal)) return reject(new Error(`${literal} is a private address`));
    const req = require('https').get(u, { lookup: safeLookup, timeout: 20000, headers: { 'user-agent': 'lampo-cloud' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (hops >= 4) return reject(new Error('too many redirects'));
        return download(new URL(res.headers.location, u).href, file, hops + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      if (Number(res.headers['content-length']) > MEDIA_MAX) { res.destroy(); return reject(new Error(`over the ${MEDIA_MAX / 1048576} MB media limit`)); }
      const tmp = `${file}.${process.pid}.part`;
      const out = fs.createWriteStream(tmp);
      let n = 0;
      res.on('data', (c) => { n += c.length; if (n > MEDIA_MAX) { res.destroy(new Error(`over the ${MEDIA_MAX / 1048576} MB media limit`)); } });
      res.on('error', (e) => { out.destroy(); fs.rmSync(tmp, { force: true }); reject(e); });
      res.pipe(out).on('finish', () => { fs.renameSync(tmp, file); resolve(file); }).on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out after 20 s')));
    req.on('error', reject);
  });
}
async function localizeMedia(input) {
  const obj = JSON.parse(JSON.stringify(specObject(input)));
  const slots = [];
  const take = (o, k) => { if (o && typeof o[k] === 'string' && /^https:/i.test(o[k])) slots.push([o, k]); };
  const walk = (layers) => (Array.isArray(layers) ? layers : []).forEach((L) => { if (L && typeof L === 'object') { take(L, 'src'); walk(L.layers); } });
  for (const S of Array.isArray(obj.scenes) ? obj.scenes : []) {
    if (S && S.background && typeof S.background === 'object' && !Array.isArray(S.background)) take(S.background, 'src');
    walk(S && S.layers);
  }
  walk(obj.layers);
  if (typeof obj.audio === 'string') { obj.audio = { src: obj.audio }; }
  if (obj.audio && typeof obj.audio === 'object') take(obj.audio, 'src');
  (Array.isArray(obj.fonts) ? obj.fonts : []).forEach((f) => take(f, 'path'));
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const done = new Map();
  for (const [o, k] of slots) {
    const url = o[k];
    if (!done.has(url)) {
      const ext = (path.extname(new URL(url).pathname) || '').toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6);
      const file = path.join(MEDIA_DIR, crypto.createHash('sha256').update(url).digest('hex').slice(0, 32) + ext);
      const fresh = fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 60 * 60e3;
      if (!fresh) {
        try { await download(url, file); } catch (e) { throw httpError(400, `Could not fetch ${url.slice(0, 100)}: ${e.message}`); }
      }
      done.set(url, file);
    }
    o[k] = done.get(url);
  }
  return obj;
}

function fileUrl(name, ttl = 900) {
  if (!PUBLIC_URL) return null;
  const expires = Math.floor(Date.now() / 1000) + ttl;
  const sig = crypto.createHmac('sha256', FILE_SECRET).update(`${name}:${expires}`).digest('hex');
  return `${PUBLIC_URL.replace(/\/$/, '')}/files/${encodeURIComponent(name)}?expires=${expires}&sig=${sig}`;
}

const specObject = (spec) => (typeof spec === 'string' ? parseLoose(spec) : spec);

// keep the spec of a watermarked video, so a payment can render it clean later
function storeSpec(obj) {
  const hash = specHash(obj);
  fs.mkdirSync(SPECS_DIR, { recursive: true });
  fs.writeFileSync(path.join(SPECS_DIR, `${hash}.json`), JSON.stringify(obj));
  return hash;
}
function loadSpec(hash) {
  if (!/^[a-f0-9]{32}$/.test(hash)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(SPECS_DIR, `${hash}.json`), 'utf8')); } catch { return null; }
}

// anonymous use is free with the watermark, a few heavy calls per hour per address
const anonHits = new Map();
function anonAllowed(ip) {
  const now = Date.now();
  const hits = (anonHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= ANON_PER_HOUR) { anonHits.set(ip, hits); return false; }
  hits.push(now);
  anonHits.set(ip, hits);
  return true;
}

async function callTool(name, args = {}, auth = { master: true }) {
  const baseDir = process.cwd();
  const heavy = httpMode && ['lampo_preview', 'lampo_still', 'lampo_render'].includes(name);
  if (heavy && cloudBusy) {
    return { isError: true, content: [{ type: 'text', text: 'Lampo è occupato. Riprova tra poco.' }] };
  }
  if (heavy && auth.anon && !anonAllowed(auth.ip)) {
    return { isError: true, content: [{ type: 'text', text: `Free limit reached (${ANON_PER_HOUR} renders per hour without a key). Try again later or use a Lampo Cloud key.` }] };
  }
  if (heavy) cloudBusy = true;

  try {
    if (httpMode && ['lampo_validate', 'lampo_preview', 'lampo_still', 'lampo_render'].includes(name)) {
      const s = validateCloudSpec(args.spec, baseDir);
      await assertSafeMedia(s);
      args = { ...args, spec: await localizeMedia(args.spec) };
    }
    switch (name) {
      case 'lampo_guide':
        if (args.topic && args.topic !== 'spec') return text(guide(args.topic));
        return text(guide('spec') + '\n\n## Effect catalog\n' + JSON.stringify({ ...describe(), sounds: SOUND_NAMES }));
      case 'lampo_validate': {
        const s = normalize(toSpec(args.spec), { baseDir });
        return text({ ok: true, duration: +s.duration.toFixed(2), scenes: s.scenes.length, size: `${s.outWidth}x${s.outHeight}`, frames: s.totalFrames, ...(s.warnings?.length ? { warnings: s.warnings } : {}) });
      }
      case 'lampo_preview': {
        const file = path.join(os.tmpdir(), `lampo-preview-${process.pid}-${Date.now()}.png`);
        const input = httpMode && auth.anon ? watermark(specObject(args.spec)) : toSpec(args.spec);
        const r = await preview(input, file, { baseDir, times: args.times, safeZone: args.safeZone });
        const data = fs.readFileSync(file).toString('base64');
        fs.rmSync(file, { force: true });
        const { frames, ...check } = r.layout;
        const report = JSON.stringify(args.boxes ? r.layout : check);
        return { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'text', text: `Keyframes at ${r.times.join(', ')}s. Total ${r.duration}s.\nLayout check: ${report}` }] };
      }
      case 'lampo_still': {
        const file = path.join(os.tmpdir(), `lampo-still-${process.pid}-${Date.now()}.png`);
        const input = httpMode && auth.anon ? watermark(specObject(args.spec)) : toSpec(args.spec);
        await still(input, file, Number(args.time) || 0, { baseDir });
        const data = fs.readFileSync(file).toString('base64');
        fs.rmSync(file, { force: true });
        return { content: [{ type: 'image', data, mimeType: 'image/png' }] };
      }
      case 'lampo_render': {
        // clean video: the master key, or a client key with credits. Everyone else gets the watermark.
        let paid = !httpMode || auth.master || auth.lifetime || (auth.sub ? await subActive(auth.sub) : false);
        if (httpMode && !paid && auth.token && !auth.sub && !auth.lifetime) {
          const record = loadKeys()[auth.token];
          paid = !!record && typeof record.credits === 'number' && record.credits >= 1;
        }
        cleanOldFiles();
        const file = outPath(httpMode ? `video-${crypto.randomUUID()}.mp4` : args.output, '.mp4');
        let hash = null;
        let input = toSpec(args.spec);
        if (!paid) {
          const obj = specObject(args.spec);
          hash = storeSpec(obj);
          input = watermark(obj);
        }
        const r = await render(input, file, { baseDir, quality: args.quality });
        if (!paid) {
          r.watermark = true;
          if (STRIPE_KEY && PUBLIC_URL) {
            r.clean = { price: priceLabel(), buyUrl: `${PUBLIC_URL.replace(/\/$/, '')}/buy/${hash}` };
            r.note = `This video has the Lampo watermark. The clean video costs ${priceLabel()}: pay at ${r.clean.buyUrl} and the download without watermark starts right after.`;
          } else {
            r.note = 'This video has the Lampo watermark. Use a Lampo Cloud key with credits for the clean video.';
          }
        }
        if (paid && httpMode && !auth.master && !auth.lifetime && !auth.sub) {
          const keys = loadKeys();
          const record = keys[auth.token];
          if (record) {
            record.credits = Math.max(0, (record.credits || 0) - 1);
            record.used = (record.used || 0) + 1;
            record.lastUsedAt = new Date().toISOString();
            saveKeys(keys);
            r.creditsLeft = record.credits;
          }
        }
        if (httpMode && PUBLIC_URL) r.url = fileUrl(path.basename(file));
        if (args.inline) {
          // the video itself, for agents whose network can't reach this server's download link
          const bytes = fs.statSync(file).size;
          if (bytes > INLINE_MAX) {
            r.inline = `not included: ${(bytes / 1048576).toFixed(1)} MB is over the ${INLINE_MAX / 1048576} MB inline limit. Render with quality "draft" or a shorter spec, or download the url.`;
            return text(r);
          }
          const out = text(r);
          out.content.push({ type: 'resource', resource: { uri: `lampo://renders/${path.basename(file)}`, mimeType: 'video/mp4', blob: fs.readFileSync(file).toString('base64') } });
          return out;
        }
        return text(r);
      }
      default:
        return { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}` }] };
    }
  } catch (e) {
    const msg = e instanceof SpecError ? e.message + '\n\nCall lampo_guide for the reference.' : `Error: ${e.message}`;
    return { isError: true, content: [{ type: 'text', text: msg }] };
  } finally {
    if (heavy) cloudBusy = false;
  }
}

async function handle(msg, auth) {
  const { id, method, params } = msg;
  const reply = (result) => (id === undefined ? null : { jsonrpc: '2.0', id, result });
  const fail = (code, message) => (id === undefined ? null : { jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'lampo', title: 'Lampo — fast video from JSON', version: VERSION },
        instructions: 'Lampo renders short videos (ads, reels, intros) from a JSON spec. Call lampo_guide once (topics routes, styles, blueprints, motion, review for direction), write the spec, check it with lampo_preview, then lampo_render.',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call':
      return reply(await callTool(params?.name, params?.arguments, auth));
    case 'resources/list':
      return reply({ resources: [] });
    case 'prompts/list':
      return reply({ prompts: [] });
    default:
      if (method?.startsWith('notifications/')) return null;
      return fail(-32601, `Method not found: ${method}`);
  }
}

async function handleAny(body, auth) {
  if (Array.isArray(body)) return (await Promise.all(body.map(m => handle(m, auth)))).filter(Boolean);
  return handle(body, auth);
}

// ---------- stdio ----------
function startStdio() {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', async (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); continue; }
      handleAny(msg).then((res) => { if (res && (!Array.isArray(res) || res.length)) process.stdout.write(JSON.stringify(res) + '\n'); });
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

// ---------- REST API (the playground's "Render on Lampo Cloud") ----------
// POST /api/render   { "spec": {...}, "quality": "standard" }  →  { url, duration, width, height, renderSeconds, creditsLeft }
// POST /api/validate { "spec": {...} }                         →  { ok, duration, scenes, size, frames }
async function readJson(req, limit = 1024 * 1024) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) { req.destroy(); throw Object.assign(new Error('Request body exceeds the 1 MiB limit.'), { status: 413 }); } chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Body must be JSON: { "spec": { ... } }'), { status: 400 }); }
}

async function api(req, res, tool, auth) {
  const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method !== 'POST') return send(405, { error: 'Use POST with a JSON body: { "spec": { ... } }' });
  let body;
  try { body = await readJson(req); } catch (e) { return send(e.status || 400, { error: e.message }); }
  if (!body.spec) return send(400, { error: 'Missing "spec".' });
  if ((tool === 'lampo_render' || tool === 'lampo_preview') && cloudBusy) return send(429, { error: 'Lampo Cloud is busy with another render. Try again in a few seconds.' });
  const out = await callTool(tool, { spec: body.spec, quality: body.quality, times: body.times, inline: body.inline }, auth);
  // preview: the keyframe sheet as a PNG (agents without MCP look at it before rendering)
  const img = out.content?.find((c) => c.type === 'image');
  if (img && !out.isError) { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); return res.end(Buffer.from(img.data, 'base64')); }
  const msg = out.content?.[0]?.text || '';
  if (out.isError) return send(/Crediti esauriti|credits/i.test(msg) ? 402 : /occupato|busy/i.test(msg) ? 429 : 400, { error: msg.replace(/\n\nCall lampo_guide for the reference\.$/, '') });
  let data;
  try { data = JSON.parse(msg); } catch { data = { message: msg }; }
  delete data.file; // server path, useless to the client
  return send(200, data);
}

// ---------- payments: Stripe Checkout ----------
// Products: "clean" (one video without watermark), "lifetime" (Lampo Key: unlimited clean renders),
// "ai" (one video written by Lampo AI), "ai_sub" (monthly: AI videos and clean renders).
// Every purchase is checked with Stripe before anything is delivered. Keys are signed, not stored,
// so they survive restarts on hosts without a disk.
const httpError = (status, message) => Object.assign(new Error(message), { status });

async function stripe(method, pathname, form) {
  const r = await fetch(`${STRIPE_API}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${STRIPE_KEY}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw httpError(502, `Stripe: ${j.error?.message || `HTTP ${r.status}`}`);
  return j;
}

function safeReturn(u) {
  try { const x = new URL(u); return RETURN_ORIGINS.includes(x.origin) ? x : null; } catch { return null; }
}

async function checkout(kind, ref, returnUrl) {
  const product = PRODUCTS[kind];
  if (!product) throw httpError(400, `Unknown product "${kind}".`);
  const base = PUBLIC_URL.replace(/\/$/, '');
  const back = safeReturn(returnUrl);
  let success, cancel;
  if (back) {
    back.hash = '';
    back.searchParams.delete('paid');
    cancel = back.toString();
    success = `${cancel}${back.search ? '&' : '?'}paid={CHECKOUT_SESSION_ID}`;
  } else {
    success = `${base}/paid?session_id={CHECKOUT_SESSION_ID}`;
    cancel = `${base}/paid?cancelled=1`;
  }
  const session = await stripe('POST', '/v1/checkout/sessions', {
    mode: product.monthly ? 'subscription' : 'payment',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': CURRENCY,
    'line_items[0][price_data][unit_amount]': String(product.cents),
    'line_items[0][price_data][product_data][name]': product.name,
    ...(product.monthly ? { 'line_items[0][price_data][recurring][interval]': 'month' } : {}),
    ...(STRIPE_TAX_CODE ? { 'line_items[0][price_data][product_data][tax_code]': STRIPE_TAX_CODE } : {}),
    ...(STRIPE_MANAGED === 'false' ? { 'managed_payments[enabled]': 'false' } : {}),
    success_url: success,
    cancel_url: cancel,
    ...(ref ? { client_reference_id: ref, 'metadata[ref]': ref, 'metadata[spec_hash]': ref } : {}),
    'metadata[kind]': kind,
  });
  return session.url;
}

// a paid Checkout Session: { kind, ref, subscription } (never trusted from the URL: asked to Stripe)
async function paidSession(sessionId) {
  if (!/^cs_[A-Za-z0-9_]{8,}$/.test(sessionId || '')) throw httpError(400, 'Missing or invalid session_id.');
  const session = await stripe('GET', `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
  if (session.payment_status !== 'paid' && !(session.mode === 'subscription' && session.status === 'complete')) throw httpError(402, 'This checkout has not been paid.');
  const kind = session.metadata?.kind || 'clean';
  if (!PRODUCTS[kind]) throw httpError(400, 'This checkout is not for Lampo.');
  const ref = session.metadata?.ref || session.metadata?.spec_hash || null;
  const subscription = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id || null;
  return { id: session.id, kind, ref, subscription };
}

// ---- signed keys: lkl_ (lifetime) and lks_ (subscription) ----
const KEY_SECRET = crypto.createHash('sha256').update(`lampo-keys:${process.env.LAMPO_TOKEN || ''}`).digest();
const keySig = (data) => crypto.createHmac('sha256', KEY_SECRET).update(data).digest('hex').slice(0, 32);
const REVOKED = new Set((process.env.LAMPO_REVOKED || '').split(',').map((x) => x.trim()).filter(Boolean));
const lifetimeKey = (sessionId) => { const id = crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 20); return `lkl_${id}${keySig(`life:${id}`)}`; };
const subKey = (subId) => `lks_${subId}_${keySig(`sub:${subId}`)}`;
function safeEqual(a, b) { return a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)); }
function keyKind(token) {
  if (!token || REVOKED.has(token)) return null;
  let m = /^lkl_([a-f0-9]{20})([a-f0-9]{32})$/.exec(token);
  if (m && safeEqual(m[2], keySig(`life:${m[1]}`))) return { lifetime: true };
  m = /^lks_(sub_[A-Za-z0-9]+)_([a-f0-9]{32})$/.exec(token);
  if (m && safeEqual(m[2], keySig(`sub:${m[1]}`))) return { sub: m[1] };
  return null;
}

// a subscription key works while Stripe says the subscription is active (checked at most every 10 minutes)
const subCache = new Map();
async function subActive(subId) {
  const c = subCache.get(subId);
  if (c && Date.now() - c.at < 600e3) return c.ok;
  if (!STRIPE_KEY) return false;
  let ok = false;
  try { const sub = await stripe('GET', `/v1/subscriptions/${encodeURIComponent(subId)}`); ok = ['active', 'trialing'].includes(sub.status); } catch { ok = false; }
  subCache.set(subId, { ok, at: Date.now() });
  return ok;
}

// ---- briefs for paid AI videos, and their results ----
const BRIEFS_DIR = path.join(OUT_DIR, 'briefs');
const AI_DIR = path.join(OUT_DIR, 'ai');
function storeBrief(brief, format) {
  const obj = { brief: String(brief).slice(0, 4000), format: format || null };
  const hash = specHash(obj);
  fs.mkdirSync(BRIEFS_DIR, { recursive: true });
  fs.writeFileSync(path.join(BRIEFS_DIR, `${hash}.json`), JSON.stringify(obj));
  return hash;
}
function loadBrief(hash) {
  if (!/^[a-f0-9]{32}$/.test(hash || '')) return null;
  try { return JSON.parse(fs.readFileSync(path.join(BRIEFS_DIR, `${hash}.json`), 'utf8')); } catch { return null; }
}

async function renderClean(hash, obj) {
  const name = `clean-${hash}.mp4`;
  const file = path.join(OUT_DIR, name);
  if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 20 * 60e3) return { url: fileUrl(name), cached: true };
  if (cloudBusy) throw httpError(429, 'Lampo Cloud is busy with another render. Try again in a few seconds.');
  cloudBusy = true;
  try {
    const s = validateCloudSpec(obj, process.cwd());
    await assertSafeMedia(s);
    obj = await localizeMedia(obj);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const r = await render(toSpec(obj), file, { baseDir: process.cwd(), quality: obj.quality === 'high' ? 'high' : 'standard' });
    delete r.file;
    return { ...r, url: fileUrl(name) };
  } finally {
    cloudBusy = false;
  }
}

// Lampo AI: brief → spec (src/ai.js) → clean video
const aiRuns = new Map(); // one generation per id at a time (a reload doesn't pay Claude twice)
async function aiVideo(id, brief, format) {
  const saved = path.join(AI_DIR, `${id}.json`);
  let spec = null;
  try { spec = JSON.parse(fs.readFileSync(saved, 'utf8')); } catch {}
  if (!spec) {
    if (!AI_ON) throw httpError(503, 'Lampo AI is not set up on this server.');
    if (!aiRuns.has(id)) {
      const { generate } = require('../src/ai');
      aiRuns.set(id, generate(brief, {
        format,
        check: (sp) => validateCloudSpec(sp, process.cwd()),
        preview: async (sp) => {
          const f = path.join(os.tmpdir(), `lampo-ai-${crypto.randomUUID()}.png`);
          await preview(toSpec(sp), f, { baseDir: process.cwd(), scale: 0.3 });
          const png = fs.readFileSync(f);
          fs.rmSync(f, { force: true });
          return png;
        },
      }).finally(() => aiRuns.delete(id)));
    }
    spec = (await aiRuns.get(id)).spec;
    await assertSafeMedia(validateCloudSpec(spec, process.cwd()));
    fs.mkdirSync(AI_DIR, { recursive: true });
    fs.writeFileSync(saved, JSON.stringify(spec));
  }
  const video = await renderClean(specHash(spec), spec);
  return { ...video, spec };
}

// deliver what a paid Checkout Session bought
async function claim(sessionId, body = {}) {
  const s = await paidSession(sessionId);
  if (s.kind === 'lifetime') return { kind: s.kind, key: lifetimeKey(s.id) };
  if (s.kind === 'ai_sub') {
    if (!s.subscription) throw httpError(400, 'This checkout has no subscription.');
    return { kind: s.kind, key: subKey(s.subscription) };
  }
  if (s.kind === 'ai') {
    let b = loadBrief(s.ref);
    if (!b && body.brief && specHash({ brief: String(body.brief).slice(0, 4000), format: body.format || null }) === s.ref) b = { brief: body.brief, format: body.format || null };
    if (!b) throw httpError(410, 'The brief of this payment is no longer on the server. Send it again with the request.');
    return { kind: s.kind, ...(await aiVideo(`session-${crypto.createHash('sha256').update(s.id).digest('hex').slice(0, 24)}`, b.brief, b.format)) };
  }
  let obj = loadSpec(s.ref);
  if (!obj && body.spec && specHash(specObject(body.spec)) === s.ref) obj = specObject(body.spec);
  if (!obj) throw httpError(410, 'The spec of this payment is no longer on the server. Send it again with the request.');
  return { kind: s.kind, ...(await renderClean(s.ref, obj)) };
}

// fair use for subscription keys: AI videos per day per key (in memory)
const aiDaily = new Map();
function aiAllowed(token) {
  const day = new Date().toISOString().slice(0, 10);
  const c = aiDaily.get(token);
  const n = c && c.day === day ? c.n : 0;
  if (n >= AI_SUB_PER_DAY) return false;
  aiDaily.set(token, { day, n: n + 1 });
  return true;
}

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:0;background:#eef0f3;color:#000;font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box}
main{background:#fff;border:1.5px solid #000;border-radius:16px;padding:24px;max-width:460px;width:100%}h1{font-size:24px;margin:0 0 8px}p{color:#4a4f5a;margin:0 0 14px}
video{width:100%;border-radius:12px;background:#000;margin:8px 0 14px}a.b{display:inline-block;background:#ffe14d;color:#000;border:1.5px solid #000;border-radius:999px;padding:10px 18px;font-weight:700;text-decoration:none}
code{display:block;background:#f4f4f6;border:1px solid #d6d8de;border-radius:8px;padding:10px;font:14px ui-monospace,monospace;overflow-wrap:anywhere;margin:0 0 14px}</style>
</head><body><main>${body}</main></body></html>`;
}
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function keyPage(kind, key) {
  const what = kind === 'lifetime' ? 'unlimited clean renders, for life' : 'AI videos and clean renders while your subscription is active';
  const base = PUBLIC_URL.replace(/\/$/, '');
  return `<h1>⚡ Your Lampo key</h1><p>${what}. Keep it private: whoever has it can use it. This page shows it again if you open it from the same link.</p>
<code>${esc(key)}</code><p>Claude.ai or ChatGPT connector URL:</p><code>${esc(`${base}/mcp/${key}`)}</code>
<p>Claude Code, Cursor, Codex: <b>${esc(`${base}/mcp`)}</b> with the header <b>Authorization: Bearer &lt;key&gt;</b>. In the playground: paste it in "Have a Lampo key?".</p>`;
}

async function payments(req, res, url) {
  const json = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const html = (status, title, body) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(page(title, body)); };
  const enabled = !!(STRIPE_KEY && PUBLIC_URL);
  try {
    // POST /api/checkout { kind, spec | brief, format, return } → { url, price }
    if (url.pathname === '/api/checkout') {
      if (req.method !== 'POST') return json(405, { error: 'Use POST' });
      if (!enabled) return json(503, { error: 'Payments are not set up on this server.' });
      const body = await readJson(req);
      const kind = body.kind || 'clean';
      let ref = null;
      if (kind === 'clean') {
        if (!body.spec) return json(400, { error: 'Missing "spec".' });
        const obj = specObject(body.spec);
        await assertSafeMedia(validateCloudSpec(obj, process.cwd()));
        ref = storeSpec(obj);
      } else if (kind === 'ai') {
        if (!AI_ON) return json(503, { error: 'Lampo AI is not set up on this server.' });
        if (!String(body.brief || '').trim()) return json(400, { error: 'Describe the video you want.' });
        ref = storeBrief(body.brief, body.format);
      } else if (kind === 'ai_sub' && !AI_ON) return json(503, { error: 'Lampo AI is not set up on this server.' });
      if (!PRODUCTS[kind]) return json(400, { error: `Unknown product "${kind}".` });
      return json(200, { url: await checkout(kind, ref, body.return), price: money(PRODUCTS[kind].cents), id: ref });
    }
    // POST /api/claim { session_id, spec?, brief?, format? } → what was bought (video, key, AI video)
    if (url.pathname === '/api/claim' || url.pathname === '/api/clean') {
      if (req.method !== 'POST') return json(405, { error: 'Use POST' });
      if (!enabled) return json(503, { error: 'Payments are not set up on this server.' });
      const body = await readJson(req);
      return json(200, await claim(body.session_id, body));
    }
    // POST /api/ai { brief, format } with a subscription key (or the master key) → { spec, url }
    if (url.pathname === '/api/ai') {
      if (req.method !== 'POST') return json(405, { error: 'Use POST' });
      if (!AI_ON) return json(503, { error: 'Lampo AI is not set up on this server.' });
      const body = await readJson(req);
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() || url.searchParams.get('key') || '';
      const master = token && token === process.env.LAMPO_TOKEN;
      const k = keyKind(token);
      if (!master && !(k && k.sub && (await subActive(k.sub)))) return json(402, { error: `Lampo AI needs a subscription key (${money(PRODUCTS.ai_sub.cents)}/month) or a one-video payment (${money(PRODUCTS.ai.cents)}).`, price: money(PRODUCTS.ai.cents), monthly: money(PRODUCTS.ai_sub.cents) });
      if (!master && !aiAllowed(token)) return json(429, { error: `Fair use: ${AI_SUB_PER_DAY} AI videos per day per subscription. Try again tomorrow.` });
      if (!String(body.brief || '').trim()) return json(400, { error: 'Describe the video you want.' });
      return json(200, await aiVideo(`run-${crypto.randomUUID()}`, String(body.brief).slice(0, 4000), body.format || null));
    }
    // GET /buy/<id>: the link given to agents (ChatGPT, Claude) with a watermarked video
    if (url.pathname.startsWith('/buy/')) {
      if (!enabled) return html(503, 'Lampo', '<h1>Payments are not set up</h1><p>This Lampo Cloud server does not sell clean videos.</p>');
      const hash = url.pathname.slice(5);
      if (!loadSpec(hash)) return html(404, 'Lampo', '<h1>Video not found</h1><p>This link expired. Render the video again to get a new one.</p>');
      res.writeHead(303, { location: await checkout('clean', hash, url.searchParams.get('return')) });
      return res.end();
    }
    // GET /paid?session_id=… : back from Stripe when there is no playground to return to
    if (url.pathname === '/paid') {
      if (url.searchParams.get('cancelled')) return html(200, 'Lampo', '<h1>Payment cancelled</h1><p>Nothing was charged.</p>');
      const r = await claim(url.searchParams.get('session_id'));
      if (r.key) return html(200, 'Your Lampo key', keyPage(r.kind, r.key));
      return html(200, 'Your Lampo video', `<h1>⚡ Your video, without watermark</h1><p>Thanks! The download link works for 15 minutes; reload this page for a new one.</p><video src="${esc(r.url)}" controls playsinline></video><a class="b" href="${esc(r.url)}" download>Download MP4</a>`);
    }
  } catch (e) {
    const status = e.status || (e instanceof SpecError ? 400 : 500);
    if (url.pathname.startsWith('/api/')) return json(status, { error: e.message });
    return html(status, 'Lampo', `<h1>Something went wrong</h1><p>${esc(e.message)}</p>`);
  }
  return false;
}

// ---------- HTTP (Streamable HTTP, JSON responses) ----------
function startHttp(port) {
  httpMode = true;
  const token = process.env.LAMPO_TOKEN;
  if (!token || token.length < 32) {
    throw new Error('HTTP mode requires LAMPO_TOKEN with at least 32 characters.');
  }
  if (FILE_SECRET.length < 32) {
    throw new Error('HTTP mode requires LAMPO_FILE_SECRET with at least 32 characters.');
  }
  const seeded = seedKeys();
  if (seeded) console.error(`Lampo Cloud: ${seeded} client key(s) from LAMPO_KEYS`);
  if (!PUBLIC_URL) console.error('Lampo Cloud: LAMPO_PUBLIC_URL is not set, renders will not return download links');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, mcp-session-id, mcp-protocol-version');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && url.pathname.startsWith('/files/')) {
      let name;
      try { name = path.basename(decodeURIComponent(url.pathname.slice(7))); }
      catch { res.writeHead(400); return res.end('bad filename'); }

      const expires = Number(url.searchParams.get('expires'));
      const sig = url.searchParams.get('sig') || '';
      if (!name || !Number.isSafeInteger(expires) ||
          expires < Math.floor(Date.now() / 1000) ||
          expires > Math.floor(Date.now() / 1000) + 3600 ||
          !/^[a-f0-9]{64}$/.test(sig)) {
        res.writeHead(403); return res.end('invalid or expired link');
      }

      const expected = crypto.createHmac('sha256', FILE_SECRET)
        .update(`${name}:${expires}`).digest();
      const supplied = Buffer.from(sig, 'hex');
      if (supplied.length !== expected.length ||
          !crypto.timingSafeEqual(supplied, expected)) {
        res.writeHead(403); return res.end('invalid or expired link');
      }

      const f = path.join(OUT_DIR, name);
      if (!fs.existsSync(f) || !fs.statSync(f).isFile()) {
        res.writeHead(404); return res.end('not found');
      }
      res.writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': fs.statSync(f).size,
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff'
      });
      const stream = fs.createReadStream(f);
      stream.on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); });
      return stream.pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/admin/keys') {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401); return res.end('unauthorized');
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      const keys = loadKeys();
      if (body.action === 'add') {
        const k = 'lk_' + crypto.randomBytes(24).toString('hex');
        keys[k] = { label: body.label || 'client', credits: Number(body.credits ?? 10), used: 0, createdAt: new Date().toISOString() };
        saveKeys(keys);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ token: k, ...keys[k] }));
      }
      if (body.action === 'topup' && keys[body.token]) {
        keys[body.token].credits = (keys[body.token].credits || 0) + Number(body.credits || 0);
        saveKeys(keys);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ token: body.token, ...keys[body.token] }));
      }
      if (body.action === 'revoke' && keys[body.token]) {
        delete keys[body.token];
        saveKeys(keys);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, revoked: body.token }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(keys, null, 2));
    }
    if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, version: VERSION, busy: cloudBusy, payments: !!(STRIPE_KEY && PUBLIC_URL), price: STRIPE_KEY ? priceLabel() : null, ai: AI_ON, prices: STRIPE_KEY ? Object.fromEntries(Object.entries(PRODUCTS).map(([k, v]) => [k, money(v.cents)])) : null })); }
    if (['/api/checkout', '/api/clean', '/api/claim', '/api/ai', '/paid'].includes(url.pathname) || url.pathname.startsWith('/buy/')) return payments(req, res, url);
    // ChatGPT and Claude.ai connectors can't send headers: the key can also be the last part of the URL, /mcp/<key>
    const pathKey = /^\/mcp\/(lk_[a-f0-9]{48}|[A-Za-z0-9_-]{32,})$/.exec(url.pathname)?.[1] || '';
    const API_TOOLS = { '/api/render': 'lampo_render', '/api/validate': 'lampo_validate', '/api/preview': 'lampo_preview' };
    const isApi = !!API_TOOLS[url.pathname];
    if (url.pathname !== '/mcp' && !pathKey && !isApi) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('Lampo Cloud. MCP endpoint: POST /mcp (Authorization: Bearer <key>, or no key for watermarked videos) or /mcp/<key>. REST: POST /api/validate, /api/preview (PNG), /api/render, /api/checkout, /api/claim, /api/ai.'); }
    const authHeader = req.headers.authorization || '';
    // the REST API also takes ?key=, so a browser can call it with a simple request (no CORS preflight)
    const queryKey = isApi ? (url.searchParams.get('key') || '') : '';
    const suppliedToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : pathKey || queryKey;
    const isMaster = suppliedToken === token;
    const clientKeys = !isMaster && suppliedToken ? loadKeys() : {};
    const signed = !isMaster && !clientKeys[suppliedToken] ? keyKind(suppliedToken) : null;
    // no key at all: free, anonymous use with the watermark; a wrong key is an error (so typos show up)
    if (suppliedToken && !isMaster && !clientKeys[suppliedToken] && !signed) {
      res.writeHead(401); return res.end('unauthorized');
    }
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
    const auth = { master: isMaster, token: suppliedToken, anon: !suppliedToken, ip, lifetime: !!signed?.lifetime, sub: signed?.sub || null };
    if (isApi) return api(req, res, API_TOOLS[url.pathname], auth);
    if (req.method === 'GET') { res.writeHead(405); return res.end(); } // no server-initiated stream
    if (req.method === 'DELETE') { res.writeHead(200); return res.end(); }
    const maxBodyBytes = 1024 * 1024;
    const chunks = [];
    let bodyBytes = 0;
    let tooLarge = false;
    for await (const c of req) {
      bodyBytes += c.length;
      if (bodyBytes > maxBodyBytes) {
        tooLarge = true;
        chunks.length = 0;
        req.destroy();
        break;
      } else if (!tooLarge) {
        chunks.push(c);
      }
    }
    if (tooLarge) {
      res.writeHead(413, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        jsonrpc: '2.0', id: null,
        error: { code: -32600, message: 'Request body exceeds the 1 MiB limit.' }
      }));
    }
    const body = Buffer.concat(chunks).toString('utf8');
    let msg;
    try { msg = JSON.parse(body); } catch { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })); }
    const out = await handleAny(msg, auth);
    if (!out || (Array.isArray(out) && !out.length)) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
  setInterval(() => cleanOldFiles(), 300000).unref();
  server.listen(port, '0.0.0.0', () => console.error(`Lampo MCP listening on port ${port} (files in ${OUT_DIR})`));
}

if (require.main === module) {
  const i = process.argv.indexOf('--http');
  if (i >= 0) startHttp(Number(process.env.PORT) || Number(process.argv[i + 1]) || 3333);
  else startStdio();
}

module.exports = { handle, callTool, TOOLS, startStdio, startHttp, _media: { download, localizeMedia } };
