import {
  BP_COORDINATE_CHUNK_SIZE,
  bpCoordinateChunk,
  bpCoordinateDelta,
} from '../overview/bp-coordinate-packing';
import type { TrackPaintArgs } from './types';

export const readColumnProjection = `
uniform vec4 uCamera;
float readColumnX(vec2 column) {
  float delta = (column.x-uCamera.z)*${BP_COORDINATE_CHUNK_SIZE}.0 + (column.y-uCamera.w);
  return uCamera.y + delta*uCamera.x;
}`;

export function updateReadCamera(camera: Float32Array, args: TrackPaintArgs) {
  const origin = Math.floor(args.viewportBpRange.start);
  camera[0] = args.pathMapper.pixelsPerBp;
  camera[1] = args.pathMapper.bpLeftX(origin);
  camera[2] = bpCoordinateChunk(origin);
  camera[3] = bpCoordinateDelta(origin);
}
