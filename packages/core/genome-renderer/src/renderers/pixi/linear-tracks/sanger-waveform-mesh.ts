import {
  Buffer as PixiBuffer,
  BufferUsage,
  Container,
  Geometry,
  GlProgram,
  Mesh,
  Shader,
  State,
} from 'pixi.js';
import {
  BP_COORDINATE_CHUNK_SIZE,
  bpCoordinateChunk,
  bpCoordinateDelta,
} from '../overview/bp-coordinate-packing';
import { readColumnProjection } from './sequence-read-camera';
import { destroyLayerShader } from '../shared/pixi-shader-lifecycle';
import type { SequenceReadTrackData } from './sequence-read-track-renderer';
import type { TrackPaintArgs } from './types';

type Read = Extract<SequenceReadTrackData, { kind: 'sanger' }>;
const CHANNELS = ['A', 'C', 'G', 'T'] as const;
const CORNERS = new Float32Array([0, -1, 0, 1, 1, 1, 0, -1, 1, 1, 1, -1]);
const STRIDE = 6;

const vertex = `
precision highp float;
attribute vec2 aCorner;
attribute vec3 aRange;
attribute vec2 aSignal;
attribute float aChannel;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
${readColumnProjection}
uniform vec4 uSignal;
uniform float uDark;
uniform float uPixel;
varying vec3 vLine;
varying vec3 vColor;
void main() {
  vec2 y = uSignal.x + uSignal.y * (1.0-clamp(aSignal*uSignal.z,0.0,1.0));
  vec2 first = vec2(readColumnX(aRange.xy), y.x);
  vec2 delta = vec2(aRange.z*uCamera.x, y.y-y.x);
  float lengthPx = length(delta);
  vec2 tangent = delta/max(lengthPx,0.000001);
  float extent = uSignal.w+uPixel*0.5;
  vec2 local = vec2(mix(-extent,lengthPx+extent,aCorner.x), aCorner.y*extent);
  vec2 position = first + tangent*local.x + vec2(-tangent.y,tangent.x)*local.y;
  gl_Position = vec4((uProjectionMatrix*uWorldTransformMatrix*uTransformMatrix*vec3(position,1.0)).xy,0.0,1.0);
  vLine = vec3(local,lengthPx);
  if (aChannel < 0.5) vColor = vec3(34.,197.,94.)/255.;
  else if (aChannel < 1.5) vColor = vec3(59.,130.,246.)/255.;
  else if (aChannel < 2.5) vColor = mix(vec3(15.,23.,42.),vec3(203.,213.,225.),uDark)/255.;
  else vColor = vec3(239.,68.,68.)/255.;
}`;

const fragment = `
precision highp float;
uniform vec4 uSignal;
uniform float uPixel;
uniform vec4 uColor;
varying vec3 vLine;
varying vec3 vColor;
void main() {
  vec2 edge = vec2(vLine.x-clamp(vLine.x,0.0,vLine.z),vLine.y);
  float alpha = clamp((uSignal.w-length(edge))/uPixel+0.5,0.0,1.0);
  gl_FragColor = vec4(vColor*alpha,alpha)*uColor;
}`;

export function sangerStroke(pixelsPerBase: number, resolution: number) {
  const detail = Math.min(1, Math.max(0, pixelsPerBase / 8));
  const pixel = 1 / resolution;
  const inkWidth = Math.max(0.1 * pixel, 1.25 * detail * (2 - detail));
  const width = Math.max(pixel, inkWidth);
  return { width, alpha: inkWidth / width };
}

function amplitude(values: readonly number[], sample: number) {
  const pos = Math.max(0, Math.min(values.length - 1, sample));
  const lo = Math.floor(pos);
  const left = Math.abs(values[lo]);
  return left + (Math.abs(values[Math.min(lo + 1, values.length - 1)]) - left) * (pos - lo);
}

