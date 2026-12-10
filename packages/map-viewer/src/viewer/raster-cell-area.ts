import { get as getProjection, getTransform } from 'ol/proj';
import proj4, { type ProjectionDefinition } from 'proj4';
import { ellipsoidAreaPrimitive, geographicCellArea, GRS80, WGS84, type Ellipsoid } from '@observatory/data';
import type { NetCDFFrame } from './netcdf-source';
import { rasterLayout } from './raster-tiles';
import '../catalog/spatial';

const radians = Math.PI / 180;
export { ellipsoidAreaPrimitive, geographicCellArea, GRS80, WGS84, type Ellipsoid };

function isWGS84Geographic(code: string): boolean {
  return code === 'EPSG:4326' || code === 'CRS:84' || code === 'OGC:CRS84';
}

function isWebMercator(code: string): boolean {
  return code === 'EPSG:3857' || code === 'EPSG:900913' || code === 'EPSG:3785';
}

function ellipsoidFromProj(parsed: ProjectionDefinition, code: string): Ellipsoid {
  const { a, b, rf, sphere, ellps } = parsed;
  if (typeof a !== 'number' || !Number.isFinite(a) || a <= 0) {
    throw new Error(`Cell area: unsupported ellipsoid for projection ${code}`);
  }
  if (sphere || b === a) return { semiMajorAxis: a };
  // proj4 defaults ellps to 'wgs84' even when custom +a/+b/+rf are given; only keep non-default names.
  const name = typeof ellps === 'string' && ellps.toLowerCase() !== 'wgs84' ? ellps : undefined;
  if (typeof rf === 'number' && Number.isFinite(rf) && rf > 1) {
    if (a === WGS84.semiMajorAxis && rf === WGS84.inverseFlattening) return WGS84;
    if (a === GRS80.semiMajorAxis && rf === GRS80.inverseFlattening) return GRS80;
    return { semiMajorAxis: a, inverseFlattening: rf, ...(name ? { name } : {}) };
  }
  if (typeof b === 'number' && Number.isFinite(b) && b > 0 && b <= a) {
    return { semiMajorAxis: a, semiMinorAxis: b, ...(name ? { name } : {}) };
  }
  throw new Error(`Cell area: unsupported ellipsoid for projection ${code}`);
}

/** Resolves the reference ellipsoid of a registered CRS (WGS 84 for EPSG:4326/CRS84 and Web Mercator). */
export function projectionEllipsoid(code: string): Ellipsoid {
  if (!getProjection(code)) throw new Error(`Cell area: unsupported projection ${code}`);
  if (isWGS84Geographic(code) || isWebMercator(code)) return WGS84;
  if (proj4.defs(code)) return ellipsoidFromProj(proj4.Proj(code) as unknown as ProjectionDefinition, code);
  return WGS84;
}

/** Areas follow native cell edges on the grid CRS's reference ellipsoid, including curved edges of projected grids. No terrain correction. */
export function rasterCellAreas(frame: NetCDFFrame) {
  const { dx, dy, width, height } = rasterLayout(frame);
  const x = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.x])!.values;
  const y = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.y])!.values;
  const projection = frame.info.projection ?? 'EPSG:4326';
  const olProjection = getProjection(projection);
  if (!olProjection) throw new Error(`Cell area: unsupported projection ${projection}`);
  const parsed = !isWGS84Geographic(projection) && !isWebMercator(projection) && proj4.defs(projection)
    ? proj4.Proj(projection) as unknown as ProjectionDefinition
    : undefined;
  const ellipsoid = parsed ? ellipsoidFromProj(parsed, projection) : WGS84;
  const geographic = isWGS84Geographic(projection)
    || parsed?.projName === 'longlat'
    || (!parsed && !isWebMercator(projection) && olProjection.getUnits() === 'degrees');
  const webMercator = isWebMercator(projection);
  const toGeographic = webMercator || (!parsed?.inverse && !geographic) ? getTransform(projection, 'EPSG:4326') : undefined;
  const toMeter = parsed && typeof parsed.to_meter === 'number' && Number.isFinite(parsed.to_meter) ? parsed.to_meter : 1;
  // Inverse-project directly onto the CRS's own ellipsoid without datum-shifting to WGS 84.
  const toNativeRadiansDegrees = (point: number[]): [number, number] => {
    if (parsed?.inverse) {
      const inv = parsed.inverse({ x: point[0]! * toMeter, y: point[1]! * toMeter });
      if (!inv || !Number.isFinite(inv.x) || !Number.isFinite(inv.y)) throw new Error('Cell area: invalid projected cell edge');
      return [inv.x, inv.y / radians];
    }
    const result = toGeographic!(point);
    if (!Number.isFinite(result[0]) || !Number.isFinite(result[1])) throw new Error('Cell area: invalid projected cell edge');
    return [result[0]! * radians, result[1]!];
  };
  const halfX = Math.abs(dx) / 2, halfY = Math.abs(dy) / 2;
  const area = (column: number, row: number): number => {
    const west = x[column]! - halfX, east = x[column]! + halfX;
    const south = y[row]! - halfY, north = y[row]! + halfY;
    if (geographic) return geographicCellArea(west, south, east, north, ellipsoid);
    if (webMercator) {
      const lo = toGeographic!([west, south]), hi = toGeographic!([east, north]);
      return geographicCellArea(lo[0]!, lo[1]!, hi[0]!, hi[1]!, WGS84);
    }
    const centre = toNativeRadiansDegrees([x[column]!, y[row]!]);
    const reference = ellipsoidAreaPrimitive(centre[1], ellipsoid);
    const sample = (point: number[]): number[] => {
      const [lonRad, latDeg] = toNativeRadiansDegrees(point);
      return [lonRad, ellipsoidAreaPrimitive(latDeg, ellipsoid) - reference];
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
  return { area, maximum, ellipsoid };
}
