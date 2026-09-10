import { expect, it } from 'vitest';
import type { GridGeometry } from '@observatory/data/ndarray';
import { divergingColor, gridToRgba, symmetricRange } from '../src/viewer/colormap';

const geometry = (flipY: boolean, xAxis = 2, yAxis = 1): GridGeometry => ({ extent: [0, 0, 2, 2], width: 2, height: 2, xAxis, yAxis, flipY });

it('uses a robust symmetric range from finite magnitudes', () => {
  expect(symmetricRange([1, -3, Number.NaN, Number.POSITIVE_INFINITY], 1)).toBe(3);
  expect(symmetricRange([Number.NaN])).toBe(0);
  const values = Array.from({ length: 100 }, (_, index) => index + 1);
  values.push(1000);
  expect(symmetricRange(values)).toBe(99);
});

it('maps negative to blue, zero to white and positive to red', () => {
  expect(divergingColor(0)).toEqual([255, 255, 255]);
  expect(divergingColor(-1)).toEqual([33, 102, 172]);
  expect(divergingColor(2)).toEqual([178, 24, 43]);
});

it('flips rows when latitude ascends and leaves NaN transparent', () => {
  // Row-major [lat][lon]: row 0 is the southern row.
  const image = gridToRgba([-2, Number.NaN, 0, 2], geometry(true));
  expect(image.range).toEqual([-2, 2]);
  // Top-left pixel comes from the northern row (source row 1).
  expect([...image.data.slice(0, 4)]).toEqual([255, 255, 255, 230]);
  expect([...image.data.slice(4, 8)]).toEqual([178, 24, 43, 230]);
  expect([...image.data.slice(8, 12)]).toEqual([33, 102, 172, 230]);
  expect(image.data[15]).toBe(0);
});

it('handles x-major storage', () => {
  // dims [lon, lat]: value at (lon=1, lat=0) sits at index 1*height + 0.
  const image = gridToRgba([0, 0, 1, 0], geometry(false, 1, 2), 1);
  expect([...image.data.slice(4, 8)]).toEqual([178, 24, 43, 230]);
});
