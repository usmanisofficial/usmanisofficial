// Draws every profile card as an animated SVG (light and dark) into profile/cards/,
// fills the card blocks in README.md and writes a local preview page to profile/data/preview.html.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DIR, '..');
const CARDS_DIR = join(DIR, 'cards');
const DATA_FILE = join(DIR, 'data', 'github.json');
const config = JSON.parse(await readFile(join(DIR, 'config.json'), 'utf8'));

const FONT_DIR = join(ROOT, 'node_modules', '@fontsource', 'jetbrains-mono', 'files');
const FONTS = {
  400: await readFile(join(FONT_DIR, 'jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(join(FONT_DIR, 'jetbrains-mono-latin-700-normal.woff2'))
};

/* ---------- small helpers ---------- */

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const r1 = (n) => Math.round(n * 10) / 10;
const CHAR = 0.6; // JetBrains Mono advance width, in em
const textWidth = (s, size) => String(s).length * size * CHAR;
const warnings = [];
function fit(s, size, max, where) {
  if (textWidth(s, size) > max) warnings.push(`"${s}" is too long for the ${where} card; shorten it in config.json`);
}
const fmt = (n) =>
  n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n);
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

// Seeded random numbers, so the same input always draws the same card (no needless daily commits).
function seeded(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
const mix = (a, b, t = 0.5) => toHex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

function theme(mode) {
  const t = config.theme[mode];
  const s = t.squares;
  return { ...t, mode, face: [s[0], s[1], s[2], mix(s[2], s[3]), s[3], mix(s[3], s[4]), s[4]] };
}

// Animation delay classes, in 50 ms steps: D(1.25) -> "w25".
const D = (sec) => `w${Math.max(0, Math.round(sec * 20))}`;

function text(x, y, s, { size = 18, fill, weight, anchor, cls, extra = '' } = {}) {
  return (
    `<text x="${r1(x)}" y="${r1(y)}" font-size="${size}"${fill ? ` fill="${fill}"` : ''}` +
    `${weight ? ` font-weight="${weight}"` : ''}${anchor ? ` text-anchor="${anchor}"` : ''}` +
    `${cls ? ` class="${cls}"` : ''}${extra}>${esc(s)}</text>`
  );
}

/* ---------- icons ---------- */

const LINE_ICONS = {
  aws: '<path d="M7 18.5h10.2a4.3 4.3 0 0 0 .6-8.55A6.2 6.2 0 0 0 5.9 9.1 4.7 4.7 0 0 0 7 18.5z"/>',
  email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.6 6.6 12 13l8.4-6.4"/>',
  website: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9M12 3c-2.6 2.6-3.8 5.6-3.8 9s1.2 6.4 3.8 9"/>',
  linkedin:
    '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 10.5V17M8 7.3v.2M12 17v-6.5M12 13.4c0-1.9 1.2-2.9 2.6-2.9 1.5 0 2.4 1 2.4 2.8V17"/>'
};

function brandIcon(key) {
  return simpleIcons[`si${key[0].toUpperCase()}${key.slice(1)}`];
}

// Returns an icon drawn at (x, y) with the given size. Brand logos come from simple-icons;
// anything simple-icons does not have is drawn as a simple line icon.
function icon(key, x, y, size, color) {
  const brand = brandIcon(key);
  const inner = brand
    ? `<path fill="${color}" d="${brand.path}"/>`
    : `<g fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${
        LINE_ICONS[key] ?? '<rect x="4" y="4" width="16" height="16" rx="3"/>'
      }</g>`;
  return `<svg x="${r1(x)}" y="${r1(y)}" width="${size}" height="${size}" viewBox="0 0 24 24">${inner}</svg>`;
}

function iconColor(key, th, on) {
  const brand = brandIcon(key);
  if (!brand) return th.text;
  const hex = `#${brand.hex}`;
  return contrast(hex, on) >= 2.4 ? hex : th.text;
}

/* ---------- the card frame: fonts, animation CSS, background ---------- */

function animationCss(period) {
  const P = `${period}s`;
  return `
.p,.f,.fl,.dr,.ln,.dim,.sw,.ty{animation-duration:${P};animation-iteration-count:infinite;animation-fill-mode:backwards;animation-timing-function:cubic-bezier(.2,.7,.3,1)}
.p{animation-name:pop;transform-box:fill-box;transform-origin:center}
.f{animation-name:fade;transform-box:fill-box}
.fl{animation-name:flip;transform-box:fill-box;transform-origin:center}
.dr{animation-name:drop}
.ln{animation-name:grow;transform-box:fill-box;transform-origin:top;animation-timing-function:linear}
.dim{animation-name:dim;opacity:.3}
.sw{animation-name:sweep;animation-timing-function:ease-in-out}
.ty{animation-name:type}
@keyframes pop{0%{opacity:0;transform:scale(.25)}3%{opacity:1;transform:scale(1.15)}5%,86%{opacity:1;transform:scale(1)}91%,100%{opacity:0;transform:scale(.25)}}
@keyframes fade{0%{opacity:0;transform:translateY(8px)}5%,86%{opacity:1;transform:none}91%,100%{opacity:0;transform:none}}
@keyframes flip{0%{transform:scaleX(0)}5%,86%{transform:scaleX(1)}91%,100%{transform:scaleX(0)}}
@keyframes drop{0%{opacity:0;transform:translateY(-150px)}4%{opacity:1;transform:translateY(5px)}5.5%,86%{opacity:1;transform:none}91%,100%{opacity:0;transform:none}}
@keyframes grow{0%{transform:scaleY(0)}22%,86%{transform:scaleY(1)}92%,100%{transform:scaleY(0)}}
@keyframes dim{0%,16%{opacity:1}24%,84%{opacity:.3}92%,100%{opacity:1}}
@keyframes sweep{0%,27%{transform:translateX(0)}42%,100%{transform:translateX(1200px)}}
@keyframes type{0%{transform:translateX(var(--from))}16%,86%{transform:none}90%,100%{transform:translateX(var(--from))}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
}

async function fontCss(svg) {
  const chars = new Set();
  for (const m of svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
    for (const ch of unesc(m[1].replace(/<[^>]+>/g, ''))) chars.add(ch);
  }
  if (!chars.size) return '';
  const charText = [...chars].join('');
  const weights = svg.includes('font-weight="700"') ? [400, 700] : [400];
  const faces = [];
  for (const w of weights) {
    const sub = await subsetFont(FONTS[w], charText, { targetFormat: 'woff2' });
    faces.push(
      `@font-face{font-family:J;font-weight:${w};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`
    );
  }
  return faces.join('');
}

const written = new Set();

async function card({ name, w, h, mode, title, body, period = 12, sample = false }) {
  const th = theme(mode);
  let content = body;
  if (sample) {
    const label = 'Sample data';
    const lw = textWidth(label, 13) + 20;
    content +=
      `<rect x="${w - lw - 16}" y="16" width="${lw}" height="24" rx="6" fill="${th.bg}" stroke="${th.border}"/>` +
      text(w - lw / 2 - 16, 32.5, label, { size: 13, fill: th.muted, anchor: 'middle' });
  }
  const delays = [...new Set([...content.matchAll(/\bw(\d+)\b/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  const css =
    (await fontCss(content)) +
    `text{font-family:J,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}` +
    animationCss(period) +
    delays.map((d) => `.w${d}{animation-delay:${d / 20}s}`).join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title">` +
    `<title id="title">${esc(title)}</title><style>${css}</style>` +
    `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="16" fill="${th.bg}" stroke="${th.border}"/>` +
    content +
    `</svg>\n`;
  const file = `${name}-${mode}.svg`;
  await writeFile(join(CARDS_DIR, file), svg);
  written.add(file);
}

/* ---------- data: fetched, or sample ---------- */

function sampleData() {
  const rand = seeded(`sample:${config.username}`);
  const end = new Date(Date.UTC(2026, 11, 12));
  const days = [];
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 364 - end.getUTCDay());
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const busy = rand();
    const count = busy < 0.3 ? 0 : Math.floor(rand() * (busy > 0.85 ? 14 : 6)) + 1;
    days.push({ date: d.toISOString().slice(0, 10), count });
  }
  // a clear run so the streak animation has something to show
  for (let i = days.length - 60; i < days.length - 26; i++) days[i].count ||= 2;
  const max = Math.max(...days.map((d) => d.count));
  for (const d of days) d.level = d.count === 0 ? 0 : Math.min(4, Math.ceil((d.count / max) * 4));
  return {
    sample: true,
    totals: { commits: 1840, pullRequests: 212, issues: 64, stars: 38, repos: 24, followers: 50 },
    calendar: { total: days.reduce((s, d) => s + d.count, 0), days },
    languages: [
      { name: 'TypeScript', color: '#3178c6', size: 620 },
      { name: 'Dart', color: '#00B4AB', size: 140 },
      { name: 'JavaScript', color: '#f1e05a', size: 110 },
      { name: 'PHP', color: '#4F5D95', size: 60 },
      { name: 'CSS', color: '#663399', size: 40 },
      { name: 'Python', color: '#3572A5', size: 30 }
    ]
  };
}

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

async function loadData() {
  if (!existsSync(DATA_FILE)) return sampleData();
  const d = JSON.parse(await readFile(DATA_FILE, 'utf8'));
  d.calendar.days = d.calendar.days.map((x) => ({ ...x, level: LEVELS[x.level] ?? x.level }));
  return { sample: false, ...d };
}

/* ---------- 1. header ---------- */

const FONT_5X7 = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  ' ': '00000 00000 00000 00000 00000 00000 00000'
};

