import DataTile, { asArrayLike, asImageLike, toArray, type Data } from 'ol/DataTile';
import type Tile from 'ol/Tile';
import TileState from 'ol/TileState';
import { listen, unlistenByKey, type EventsKey } from 'ol/events';
import EventType from 'ol/events/EventType';
import { getArea, getIntersection, getWidth, wrapAndSliceX, type Extent } from 'ol/extent';
import { clamp } from 'ol/math';
import type Projection from 'ol/proj/Projection';
import { calculateSourceExtentResolution } from 'ol/reproj';
import Triangulation, { type Triangle } from 'ol/reproj/Triangulation';
import { ERROR_THRESHOLD } from 'ol/reproj/common';
import { toSize, type Size } from 'ol/size';
import DataTileSource, { type Options as DataTileOptions } from 'ol/source/DataTile';
import type LRUCache from 'ol/structs/LRUCache';
import type { TileCoord } from 'ol/tilecoord';
import type TileGrid from 'ol/tilegrid/TileGrid';
import type { Transform } from 'ol/transform';

export interface TilePixelBuffer {
  pixels: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

const rememberedPixels = new WeakMap<object, TilePixelBuffer>();
const reprojCanvasPool: HTMLCanvasElement[] = [];
const maxPooledCanvases = 32;

/** Associates raw RGBA pixels with a rendered tile image so CPU reprojection avoids `getImageData` readback. */
export function rememberTilePixels<T extends object>(image: T, pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): T {
  rememberedPixels.set(image, { pixels, width, height });
  return image;
}

/** Paints RGBA pixels onto a 2D canvas and records the buffer for zero-readback CPU reprojection. */
export function paintTileCanvas(
  pixels: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
  canvas = document.createElement('canvas'),
): HTMLCanvasElement {
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas rendering is unavailable');
  if (typeof ImageData === 'function') {
    context.putImageData(new ImageData(pixels, width, height), 0, 0);
  } else {
    const imageData = context.createImageData(width, height);
    imageData.data.set(pixels);
    context.putImageData(imageData, 0, 0);
  }
  return rememberTilePixels(canvas, pixels, width, height);
}

let webglAvailable: boolean | undefined;

function probeWebGLReprojection(): boolean {
  try {
    const canvas = typeof document !== 'undefined'
      ? document.createElement('canvas')
      : typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : undefined;
    if (!canvas) return false;
    canvas.width = 1;
    canvas.height = 1;
    const gl = canvas.getContext('webgl', { premultipliedAlpha: false, antialias: false }) as WebGLRenderingContext | null;
    if (!gl || typeof gl.createFramebuffer !== 'function' || gl.isContextLost()) return false;
    if (!((gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) > 0)) return false;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) return false;
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch {
    return false;
  }
}

/** True when the environment provides a functional WebGL 1 offscreen RGBA framebuffer for `ol/reproj/DataTile`. */
export function hasWebGLReprojection(): boolean {
  return webglAvailable ??= probeWebGLReprojection();
}

/** Overrides or resets the cached WebGL reprojection probe (for tests). */
export function setWebGLReprojectionForTest(available?: boolean): void {
  webglAvailable = available;
}

export interface CpuReprojSourceInput {
  col: number;
  row: number;
  offset: number;
  width: number;
  height: number;
  data: Uint8ClampedArray | Float32Array;
}

export interface CpuReprojRasterOptions {
  outWidth: number;
  outHeight: number;
  targetExtent: Extent;
  triangles: readonly Triangle[];
  sourceOrigin: readonly [number, number];
  sourceTileSpan: readonly [number, number];
  clipExtent?: Extent | undefined;
  gutter: number;
  bandCount: number;
  hasAlpha: boolean;
  interpolate: boolean;
  sources: readonly CpuReprojSourceInput[];
}

interface LoadedSliceTile {
  width: number;
  height: number;
  data: Uint8ClampedArray | Float32Array;
  pixels32?: Uint32Array;
}

interface WorldSlice {
  originX: number;
  originY: number;
  scaleGx: number;
  scaleGy: number;
  contentW: number;
  contentH: number;
  minCol: number;
  maxCol: number;
  minRow: number;
  maxRow: number;
  cols: number;
  rows: number;
  clipMinGx: number;
  clipMaxGx: number;
  clipMinGy: number;
  clipMaxGy: number;
  minSampleX: number;
  maxSampleX: number;
  minSampleY: number;
  maxSampleY: number;
  grid: (LoadedSliceTile | undefined)[];
}

interface HalfPlaneEdge {
  /** Canonical top endpoint (`vt < vb`) so shared edges evaluate identically in adjacent triangles. */
  ut: number;
  vt: number;
  invSlope: number;
  isLeft: boolean;
}

/**
 * Software rasterizer matching OpenLayers' `ol/reproj/DataTile` + `glreproj`: maps each triangle of `Triangulation`
 * into the target buffer with top-left fill rules (no seams or double-draws on shared edges).
 */
export function reprojectTileDataCpu(options: CpuReprojRasterOptions): Uint8ClampedArray<ArrayBuffer> | Float32Array<ArrayBuffer> {
  const {
    outWidth, outHeight, targetExtent, triangles, sourceOrigin, sourceTileSpan,
    clipExtent, gutter, bandCount, hasAlpha, interpolate, sources,
  } = options;
  const first = sources[0];
  const isFloat = first?.data instanceof Float32Array;
  const outBandCount = hasAlpha ? bandCount : bandCount + 1;
  const outLength = outWidth * outHeight * outBandCount;
  const output = isFloat ? new Float32Array(outLength) : new Uint8ClampedArray(outLength);
  if (!first || outWidth <= 0 || outHeight <= 0 || !triangles.length) return output;

  const contentW = first.width - 2 * gutter;
  const contentH = first.height - 2 * gutter;
  const [tileSpanX, tileSpanY] = sourceTileSpan;
  if (contentW <= 0 || contentH <= 0 || !(tileSpanX > 0) || !(tileSpanY > 0)) return output;

  const isRgba8 = !isFloat && bandCount === 4 && hasAlpha;
  const byOffset = new Map<number, CpuReprojSourceInput[]>();
  for (const src of sources) {
    let list = byOffset.get(src.offset);
    if (!list) byOffset.set(src.offset, list = []);
    list.push(src);
  }

  const slices: WorldSlice[] = [];
  for (const [offset, group] of byOffset) {
    let minCol = Infinity, maxCol = -Infinity, minRow = Infinity, maxRow = -Infinity;
    for (const src of group) {
      if (src.col < minCol) minCol = src.col;
      if (src.col > maxCol) maxCol = src.col;
      if (src.row < minRow) minRow = src.row;
      if (src.row > maxRow) maxRow = src.row;
    }
    const cols = maxCol - minCol + 1;
    const rows = maxRow - minRow + 1;
    const grid = new Array<LoadedSliceTile | undefined>(cols * rows);
    for (const src of group) {
      if (src.width - 2 * gutter !== contentW || src.height - 2 * gutter !== contentH) continue;
      const pixels32 = isRgba8
        ? new Uint32Array(src.data.buffer, src.data.byteOffset, src.width * src.height)
        : undefined;
      grid[(src.row - minRow) * cols + (src.col - minCol)] = { width: src.width, height: src.height, data: src.data, pixels32 };
    }
    const originX = sourceOrigin[0] + offset;
    const originY = sourceOrigin[1];
    const scaleGx = contentW / tileSpanX;
    const scaleGy = contentH / tileSpanY;
    const clipMinGx = clipExtent ? (clipExtent[0]! + offset - originX) * scaleGx : minCol * contentW;
    const clipMaxGx = clipExtent ? (clipExtent[2]! + offset - originX) * scaleGx : (maxCol + 1) * contentW;
    const clipMinGy = clipExtent ? (originY - clipExtent[3]!) * scaleGy : minRow * contentH;
    const clipMaxGy = clipExtent ? (originY - clipExtent[1]!) * scaleGy : (maxRow + 1) * contentH;
    slices.push({
      originX, originY, scaleGx, scaleGy, contentW, contentH,
      minCol, maxCol, minRow, maxRow, cols, rows,
      clipMinGx, clipMaxGx, clipMinGy, clipMaxGy,
      minSampleX: clipExtent ? Math.floor(clipMinGx) : minCol * contentW,
      maxSampleX: clipExtent ? Math.ceil(clipMaxGx) - 1 : (maxCol + 1) * contentW - 1,
      minSampleY: clipExtent ? Math.floor(clipMinGy) : minRow * contentH,
      maxSampleY: clipExtent ? Math.ceil(clipMaxGy) - 1 : (maxRow + 1) * contentH - 1,
      grid,
    });
  }

  const targetMinX = targetExtent[0]!;
  const targetMaxY = targetExtent[3]!;
  const targetSpanX = targetExtent[2]! - targetMinX;
  const targetSpanY = targetMaxY - targetExtent[1]!;
  if (!(targetSpanX > 0) || !(targetSpanY > 0)) return output;
  const scaleU = outWidth / targetSpanX;
  const scaleV = outHeight / targetSpanY;

  const out32 = isRgba8 ? new Uint32Array(output.buffer, output.byteOffset, outWidth * outHeight) : undefined;
  const fastSingleRgbaNearest = isRgba8 && !interpolate && slices.length === 1;
  const singleSlice = slices[0]!;
  const coverageBand = hasAlpha ? -1 : bandCount;
  const opaque = isFloat ? 1 : 255;

  const scratch0 = new Float64Array(outBandCount);
  const scratch1 = new Float64Array(outBandCount);
  const scratch2 = new Float64Array(outBandCount);
  const scratch3 = new Float64Array(outBandCount);

  const readDiscreteSample = (slice: WorldSlice, ix: number, iy: number, dest: Float64Array): boolean => {
    const tileCol = Math.floor(ix / slice.contentW) - slice.minCol;
    const tileRow = Math.floor(iy / slice.contentH) - slice.minRow;
    if (tileCol < 0 || tileCol >= slice.cols || tileRow < 0 || tileRow >= slice.rows) {
      dest.fill(0);
      return false;
    }
    const tile = slice.grid[tileRow * slice.cols + tileCol];
    if (!tile) {
      dest.fill(0);
      return false;
    }
    const localX = ix - (tileCol + slice.minCol) * slice.contentW + gutter;
    const localY = iy - (tileRow + slice.minRow) * slice.contentH + gutter;
    const base = (localY * tile.width + localX) * bandCount;
    for (let c = 0; c < bandCount; c++) dest[c] = tile.data[base + c]!;
    if (coverageBand >= 0) dest[coverageBand] = opaque;
    return true;
  };

  const readSampleAcrossSlices = (primary: WorldSlice, nx: number, ny: number, dest: Float64Array) => {
    const clampedY = clamp(ny, primary.minSampleY, primary.maxSampleY);
    if (slices.length === 1 || (nx >= primary.minSampleX && nx <= primary.maxSampleX)) {
      const clampedX = clamp(nx, primary.minSampleX, primary.maxSampleX);
      readDiscreteSample(primary, clampedX, clampedY, dest);
      return;
    }
    const sampleSx = primary.originX + (nx + 0.5) / primary.scaleGx;
    const sampleSy = primary.originY - (clampedY + 0.5) / primary.scaleGy;
    for (const other of slices) {
      const gx = (sampleSx - other.originX) * other.scaleGx;
      const gy = (other.originY - sampleSy) * other.scaleGy;
      if (gx >= other.clipMinGx && gx <= other.clipMaxGx && gy >= other.clipMinGy && gy <= other.clipMaxGy) {
        const ix = clamp(Math.floor(gx), other.minSampleX, other.maxSampleX);
        const iy = clamp(Math.floor(gy), other.minSampleY, other.maxSampleY);
        if (readDiscreteSample(other, ix, iy, dest)) return;
      }
    }
    readDiscreteSample(primary, clamp(nx, primary.minSampleX, primary.maxSampleX), clampedY, dest);
  };

  const edges: HalfPlaneEdge[] = [];

  for (const triangle of triangles) {
    const t0 = triangle.target[0]!, t1 = triangle.target[1]!, t2 = triangle.target[2]!;
    const s0 = triangle.source[0]!, s1 = triangle.source[1]!, s2 = triangle.source[2]!;
    const u0 = (t0[0]! - targetMinX) * scaleU, v0 = (targetMaxY - t0[1]!) * scaleV;
    let u1 = (t1[0]! - targetMinX) * scaleU, v1 = (targetMaxY - t1[1]!) * scaleV;
    let u2 = (t2[0]! - targetMinX) * scaleU, v2 = (targetMaxY - t2[1]!) * scaleV;
    const sx0 = s0[0]!, sy0 = s0[1]!;
    let sx1 = s1[0]!, sy1 = s1[1]!;
    let sx2 = s2[0]!, sy2 = s2[1]!;
    if (!Number.isFinite(u0) || !Number.isFinite(v0) || !Number.isFinite(u1) || !Number.isFinite(v1) || !Number.isFinite(u2) || !Number.isFinite(v2)
      || !Number.isFinite(sx0) || !Number.isFinite(sy0) || !Number.isFinite(sx1) || !Number.isFinite(sy1) || !Number.isFinite(sx2) || !Number.isFinite(sy2)) {
      continue;
    }

    let det = (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0);
    if (Math.abs(det) < 1e-9) continue;
    if (det < 0) {
      [u1, u2] = [u2, u1];
      [v1, v2] = [v2, v1];
      [sx1, sx2] = [sx2, sx1];
      [sy1, sy2] = [sy2, sy1];
      det = -det;
    }

    const minV = Math.min(v0, v1, v2);
    const maxV = Math.max(v0, v1, v2);
    let rowStart = Math.max(0, Math.ceil(minV - 0.5));
    let rowEnd = Math.min(outHeight, Math.floor(maxV - 0.5) + 1);

    edges.length = 0;
    const addEdge = (ua: number, va: number, ub: number, vb: number) => {
      if (va === vb) {
        const threshold = Math.ceil(va - 0.5);
        if (ub > ua) rowStart = Math.max(rowStart, threshold);
        else rowEnd = Math.min(rowEnd, threshold);
      } else if (va < vb) {
        edges.push({ ut: ua, vt: va, invSlope: (ub - ua) / (vb - va), isLeft: false });
      } else {
        edges.push({ ut: ub, vt: vb, invSlope: (ua - ub) / (va - vb), isLeft: true });
      }
    };
    addEdge(u0, v0, u1, v1);
    addEdge(u1, v1, u2, v2);
    addEdge(u2, v2, u0, v0);
    if (rowStart >= rowEnd) continue;

    const invDet = 1 / det;
    const du1 = u1 - u0, dv1 = v1 - v0, du2 = u2 - u0, dv2 = v2 - v0;
    const dsx1 = sx1 - sx0, dsx2 = sx2 - sx0;
    const dsy1 = sy1 - sy0, dsy2 = sy2 - sy0;
    const dsxDu = (dsx1 * dv2 - dsx2 * dv1) * invDet;
    const dsxDv = (du1 * dsx2 - du2 * dsx1) * invDet;
    const dsyDu = (dsy1 * dv2 - dsy2 * dv1) * invDet;
    const dsyDv = (du1 * dsy2 - du2 * dsy1) * invDet;

    if (fastSingleRgbaNearest) {
      const {
        originX, originY, scaleGx, scaleGy, contentW: cw, contentH: ch,
        minCol, minRow, cols, rows, clipMinGx, clipMaxGx, clipMinGy, clipMaxGy, grid,
      } = singleSlice;
      const gx0 = (sx0 - originX) * scaleGx;
      const gy0 = (originY - sy0) * scaleGy;
      const dgxDu = dsxDu * scaleGx;
      const dgxDv = dsxDv * scaleGx;
      const dgyDu = -dsyDu * scaleGy;
      const dgyDv = -dsyDv * scaleGy;

      for (let row = rowStart; row < rowEnd; row++) {
        const v = row + 0.5;
        let colStart = 0;
        let colEnd = outWidth;
        for (let e = 0; e < edges.length; e++) {
          const edge = edges[e]!;
          const bound = Math.ceil(edge.ut + edge.invSlope * (v - edge.vt) - 0.5);
          if (edge.isLeft) { if (bound > colStart) colStart = bound; }
          else if (bound < colEnd) colEnd = bound;
        }
        if (colStart >= colEnd) continue;

        const dv = v - v0;
        const duStart = colStart + 0.5 - u0;
        let gx = gx0 + dgxDu * duStart + dgxDv * dv;
        let gy = gy0 + dgyDu * duStart + dgyDv * dv;
        let outIdx = row * outWidth + colStart;
        for (let col = colStart; col < colEnd; col++, outIdx++, gx += dgxDu, gy += dgyDu) {
          if (gx < clipMinGx || gx > clipMaxGx || gy < clipMinGy || gy > clipMaxGy) continue;
          const ix = gx === clipMaxGx && gx > clipMinGx ? Math.ceil(gx) - 1 : Math.floor(gx);
          const iy = gy === clipMaxGy && gy > clipMinGy ? Math.ceil(gy) - 1 : Math.floor(gy);
          const tileCol = Math.floor(ix / cw) - minCol;
          const tileRow = Math.floor(iy / ch) - minRow;
          if (tileCol < 0 || tileCol >= cols || tileRow < 0 || tileRow >= rows) continue;
          const tile = grid[tileRow * cols + tileCol];
          if (!tile) continue;
          const localX = ix - (tileCol + minCol) * cw + gutter;
          const localY = iy - (tileRow + minRow) * ch + gutter;
          out32![outIdx] = tile.pixels32![localY * tile.width + localX]!;
        }
      }
      continue;
    }

    for (let row = rowStart; row < rowEnd; row++) {
      const v = row + 0.5;
      let colStart = 0;
      let colEnd = outWidth;
      for (let e = 0; e < edges.length; e++) {
        const edge = edges[e]!;
        const bound = Math.ceil(edge.ut + edge.invSlope * (v - edge.vt) - 0.5);
        if (edge.isLeft) { if (bound > colStart) colStart = bound; }
        else if (bound < colEnd) colEnd = bound;
      }
      if (colStart >= colEnd) continue;

      const dv = v - v0;
      const duStart = colStart + 0.5 - u0;
      let sx = sx0 + dsxDu * duStart + dsxDv * dv;
      let sy = sy0 + dsyDu * duStart + dsyDv * dv;
      let outBase = (row * outWidth + colStart) * outBandCount;

      for (let col = colStart; col < colEnd; col++, outBase += outBandCount, sx += dsxDu, sy += dsyDu) {
        for (let s = 0; s < slices.length; s++) {
          const slice = slices[s]!;
          const gx = (sx - slice.originX) * slice.scaleGx;
          const gy = (slice.originY - sy) * slice.scaleGy;
          if (gx < slice.clipMinGx || gx > slice.clipMaxGx || gy < slice.clipMinGy || gy > slice.clipMaxGy) continue;
          if (!interpolate) {
            const ix = gx === slice.clipMaxGx && gx > slice.clipMinGx ? Math.ceil(gx) - 1 : Math.floor(gx);
            const iy = gy === slice.clipMaxGy && gy > slice.clipMinGy ? Math.ceil(gy) - 1 : Math.floor(gy);
            if (!readDiscreteSample(slice, ix, iy, scratch0)) continue;
            for (let c = 0; c < outBandCount; c++) output[outBase + c] = scratch0[c]!;
            break;
          }
          const fx = gx - 0.5;
          const fy = gy - 0.5;
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          const tx = fx - x0;
          const ty = fy - y0;
          readSampleAcrossSlices(slice, x0, y0, scratch0);
          readSampleAcrossSlices(slice, x0 + 1, y0, scratch1);
          readSampleAcrossSlices(slice, x0, y0 + 1, scratch2);
          readSampleAcrossSlices(slice, x0 + 1, y0 + 1, scratch3);
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;
          const alphaBand = outBandCount === 2 || outBandCount === 4 ? outBandCount - 1 : -1;
          if (alphaBand >= 0) {
            const a00 = scratch0[alphaBand]! * w00;
            const a10 = scratch1[alphaBand]! * w10;
            const a01 = scratch2[alphaBand]! * w01;
            const a11 = scratch3[alphaBand]! * w11;
            const aSum = a00 + a10 + a01 + a11;
            if (aSum > 0) {
              for (let c = 0; c < alphaBand; c++) {
                const value = (scratch0[c]! * a00 + scratch1[c]! * a10 + scratch2[c]! * a01 + scratch3[c]! * a11) / aSum;
                output[outBase + c] = isFloat ? value : Math.round(value);
              }
              output[outBase + alphaBand] = isFloat ? aSum : Math.round(aSum);
            }
          } else {
            for (let c = 0; c < outBandCount; c++) {
              const value = scratch0[c]! * w00 + scratch1[c]! * w10 + scratch2[c]! * w01 + scratch3[c]! * w11;
              output[outBase + c] = isFloat ? value : Math.round(value);
            }
          }
          break;
        }
      }
    }
  }

  return output;
}

interface CpuReprojTileOptions {
  sourceProj: Projection;
  sourceTileGrid: TileGrid;
  targetProj: Projection;
  targetTileGrid: TileGrid;
  tileCoord: TileCoord;
  wrappedTileCoord?: TileCoord | null;
  pixelRatio: number;
  gutter: number;
  bandCount: number;
  hasAlpha: boolean;
  interpolate?: boolean;
  transition?: number;
  errorThreshold?: number;
  transformMatrix?: Transform | null;
  getTileFunction: (z: number, x: number, y: number, pixelRatio: number) => DataTile | null;
  onError?: (message: string) => void;
}

interface SourceTileRef {
  tile: DataTile;
  offset: number;
}

class CpuReprojDataTile extends DataTile {
  readonly #pixelRatio: number;
  readonly #gutter: number;
  readonly #bandCount: number;
  readonly #hasAlpha: boolean;
  readonly #sourceTileGrid: TileGrid;
  readonly #targetTileGrid: TileGrid;
  readonly #wrappedTileCoord: TileCoord;
  readonly #clipExtent: Extent | undefined;
  readonly #onError: ((message: string) => void) | undefined;
  #triangulation: Triangulation | undefined;
  #sourceZ = 0;
  #sourceTiles: SourceTileRef[] = [];
  #sourceListenerKeys: EventsKey[] | null = null;
  #reprojData: Data | null = null;
  #reprojError: Error | null = null;
  #reprojSize: Size | undefined;
  #canvas: HTMLCanvasElement | null = null;
  #disposed = false;

