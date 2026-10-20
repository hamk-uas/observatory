const radians = Math.PI / 180;
const semiMajorAxis = 6378137;
const flattening = 1 / 298.257223563;
const eccentricitySquared = flattening * (2 - flattening);
const eccentricity = Math.sqrt(eccentricitySquared);

/** Latitude primitive of the WGS84 surface element a^2(1-e^2) cos(phi)/(1-e^2 sin^2(phi))^2. */
export function wgs84AreaPrimitive(latitude: number): number {
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 + 1e-6) throw new Error('Cell area requires valid geographic cell edges');
    const sin = Math.sin(Math.max(-90, Math.min(90, latitude)) * radians);
    return semiMajorAxis * semiMajorAxis * (1 - eccentricitySquared) / 2
        * (sin / (1 - eccentricitySquared * sin * sin) + Math.atanh(eccentricity * sin) / eccentricity);
}

/** WGS84 ellipsoid area (m2) bounded by meridians and parallels, in degrees; not a geodesic-corner polygon. */
export function geographicCellArea(west: number, south: number, east: number, north: number): number {
    if (!Number.isFinite(west) || !Number.isFinite(east)) throw new Error('Cell area requires a longitude span of at most 360 degrees');
    const rawSpan = east - west;
    if (Math.abs(rawSpan) > 360) throw new Error('Cell area requires a longitude span of at most 360 degrees');
    const width = west > east && west - east > 180 ? 360 - (west - east) : Math.abs(rawSpan);
    return width * radians * Math.abs(wgs84AreaPrimitive(north) - wgs84AreaPrimitive(south));
}