// The avatar as an N x N grid of ink levels 0-6 (N is avatar.grid in config.json).
const GRID = Math.max(16, Math.min(80, config.avatar.grid ?? 40));
async function avatarLevels() {
  const N = GRID;
  const file = join(DIR, config.avatar.path);
  const { hasAlpha } = await sharp(file).metadata();
  const { data } = await sharp(file).resize(N, N, { fit: 'cover' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const L = [];
  const A = [];
  for (let i = 0; i < N * N; i++) {
    L.push((0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255);
    A.push(data[i * 4 + 3] / 255);
  }
  const lightInk = config.avatar.ink === 'light';

  // Which squares are you, and how much ink each one carries (0-1).
  let inSubject;
  let ink;
  if (hasAlpha) {
    // A cut-out photo (transparent background): the transparency says exactly what is you,
    // so even a white shirt stays part of the picture.
    inSubject = A.map((a) => a >= 0.5);
    ink = L.map((v) => (lightInk ? v : 1 - v));
  } else {
    // A photo on a plain background: the background is whatever most of the border is.
    const border = L.filter((_, i) => i % N === 0 || i % N === N - 1 || i < N || i >= N * (N - 1)).sort((a, b) => a - b);
    const bg = border[Math.floor(border.length / 2)];
    ink = L.map((v) => Math.max(0, lightInk ? (v - bg) / (1 - bg + 1e-6) : (bg - v) / (bg + 1e-6)));
    const top = [...ink].sort((a, b) => a - b)[Math.floor(ink.length * 0.98)] || 1;
    ink = ink.map((v) => Math.min(1, v / top));
    if (lightInk) return ink.map((v) => (v < 0.12 ? 0 : Math.max(1, Math.round(v * 6))));
    inSubject = ink.map((v) => v >= 0.05);
  }

  // Spread the shades evenly over you (histogram equalisation), so eyes, brows and beard
  // stand out from the skin instead of everything landing on one or two shades.
  const sorted = ink.filter((_, i) => inSubject[i]).sort((a, b) => a - b);
  const rank = (v) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    return lo / sorted.length;
  };
  const levels = ink.map((v, i) => (inSubject[i] ? Math.min(6, 1 + Math.floor(rank(v) * 6)) : 0));
  if (hasAlpha) return levels;
  // drop the faint fringe around the outline of a photo without transparency
  return levels.map((lvl, i) => {
    if (lvl !== 1) return lvl;
    const x = i % N;
    const y = Math.floor(i / N);
    const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
      const nx = x + dx;
      const ny = y + dy;
      return nx >= 0 && nx < N && ny >= 0 && ny < N && levels[ny * N + nx] === 0;
    });
    return near ? 0 : lvl;
  });
}

