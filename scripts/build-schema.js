'use strict';
// Generates the JSON Schema of the Lampo spec from the engine's own tables (effects, transitions,
// sounds, camera moves, shapes, icons, keys), so it can't drift from what the engine accepts.
//   node scripts/build-schema.js          writes docs/schema/lampo.schema.json
//   node scripts/build-schema.js --check  fails if the file is out of date (used by npm test)
// Editors (VS Code, JetBrains) autocomplete and check a spec that starts with
//   "$schema": "https://bossartemii.github.io/lampo/schema/lampo.schema.json"
// The schema is a guide for editors and agents; `lampo validate` stays the authority (it also checks files,
// text-only effects and timing).
const fs = require('fs');
const path = require('path');
const { enter, loop, transitions } = require('../src/effects');
const { easings } = require('../src/easing');
const { SOUND_NAMES } = require('../src/sfx');
const { PRESETS, ICONS } = require('../src/shapes');
const { CAMERA_MOVES, PARTICLE_PRESETS } = require('../src/cinema');
const { FORMATS, LAYER_TYPES, SPEC_KEYS, SCENE_KEYS, LAYER_KEYS } = require('../src/spec');
const { hint } = require('../src/hints');
const { version } = require('../package.json');

const OUT = path.join(__dirname, '../docs/schema/lampo.schema.json');
const URL = 'https://bossartemii.github.io/lampo/schema/lampo.schema.json';

// times in seconds also accept beats/bars ("2b", "1bar") when the spec has "bpm"
const num = (description, extra) => (/^seconds/.test(description)
  ? { anyOf: [{ type: 'number', ...extra }, { type: 'string', pattern: '^-?[0-9.]+ *(b|beat|beats|bar|bars)$' }], description: `${description} (or beats "2b" / bars "1bar" with "bpm")` }
  : { type: 'number', description, ...extra });
const pos = { anyOf: [{ type: 'number' }, { type: 'string', pattern: '^-?[0-9.]+%$' }], description: 'pixels, or a percentage of the frame/parent ("50%")' };
const color = { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 2 }], description: 'CSS color, or an array of colors for a gradient' };
const named = (names, kind) => ({ type: 'string', enum: names, ...(kind ? { markdownEnumDescriptions: names.map((n) => hint(kind, n)?.use || '') } : {}) });

