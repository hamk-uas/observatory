import { expect, it } from 'vitest';
import type { GridGeometry } from '@observatory/data/ndarray';
import { clipColor, divergingColor, fluxColorMax, gridToRgba, rampAnchor, scaleColor } from '../src/viewer/colormap';

const geometry = (flipY: boolean, xAxis = 2, yAxis = 1): GridGeometry => ({ extent: [0, 0, 2, 2], width: 2, height: 2, xAxis, yAxis, flipY });

/** Relative luminance, which rises monotonically with CIELAB lightness, so it detects isoluminance. */
const luminance = ([r, g, b]: readonly [number, number, number]): number => {
  const channel = (value: number) => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

it('keeps the same range whatever the grid holds', () => {
  const calm = gridToRgba([0.1, -0.2, 0.3, Number.NaN], geometry(false));
  const extreme = gridToRgba([100, -100, 0.3, Number.NaN], geometry(false));
  expect(calm.range).toEqual([-fluxColorMax, fluxColorMax]);
  expect(extreme.range).toEqual(calm.range);
  // The shared value keeps its colour even though the second grid has far larger magnitudes.
  expect([...extreme.data.slice(8, 12)]).toEqual([...calm.data.slice(8, 12)]);
});

it('flags values at or beyond the fixed ends with contrasting clip colours', () => {
  expect(scaleColor(fluxColorMax - 0.001)).not.toEqual(clipColor.above);
  expect(scaleColor(fluxColorMax)).toEqual(clipColor.above);
  expect(scaleColor(500)).toEqual(clipColor.above);
  expect(scaleColor(-fluxColorMax)).toEqual(clipColor.below);
  expect(scaleColor(-500)).toEqual(clipColor.below);
  // Clip colours must not collide with the ramp they interrupt.
  for (const ramp of [divergingColor(-1), divergingColor(0), divergingColor(1)]) {
    expect(ramp).not.toEqual([...clipColor.above]);
    expect(ramp).not.toEqual([...clipColor.below]);
  }
  const image = gridToRgba([fluxColorMax + 1, -fluxColorMax - 1, 0, Number.NaN], geometry(false));
  expect([...image.data.slice(0, 4)]).toEqual([...clipColor.above, 255]);
  expect([...image.data.slice(4, 8)]).toEqual([...clipColor.below, 255]);
});

it('keeps the blue side blue instead of drifting through purple', () => {
  // Pure sRGB blue is where CIELAB hue lines bend toward magenta, so red must never lead green.
  const vivid = { below: [0, 0, 255], centre: [32, 32, 32], above: [255, 0, 0] } as const;
  for (let step = 1; step <= 20; step++) {
    const [r, g, b] = divergingColor(-step / 20, vivid);
    expect(b).toBeGreaterThan(r);
    expect(g).toBeGreaterThanOrEqual(r);
  }
});

it('maps negative to blue and positive to red', () => {
  const negative = divergingColor(-1);
  const positive = divergingColor(2);
  expect(negative[2]).toBeGreaterThan(negative[0]);
  expect(positive[0]).toBeGreaterThan(positive[2]);
});

it('takes its colours and lightness profile from the three anchors', () => {
  expect(divergingColor(-1)).toEqual([...rampAnchor.below]);
  expect(divergingColor(0)).toEqual([...rampAnchor.centre]);
  expect(divergingColor(1)).toEqual([...rampAnchor.above]);
  // Equal-lightness anchors hold lightness flat, so magnitude reads from chroma alone.
  const flat = { below: [23, 97, 166], centre: [95, 95, 95], above: [158, 66, 64] } as const;
  const centre = luminance(divergingColor(0, flat));
  for (let step = -20; step <= 20; step++) {
    expect(luminance(divergingColor(step / 20, flat))).toBeCloseTo(centre, 2);
  }
  // Anchors that differ in lightness ramp lightness instead of holding it flat.
  const steps = [-1, -0.5, 0, 0.5, 1].map(t => luminance(divergingColor(t, { ...flat, centre: [255, 255, 255] })));
  expect(steps[0]!).toBeLessThan(steps[1]!);
  expect(steps[1]!).toBeLessThan(steps[2]!);
  expect(steps[2]!).toBeGreaterThan(steps[3]!);
  expect(steps[3]!).toBeGreaterThan(steps[4]!);
});

it('flips rows when latitude ascends and leaves NaN transparent', () => {
  // Row-major [lat][lon]: row 0 is the southern row.
  const image = gridToRgba([-2, Number.NaN, 0, 2], geometry(true), 2);
  expect(image.range).toEqual([-2, 2]);
  // Top-left pixel comes from the northern row (source row 1).
  expect([...image.data.slice(0, 4)]).toEqual([...divergingColor(0), 255]);
  expect([...image.data.slice(4, 8)]).toEqual([...clipColor.above, 255]);
  expect([...image.data.slice(8, 12)]).toEqual([...clipColor.below, 255]);
  expect(image.data[15]).toBe(0);
});

it('handles x-major storage', () => {
  // dims [lon, lat]: value at (lon=1, lat=0) sits at index 1*height + 0.
  const image = gridToRgba([0, 0, 1, 0], geometry(false, 1, 2), 1);
  expect([...image.data.slice(4, 8)]).toEqual([...clipColor.above, 255]);
});
