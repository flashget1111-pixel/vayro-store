/**
 * Generates the placeholder product art as SVG (flat-lay tee + fabric detail).
 * These are clearly placeholder graphics, not photographs: swap them from the
 * admin dashboard once real product photography exists.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const data = require('../src/db/sample-data.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'src', 'public', 'img', 'products');
fs.mkdirSync(outDir, { recursive: true });

const colorBySlug = Object.fromEntries(data.colors.map((c) => [c.slug, c]));
const BRAND = 'VAYRO';

const shade = (hex, amount) => {
  const n = parseInt(hex.slice(1), 16);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(((n >> 16) & 255) + amount);
  const g = clamp(((n >> 8) & 255) + amount);
  const b = clamp((n & 255) + amount);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
};
const isLight = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150;
};

const teePath = `M300 118 L352 94 C372 132 428 132 448 94 L500 118
  L700 202 L652 352 L592 320 L592 858 C592 880 576 894 554 894
  L246 894 C224 894 208 880 208 858 L208 320 L148 352 L100 202 Z`;

function print(design, shirtHex) {
  const ink = design.ink;
  switch (design.kind) {
    case 'wordmark':
      return `<text x="400" y="420" text-anchor="middle" font-family="Cairo, sans-serif" font-size="88"
        font-weight="900" fill="${ink}" letter-spacing="2">${design.text}</text>
        <rect x="332" y="444" width="136" height="7" rx="3" fill="${ink}" opacity="0.9"/>`;
    case 'chest':
      return `<text x="400" y="270" text-anchor="middle" font-family="Cairo, sans-serif" font-size="28"
        font-weight="800" fill="${ink}" letter-spacing="8">${design.text}</text>`;
    case 'cairo':
      return `<circle cx="400" cy="390" r="112" fill="none" stroke="${ink}" stroke-width="5"/>
        <circle cx="400" cy="390" r="92" fill="none" stroke="${ink}" stroke-width="1.6" opacity="0.7"/>
        <text x="400" y="418" text-anchor="middle" font-family="Cairo, sans-serif" font-size="80"
          font-weight="900" fill="${ink}">${design.text}</text>
        <text x="400" y="452" text-anchor="middle" font-family="Cairo, sans-serif" font-size="18"
          fill="${ink}" letter-spacing="7">CAIRO</text>`;
    case 'wave':
      return `<g stroke="${ink}" stroke-width="8" fill="none" stroke-linecap="round">
        <path d="M270 340 q36 -30 72 0 t72 0 t72 0 t72 0"/>
        <path d="M270 386 q36 -30 72 0 t72 0 t72 0 t72 0" opacity="0.75"/>
        <path d="M270 432 q36 -30 72 0 t72 0 t72 0 t72 0" opacity="0.5"/>
      </g>
      <text x="400" y="510" text-anchor="middle" font-family="Cairo, sans-serif" font-size="32"
        font-weight="700" fill="${ink}">${design.text}</text>`;
    case 'calligraphy':
      return `<text x="400" y="450" text-anchor="middle" font-family="Cairo, sans-serif" font-size="132"
        font-weight="900" fill="${ink}">${design.text}</text>
        <path d="M300 486 q100 24 200 0" stroke="${ink}" stroke-width="5" fill="none"/>`;
    case 'star':
      return `<path d="M400 270 l24 50 55 8 -40 39 10 55 -49 -27 -49 27 10 -55 -40 -39 55 -8 z"
        fill="${ink}"/>
        <text x="400" y="470" text-anchor="middle" font-family="Cairo, sans-serif" font-size="24"
          font-weight="800" letter-spacing="6" fill="${ink}">${design.text}</text>`;
    case 'sun':
      return `<circle cx="400" cy="380" r="60" fill="${ink}" opacity="0.9"/>
        <g stroke="${ink}" stroke-width="6" stroke-linecap="round">
          <path d="M400 292 v-26"/><path d="M400 468 v26"/><path d="M312 380 h-26"/><path d="M488 380 h26"/>
          <path d="M338 318 l-19 -19"/><path d="M462 318 l19 -19"/><path d="M338 442 l-19 19"/><path d="M462 442 l19 19"/>
        </g>
        <text x="400" y="530" text-anchor="middle" font-family="Cairo, sans-serif" font-size="32"
          font-weight="700" fill="${ink}">${design.text}</text>`;
    case 'bigtext':
    default:
      return `<text x="400" y="440" text-anchor="middle" font-family="Cairo, sans-serif" font-size="150"
        font-weight="900" fill="${ink}">${design.text}</text>`;
  }
}

function teeSvg({ colorHex, design, name }) {
  const dark = shade(colorHex, -26);
  const light = shade(colorHex, 22);
  const shadow = isLight(colorHex) ? 'rgba(17,18,20,0.14)' : 'rgba(0,0,0,0.28)';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1000" width="800" height="1000" role="img" aria-label="${name}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f2eee6"/><stop offset="1" stop-color="#e4ded2"/>
    </linearGradient>
    <linearGradient id="fabric" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${light}"/><stop offset="0.55" stop-color="${colorHex}"/><stop offset="1" stop-color="${dark}"/>
    </linearGradient>
    <radialGradient id="vignette" cx="0.5" cy="0.4" r="0.75">
      <stop offset="0.6" stop-color="rgba(0,0,0,0)"/><stop offset="1" stop-color="rgba(0,0,0,0.10)"/>
    </radialGradient>
  </defs>
  <rect width="800" height="1000" fill="url(#bg)"/>
  <rect width="800" height="1000" fill="url(#vignette)"/>
  <ellipse cx="404" cy="944" rx="250" ry="22" fill="${shadow}"/>
  <g>
    <path d="${teePath}" fill="url(#fabric)"/>
    <path d="${teePath}" fill="none" stroke="${shade(colorHex, -45)}" stroke-opacity="0.35" stroke-width="3"/>
    <path d="M352 96 C372 136 428 136 448 96" fill="none" stroke="${shade(colorHex, -55)}" stroke-opacity="0.55" stroke-width="10"/>
    <path d="M300 122 L250 300" stroke="${shade(colorHex, -40)}" stroke-opacity="0.22" stroke-width="3" fill="none"/>
    <path d="M500 122 L550 300" stroke="${shade(colorHex, -40)}" stroke-opacity="0.22" stroke-width="3" fill="none"/>
    <path d="M230 846 q170 20 340 0" stroke="${shade(colorHex, -40)}" stroke-opacity="0.22" stroke-width="3" fill="none"/>
    <path d="M330 320 q-30 230 -8 520" stroke="#000" stroke-opacity="0.05" stroke-width="16" fill="none"/>
    <path d="M474 330 q26 230 6 500" stroke="#000" stroke-opacity="0.04" stroke-width="14" fill="none"/>
  </g>
  <g>${print(design, colorHex)}</g>
  <text x="60" y="60" font-family="Cairo, sans-serif" font-size="18" font-weight="800"
    letter-spacing="6" fill="#111214" opacity="0.35">${BRAND}</text>
</svg>`;
}

function detailSvg({ colorHex, name }) {
  const dark = shade(colorHex, -30);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1000" width="800" height="1000" role="img" aria-label="${name} تفاصيل القماش">
  <defs>
    <pattern id="weave" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="10" height="10" fill="${colorHex}"/>
      <path d="M0 0 V10" stroke="${dark}" stroke-opacity="0.22" stroke-width="2"/>
      <path d="M0 0 H10" stroke="${shade(colorHex, 18)}" stroke-opacity="0.16" stroke-width="2"/>
    </pattern>
    <linearGradient id="light" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="rgba(255,255,255,0.18)"/><stop offset="0.5" stop-color="rgba(255,255,255,0)"/>
      <stop offset="1" stop-color="rgba(0,0,0,0.22)"/>
    </linearGradient>
  </defs>
  <rect width="800" height="1000" fill="url(#weave)"/>
  <rect width="800" height="1000" fill="url(#light)"/>
  <g transform="translate(250 400)">
    <rect width="300" height="150" rx="6" fill="#111214" opacity="0.92"/>
    <text x="150" y="72" text-anchor="middle" font-family="Cairo, sans-serif" font-size="34"
      font-weight="900" letter-spacing="8" fill="#c9f24d">${BRAND}</text>
    <text x="150" y="108" text-anchor="middle" font-family="Cairo, sans-serif" font-size="16"
      letter-spacing="2" fill="#f7f4ee" opacity="0.8">100% COTTON</text>
  </g>
  <path d="M0 260 H800" stroke="#000" stroke-opacity="0.12" stroke-width="2" stroke-dasharray="10 8"/>
  <path d="M0 742 H800" stroke="#000" stroke-opacity="0.12" stroke-width="2" stroke-dasharray="10 8"/>
</svg>`;
}

let count = 0;
for (const product of data.products) {
  for (const colorSlug of product.colors) {
    const color = colorBySlug[colorSlug];
    const file = path.join(outDir, `${product.slug}-${colorSlug}.svg`);
    fs.writeFileSync(file, teeSvg({ colorHex: color.hex, design: product.design, name: product.name }));
    count += 1;
  }
  fs.writeFileSync(path.join(outDir, `${product.slug}-detail.svg`),
    detailSvg({ colorHex: colorBySlug[product.colors[0]].hex, name: product.name }));
  count += 1;
}
console.log(`[images] wrote ${count} placeholder SVGs to src/public/img/products`);