function traceGeometry(data: Read) {
  const columns = data.baseToColumn;
  const peaks = data.trace.peakPositions;
  const n = Math.min(columns.length, peaks.length);
  const segments: number[] = [];
  const ranges: { start: number; end: number }[] = [];
  const cycle = data.cycleLength;
  const first = columns[0] ?? 0;
  const last = Math.min(columns[n - 1] ?? first, cycle ? first + cycle - 1 : Infinity);
  const firstTurn = cycle ? Math.floor(first / cycle) : 0;
  const lastTurn = cycle ? Math.floor(last / cycle) : 0;
  const max = Math.max(1, data.trace.maxValue);
  for (const [id, channel] of CHANNELS.entries()) {
    const values = data.trace.channels[channel];
    if (!values.length) continue;
    const start = segments.length / STRIDE;
    function half(x0: number, from: number, to: number) {
      let x = x0;
      let y = amplitude(values, from) / max;
      function add(nextX: number, nextY: number) {
        if (nextX <= x) return;
        segments.push(bpCoordinateChunk(x), bpCoordinateDelta(x), nextX - x, y, nextY, id);
        x = nextX;
        y = nextY;
      }
      for (let i = Math.max(0, Math.floor(from) + 1); i < to && i < values.length; i++) {
        add(x0 + (0.5 * (i - from)) / (to - from), Math.abs(values[i]) / max);
      }
      add(x0 + 0.5, amplitude(values, to) / max);
    }
    for (let turn = lastTurn; turn >= firstTurn; turn--) {
      const offset = turn * (cycle ?? 0);
      for (let i = 0; i < n; i++) {
        const virtual = columns[i];
        if (virtual > last) break;
        const x = virtual - offset;
        if (cycle && (x < 0 || x >= cycle)) continue;
        const center = peaks[i];
        const left = columns[i - 1] === virtual - 1 ? (peaks[i - 1] + center) / 2 : center;
        const right =
          i + 1 < n && columns[i + 1] === virtual + 1 ? (center + peaks[i + 1]) / 2 : center;
        half(x, left, center);
        half(x + 0.5, center, right);
      }
    }
    if (segments.length / STRIDE > start) ranges.push({ start, end: segments.length / STRIDE });
  }
  return { vertices: new Float32Array(segments), ranges };
}

type Waveform = ReturnType<typeof traceGeometry>;
type Block = { mesh: Mesh<Geometry, Shader>; left: number; right: number; count: number };
type Level = Waveform & { binWidth: number; blocks: Block[] };

function reducedWaveform(input: Waveform, binWidth: number): Waveform {
  const out: number[] = [];
  const ranges: Waveform['ranges'] = [];
  const v = input.vertices;
  for (const range of input.ranges) {
    const start = out.length / STRIDE;
    let prevX = NaN,
      prevY = 0,
      endX = NaN,
      endY = 0;
    let minX = 0,
      minY = 0,
      maxX = 0,
      maxY = 0,
      bin = NaN;
    const channel = v[range.start * STRIDE + 5];
    function emit(x: number, y: number) {
      if (x > prevX)
        out.push(bpCoordinateChunk(prevX), bpCoordinateDelta(prevX), x - prevX, prevY, y, channel);
      if (!(x < prevX)) {
        prevX = x;
        prevY = y;
      }
    }
    function flush() {
      if (!Number.isFinite(bin)) return;
      if (minX < maxX) emit(minX, minY);
      emit(maxX, maxY);
      if (minX > maxX) emit(minX, minY);
    }
    function sample(x: number, y: number) {
      const nextBin = Math.floor(x / binWidth);
      if (bin !== nextBin) {
        flush();
        bin = nextBin;
        minX = maxX = x;
        minY = maxY = y;
      } else {
        if (y < minY) {
          minX = x;
          minY = y;
        }
        if (y > maxY) {
          maxX = x;
          maxY = y;
        }
      }
    }
    for (let i = range.start; i < range.end; i++) {
      const j = i * STRIDE;
      const x = v[j] * BP_COORDINATE_CHUNK_SIZE + v[j + 1];
      if (!Number.isFinite(endX) || Math.abs(endX - x) > 0.001 || endY !== v[j + 3]) {
        flush();
        if (Number.isFinite(endX)) emit(endX, endY);
        prevX = x;
        prevY = v[j + 3];
        bin = NaN;
        sample(x, prevY);
      }
      endX = x + v[j + 2];
      endY = v[j + 4];
      sample(endX, endY);
    }
    flush();
    if (Number.isFinite(endX)) emit(endX, endY);
    if (out.length / STRIDE > start) ranges.push({ start, end: out.length / STRIDE });
  }
  return { vertices: new Float32Array(out), ranges };
}