const def = {
  enterName: named(Object.keys(enter), 'enter'),
  loopName: named(Object.keys(loop), 'loop'),
  transitionName: named(transitions, 'transitions'),
  sound: named(SOUND_NAMES),
  easing: { anyOf: [named(Object.keys(easings)), { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: 'cubic-bezier [x1, y1, x2, y2]' }] },
  effect: {
    description: 'An effect name, or an object with options. Any enter effect also works as "out".',
    anyOf: [{ $ref: '#/$defs/enterName' }, { type: 'object', properties: { effect: { $ref: '#/$defs/enterName' }, delay: num('seconds after the layer start'), duration: num('seconds'), easing: { $ref: '#/$defs/easing' }, stagger: num('seconds between units (text effects)'),
      by: { type: 'string', enum: ['char', 'word', 'line'], description: 'text unit to animate (text effects)' },
      order: { type: 'string', enum: ['forward', 'reverse', 'center', 'edges', 'random'], description: 'which unit starts first (text effects)' },
      from: { type: 'object', description: '"animate": the start state of each unit', properties: { x: num('pixels'), y: num('pixels'), scale: num(''), rotate: num('degrees'), skew: num('degrees'), blur: num('pixels'), opacity: num('0..1'), tracking: num('extra pixels between units') } } }, required: ['effect'] }, { const: false }, { type: 'null' }],
  },
  loopFx: {
    anyOf: [{ $ref: '#/$defs/loopName' }, { type: 'object', properties: { effect: { $ref: '#/$defs/loopName' }, amount: num('strength'), period: num('seconds per cycle'), delay: num('seconds before it starts') }, required: ['effect'] }],
  },
  sfx: { anyOf: [{ type: 'boolean' }, { const: 'auto' }, { $ref: '#/$defs/sound' }, { type: 'object', properties: { sound: { $ref: '#/$defs/sound' }, at: num('seconds'), volume: num('0..1'), pitch: num('semitones') } }] },
  cameraMove: { anyOf: [named(CAMERA_MOVES), { type: 'object', properties: { move: named(CAMERA_MOVES), amount: num('strength'), start: num('seconds'), duration: num('seconds'), easing: { $ref: '#/$defs/easing' } }, required: ['move'] }] },
  keyframe: { type: 'object', required: ['t'], properties: { t: num('seconds from the layer start'), x: pos, y: pos, w: num('width'), h: num('height'), scale: num(''), rotate: num('degrees'), opacity: num('0..1'), radius: num(''), skew: num('degrees'), color, easing: { $ref: '#/$defs/easing' } } },
  layer: {
    type: 'object',
    description: 'A layer. "type" is inferred when omitted (text → text, src → image/video, shape/d → path, layers → group).',
    properties: {
      type: { type: 'string', enum: LAYER_TYPES },
      text: { type: 'string', description: 'text; **word** uses the accent color, \\n breaks a line' },
      x: pos, y: pos, w: num('width'), h: num('height'), r: num('circle radius'),
      anchor: { type: 'string', enum: ['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] },
      start: num('seconds from the scene start'), end: num('seconds from the scene start'),
      in: { $ref: '#/$defs/effect' }, out: { $ref: '#/$defs/effect' },
      loop: { anyOf: [{ $ref: '#/$defs/loopFx' }, { type: 'array', items: { $ref: '#/$defs/loopFx' } }, { type: 'boolean' }] },
      keyframes: { type: 'array', items: { $ref: '#/$defs/keyframe' } },
      depth: num('parallax plane: 0 background … 1 subject … 3 foreground', { minimum: 0, maximum: 3 }),
      opacity: num('0..1'), scale: num(''), rotate: num('degrees'),
      color, size: num('font size or icon size'), weight: num('font weight, 100–900'),
      align: { type: 'string', enum: ['center', 'left', 'right'] },
      sfx: { $ref: '#/$defs/sfx' },
      shape: { type: 'string', enum: Object.keys(PRESETS) },
      icon: { type: 'string', enum: Object.keys(ICONS) },
      name: { type: 'string', description: 'icon name, or a label for the layer' },
      preset: { type: 'string', enum: PARTICLE_PRESETS },
      layers: { type: 'array', items: { $ref: '#/$defs/layer' } },
      blend: { type: 'string', enum: ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'colorDodge', 'colorBurn', 'hardLight', 'softLight', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'add', 'plus'], description: 'blend mode with what is below' },
      matte: { type: 'object', required: ['layer'], description: 'track matte: this layer shows only inside (alpha), outside (invert) or by the brightness (luma) of another layer', properties: { layer: { $ref: '#/$defs/layer' }, mode: { type: 'string', enum: ['alpha', 'invert', 'luma'] } } },
      hero: { type: 'string', description: 'shared element: the same name in two consecutive scenes glides from one to the other during the transition' },
      ...Object.fromEntries(LAYER_KEYS.filter((k) => !['blend', 'matte', 'hero', 'type', 'text', 'x', 'y', 'w', 'h', 'r', 'anchor', 'start', 'end', 'in', 'out', 'loop', 'keyframes', 'depth', 'opacity', 'scale', 'rotate', 'color', 'size', 'weight', 'align', 'sfx', 'shape', 'icon', 'name', 'preset', 'layers'].includes(k)).map((k) => [k, {}])),
    },
  },
  scene: {
    type: 'object', required: ['duration'],
    properties: {
      duration: num('seconds', { exclusiveMinimum: 0 }),
      background: { description: 'a color, a gradient array, or { "type": "gradient" | "glow" | "image" | "video", … }' },
      backgroundDepth: num('parallax of the background, 0..3'),
      camera: { anyOf: [{ $ref: '#/$defs/cameraMove' }, { type: 'array', items: { $ref: '#/$defs/cameraMove' } }] },
      transition: { anyOf: [{ $ref: '#/$defs/transitionName' }, { type: 'object', properties: { type: { $ref: '#/$defs/transitionName' }, duration: num('seconds'), color: { type: 'string' } }, required: ['type'] }] },
      layers: { type: 'array', items: { $ref: '#/$defs/layer' } },
      sfx: { $ref: '#/$defs/sfx' },
      ...Object.fromEntries(SCENE_KEYS.filter((k) => !['heroes', 'duration', 'background', 'backgroundDepth', 'camera', 'transition', 'layers', 'sfx', 'start', 'end'].includes(k)).map((k) => [k, {}])),
    },
  },
};

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: URL,
  title: `Lampo spec (engine ${version})`,
  description: 'A Lampo video: scenes of layers with named effects. Reference: https://github.com/bossartemii/lampo/blob/main/src/guide.md',
  type: 'object',
  required: ['scenes'],
  properties: {
    $schema: { type: 'string' },
    format: { type: 'string', enum: Object.keys(FORMATS), default: '9:16' },
    width: num('pixels (instead of format)'), height: num('pixels (instead of format)'),
    fps: num('frames per second', { minimum: 1, maximum: 120, default: 30 }),
    quality: { type: 'string', enum: ['draft', 'standard', 'high'], default: 'standard' },
    theme: { type: 'object', properties: { font: { type: 'string' }, color: { type: 'string' }, accent: { type: 'string' }, background: { type: 'string' } } },
    sfx: { $ref: '#/$defs/sfx' },
    sounds: { type: 'array', items: { type: 'object', required: ['at'], properties: { sound: { $ref: '#/$defs/sound' }, at: num('seconds'), volume: num('0..1'), duration: num('seconds') } } },
    motionBlur: { anyOf: [{ type: 'boolean' }, { type: 'object', properties: { samples: num(''), shutter: num('') } }] },
    look: { type: 'object', additionalProperties: false, properties: { grain: num('0..0.2'), lightLeak: { anyOf: [{ type: 'boolean' }, { type: 'object', properties: { colors: { type: 'array', items: { type: 'string' } }, intensity: num(''), speed: num('') } }] }, letterbox: { anyOf: [{ type: 'boolean' }, { type: 'number' }] }, letterboxColor: { type: 'string' } } },
    scenes: { type: 'array', minItems: 1, items: { $ref: '#/$defs/scene' } },
    layers: { type: 'array', description: 'global layers over the whole video (absolute times)', items: { $ref: '#/$defs/layer' } },
    bpm: num('beats per minute: times can then be written as "2b" (beats) or "1bar" (4 beats)', { minimum: 20, maximum: 300 }),
    loudness: { anyOf: [{ type: 'number', minimum: -40, maximum: -5 }, { const: false }], default: -14, description: 'LUFS target of the final mix, or false' },
    ...Object.fromEntries(SPEC_KEYS.filter((k) => !['bpm', 'loudness', '$schema', 'format', 'width', 'height', 'fps', 'quality', 'theme', 'sfx', 'sounds', 'motionBlur', 'look', 'scenes', 'layers', 'baseDir', 'duration', 'outScale', 'outWidth', 'outHeight', 'encode', 'totalFrames'].includes(k)).map((k) => [k, {}])),
  },
  $defs: def,
};

const json = JSON.stringify(schema, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (!fs.existsSync(OUT) || fs.readFileSync(OUT, 'utf8') !== json) { console.error('✗ docs/schema/lampo.schema.json is out of date: run node scripts/build-schema.js'); process.exit(1); }
  console.log('ok · JSON Schema up to date');
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, json);
  console.log(`✓ ${path.relative(process.cwd(), OUT)} (${(json.length / 1024).toFixed(0)} KB)`);
}
