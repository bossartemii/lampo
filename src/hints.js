'use strict';
// When to use each effect, loop and transition, and the intents it serves.
// Agents pick by goal ("a hook", "a soft cut"), not by function name: `lampo effects --intent hook`.
// Every effect in effects.js must have an entry here (test/smoke.js checks it).
//
// Intents
//   hook        first 0.5 s: stop the scroll, loud and fast
//   reveal      bring in a title, product or logo with weight
//   emphasis    make one word or number land
//   support     secondary lines, labels, lists: quiet, readable
//   tech        UI, data, code, product demos
//   calm        luxury, wellness, premium: slow and soft
//   exit        take something off screen (any enter works as "out")
//   ambient     a loop that keeps a held frame alive
//   cut-soft    a transition that keeps the mood
//   cut-hard    a transition that changes the energy

const INTENTS = ['hook', 'reveal', 'emphasis', 'support', 'tech', 'calm', 'exit', 'ambient', 'cut-soft', 'cut-hard'];

const enter = {
  fade:        ['any calm entrance; the safe default for secondary text', 'support calm exit'],
  fadeUp:      ['subtitles and supporting lines under a headline', 'support'],
  fadeDown:    ['kickers and labels above a headline', 'support'],
  slideLeft:   ['items in a sequence (next card, next step)', 'support tech'],
  slideRight:  ['answers or replies coming from the other side', 'support'],
  scaleIn:     ['buttons, badges, logos: a clean grow from the center', 'reveal exit'],
  popIn:       ['icons, stickers, small numbers: a playful overshoot', 'emphasis'],
  zoomOut:     ['a big headline that lands from close up', 'hook reveal'],
  blurIn:      ['premium reveals, logos, product names', 'reveal calm exit'],
  drop:        ['a heavy word falling into place', 'emphasis hook'],
  spin:        ['playful icons or badges; never on long text', 'emphasis'],
  wipe:        ['bars, underlines, progress, a horizontal reveal', 'tech support'],
  wipeUp:      ['charts and blocks revealed from the bottom', 'tech'],
  grow:        ['progress bars and lines drawn from the left', 'tech'],
  stamp:       ['prices, stamps, "SOLD", a hard landing with impact', 'emphasis hook'],
  draw:        ['paths and shapes traced like a pen', 'reveal tech'],
  glitch:      ['tech, gaming, nightlife; a hook with attitude', 'hook tech'],
  rush:        ['a brand that crashes in at speed', 'hook reveal exit'],
  slideUp:     ['panels and cards rising from below', 'support'],
  growUp:      ['bar charts and columns', 'tech'],
  slideDown:   ['notifications and banners from the top', 'tech'],
  growLeft:    ['bars that fill from the right', 'tech'],
  growDown:    ['vertical lines and dividers', 'calm tech'],
  wipeLeft:    ['a reveal moving against the reading direction', 'tech'],
  wipeDown:    ['curtain-like reveals from the top', 'reveal'],
  unfold:      ['cards and panels opening like paper', 'reveal'],
  iris:        ['a circular reveal of a photo or product', 'reveal'],
  flip:        ['cards turning over, before/after', 'reveal emphasis'],
  flipUp:      ['cycling words (ticker), scoreboards', 'emphasis tech'],
  elastic:     ['buttons and CTAs that bounce into place', 'emphasis'],
  swing:       ['hanging signs, tags, playful labels', 'emphasis'],
  skewIn:      ['fast sporty headlines with direction', 'hook'],
  flicker:     ['neon signs, tension, a broken light', 'hook'],
  focus:       ['luxury and cinematic titles coming into focus', 'calm reveal'],
  rise:        ['a headline rising line by line, the classic title move', 'reveal'],
  wordsUp:     ['a sentence read word by word', 'support reveal'],
  wordsPop:    ['energetic slogans, one punchy word at a time', 'hook emphasis'],
  letters:     ['short words spelled out, logos', 'reveal'],
  wordsRise:   ['taglines under a logo', 'support calm'],
  wordsSlide:  ['lists read left to right', 'support'],
  wordsFlip:   ['a playful headline with rhythm', 'emphasis'],
  lettersBlur: ['premium short titles, letter by letter from blur', 'calm reveal'],
  cascade:     ['a cinematic title falling into place letter by letter', 'reveal'],
  animate:     ['a custom text build: pick the unit (by), the start state (from) and the order; for a signature title', 'reveal'],
  typewriter:  ['prompts, search bars, code, chat', 'tech'],
};

const loop = {
  float:     ['a product or card held on screen; gentle up and down', 'ambient calm'],
  pulse:     ['a CTA or live dot that asks for attention', 'ambient emphasis'],
  rotate:    ['badges, spinners, records', 'ambient'],
  kenburns:  ['photos that must not look frozen', 'ambient calm'],
  drift:     ['backgrounds and big ghost words', 'ambient calm'],
  shake:     ['alarm, error, excitement; seconds at most', 'emphasis'],
  breathe:   ['logos and end cards, a slow scale', 'ambient calm'],
  wiggle:    ['notification icons, "tap me"', 'emphasis'],
  swing:     ['hanging tags and signs', 'ambient'],
  bounce:    ['arrows pointing down, "swipe up"', 'emphasis'],
  orbit:     ['small elements circling a product', 'ambient'],
  heartbeat: ['prices and big numbers that must keep landing', 'emphasis'],
  flicker:   ['neon signs', 'ambient'],
  shine:     ['the final CTA or a premium logo: a light sweep', 'emphasis'],
  glitch:    ['tech and gaming end cards', 'ambient tech'],
};

const transitions = {
  none:      ['a straight cut; on the beat it is often the best transition', 'cut-hard'],
  fade:      ['crossfade between calm scenes', 'cut-soft'],
  slide:     ['next item in a sequence', 'cut-soft'],
  slideUp:   ['scrolling feeds and lists', 'cut-soft'],
  slideDown: ['going back, or a drop-down reveal', 'cut-soft'],
  push:      ['the new scene pushes the old one out: steps, chapters', 'cut-soft'],
  pushUp:    ['vertical storytelling, social feeds', 'cut-soft'],
  whip:      ['a fast whip pan between high-energy scenes', 'cut-hard'],
  zoom:      ['diving into a detail', 'cut-hard'],
  zoomIn:    ['punching into the next scene', 'cut-hard'],
  wipe:      ['a graphic, editorial cut', 'cut-soft'],
  wipeLeft:  ['a graphic cut against the reading direction', 'cut-soft'],
  wipeUp:    ['a reveal from below, chapter change', 'cut-soft'],
  wipeDown:  ['a curtain from the top', 'cut-soft'],
  barn:      ['doors opening on a reveal (product, offer)', 'cut-hard'],
  blur:      ['dreamy, premium, from memory to now', 'cut-soft'],
  circle:    ['a circle takeover into the end card', 'cut-hard'],
  fadeBlack: ['the end of a chapter, a slow luxury cut', 'cut-soft'],
  flash:     ['an impact cut on a drop or a price', 'cut-hard'],
};

const entry = ([use, intents]) => ({ use, intents: intents.split(' ') });
const hint = (kind, name) => {
  const table = { enter, loop, transitions }[kind];
  return table && table[name] ? entry(table[name]) : null;
};

module.exports = { INTENTS, hint, tables: { enter, loop, transitions } };