export class SangerWaveformMesh {
  readonly container = new Container();
  private readonly instances = new PixiBuffer({
    data: new Float32Array(0),
    usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
  });
  private readonly corners = new PixiBuffer({ data: CORNERS, usage: BufferUsage.VERTEX });
  private readonly levels: Level[] = [];
  private active?: Level;
  private drawnSegments = 0;
  private readonly shader: Shader;
  private readonly signal = new Float32Array(4);
  private vertices = new Float32Array(0);
  private ranges: { start: number; end: number }[] = [];
  private source?: Read;
  private builds = 0;
  private radius = 0;
  private traceTop = 0;
  private traceHeight = 0;
  private gain = 1;

  constructor(camera: Float32Array) {
    this.shader = new Shader({
      glProgram: GlProgram.from({ name: 'sanger-waveform', vertex, fragment }),
      resources: {
        waveform: {
          uCamera: { value: camera, type: 'vec4<f32>' },
          uSignal: { value: this.signal, type: 'vec4<f32>' },
          uDark: { value: 0, type: 'f32' },
          uPixel: { value: 1, type: 'f32' },
        },
      },
    });
    this.container.eventMode = 'none';
  }

  private clearLevels() {
    for (const level of this.levels) {
      for (const { mesh } of level.blocks) {
        mesh.geometry.destroy(false);
        mesh.destroy();
      }
    }
    this.levels.length = 0;
    this.active = undefined;
  }

  private rebuild(data: Read) {
    this.clearLevels();
    const packed: number[] = [];
    const addLevel = (wave: Waveform, binWidth: number) => {
      const v = wave.vertices;
      const blockWidth = Math.max(256, binWidth * 256);
      const blocks = new Map<number, { values: number[]; left: number; right: number }>();
      for (let j = 0; j < v.length; j += STRIDE) {
        const x = v[j] * BP_COORDINATE_CHUNK_SIZE + v[j + 1];
        const key = Math.floor(x / blockWidth);
        let block = blocks.get(key);
        if (!block) blocks.set(key, (block = { values: [], left: x, right: x }));
        block.left = Math.min(block.left, x);
        block.right = Math.max(block.right, x + v[j + 2]);
        for (let k = 0; k < STRIDE; k++) block.values.push(v[j + k]);
      }
      const level: Level = { ...wave, binWidth, blocks: [] };
      for (const { values, left, right } of blocks.values()) {
        const offset = packed.length;
        for (const value of values) packed.push(value);
        const attr = (n: number, format: 'float32' | 'float32x2' | 'float32x3') => ({
          buffer: this.instances,
          instance: true,
          stride: STRIDE * 4,
          offset: (offset + n) * 4,
          format,
        });
        const count = values.length / STRIDE;
        const geometry = new Geometry({
          attributes: {
            aCorner: { buffer: this.corners, format: 'float32x2' },
            aRange: attr(0, 'float32x3'),
            aSignal: attr(3, 'float32x2'),
            aChannel: attr(5, 'float32'),
          },
          topology: 'triangle-list',
          instanceCount: count,
        });
        const mesh = new Mesh({ geometry, shader: this.shader, state: State.for2d() });
        mesh.visible = false;
        level.blocks.push({ mesh, left, right, count });
      }
      this.levels.push(level);
    };
    let wave = traceGeometry(data);
    addLevel(wave, 0);
    for (let bin = 0.25; bin <= 4096 && wave.vertices.length > 128 * STRIDE; bin *= 2) {
      const reduced = reducedWaveform(wave, bin);
      if (reduced.vertices.length > wave.vertices.length * 0.78) continue;
      addLevel(reduced, bin);
      wave = reduced;
    }
    this.instances.data = new Float32Array(packed);
    this.builds++;
  }

