'use strict';

const sharp = require('sharp');

async function readPng(buffer) {
  if (buffer.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') throw new Error('not a png');
  const bitDepth = buffer[24];
  const colorType = buffer[25];
  const interlace = buffer[28];
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported png bit=${bitDepth} color=${colorType} interlace=${interlace}`);
  }
  const decoder = sharp(buffer, { ignoreIcc: true });
  if (colorType === 2) decoder.removeAlpha();
  const { data, info } = await decoder.raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  return {
    width,
    height,
    channels,
    pixel(x, y) {
      const offset = (y * width + x) * channels;
      return {
        r: data[offset],
        g: data[offset + 1],
        b: data[offset + 2],
        a: channels === 4 ? data[offset + 3] : 255,
      };
    },
  };
}

module.exports = { readPng };
