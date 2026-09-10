import type { GridGeometry } from '@observatory/data/ndarray';

export interface RasterImage {
  /** RGBA pixels, row 0 = north. */
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  /** Symmetric colour range `[-max, max]` actually used. */
  range: readonly [number, number];
}

/** Robust symmetric range: the given quantile of finite |v| (outliers saturate), or 0 when all masked. */
export function symmetricRange(values: ArrayLike<number>, quantile = 0.98): number {
  const magnitudes: number[] = [];
  for (let index = 0; index < values.length; index++) {
    const magnitude = Math.abs(values[index]!);
    if (Number.isFinite(magnitude)) magnitudes.push(magnitude);
  }
  if (!magnitudes.length) return 0;
  magnitudes.sort((a, b) => a - b);
  return magnitudes[Math.min(magnitudes.length - 1, Math.floor(quantile * (magnitudes.length - 1)))]!;
}

/** Diverging blue (negative) → white (0) → red (positive), `t` in [-1, 1]. */
export function divergingColor(t: number): [number, number, number] {
  const clamped = Math.max(-1, Math.min(1, t));
  const weight = Math.abs(clamped);
  const [r, g, b] = clamped < 0 ? [33, 102, 172] : [178, 24, 43];
  return [Math.round(255 + (r - 255) * weight), Math.round(255 + (g - 255) * weight), Math.round(255 + (b - 255) * weight)];
}

/**
 * Colour-maps a 2-D grid to north-up RGBA pixels. Non-finite cells become transparent.
 * `values` is the flat row-major buffer whose only non-trivial axes are `geometry.yAxis`/`xAxis`.
 */
export function gridToRgba(values: ArrayLike<number>, geometry: GridGeometry, max = symmetricRange(values)): RasterImage {
  const { width, height, flipY } = geometry;
  const xInner = geometry.xAxis > geometry.yAxis;
  const data = new Uint8ClampedArray(width * height * 4);
  const scale = max > 0 ? 1 / max : 0;
  for (let row = 0; row < height; row++) {
    const sourceRow = flipY ? height - 1 - row : row;
    for (let col = 0; col < width; col++) {
      const sourceIndex = xInner ? sourceRow * width + col : col * height + sourceRow;
      const value = values[sourceIndex]!;
      if (!Number.isFinite(value)) continue;
      const [r, g, b] = divergingColor(value * scale);
      const offset = (row * width + col) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 230;
    }
  }
  return { data, width, height, range: [-max, max] };
}

/** Encodes RGBA pixels as a PNG data URL via a canvas. */
export function rasterDataUrl(image: RasterImage): string {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is unavailable');
  context.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  return canvas.toDataURL('image/png');
}
