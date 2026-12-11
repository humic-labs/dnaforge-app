import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const layout = require('./lib/dmg-window-layout.cjs');
const { readPng } = require('./lib/read-png.cjs');
const { readDesktopTheme, rgbCss, mix } = require('./lib/theme-color.cjs');

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resourceDir = path.join(desktopRoot, 'resources');
const { windowSize, app, applications } = layout;

function wash(themeColor, background) {
  return mix(background, themeColor, layout.backgroundTint);
}

function backgroundSvg(theme) {
  const green = rgbCss(wash(theme.green, theme.background));
  const yellow = rgbCss(wash(theme.yellow, theme.background));
  const blend = rgbCss(wash(mix(theme.green, theme.yellow, 0.5), theme.background));
  const arrow = rgbCss(theme.arrow);
  const arrowCenter = (app.x + applications.x) / 2;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${windowSize.width}" height="${windowSize.height}" viewBox="0 0 ${windowSize.width} ${windowSize.height}">
  <defs>
    <linearGradient id="morph" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${green}"/>
      <stop offset="0.48" stop-color="${blend}"/>
      <stop offset="1" stop-color="${yellow}"/>
    </linearGradient>
  </defs>
  <rect width="${windowSize.width}" height="${windowSize.height}" fill="${rgbCss(theme.background)}"/>
  <rect width="${windowSize.width}" height="${windowSize.height}" fill="url(#morph)"/>
  <path transform="translate(${arrowCenter} ${app.y})" d="M -32 -0.24
    Q -32 -2.6 -29.64 -2.6 L 13.6 -2.6
    Q 16 -2.6 16 -5 L 16 -6.36
    Q 16 -9.5 18.7 -7.9 L 29.68 -1.38
    Q 32 0 29.68 1.38 L 18.7 7.9
    Q 16 9.5 16 6.36 L 16 5
    Q 16 2.6 13.6 2.6 L -29.64 2.6
    Q -32 2.6 -32 0.24 L -32 -0.24 Z" fill="${arrow}"/>
</svg>
`;
}

function renderPngs(svgPath) {
  const png1x = path.join(resourceDir, 'dmg-background.png');
  const png2x = path.join(resourceDir, 'dmg-background@2x.png');
  execFileSync('rsvg-convert', ['-w', String(windowSize.width), '-h', String(windowSize.height), svgPath, '-o', png1x]);
  execFileSync('rsvg-convert', [
    '-w',
    String(windowSize.width * 2),
    '-h',
    String(windowSize.height * 2),
    svgPath,
    '-o',
    png2x,
  ]);
  return { png1x, png2x };
}

function close(a, b) {
  return Math.abs(a.r - b.r) < 28 && Math.abs(a.g - b.g) < 28 && Math.abs(a.b - b.b) < 28;
}

async function assertPicture(pngPath, theme, scale) {
  const image = await readPng(readFileSync(pngPath));
  if (image.width !== windowSize.width * scale || image.height !== windowSize.height * scale) {
    throw new Error(`${pngPath} is ${image.width}x${image.height}`);
  }
  const midX = Math.round(((app.x + applications.x) / 2) * scale);
  const midY = Math.round(app.y * scale);
  const arrow = image.pixel(midX, midY);
  const left = image.pixel(Math.round(24 * scale), Math.round(windowSize.height * 0.72 * scale));
  const right = image.pixel(Math.round((windowSize.width - 24) * scale), Math.round(28 * scale));
  if (!close(arrow, theme.arrow)) {
    throw new Error(`arrow pixel ${arrow.r},${arrow.g},${arrow.b} is not the theme foreground`);
  }
  if (left.g <= left.r || right.r <= right.b) {
    throw new Error(`background does not move from green (${left.r},${left.g},${left.b}) to yellow (${right.r},${right.g},${right.b})`);
  }
}

async function main() {
  const theme = readDesktopTheme(path.join(desktopRoot, layout.themeStylesheet));
  const svgPath = path.join(resourceDir, 'dmg-background.svg');
  const svg = backgroundSvg(theme);
  if ((svg.match(/<path /g) || []).length !== 1) {
    throw new Error('the installer arrow must be one path');
  }
  writeFileSync(svgPath, svg);
  const { png1x, png2x } = renderPngs(svgPath);
  await assertPicture(png1x, theme, 1);
  await assertPicture(png2x, theme, 2);
  process.stdout.write(`${path.relative(desktopRoot, png1x)}\n${path.relative(desktopRoot, png2x)}\n`);
}

await main();