  constructor(options: CpuReprojTileOptions) {
    super({
      tileCoord: options.tileCoord,
      loader: () => Promise.resolve(new Uint8ClampedArray(4)),
      interpolate: options.interpolate,
      transition: options.transition,
    });
    this.#pixelRatio = options.pixelRatio;
    this.#gutter = options.gutter;
    this.#bandCount = options.bandCount;
    this.#hasAlpha = options.hasAlpha;
    this.#sourceTileGrid = options.sourceTileGrid;
    this.#targetTileGrid = options.targetTileGrid;
    this.#wrappedTileCoord = options.wrappedTileCoord ?? options.tileCoord;
    this.#onError = options.onError;

    const sourceProj = options.sourceProj;
    const sourceProjExtent = sourceProj.getExtent();
    const sourceTileGridExtent = options.sourceTileGrid.getExtent();
    this.#clipExtent = sourceProj.canWrapX()
      ? (sourceTileGridExtent && sourceProjExtent ? getIntersection(sourceProjExtent, sourceTileGridExtent) : sourceProjExtent ?? undefined)
      : sourceTileGridExtent ?? undefined;

    const targetExtent = this.#targetTileGrid.getTileCoordExtent(this.#wrappedTileCoord);
    const maxTargetExtent = this.#targetTileGrid.getExtent();
    let maxSourceExtent = sourceTileGridExtent ?? undefined;
    const limitedTargetExtent = maxTargetExtent ? getIntersection(targetExtent, maxTargetExtent) : targetExtent;
    if (getArea(limitedTargetExtent) === 0) {
      this.state = TileState.EMPTY;
      return;
    }
    if (sourceProjExtent) {
      maxSourceExtent = maxSourceExtent ? getIntersection(maxSourceExtent, sourceProjExtent) : sourceProjExtent;
    }

    const targetResolution = this.#targetTileGrid.getResolution(this.#wrappedTileCoord[0]);
    const sourceResolution = calculateSourceExtentResolution(sourceProj, options.targetProj, limitedTargetExtent, targetResolution);
    if (!Number.isFinite(sourceResolution) || sourceResolution <= 0) {
      this.state = TileState.EMPTY;
      return;
    }

    const errorThreshold = options.errorThreshold ?? ERROR_THRESHOLD;
    const triangulation = new Triangulation(
      sourceProj,
      options.targetProj,
      limitedTargetExtent,
      maxSourceExtent!,
      sourceResolution * errorThreshold,
      targetResolution,
      options.transformMatrix ?? undefined,
    );
    if (triangulation.getTriangles().length === 0) {
      this.state = TileState.EMPTY;
      return;
    }
    this.#triangulation = triangulation;

    this.#sourceZ = this.#sourceTileGrid.getZForResolution(sourceResolution);
    let sourceExtent = triangulation.calculateSourceExtent();
    if (maxSourceExtent) {
      if (sourceProj.canWrapX()) {
        sourceExtent[1] = clamp(sourceExtent[1]!, maxSourceExtent[1]!, maxSourceExtent[3]!);
        sourceExtent[3] = clamp(sourceExtent[3]!, maxSourceExtent[1]!, maxSourceExtent[3]!);
      } else {
        sourceExtent = getIntersection(sourceExtent, maxSourceExtent);
      }
    }
    if (!getArea(sourceExtent)) {
      this.state = TileState.EMPTY;
      return;
    }

    let worldWidth = 0;
    let worldsAway = 0;
    if (sourceProj.canWrapX() && sourceProjExtent) {
      worldWidth = getWidth(sourceProjExtent);
      worldsAway = Math.floor((sourceExtent[0]! - sourceProjExtent[0]!) / worldWidth);
    }
    for (const extent of wrapAndSliceX(sourceExtent.slice(), sourceProj, true)) {
      const sourceRange = this.#sourceTileGrid.getTileRangeForExtentAndZ(extent, this.#sourceZ);
      const offset = worldsAway * worldWidth;
      for (let srcX = sourceRange.minX; srcX <= sourceRange.maxX; srcX++) {
        for (let srcY = sourceRange.minY; srcY <= sourceRange.maxY; srcY++) {
          const tile = options.getTileFunction(this.#sourceZ, srcX, srcY, this.#pixelRatio);
          if (tile) this.#sourceTiles.push({ tile, offset });
        }
      }
      worldsAway++;
    }
    if (this.#sourceTiles.length === 0) this.state = TileState.EMPTY;
  }

  override getSize(): Size {
    return this.#reprojSize ?? super.getSize();
  }

  override getData(): Data {
    return this.#reprojData!;
  }

  override getError(): Error {
    return this.#reprojError!;
  }

  #unlistenSources() {
    if (!this.#sourceListenerKeys) return;
    this.#sourceListenerKeys.forEach(unlistenByKey);
    this.#sourceListenerKeys = null;
  }

  #reproject() {
    if (this.#disposed || this.state === TileState.EMPTY) return;
    try {
      const inputs: CpuReprojSourceInput[] = [];
      let imageLike = false;
      let fromRemembered = false;
      let sawError = false;
      for (const { tile, offset } of this.#sourceTiles) {
        const state = tile.getState();
        if (state === TileState.ERROR) {
          sawError = true;
          continue;
        }
        if (state !== TileState.LOADED) continue;
        const raw = tile.getData();
        if (!raw) continue;
        const remembered = typeof raw === 'object' ? rememberedPixels.get(raw) : undefined;
        if (remembered) {
          imageLike = true;
          fromRemembered = true;
          inputs.push({
            col: tile.tileCoord[1],
            row: tile.tileCoord[2],
            offset,
            width: remembered.width,
            height: remembered.height,
            data: remembered.pixels,
          });
          continue;
        }
        const arrayData = asArrayLike(raw);
        if (arrayData) {
          const size = tile.getSize();
          const width = size[0] + 2 * this.#gutter;
          const height = size[1] + 2 * this.#gutter;
          const data = arrayData instanceof Float32Array
            ? new Float32Array(arrayData.buffer, arrayData.byteOffset, arrayData.byteLength / 4)
            : new Uint8ClampedArray(arrayData.buffer, arrayData.byteOffset, arrayData.byteLength);
          inputs.push({ col: tile.tileCoord[1], row: tile.tileCoord[2], offset, width, height, data });
          continue;
        }
        const image = asImageLike(raw);
        if (image) {
          imageLike = true;
          inputs.push({
            col: tile.tileCoord[1],
            row: tile.tileCoord[2],
            offset,
            width: image.width,
            height: image.height,
            data: toArray(image),
          });
        }
      }
      this.#sourceTiles.length = 0;

      if (inputs.length === 0) {
        this.state = sawError ? TileState.ERROR : TileState.EMPTY;
        this.changed();
        return;
      }

      const z = this.#wrappedTileCoord[0];
      const targetSize = toSize(this.#targetTileGrid.getTileSize(z));
      const outWidth = Math.max(1, Math.round(targetSize[0] * this.#pixelRatio));
      const outHeight = Math.max(1, Math.round(targetSize[1] * this.#pixelRatio));
      const sourceResolution = this.#sourceTileGrid.getResolution(this.#sourceZ);
      const sourceGridSize = toSize(this.#sourceTileGrid.getTileSize(this.#sourceZ));
      const origin = this.#sourceTileGrid.getOrigin(this.#sourceZ);
      const pixels = reprojectTileDataCpu({
        outWidth,
        outHeight,
        targetExtent: this.#targetTileGrid.getTileCoordExtent(this.#wrappedTileCoord),
        triangles: this.#triangulation!.getTriangles(),
        sourceOrigin: [origin[0]!, origin[1]!],
        sourceTileSpan: [sourceGridSize[0] * sourceResolution, sourceGridSize[1] * sourceResolution],
        clipExtent: this.#clipExtent,
        gutter: fromRemembered ? 0 : this.#gutter,
        bandCount: imageLike ? 4 : this.#bandCount,
        hasAlpha: imageLike ? true : this.#hasAlpha,
        interpolate: this.interpolate,
        sources: inputs,
      });

      if (imageLike && pixels instanceof Uint8ClampedArray) {
        const pooled = reprojCanvasPool.pop();
        const canvas = paintTileCanvas(pixels, outWidth, outHeight, pooled);
        this.#canvas = canvas;
        this.#reprojData = canvas;
      } else {
        this.#reprojData = pixels;
      }
      this.#reprojSize = [outWidth, outHeight];
      this.state = TileState.LOADED;
      this.changed();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.#reprojError = err;
      this.#onError?.(err.message);
      this.state = TileState.ERROR;
      this.changed();
    }
  }

  override load(): void {
    if (this.state !== TileState.IDLE && this.state !== TileState.ERROR) return;
    this.state = TileState.LOADING;
    this.changed();

    let leftToLoad = 0;
    this.#sourceListenerKeys = [];
    for (const { tile } of this.#sourceTiles) {
      const state = tile.getState();
      if (state !== TileState.IDLE && state !== TileState.LOADING) continue;
      leftToLoad++;
      const key = listen(tile, EventType.CHANGE, () => {
        const next = tile.getState();
        if (next === TileState.LOADED || next === TileState.ERROR || next === TileState.EMPTY) {
          unlistenByKey(key);
          if (--leftToLoad === 0) {
            this.#unlistenSources();
            this.#reproject();
          }
        }
      });
      this.#sourceListenerKeys.push(key);
    }

    if (leftToLoad === 0) {
      this.#unlistenSources();
      queueMicrotask(() => this.#reproject());
    } else {
      for (const { tile } of this.#sourceTiles) {
        if (tile.getState() === TileState.IDLE) tile.load();
      }
    }
  }

  override release(): void {
    this.#disposed = true;
    this.#unlistenSources();
    this.#sourceTiles.length = 0;
    if (this.#canvas) {
      rememberedPixels.delete(this.#canvas);
      this.#canvas.width = 1;
      this.#canvas.height = 1;
      if (reprojCanvasPool.length < maxPooledCanvases) reprojCanvasPool.push(this.#canvas);
      this.#canvas = null;
    }
    this.#reprojData = null;
    super.release();
  }
}

export interface CpuFallbackDataTileOptions extends DataTileOptions {
  onError?: (message: string) => void;
}

/**
 * `DataTileSource` that falls back from OpenLayers' WebGL `ReprojDataTile` to CPU triangle rasterization when WebGL is
 * disabled or unavailable.
 */
export class CpuFallbackDataTileSource extends DataTileSource {
  readonly #gutter: number;
  readonly #onError: ((message: string) => void) | undefined;

  constructor(options: CpuFallbackDataTileOptions) {
    const { onError, ...rest } = options;
    super(rest);
    this.#gutter = options.gutter ?? 0;
    this.#onError = onError;
  }

  override getReprojTile_(
    z: number,
    x: number,
    y: number,
    targetProj: Projection,
    sourceProj: Projection,
    tileCache?: LRUCache<Tile>,
  ): DataTile {
    if (hasWebGLReprojection()) return super.getReprojTile_(z, x, y, targetProj, sourceProj, tileCache);
    const sourceTileGrid = this.tileGrid ?? this.getTileGridForProjection(sourceProj ?? targetProj);
    const targetTileGrid = this.getTileGridForProjection(targetProj);
    const tileCoord: TileCoord = [z, x, y];
    const wrappedTileCoord = this.getTileCoordForTileUrlFunction(tileCoord, targetProj);
    const tile = new CpuReprojDataTile({
      sourceProj: sourceProj ?? targetProj,
      sourceTileGrid,
      targetProj,
      targetTileGrid,
      tileCoord,
      wrappedTileCoord,
      pixelRatio: 1,
      gutter: this.#gutter,
      bandCount: this.bandCount,
      hasAlpha: this.hasAlpha,
      getTileFunction: (srcZ, srcX, srcY, pixelRatio) => this.getTile(srcZ, srcX, srcY, pixelRatio, undefined, tileCache),
      transformMatrix: this.transformMatrix,
      onError: this.#onError,
      ...this.tileOptions,
    });
    tile.key = this.getKey();
    return tile;
  }
}