async function header(mode, avatar) {
  const th = theme(mode);
  const W = 1280;
  const H = 420;
  let s = '';

  // the avatar, square by square, rippling in from the top-left corner
  const N = GRID;
  const cell = 340 / N;
  const sq = r1(cell * 0.8);
  const round = r1(cell * 0.18);
  const fx = 44;
  const fy = 40;
  avatar.forEach((lvl, i) => {
    const x = i % N;
    const y = Math.floor(i / N);
    const shade = th.mode === 'dark' && config.avatar.flipInDark && lvl > 0 ? 7 - lvl : lvl;
    s += `<rect x="${r1(fx + x * cell)}" y="${r1(fy + y * cell)}" width="${sq}" height="${sq}" rx="${round}" fill="${th.face[shade]}" class="p ${D(((x + y) / (2 * N)) * 1.7)}"/>`;
  });

  // the name in a 5x7 pixel font, on a random contribution graph
  const name = config.headerName.toUpperCase().slice(0, 8);
  const cols = name.length * 6 - 1 + 4;
  const rows = 9;
  const nx = 430;
  const ny = 40;
  const c = Math.min(22, (W - nx - 44) / cols);
  const nsq = r1(c - 4);
  const lit = new Set();
  [...name].forEach((ch, li) => {
    (FONT_5X7[ch] ?? FONT_5X7[' ']).split(' ').forEach((row, ry) =>
      [...row].forEach((bit, rx) => bit === '1' && lit.add(`${2 + li * 6 + rx},${1 + ry}`))
    );
  });
  const rand = seeded(`header:${name}`);
  let graph = '';
  let letters = '';
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const px = r1(nx + x * c);
      const py = r1(ny + y * c);
      const v = rand();
      const lvl = v < 0.42 ? 0 : v < 0.72 ? 1 : v < 0.9 ? 2 : 3;
      graph += `<rect x="${px}" y="${py}" width="${nsq}" height="${nsq}" rx="3" fill="${th.squares[lvl]}"/>`;
      if (lit.has(`${x},${y}`)) {
        letters += `<rect x="${px}" y="${py}" width="${nsq}" height="${nsq}" rx="3" fill="${th.squares[4]}" class="p ${D(0.9 + x * 0.07)}"/>`;
      }
    }
  }
  const gw = r1(cols * c - 4);
  const gh = r1(rows * c - 4);
  s += `<g class="dim">${graph}</g>${letters}`;
  s +=
    `<clipPath id="name"><rect x="${nx}" y="${ny}" width="${gw}" height="${gh}"/></clipPath>` +
    `<linearGradient id="glow"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity="${th.mode === 'dark' ? 0.45 : 0.6}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
    `<g clip-path="url(#name)"><rect x="${nx - 220}" y="${ny}" width="180" height="${gh}" fill="url(#glow)" class="sw"/></g>`;

  // role, subtitle and location
  const tw = W - nx - 44;
  const ty = ny + gh + 56;
  fit(config.role, 25, tw, 'header');
  fit(config.subtitle, 19, tw, 'header');
  s += text(nx, ty, config.role, { size: 25, fill: th.text, weight: 700, cls: `f ${D(3.2)}` });
  s += text(nx, ty + 36, config.subtitle, { size: 19, fill: th.muted, cls: `f ${D(3.4)}` });
  s += `<rect x="${nx}" y="${ty + 59}" width="11" height="11" rx="2.5" fill="${th.squares[3]}" class="p ${D(3.6)}"/>`;
  s += text(nx + 22, ty + 70, config.location, { size: 19, fill: th.muted, cls: `f ${D(3.6)}` });

  await card({
    name: 'header',
    w: W,
    h: H,
    mode,
    title: `${config.fullName}: ${config.role}. ${config.subtitle}. ${config.location}.`,
    body: s
  });
}

/* ---------- 2. about: git log --graph ---------- */

async function about(mode) {
  const th = theme(mode);
  const W = 1280;
  const items = config.about;
  const top = 106;
  const gap = 50;
  const H = top + (items.length - 1) * gap + 52;
  let s = '';
  s += `<rect x="40" y="35" width="12" height="12" rx="2.5" fill="${th.squares[3]}"/>`;
  s += text(62, 47, `~/${config.username} $ git log --graph --oneline`, { size: 17, fill: th.muted });
  const gx = 64;
  s += `<rect x="${gx - 1.5}" y="${top - 6}" width="3" height="${(items.length - 1) * gap}" fill="${th.squares[2]}" class="ln"/>`;
  items.forEach((item, i) => {
    const y = top + i * gap;
    const hash = createHash('sha1').update(item.message).digest('hex').slice(0, 7);
    const head = i === 0 ? '(HEAD -> main) ' : '';
    const size = 20;
    const dateW = textWidth(item.date, 17);
    fit(`${hash} ${head}${item.message}`, size, W - 48 - dateW - 30 - 96, 'about');
    s += `<rect x="${gx - 8}" y="${y - 14}" width="16" height="16" rx="3.5" fill="${i === 0 ? th.squares[4] : th.squares[3]}" class="p ${D(i * 0.42)}"/>`;
    s +=
      `<text x="96" y="${y}" font-size="${size}" fill="${th.text}" class="f ${D(i * 0.42 + 0.08)}">` +
      `<tspan fill="${th.squares[3]}" font-weight="700">${hash}</tspan> ` +
      (head ? `<tspan fill="${th.squares[4]}" font-weight="700">${esc(head)}</tspan>` : '') +
      `${esc(item.message)}</text>`;
    s += text(W - 48, y, item.date, { size: 17, fill: th.muted, anchor: 'end', cls: `f ${D(i * 0.42 + 0.16)}` });
  });
  await card({
    name: 'about',
    w: W,
    h: H,
    mode,
    title: `About ${config.fullName}, as a git log: ${items.map((i) => `${i.message} (${i.date})`).join('; ')}.`,
    body: s
  });
}

/* ---------- 3. stack ---------- */

async function stack(mode) {
  const th = theme(mode);
  const W = 1280;
  const tools = config.stack.slice(0, 16);
  const perRow = 8;
  const pad = 40;
  const gap = 14;
  const tw = (W - pad * 2 - gap * (perRow - 1)) / perRow;
  const th_ = 124;
  const top = 78;
  const rows = Math.ceil(tools.length / perRow);
  const H = top + rows * th_ + (rows - 1) * gap + 40;
  let s = text(pad, 50, 'Stack', { size: 22, fill: th.text, weight: 700 });
  s += text(W - pad, 50, `${tools.length} tools`, { size: 16, fill: th.muted, anchor: 'end' });
  tools.forEach((tool, i) => {
    const x = pad + (i % perRow) * (tw + gap);
    const y = top + Math.floor(i / perRow) * (th_ + gap);
    fit(tool.name, 15, tw - 12, 'stack');
    const color = iconColor(tool.icon, th, th.squares[0]);
    s +=
      `<g class="fl ${D(i * 0.12)}">` +
      `<rect x="${r1(x)}" y="${y}" width="${r1(tw)}" height="${th_}" rx="12" fill="${th.squares[0]}"/>` +
      icon(tool.icon, x + tw / 2 - 22, y + 20, 44, color) +
      text(x + tw / 2, y + 100, tool.name, { size: 15, fill: th.text, anchor: 'middle' }) +
      `</g>`;
  });
  await card({ name: 'stack', w: W, h: H, mode, title: `Stack: ${tools.map((t) => t.name).join(', ')}.`, body: s });
}

/* ---------- 4. stats ---------- */

async function stats(mode, data) {
  const th = theme(mode);
  const W = 630;
  const H = 360;
  const t = data.totals;
  const items = [
    ['commits', t.commits],
    ['PRs', t.pullRequests],
    ['issues', t.issues],
    ['stars', t.stars],
    ['repos', t.repos]
  ];
  const max = Math.max(...items.map(([, v]) => v), 1);
  let s = text(36, 50, 'GitHub stats', { size: 22, fill: th.text, weight: 700 });
  if (!data.sample) s += text(W - 36, 50, 'all time · public', { size: 15, fill: th.muted, anchor: 'end' });
  const colW = (W - 72) / items.length;
  const base = 296;
  items.forEach(([label, v], col) => {
    const cx = 36 + colW * col + colW / 2;
    const blocks = v === 0 ? 0 : Math.max(1, Math.round((10 * Math.log10(v + 1)) / Math.log10(max + 1)));
    for (let j = 0; j < blocks; j++) {
      const y = base - (j + 1) * 18 + 4;
      const lvl = 1 + Math.min(3, Math.floor((j * 4) / 10));
      s += `<g class="dr ${D(col * 0.2 + j * 0.08)}"><rect x="${r1(cx - 28)}" y="${y}" width="56" height="14" rx="3" fill="${th.squares[lvl]}"/></g>`;
    }
    const topY = base - blocks * 18 - 10;
    s += text(cx, topY, fmt(v), { size: 21, fill: th.text, weight: 700, anchor: 'middle', cls: `f ${D(col * 0.2 + blocks * 0.08 + 0.15)}` });
    s += `<rect x="${r1(cx - 34)}" y="${base + 2}" width="68" height="2" fill="${th.border}"/>`;
    s += text(cx, base + 32, label, { size: 15, fill: th.muted, anchor: 'middle' });
  });
  await card({
    name: 'stats',
    w: W,
    h: H,
    mode,
    sample: data.sample,
    title: `GitHub stats${data.sample ? ' (sample data)' : ''}: ${items.map(([l, v]) => `${v.toLocaleString('en-US')} ${l}`).join(', ')}.`,
    body: s
  });
}

/* ---------- 5. languages ---------- */

async function languages(mode, data) {
  const th = theme(mode);
  const W = 630;
  const H = 360;
  let s = text(36, 50, 'Languages', { size: 22, fill: th.text, weight: 700 });
  if (!data.sample) s += text(W - 36, 50, 'by code size', { size: 15, fill: th.muted, anchor: 'end' });
  const ignore = new Set(config.ignoreLanguages ?? []);
  const langs = data.languages.filter((l) => l.size > 0 && !ignore.has(l.name));
  const total = langs.reduce((a, l) => a + l.size, 0);
  let groups = langs.slice(0, 5).map((l) => ({ name: l.name, color: l.color || th.muted, size: l.size }));
  if (langs.length > 5) groups.push({ name: 'Other', color: th.muted, size: langs.slice(5).reduce((a, l) => a + l.size, 0) });
  // largest remainder, so the squares always add up to exactly 100
  const raw = groups.map((g) => (total ? (g.size / total) * 100 : 0));
  const squares = raw.map(Math.floor);
  raw
    .map((v, i) => [v - Math.floor(v), i])
    .sort((a, b) => b[0] - a[0])
    .slice(0, total ? 100 - squares.reduce((a, b) => a + b, 0) : 0)
    .forEach(([, i]) => squares[i]++);
  groups = groups.map((g, i) => ({ ...g, squares: squares[i] })).filter((g) => g.squares > 0);

  const fill = groups.flatMap((g) => Array(g.squares).fill(g.color));
  for (let i = 0; i < 100; i++) {
    const x = 36 + (i % 10) * 24;
    const y = 82 + Math.floor(i / 10) * 24;
    s += `<rect x="${x}" y="${y}" width="20" height="20" rx="4" fill="${th.squares[0]}"/>`;
    if (fill[i]) s += `<rect x="${x}" y="${y}" width="20" height="20" rx="4" fill="${fill[i]}" class="p ${D(i * 0.025)}"/>`;
  }
  if (!groups.length) s += text(312, 110, 'No public code yet', { size: 16, fill: th.muted });
  groups.forEach((g, i) => {
    const y = 104 + i * 36;
    fit(g.name, 17, 220, 'languages');
    s += `<rect x="312" y="${y - 13}" width="15" height="15" rx="3.5" fill="${g.color}" class="p ${D(2.6 + i * 0.12)}"/>`;
    s += text(338, y, g.name, { size: 17, fill: th.text, cls: `f ${D(2.6 + i * 0.12)}` });
    s += text(W - 36, y, `${g.squares}%`, { size: 17, fill: th.muted, anchor: 'end', cls: `f ${D(2.6 + i * 0.12)}` });
  });
  await card({
    name: 'languages',
    w: W,
    h: H,
    mode,
    sample: data.sample,
    title: `Languages${data.sample ? ' (sample data)' : ''}: ${groups.map((g) => `${g.name} ${g.squares}%`).join(', ') || 'none yet'}.`,
    body: s
  });
}

/* ---------- 6. streak ---------- */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parse = (d) => new Date(`${d}T00:00:00Z`);
function range(a, b) {
  const x = parse(a);
  const y = parse(b);
  const day = (d) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  if (a === b) return `${day(x)}, ${x.getUTCFullYear()}`;
  return x.getUTCFullYear() === y.getUTCFullYear()
    ? `${day(x)} – ${day(y)}, ${y.getUTCFullYear()}`
    : `${day(x)}, ${x.getUTCFullYear()} – ${day(y)}, ${y.getUTCFullYear()}`;
}

function streaks(days) {
  let best = { len: 0, start: -1, end: -1 };
  let run = 0;
  days.forEach((d, i) => {
    run = d.count > 0 ? run + 1 : 0;
    if (run > best.len) best = { len: run, start: i - run + 1, end: i };
  });
  // today still counts as part of the current streak until the day is over
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--;
  let end = i;
  while (i >= 0 && days[i].count > 0) i--;
  const current = { len: end - i, start: i + 1, end };
  return { best, current };
}

async function streak(mode, data) {
  const th = theme(mode);
  const W = 1280;
  const H = 316;
  const days = data.calendar.days;
  const { best, current } = streaks(days);
  let s = text(40, 50, 'Contributions', { size: 22, fill: th.text, weight: 700 });
  s += text(40 + textWidth('Contributions', 22) + 14, 50, 'past year', { size: 16, fill: th.muted });

  const c = 15.5;
  const gx = 40;
  const gy = 108;
  const startDow = days.length ? parse(days[0].date).getUTCDay() : 0;
  const pos = (i) => ({ col: Math.floor((i + startDow) / 7), row: (i + startDow) % 7 });
  let lastMonth = -1;
  days.forEach((d, i) => {
    const { col, row } = pos(i);
    const m = parse(d.date).getUTCMonth();
    if (row === 0 && m !== lastMonth && col < 51) {
      if (lastMonth !== -1 || parse(d.date).getUTCDate() <= 7) s += text(gx + col * c, gy - 12, MONTHS[m], { size: 13, fill: th.muted });
      lastMonth = m;
    }
    s += `<rect x="${r1(gx + col * c)}" y="${r1(gy + row * c)}" width="12.5" height="12.5" rx="2.5" fill="${th.squares[d.level]}" class="p ${D(col * 0.025)}"/>`;
  });
  // the longest streak lights up one day at a time
  if (best.len > 0) {
    const step = Math.min(0.12, 3.2 / best.len);
    for (let i = best.start; i <= best.end; i++) {
      const { col, row } = pos(i);
      s += `<rect x="${r1(gx + col * c - 1)}" y="${r1(gy + row * c - 1)}" width="14.5" height="14.5" rx="3" fill="${th.squares[4]}" stroke="${th.text}" stroke-width="1.2" class="p ${D(1.7 + (i - best.start) * step)}"/>`;
    }
  }
  // legend
  const lx = gx + 53 * c - 5 * 16 - 50;
  s += text(lx - 10, gy + 7 * c + 30, 'Less', { size: 13, fill: th.muted, anchor: 'end' });
  th.squares.forEach((col, i) => {
    s += `<rect x="${lx + i * 16}" y="${gy + 7 * c + 19}" width="12.5" height="12.5" rx="2.5" fill="${col}"/>`;
  });
  s += text(lx + 5 * 16 + 6, gy + 7 * c + 30, 'More', { size: 13, fill: th.muted });

  // numbers
  const px = 930;
  const block = (y, label, value, sub, delay) =>
    text(px, y, label, { size: 13, fill: th.muted, weight: 700, cls: `f ${D(delay)}` }) +
    text(px, y + 30, value, { size: 24, fill: th.text, weight: 700, cls: `f ${D(delay + 0.1)}` }) +
    (sub ? text(px, y + 52, sub, { size: 14, fill: th.muted, cls: `f ${D(delay + 0.2)}` }) : '');
  s += `<rect x="${px - 22}" y="66" width="2" height="${H - 102}" fill="${th.border}"/>`;
  s += block(80, 'TOTAL CONTRIBUTIONS', data.calendar.total.toLocaleString('en-US'), days.length ? range(days[0].date, days.at(-1).date) : '', 0.6);
  s += block(160, 'CURRENT STREAK', plural(current.len, 'day'), current.len ? range(days[current.start].date, days[current.end].date) : 'Start one today', 0.9);
  s += block(240, 'LONGEST STREAK', plural(best.len, 'day'), best.len ? range(days[best.start].date, days[best.end].date) : '', 1.2);

  await card({
    name: 'streak',
    w: W,
    h: H,
    mode,
    sample: data.sample,
    title:
      `Contributions in the past year${data.sample ? ' (sample data)' : ''}: ${data.calendar.total.toLocaleString('en-US')} in total, ` +
      `current streak ${plural(current.len, 'day')}, longest streak ${plural(best.len, 'day')}.`,
    body: s
  });
}

/* ---------- 8. links ---------- */

async function link(mode, item, i) {
  const th = theme(mode);
  const W = 300;
  const H = 100;
  fit(item.label, 21, W - 112, 'link');
  fit(item.handle, 14, W - 112, 'link');
  const on = th.mode === 'dark' ? th.bg : '#FFFFFF';
  let s =
    `<g class="p ${D(0.2 + i * 0.15)}"><rect x="20" y="20" width="60" height="60" rx="12" fill="${th.squares[3]}"/>` +
    icon(item.icon, 33, 33, 34, on) +
    `</g>`;
  s += text(98, 47, item.label, { size: 21, fill: th.text, weight: 700, cls: `f ${D(0.4 + i * 0.15)}` });
  s += text(98, 73, item.handle, { size: 14, fill: th.muted, cls: `f ${D(0.5 + i * 0.15)}` });
  await card({ name: `link-${i + 1}`, w: W, h: H, mode, title: `${item.label}: ${item.handle}`, body: s });
}

/* ---------- 9. footer ---------- */

async function footer(mode) {
  const th = theme(mode);
  const W = 1280;
  const H = 184;
  const size = 22;
  const cw = size * CHAR;
  const cmd = 'git push origin main';
  const x0 = 40 + cw * 2;
  const tw = r1(cmd.length * cw);
  let s = text(40, 62, '$', { size, fill: th.squares[3], weight: 700 });
  s += text(x0, 62, cmd, { size, fill: th.text });
  // a cover that slides off the command, one character at a time, so it looks typed
  s +=
    `<g class="ty" style="--from:-${tw}px;animation-timing-function:steps(${cmd.length},end)">` +
    `<rect x="${r1(x0 + tw)}" y="36" width="${tw + 20}" height="36" fill="${th.bg}"/>` +
    `<rect x="${r1(x0 + tw + 3)}" y="42" width="12" height="24" fill="${th.squares[3]}"/></g>`;
  const n = 40;
  for (let i = 0; i < n; i++) {
    s += `<rect x="${40 + i * 24}" y="92" width="18" height="18" rx="4" fill="${th.squares[0]}"/>`;
    s += `<rect x="${40 + i * 24}" y="92" width="18" height="18" rx="4" fill="${th.squares[1 + Math.floor((i * 4) / n)]}" class="p ${D(2.1 + i * 0.045)}"/>`;
  }
  s += text(40 + n * 24 + 10, 107, '100%', { size: 18, fill: th.muted, cls: `f ${D(2.1 + n * 0.045)}` });
  s += text(40, 150, 'Everything up-to-date', { size: 20, fill: th.muted, cls: `f ${D(4.2)}` });
  await card({ name: 'footer', w: W, h: H, mode, title: 'git push origin main. Everything up-to-date.', body: s });
}

/* ---------- README and preview ---------- */

const pic = (name, alt, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg">` +
  `<img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;

function blocks(data, alts) {
  return {
    header: `<p align="center">${pic('header', alts.header, '100%')}</p>`,
    about: `<p align="center">${pic('about', alts.about, '100%')}</p>`,
    stack: `<p align="center">${pic('stack', alts.stack, '100%')}</p>`,
    activity:
      `<p align="center">\n  ${pic('stats', alts.stats, '49%')}\n  ${pic('languages', alts.languages, '49%')}\n</p>\n` +
      `<p align="center">${pic('streak', alts.streak, '100%')}</p>`,
    links:
      `<p align="center">\n` +
      config.links.map((l, i) => `  <a href="${esc(l.href)}">${pic(`link-${i + 1}`, `${l.label}: ${l.handle}`, '23%')}</a>`).join('\n') +
      `\n</p>`,
    footer: `<p align="center">${pic('footer', alts.footer, '100%')}</p>`
  };
}

async function svgTitle(name) {
  const svg = await readFile(join(CARDS_DIR, `${name}-light.svg`), 'utf8');
  return unesc(svg.match(/<title[^>]*>([\s\S]*?)<\/title>/)[1]);
}

async function writeReadme(data) {
  const alts = {};
  for (const n of ['header', 'about', 'stack', 'stats', 'languages', 'streak', 'footer']) alts[n] = await svgTitle(n);
  const b = blocks(data, alts);
  const file = join(ROOT, 'README.md');
  let md = await readFile(file, 'utf8');
  for (const [name, html] of Object.entries(b)) {
    const re = new RegExp(`(<!-- cards:${name} -->)[\\s\\S]*?(<!-- /cards:${name} -->)`);
    if (!re.test(md)) {
      warnings.push(`README.md has no <!-- cards:${name} --> block, so that card is not shown`);
      continue;
    }
    md = md.replace(re, `$1\n${html}\n$2`);
  }
  await writeFile(file, md);
  return b;
}

async function writePreview(b) {
  const order = ['header', 'about', 'stack', 'activity', 'links', 'footer'];
  const html = order.map((k) => b[k]).join('\n').replace(/profile\/cards\//g, '../cards/');
  const column = (mode, bg, fg) =>
    `<section style="background:${bg};color:${fg}"><h2>${mode}</h2><div class="readme">` +
    html.replace(/<source[^>]*>/g, '').replace(/-light\.svg/g, `-${mode}.svg`) +
    `</div></section>`;
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>Profile cards preview</title>
<style>body{margin:0;display:flex;flex-wrap:wrap;font:14px system-ui}section{flex:1 1 960px;padding:24px 0}
h2{max-width:896px;margin:0 auto 12px;font-size:13px;text-transform:uppercase;letter-spacing:.08em;opacity:.6}
.readme{max-width:896px;margin:0 auto;padding:0 16px}.readme p{margin:0 0 16px}img{vertical-align:top}</style></head>
<body>${column('light', '#ffffff', '#1f2328')}${column('dark', '#0d1117', '#e6edf3')}</body></html>\n`;
  await mkdir(join(DIR, 'data'), { recursive: true });
  await writeFile(join(DIR, 'data', 'preview.html'), page);
}

/* ---------- run ---------- */

await mkdir(CARDS_DIR, { recursive: true });
const data = await loadData();
const avatar = await avatarLevels();
for (const mode of ['light', 'dark']) {
  await header(mode, avatar);
  await about(mode);
  await stack(mode);
  await stats(mode, data);
  await languages(mode, data);
  await streak(mode, data);
  for (const [i, item] of config.links.entries()) await link(mode, item, i);
  await footer(mode);
}
// remove cards that are no longer drawn (for example a link you deleted from config.json)
for (const f of await readdir(CARDS_DIR)) if (f.endsWith('.svg') && !written.has(f)) await unlink(join(CARDS_DIR, f));

const b = await writeReadme(data);
await writePreview(b);
for (const w of [...new Set(warnings)]) console.warn(`render: ${w}`);
console.log(`render: drew ${written.size} cards${data.sample ? ' with sample data' : ''}, updated README.md and profile/data/preview.html`);
