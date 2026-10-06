import { get as getProjection, getTransform } from 'ol/proj';
import { geographicCellArea, wgs84AreaPrimitive } from '@observatory/data';
import type { NetCDFFrame } from './netcdf-source';
import { rasterLayout } from './raster-tiles';
import '../catalog/spatial';

const radians = Math.PI / 180;
const latitudePrimitive = wgs84AreaPrimitive;
export { geographicCellArea };

/** Areas follow native cell edges, including curved edges of projected grids. No terrain correction. */
export function rasterCellAreas(frame: NetCDFFrame) {
  const { dx, dy, width, height } = rasterLayout(frame);
  const x = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.x])!.values;
  const y = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.y])!.values;
  const projection = frame.info.projection ?? 'EPSG:4326';
  if (!getProjection(projection)) throw new Error(`Cell area: unsupported projection ${projection}`);
  const toGeographic = getTransform(projection, 'EPSG:4326');
  const halfX = Math.abs(dx) / 2, halfY = Math.abs(dy) / 2;
  const area = (column: number, row: number): number => {
    const west = x[column]! - halfX, east = x[column]! + halfX;
    const south = y[row]! - halfY, north = y[row]! + halfY;
    if (projection === 'EPSG:4326') return geographicCellArea(west, south, east, north);
    if (projection === 'EPSG:3857') {
      const lo = toGeographic([west, south]), hi = toGeographic([east, north]);
      return geographicCellArea(lo[0]!, lo[1]!, hi[0]!, hi[1]!);
    }
    const centre = toGeographic([x[column]!, y[row]!]);
    const reference = latitudePrimitive(centre[1]!);
    const sample = (point: number[]): number[] => {
      const result = toGeographic(point);
      if (!Number.isFinite(result[0])) throw new Error('Cell area: invalid projected cell edge');
      return [result[0]! * radians, latitudePrimitive(result[1]!) - reference];
    };
    const delta = (start: number, end: number) => Math.atan2(Math.sin(end - start), Math.cos(end - start));
    const trapezoid = (lo: number[], hi: number[]) => delta(lo[0]!, hi[0]!) * (lo[1]! + hi[1]!) / 2;
    const integrate = (start: number[], end: number[], lo: number[], hi: number[], tolerance: number, depth: number): number => {
      const middle = [(start[0]! + end[0]!) / 2, (start[1]! + end[1]!) / 2];
      const mid = sample(middle);
      const coarse = trapezoid(lo, hi), fine = trapezoid(lo, mid) + trapezoid(mid, hi);
      if (Math.abs(fine - coarse) <= 3 * tolerance) return fine + (fine - coarse) / 3;
      if (!depth) throw new Error('Cell area: projected edge integration did not converge');
      return integrate(start, middle, lo, mid, tolerance / 2, depth - 1)
        + integrate(middle, end, mid, hi, tolerance / 2, depth - 1);
    };
    const corners = [[west, south], [east, south], [east, north], [west, north]];
    const samples = corners.map(sample);
    const estimate = Math.abs(samples.reduce((sum, point, index) => sum + trapezoid(point, samples[(index + 1) % 4]!), 0));
    const tolerance = Math.max(0.001, estimate * 1e-8) / 4;
    const result = Math.abs(corners.reduce((sum, point, index) => sum
      + integrate(point, corners[(index + 1) % 4]!, samples[index]!, samples[(index + 1) % 4]!, tolerance, 16), 0));
    if (!Number.isFinite(result) || result <= 0) throw new Error('Cell area: invalid or singular projected cell');
    return result;
  };
  // A display preset, not a data statistic; projected grids can vary within the extent.
  const columns = [0, Math.floor(width / 2), width - 1];
  const rows = [0, Math.floor(height / 2), height - 1];
  const maximum = Math.max(...rows.flatMap(row => columns.map(column => area(column, row)))) * 1.05;
  return { area, maximum };
}
