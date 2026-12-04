const radians = Math.PI / 180;

/** Reference oblate ellipsoid (or sphere when flattening is 0 / omitted). */
export interface Ellipsoid {
    /** Semi-major axis `a` in metres (positive, finite). */
    readonly semiMajorAxis: number;
    /** Inverse flattening `1 / f` (`> 1` for an oblate ellipsoid, or `0` / `Infinity` for a sphere). */
    readonly inverseFlattening?: number;
    /** Semi-minor axis `b` in metres (used when `inverseFlattening` is omitted; equal to `semiMajorAxis` for a sphere). */
    readonly semiMinorAxis?: number;
    /** Optional human-readable identifier (e.g. `'WGS 84'`, `'GRS 80'`). */
    readonly name?: string;
}

/** WGS 84 reference ellipsoid (EPSG:7030). */
export const WGS84: Ellipsoid = Object.freeze({ name: 'WGS 84', semiMajorAxis: 6378137, inverseFlattening: 298.257223563 });
/** GRS 1980 reference ellipsoid (EPSG:7019). */
export const GRS80: Ellipsoid = Object.freeze({ name: 'GRS 80', semiMajorAxis: 6378137, inverseFlattening: 298.257222101 });

interface ResolvedEllipsoid {
    readonly semiMajorAxis: number;
    readonly eccentricitySquared: number;
    readonly eccentricity: number;
}

const resolvedEllipsoids = new WeakMap<Ellipsoid, ResolvedEllipsoid>();

function resolveEllipsoid(ellipsoid: Ellipsoid): ResolvedEllipsoid {
    const cached = resolvedEllipsoids.get(ellipsoid);
    if (cached) return cached;
    const { semiMajorAxis, inverseFlattening, semiMinorAxis } = ellipsoid;
    if (!Number.isFinite(semiMajorAxis) || semiMajorAxis <= 0) {
        throw new Error('Invalid ellipsoid: semiMajorAxis must be a positive finite number');
    }
    let flattening: number;
    if (inverseFlattening !== undefined) {
        if (inverseFlattening === 0 || inverseFlattening === Infinity) flattening = 0;
        else if (!Number.isFinite(inverseFlattening) || inverseFlattening <= 1) {
            throw new Error('Invalid ellipsoid: inverseFlattening must be > 1 (or 0 / Infinity for a sphere)');
        } else flattening = 1 / inverseFlattening;
        if (semiMinorAxis !== undefined) {
            if (!Number.isFinite(semiMinorAxis) || semiMinorAxis <= 0 || semiMinorAxis > semiMajorAxis) {
                throw new Error('Invalid ellipsoid: semiMinorAxis must be in (0, semiMajorAxis]');
            }
            const expected = semiMajorAxis * (1 - flattening);
            if (Math.abs(semiMinorAxis - expected) > semiMajorAxis * 1e-5) {
                throw new Error('Invalid ellipsoid: semiMinorAxis is inconsistent with inverseFlattening');
            }
        }
    } else if (semiMinorAxis !== undefined) {
        if (!Number.isFinite(semiMinorAxis) || semiMinorAxis <= 0 || semiMinorAxis > semiMajorAxis) {
            throw new Error('Invalid ellipsoid: semiMinorAxis must be in (0, semiMajorAxis]');
        }
        flattening = (semiMajorAxis - semiMinorAxis) / semiMajorAxis;
    } else {
        flattening = 0;
    }
    const eccentricitySquared = flattening * (2 - flattening);
    const resolved: ResolvedEllipsoid = { semiMajorAxis, eccentricitySquared, eccentricity: Math.sqrt(eccentricitySquared) };
    resolvedEllipsoids.set(ellipsoid, resolved);
    return resolved;
}

/**
 * Latitude primitive of the ellipsoidal surface element `a^2 (1 - e^2) cos(phi) / (1 - e^2 sin^2(phi))^2`,
 * reducing smoothly to the spherical primitive `a^2 sin(phi)` when `e -> 0`.
 */
export function ellipsoidAreaPrimitive(latitude: number, ellipsoid: Ellipsoid = WGS84): number {
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 + 1e-6) throw new Error('Cell area requires valid geographic cell edges');
    const { semiMajorAxis, eccentricitySquared, eccentricity } = resolveEllipsoid(ellipsoid);
    const sin = Math.sin(Math.max(-90, Math.min(90, latitude)) * radians);
    if (eccentricity === 0) return semiMajorAxis * semiMajorAxis * sin;
    const e2Sin2 = eccentricitySquared * sin * sin;
    const atanhTerm = eccentricity < 1e-7
        ? sin * (1 + e2Sin2 / 3 + e2Sin2 * e2Sin2 / 5)
        : Math.atanh(eccentricity * sin) / eccentricity;
    return semiMajorAxis * semiMajorAxis * (1 - eccentricitySquared) / 2
        * (sin / (1 - e2Sin2) + atanhTerm);
}

/** Ellipsoidal surface area (m2) bounded by meridians and parallels, in degrees; not a geodesic-corner polygon. Defaults to WGS 84. */
export function geographicCellArea(west: number, south: number, east: number, north: number, ellipsoid: Ellipsoid = WGS84): number {
    if (!Number.isFinite(west) || !Number.isFinite(east)) throw new Error('Cell area requires a longitude span of at most 360 degrees');
    const rawSpan = east - west;
    if (Math.abs(rawSpan) > 360) throw new Error('Cell area requires a longitude span of at most 360 degrees');
    const width = west > east && west - east > 180 ? 360 - (west - east) : Math.abs(rawSpan);
    return width * radians * Math.abs(ellipsoidAreaPrimitive(north, ellipsoid) - ellipsoidAreaPrimitive(south, ellipsoid));
}
