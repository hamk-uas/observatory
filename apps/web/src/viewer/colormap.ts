import type { GridGeometry } from '@observatory/data/ndarray';

export interface RasterImage {
  /** RGBA pixels, row 0 = north. */
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  /** Standardized symmetric colour range `[-max, max]`; values outside it get the clip colours. */
  range: readonly [number, number];
}

/** Fixed half-range of the flux scale in mol/m²/a, so a colour means the same value in every year. */
export const fluxColorMax = 15;

/**
 * Off-ramp colours for cells that reach or exceed the fixed range. Cyan and amber sit off the
 * blue-white-red axis and stay distinguishable under common colour-vision deficiencies.
 */
export const clipColor: { below: readonly [number, number, number]; above: readonly [number, number, number] } = {
  below: [0, 224, 224],
  above: [255, 214, 0],
};

/** Diverging blue (negative) → white (0) → red (positive), `t` in [-1, 1]. */
export function divergingColor(t: number): [number, number, number] {
  const clamped = Math.max(-1, Math.min(1, t));
  const weight = Math.abs(clamped);
  const [r, g, b] = clamped < 0 ? [33, 102, 172] : [178, 24, 43];
  return [Math.round(255 + (r - 255) * weight), Math.round(255 + (g - 255) * weight), Math.round(255 + (b - 255) * weight)];
}

/** Diverging ramp inside `±max`; clip colours once a value reaches or passes either end. */
export function scaleColor(value: number, max = fluxColorMax): readonly [number, number, number] {
  if (value <= -max) return clipColor.below;
  if (value >= max) return clipColor.above;
  return divergingColor(value / max);
}

/**
 * Colour-maps a 2-D grid to north-up RGBA pixels. Non-finite cells become transparent.
 * `values` is the flat row-major buffer whose only non-trivial axes are `geometry.yAxis`/`xAxis`.
 */
export function gridToRgba(values: ArrayLike<number>, geometry: GridGeometry, max = fluxColorMax): RasterImage {
  const { width, height, flipY } = geometry;
  const xInner = geometry.xAxis > geometry.yAxis;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    const sourceRow = flipY ? height - 1 - row : row;
    for (let col = 0; col < width; col++) {
      const sourceIndex = xInner ? sourceRow * width + col : col * height + sourceRow;
      const value = values[sourceIndex]!;
      if (!Number.isFinite(value)) continue;
      const [r, g, b] = scaleColor(value, max);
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
