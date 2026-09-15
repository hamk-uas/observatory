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
 * blue-grey-red axis and stay distinguishable under common colour-vision deficiencies. They are
 * deliberately much lighter than the ramp, so clipped cells read as off-scale rather than extreme.
 */
export const clipColor: { below: readonly [number, number, number]; above: readonly [number, number, number] } = {
  below: [0, 224, 224],
  above: [255, 214, 0],
};

export type Rgb = readonly [number, number, number];

/** Ramp colours at `t = -1`, `t = 0` and `t = +1`. */
export interface RampAnchors {
  below: Rgb;
  centre: Rgb;
  above: Rgb;
}

/**
 * Freely adjustable ramp anchors. Gamut mapping only lowers chroma, so the lightness profile these
 * three describe is what the ramp shows: equal lightness stays isoluminant, unequal ramps lightness.
 */
export const rampAnchor: RampAnchors = {
  below: [0, 0, 200],
  centre: [220, 220, 220],
  above: [200, 0, 0],
};

interface Oklab { l: number; a: number; b: number }

function toLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function toSrgb(channel: number): number {
  const value = channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, value)) * 255);
}

/** Oklab rather than CIELAB, whose hue lines bend toward purple near blue and violet-shift the ramp. */
function rgbToOklab([r, g, b]: Rgb): Oklab {
  const [red, green, blue] = [toLinear(r), toLinear(g), toLinear(b)];
  const long = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue);
  const medium = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue);
  const short = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue);
  return {
    l: 0.2104542553 * long + 0.7936177850 * medium - 0.0040720468 * short,
    a: 1.9779984951 * long - 2.4285922050 * medium + 0.4505937099 * short,
    b: 0.0259040371 * long + 0.7827717662 * medium - 0.8086757660 * short,
  };
}

/** Channels outside [0, 1] mean the colour is out of the sRGB gamut. */
function oklabToLinearRgb({ l, a, b }: Oklab): [number, number, number] {
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.7076147010 * short,
  ];
}

/** Desaturates toward the colour's own lightness until it fits the gamut, so lightness is preserved. */
function oklabToRgb(colour: Oklab): [number, number, number] {
  const scaled = (chroma: number) => ({ l: colour.l, a: colour.a * chroma, b: colour.b * chroma });
  const fits = (chroma: number) =>
    oklabToLinearRgb(scaled(chroma)).every(channel => channel >= -1e-4 && channel <= 1 + 1e-4);
  let chroma = 1;
  if (!fits(chroma)) {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step++) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid;
      else high = mid;
    }
    chroma = low;
  }
  return oklabToLinearRgb(scaled(chroma)).map(toSrgb) as [number, number, number];
}

const anchorCache = new WeakMap<RampAnchors, { below: Oklab; centre: Oklab; above: Oklab }>();

function oklabAnchors(anchors: RampAnchors) {
  let cached = anchorCache.get(anchors);
  if (!cached) {
    cached = { below: rgbToOklab(anchors.below), centre: rgbToOklab(anchors.centre), above: rgbToOklab(anchors.above) };
    anchorCache.set(anchors, cached);
  }
  return cached;
}

/** Diverging ramp `below` → `centre` → `above` for `t` in [-1, 1], interpolated in Oklab. */
export function divergingColor(t: number, anchors: RampAnchors = rampAnchor): [number, number, number] {
  const clamped = Math.max(-1, Math.min(1, t));
  const weight = Math.abs(clamped);
  const { below, centre, above } = oklabAnchors(anchors);
  const end = clamped < 0 ? below : above;
  return oklabToRgb({
    l: centre.l + (end.l - centre.l) * weight,
    a: centre.a + (end.a - centre.a) * weight,
    b: centre.b + (end.b - centre.b) * weight,
  });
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
      data[offset + 3] = 255;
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
