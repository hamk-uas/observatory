import type Geometry from 'ol/geom/Geometry';
import MultiPolygon from 'ol/geom/MultiPolygon';
import Polygon from 'ol/geom/Polygon';

interface Edge { ring: number; up: boolean; x1: number; y1: number; x2: number; y2: number }

/** Index of the first value in ascending `values` that is not below `value`. */
function lowerBound(values: Float64Array, value: number): number {
  let low = 0, high = values.length;
  while (low < high) { const middle = (low + high) >>> 1; if (values[middle]! < value) low = middle + 1; else high = middle; }
  return low;
}

/**
 * Selection of cell centres by polygons, identical to OpenLayers' `intersectsCoordinate` (winding number on
 * oriented rings, holes excluded) but evaluated per row: each edge only visits the rows it crosses, and its
 * crossing column is found by binary search and corrected with OpenLayers' exact predicate.
 * `groups` are intersected; polygons within a group are united. Returns a row-major `[ys.length][xs.length]` mask.
 */
export function rasterizePolygonMask(groups: readonly (readonly Geometry[])[], xs: ArrayLike<number>, ys: ArrayLike<number>): Uint8Array {
  const width = xs.length, height = ys.length;
  // Cells in ascending x and y order, mapped back to their storage positions.
  const descendingX = xs.length > 1 && xs[0]! > xs[xs.length - 1]!;
  const sortedX = Float64Array.from({ length: width }, (_, index) => xs[descendingX ? width - 1 - index : index]!);
  const column = (sorted: number) => descendingX ? width - 1 - sorted : sorted;
  const descendingY = ys.length > 1 && ys[0]! > ys[ys.length - 1]!;
  const sortedY = Float64Array.from({ length: height }, (_, index) => ys[descendingY ? height - 1 - index : index]!);
  const row = (sorted: number) => descendingY ? height - 1 - sorted : sorted;
  const result = new Uint8Array(width * height).fill(1);
  const inside = new Uint8Array(width * height);
  for (const group of groups) {
    inside.fill(0);
    for (const geometry of group) {
      const polygons = geometry instanceof Polygon ? [{ flat: geometry.getOrientedFlatCoordinates(), offset: 0, ends: geometry.getEnds(), stride: geometry.getStride() }]
        : geometry instanceof MultiPolygon ? (() => {
          const flat = geometry.getOrientedFlatCoordinates(), stride = geometry.getStride();
          let offset = 0;
          return geometry.getEndss().map(ends => { const polygon = { flat, offset, ends, stride }; offset = ends.at(-1) ?? offset; return polygon; });
        })() : undefined;
      if (!polygons) throw new Error('Binary masking requires polygon or multipolygon geometry');
      for (const { flat, offset, ends, stride } of polygons) {
        if (!ends.length) continue;
        // Bucket edges by the sorted rows whose y lies in [min(y1, y2), max(y1, y2)): OpenLayers' half-open rule.
        const rows = new Map<number, Edge[]>();
        let start = offset;
        ends.forEach((end, ring) => {
          let x1 = flat[end - stride]!, y1 = flat[end - stride + 1]!;
          for (let at = start; at < end; at += stride) {
            const x2 = flat[at]!, y2 = flat[at + 1]!;
            if (y1 !== y2) {
              const first = lowerBound(sortedY, Math.min(y1, y2)), last = lowerBound(sortedY, Math.max(y1, y2));
              for (let index = first; index < last; index++) {
                let edges = rows.get(index);
                if (!edges) rows.set(index, edges = []);
                edges.push({ ring, up: y1 <= sortedY[index]!, x1, y1, x2, y2 });
              }
            }
            x1 = x2; y1 = y2;
          }
          start = end;
        });
        const winding = Array.from({ length: ends.length }, () => new Int32Array(width + 1));
        for (const [sortedRow, edges] of rows) {
          const y = sortedY[sortedRow]!;
          for (const counts of winding) counts.fill(0);
          for (const { ring, up, x1, y1, x2, y2 } of edges) {
            const left = (x: number) => {
              const side = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1);
              return up ? side > 0 : side < 0;
            };
            // The predicate holds for a prefix of ascending x; locate its end, then correct rounding exactly.
            let count = lowerBound(sortedX, x1 + (x2 - x1) * (y - y1) / (y2 - y1));
            while (count > 0 && !left(sortedX[count - 1]!)) count--;
            while (count < width && left(sortedX[count]!)) count++;
            const counts = winding[ring]!;
            counts[0]! += up ? 1 : -1;
            counts[count]! -= up ? 1 : -1;
          }
          for (const counts of winding) for (let index = 1; index < width; index++) counts[index]! += counts[index - 1]!;
          const base = row(sortedRow) * width;
          for (let index = 0; index < width; index++) {
            if (!winding[0]![index]) continue;
            let hole = false;
            for (let ring = 1; ring < winding.length && !hole; ring++) hole = winding[ring]![index] !== 0;
            if (!hole) inside[base + column(index)] = 1;
          }
        }
      }
    }
    for (let index = 0; index < result.length; index++) result[index]! &= inside[index]!;
  }
  return result;
}