  private present(args: TrackPaintArgs) {
    const scale = args.pathMapper.pixelsPerBp;
    const limit = 2 / scale;
    let level = this.levels[0];
    for (const candidate of this.levels) {
      if (candidate.binWidth > limit) break;
      level = candidate;
    }
    if (level !== this.active) {
      if (this.active) for (const { mesh } of this.active.blocks) this.container.removeChild(mesh);
      for (const { mesh } of level.blocks) this.container.addChild(mesh);
      this.active = level;
      this.vertices = level.vertices;
      this.ranges = level.ranges;
    }
    const start = args.viewportBpRange.start;
    const x = args.pathMapper.bpLeftX(start);
    const left = start - (x + 2) / scale;
    const right = start + (args.viewportWidthPx - x + 2) / scale;
    let count = 0;
    for (const block of level.blocks) {
      const visible = block.left <= right && block.right >= left;
      if (block.mesh.visible !== visible) block.mesh.visible = visible;
      if (visible) count += block.count;
    }
    this.drawnSegments = count;
  }

  update(data: Read, args: TrackPaintArgs, traceTop: number, traceHeight: number) {
    if (
      this.source?.trace !== data.trace ||
      this.source.baseToColumn !== data.baseToColumn ||
      this.source.cycleLength !== data.cycleLength
    ) {
      this.rebuild(data);
    }
    this.source = data;
    this.present(args);
    const scale = args.pathMapper.pixelsPerBp;
    this.traceTop = this.signal[0] = traceTop;
    this.traceHeight = this.signal[1] = traceHeight;
    this.gain = this.signal[2] = data.gain ?? 1;
    const resolution = args.renderer?.resolution || 1;
    const stroke = sangerStroke(scale, resolution);
    this.radius = this.signal[3] = stroke.width / 2;
    this.container.alpha = stroke.alpha;
    this.shader.resources.waveform.uniforms.uDark = args.theme.mode === 'dark' ? 1 : 0;
    this.shader.resources.waveform.uniforms.uPixel = 1 / resolution;
    this.container.visible = this.drawnSegments > 0 && traceHeight > 0;
  }

  traceVisible(args: TrackPaintArgs) {
    if (
      !this.container.visible ||
      !args.container.visible ||
      args.layoutEntry.hidden ||
      args.viewportWidthPx <= 0
    )
      return false;
    const top = Math.max(0, Math.max(0, args.contentClipTopPx ?? 0) - args.containerTopPx);
    const bottom = Math.min(args.layoutEntry.height, args.viewportHeightPx - args.containerTopPx);
    if (
      bottom <= top ||
      bottom <= this.traceTop - this.radius ||
      top >= this.traceTop + this.traceHeight + this.radius
    )
      return false;
    const scale = args.pathMapper.pixelsPerBp;
    const origin = args.viewportBpRange.start;
    const x0 = args.pathMapper.bpLeftX(origin);
    const left = origin + (-this.radius - x0) / scale;
    const right = origin + (args.viewportWidthPx + this.radius - x0) / scale;
    const v = this.vertices;
    for (const range of this.ranges) {
      let lo = range.start,
        hi = range.end;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2),
          j = mid * STRIDE;
        if (v[j] * BP_COORDINATE_CHUNK_SIZE + v[j + 1] + v[j + 2] <= left) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < range.end; i++) {
        const j = i * STRIDE;
        const bp = v[j] * BP_COORDINATE_CHUNK_SIZE + v[j + 1];
        if (bp >= right) break;
        const w = v[j + 2];
        const ya = this.traceTop + this.traceHeight * (1 - Math.min(1, v[j + 3] * this.gain));
        const yb = this.traceTop + this.traceHeight * (1 - Math.min(1, v[j + 4] * this.gain));
        const a = ya + (yb - ya) * Math.max(0, (left - bp) / w);
        const b = ya + (yb - ya) * Math.min(1, (right - bp) / w);
        if (Math.max(a, b) + this.radius > top && Math.min(a, b) - this.radius < bottom)
          return true;
      }
    }
    return false;
  }

  getDiagnostics() {
    return {
      geometryBuildCount: this.builds,
      bufferUploadCount: this.builds,
      channelStrokes: this.ranges.length,
      curveSegments: this.drawnSegments,
      binWidth: this.active?.binWidth ?? 0,
    };
  }

  destroy() {
    this.clearLevels();
    this.instances.destroy();
    this.corners.destroy();
    destroyLayerShader(this.shader);
    this.container.destroy();
  }
}
