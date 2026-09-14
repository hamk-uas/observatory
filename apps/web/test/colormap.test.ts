import { expect, it } from 'vitest';
import type { GridGeometry } from '@observatory/data/ndarray';
import { clipColor, divergingColor, fluxColorMax, gridToRgba, scaleColor } from '../src/viewer/colormap';

const geometry = (flipY: boolean, xAxis = 2, yAxis = 1): GridGeometry => ({ extent: [0, 0, 2, 2], width: 2, height: 2, xAxis, yAxis, flipY });

it('keeps the same range whatever the grid holds', () => {
  const calm = gridToRgba([0.1, -0.2, 0.3, Number.NaN], geometry(false));
  const extreme = gridToRgba([100, -100, 0.3, Number.NaN], geometry(false));
  expect(calm.range).toEqual([-fluxColorMax, fluxColorMax]);
  expect(extreme.range).toEqual(calm.range);
  // The shared value keeps its colour even though the second grid has far larger magnitudes.
  expect([...extreme.data.slice(8, 12)]).toEqual([...calm.data.slice(8, 12)]);
});

it('flags values at or beyond the fixed ends with contrasting clip colours', () => {
  expect(scaleColor(0)).toEqual([255, 255, 255]);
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
  expect([...image.data.slice(0, 4)]).toEqual([...clipColor.above, 230]);
  expect([...image.data.slice(4, 8)]).toEqual([...clipColor.below, 230]);
});

it('maps negative to blue, zero to white and positive to red', () => {
  expect(divergingColor(0)).toEqual([255, 255, 255]);
  expect(divergingColor(-1)).toEqual([33, 102, 172]);
  expect(divergingColor(2)).toEqual([178, 24, 43]);
});

it('flips rows when latitude ascends and leaves NaN transparent', () => {
  // Row-major [lat][lon]: row 0 is the southern row.
  const image = gridToRgba([-2, Number.NaN, 0, 2], geometry(true), 2);
  expect(image.range).toEqual([-2, 2]);
  // Top-left pixel comes from the northern row (source row 1).
  expect([...image.data.slice(0, 4)]).toEqual([255, 255, 255, 230]);
  expect([...image.data.slice(4, 8)]).toEqual([...clipColor.above, 230]);
  expect([...image.data.slice(8, 12)]).toEqual([...clipColor.below, 230]);
  expect(image.data[15]).toBe(0);
});

it('handles x-major storage', () => {
  // dims [lon, lat]: value at (lon=1, lat=0) sits at index 1*height + 0.
  const image = gridToRgba([0, 0, 1, 0], geometry(false, 1, 2), 1);
  expect([...image.data.slice(4, 8)]).toEqual([...clipColor.above, 230]);
});
