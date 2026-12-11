/**
 * Shared Coordinate Reference System (CRS) identifiers, CF `grid_mapping` / GeoTIFF / WKT / PROJJSON parsing,
 * pre-registered PROJ definitions, and array storage/runtime dtype helpers.
 *
 * @module
 */

/** Canonical on-disk / encoded numeric element type of an array or raster band. */
export type StorageDType =
  | 'bool'
  | 'int8' | 'uint8'
  | 'int16' | 'uint16'
  | 'int32' | 'uint32'
  | 'int64' | 'uint64'
  | 'float16' | 'float32' | 'float64';

const COMPACT_FLOAT32_STORAGE = new Set<StorageDType>(['bool', 'int8', 'uint8', 'int16', 'uint16', 'float16', 'float32']);

/** Resolved CRS metadata from CF `grid_mapping`, GeoTIFF keys, STAC `proj:*`, or WKT/PROJJSON. */
export interface ResolvedCRS {
  /** Authority code such as `EPSG:3067`, or deterministic `CF:...` / `WKT:...` identifier when no authority code exists. */
  readonly crs: string;
  /** PROJ.4 definition string when synthesized from CF `grid_mapping` or shared pre-registrations. */
  readonly proj4?: string;
  /** WKT1/WKT2 CRS string when supplied without an authority code or CF parameter mapping. */
  readonly wkt?: string;
  /** CF `grid_mapping_name` when present. */
  readonly gridMappingName?: string;
  /** True when the CRS is geographic (longitude/latitude in degrees). */
  readonly geographic?: boolean;
}

function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalizes a CRS authority code (`EPSG:3067`, `3067`, OGC `CRS84`, or OGC URN/URL) to canonical form (`EPSG:<code>`),
 * preserving Observatory synthetic `CF:...` / `WKT:...` codes.
 */
export function normalizeCRSCode(value: unknown, options: { allowBareEpsgDigits?: boolean } = {}): string | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? `EPSG:${value}` : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^(?:CRS:84|OGC:CRS84|urn:ogc:def:crs:OGC:[^:]*:CRS84|https?:\/\/www\.opengis\.net\/def\/crs\/OGC\/[^/]+\/CRS84)$/i.test(trimmed)) {
    return 'EPSG:4326';
  }
  const epsg = /^EPSG:(\d+)$/i.exec(trimmed)
    ?? /^urn:ogc:def:crs:EPSG:[^:]*:(\d+)$/i.exec(trimmed)
    ?? /^https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]+\/(\d+)$/i.exec(trimmed)
    ?? (options.allowBareEpsgDigits ? /^(\d+)$/.exec(trimmed) : null);
  if (epsg) {
    const code = Number(epsg[1]);
    return Number.isSafeInteger(code) && code > 0 ? `EPSG:${code}` : undefined;
  }
  if (/^(?:CF|WKT):[^\s]+$/.test(trimmed)) return trimmed;
  return undefined;
}

/** Extracts the numeric EPSG code from `EPSG:<n>`, or `undefined` for non-EPSG identifiers. */
export function epsgNumber(code: string | undefined): number | undefined {
  if (!code) return undefined;
  const normalized = normalizeCRSCode(code);
  const match = normalized ? /^EPSG:(\d+)$/.exec(normalized) : null;
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

/** True when `code` is WGS 84 geographic (`EPSG:4326` / `CRS:84` / `OGC:CRS84`) or omitted (`undefined`). */
export function isWGS84GeographicCRS(code: string | undefined): boolean {
  if (code === undefined) return true;
  return normalizeCRSCode(code) === 'EPSG:4326';
}

/** True when `code` is Web Mercator (`EPSG:3857` and legacy aliases). */
export function isWebMercatorCRS(code: string | undefined): boolean {
  if (!code) return false;
  const normalized = normalizeCRSCode(code);
  return normalized === 'EPSG:3857' || normalized === 'EPSG:900913' || normalized === 'EPSG:3785';
}

/**
 * Shared local PROJ.4 definitions for common Nordic, European, Polar, Global, and UTM CRSs, avoiding network lookups
 * to `epsg.io` for routine projections while preserving null datum shifts between WGS 84 and ETRS89 ensembles.
 */
export function builtinProj4Definition(code: string): string | undefined {
  const normalized = normalizeCRSCode(code);
  if (!normalized) return undefined;
  switch (normalized) {
    case 'EPSG:4258':
      return '+proj=longlat +ellps=GRS80 +no_defs +type=crs';
    case 'EPSG:3067':
      return '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs';
    case 'EPSG:3006':
      return '+proj=utm +zone=33 +ellps=GRS80 +units=m +no_defs +type=crs';
    case 'EPSG:3035':
      return '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +units=m +no_defs +type=crs';
    case 'EPSG:3034':
      return '+proj=lcc +lat_0=52 +lon_0=10 +lat_1=35 +lat_2=65 +x_0=4000000 +y_0=2800000 +ellps=GRS80 +units=m +no_defs +type=crs';
    case 'EPSG:3413':
      return '+proj=stere +lat_0=90 +lat_ts=70 +lon_0=-45 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs';
    case 'EPSG:3995':
      return '+proj=stere +lat_0=90 +lat_ts=71 +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs';
    case 'EPSG:3031':
      return '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs';
    case 'EPSG:6933':
      return '+proj=cea +lon_0=0 +lat_ts=30 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs';
    case 'EPSG:6931':
      return '+proj=laea +lat_0=90 +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs';
  }
  const wgsUtm = /^EPSG:(326|327)(\d{2})$/.exec(normalized);
  if (wgsUtm) {
    const zone = Number(wgsUtm[2]);
    if (zone >= 1 && zone <= 60) {
      return `+proj=utm +zone=${zone} ${wgsUtm[1] === '327' ? '+south ' : ''}+datum=WGS84 +units=m +no_defs +type=crs`;
    }
  }
  const etrsUtm = /^EPSG:258(\d{2})$/.exec(normalized);
  if (etrsUtm) {
    const zone = Number(etrsUtm[1]);
    if (zone >= 28 && zone <= 38) {
      return `+proj=utm +zone=${zone} +ellps=GRS80 +units=m +no_defs +type=crs`;
    }
  }
  const gkFin = /^EPSG:(387[3-9]|388[0-5])$/.exec(normalized);
  if (gkFin) {
    const meridian = Number(gkFin[1]) - 3854;
    return `+proj=tmerc +lat_0=0 +lon_0=${meridian} +k=1 +x_0=${meridian * 1_000_000 + 500_000} +y_0=0 +ellps=GRS80 +units=m +no_defs +type=crs`;
  }
  return undefined;
}

/** Extracts an `EPSG:<code>` authority identifier from a PROJJSON object or JSON string, when present. */
export function extractProjJsonCRS(projjson: unknown): string | undefined {
  let parsed = projjson;
  if (typeof projjson === 'string') {
    try { parsed = JSON.parse(projjson); } catch { return undefined; }
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const id = (parsed as { id?: unknown }).id;
  if (typeof id !== 'object' || id === null) return undefined;
  const { authority, code } = id as { authority?: unknown; code?: unknown };
  if (typeof authority === 'string' && authority.trim().toUpperCase() === 'EPSG') {
    return normalizeCRSCode(code, { allowBareEpsgDigits: true });
  }
  if (typeof authority === 'string' && authority.trim().toUpperCase() === 'OGC' && String(code).trim().toUpperCase() === 'CRS84') {
    return 'EPSG:4326';
  }
  return undefined;
}

/**
 * Extracts the root CRS's `EPSG:<code>` from OGC WKT1 (`AUTHORITY["EPSG","..."]`) or WKT2 (`ID["EPSG",...]`).
 * Only inspects depth-1 child nodes of the outer CRS keyword so nested datum/ellipsoid/prime-meridian codes are ignored.
 */
export function extractWktEpsgCode(wkt: string): string | undefined {
  if (typeof wkt !== 'string' || !wkt.trim()) return undefined;
  let depth = 0;
  let inQuotes = false;
  const topLevelNodes: string[] = [];
  let nodeStart = -1;
  for (let i = 0; i < wkt.length; i++) {
    const ch = wkt[i]!;
    if (ch === '"') {
      if (inQuotes && wkt[i + 1] === '"') { i++; continue; }
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === '[' || ch === '(') {
      depth++;
      if (depth === 2) {
        // Capture the keyword right before this depth-2 opening bracket plus its bracketed body.
        let kw = i - 1;
        while (kw >= 0 && /\s/.test(wkt[kw]!)) kw--;
        const kwEnd = kw + 1;
        while (kw >= 0 && /[A-Za-z0-9_]/.test(wkt[kw]!)) kw--;
        const keyword = wkt.slice(kw + 1, kwEnd).toUpperCase();
        nodeStart = keyword === 'AUTHORITY' || keyword === 'ID' ? kw + 1 : -1;
      }
    } else if (ch === ']' || ch === ')') {
      if (depth === 2 && nodeStart >= 0) {
        topLevelNodes.push(wkt.slice(nodeStart, i + 1));
        nodeStart = -1;
      }
      if (depth > 0) depth--;
    }
  }
  for (let i = topLevelNodes.length - 1; i >= 0; i--) {
    const node = topLevelNodes[i]!;
    const match = /^(?:AUTHORITY|ID)\s*[\[(]\s*"EPSG"\s*,\s*"?(\d+)"?\s*(?:,|[\])])/i.exec(node);
    if (match) return normalizeCRSCode(Number(match[1]));
    if (/^(?:AUTHORITY|ID)\s*[\[(]\s*"OGC"\s*,\s*"CRS84"\s*(?:,|[\])])/i.test(node)) return 'EPSG:4326';
  }
  return undefined;
}

const GEOTIFF_MODEL_PROJECTED = 1;
const GEOTIFF_MODEL_GEOGRAPHIC = 2;
const GEOTIFF_MODEL_GEOCENTRIC = 3;
const GEOTIFF_USER_DEFINED = 32767;
const GEOTIFF_LINEAR_METER = 9001;

/**
 * Resolves and validates a GeoTIFF's CRS from its GeoKeys (`ProjectedCSTypeGeoKey` / `GeographicTypeGeoKey`).
 * Rejects geocentric, user-defined (32767), missing, or non-metre linear-unit GeoTIFFs rather than misrepresenting coordinates.
 */
export function parseGeoTIFFCRS(geoKeys: Readonly<Record<string, unknown>> | null | undefined): { crs: string; geographic: boolean } {
  const model = geoKeys?.GTModelTypeGeoKey;
  if (model === GEOTIFF_MODEL_GEOCENTRIC) throw new Error('Unsupported GeoTIFF CRS: geocentric model is not supported');
  const projectedKey = geoKeys?.ProjectedCSTypeGeoKey;
  const geographicKey = geoKeys?.GeographicTypeGeoKey;
  const useGeographic = model === GEOTIFF_MODEL_GEOGRAPHIC || (model !== GEOTIFF_MODEL_PROJECTED && projectedKey === undefined && geographicKey !== undefined);
  const raw = useGeographic ? geographicKey : projectedKey;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0 || raw === GEOTIFF_USER_DEFINED || raw >= 65535) {
    throw new Error(`Unsupported GeoTIFF CRS: EPSG:${String(raw)}`);
  }
  if (!useGeographic) {
    const linearUnits = geoKeys?.ProjLinearUnitsGeoKey;
    if (linearUnits !== undefined && linearUnits !== GEOTIFF_LINEAR_METER) {
      throw new Error(`Unsupported GeoTIFF linear unit GeoKey: ${String(linearUnits)} (expected metres, 9001)`);
    }
  }
  return { crs: `EPSG:${raw}`, geographic: useGeographic };
}

/**
 * Parses a CF `grid_mapping` attribute on a data variable into referenced grid-mapping variable names.
 * Supports both simple (`"crs"`) and CF 1.8 expanded (`"crs: x y"` or `"crs_etrs: x y crs_wgs84: lat lon"`) forms.
 */
export function parseGridMappingAttribute(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (!trimmed.includes(':')) return [trimmed];
  const names: string[] = [];
  const matches = trimmed.matchAll(/([A-Za-z0-9_./-]+)\s*:/g);
  for (const match of matches) {
    if (match[1] && !names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'number' && Number.isFinite(value[0])) return value[0];
  return undefined;
}

function finiteNumberList(value: unknown): number[] | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return [value];
  if (Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'number' && Number.isFinite(v))) return value as number[];
  if (typeof value === 'string') {
    const parts = value.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (parts.length > 0 && parts.every(Number.isFinite)) return parts;
  }
  return undefined;
}

function cfEllipsoidTokens(attrs: Readonly<Record<string, unknown>>): { tokens: string[]; kind: 'wgs84' | 'grs80' | 'custom' } {
  const radius = finiteNumber(attrs.earth_radius);
  const a = finiteNumber(attrs.semi_major_axis);
  const b = finiteNumber(attrs.semi_minor_axis);
  const rf = finiteNumber(attrs.inverse_flattening);
  const pm = finiteNumber(attrs.longitude_of_prime_meridian);
  const towgs = finiteNumberList(attrs.towgs84);
  const extras: string[] = [];
  if (pm !== undefined && pm !== 0) extras.push(`+pm=${pm}`);
  if (towgs && (towgs.length === 3 || towgs.length === 6 || towgs.length === 7)) extras.push(`+towgs84=${towgs.join(',')}`);

  if (radius !== undefined && a === undefined) {
    return { tokens: [`+R=${radius}`, ...extras], kind: 'custom' };
  }
  if (a !== undefined) {
    if (rf !== undefined && rf > 0) {
      if (Math.abs(a - 6378137) < 1e-3 && Math.abs(rf - 298.257223563) < 1e-6) {
        return { tokens: ['+ellps=WGS84', ...extras], kind: extras.length ? 'custom' : 'wgs84' };
      }
      if (Math.abs(a - 6378137) < 1e-3 && Math.abs(rf - 298.257222101) < 1e-6) {
        return { tokens: ['+ellps=GRS80', ...extras], kind: extras.length ? 'custom' : 'grs80' };
      }
      return { tokens: [`+a=${a}`, `+rf=${rf}`, ...extras], kind: 'custom' };
    }
    if (b !== undefined && b > 0) {
      if (a === b) return { tokens: [`+R=${a}`, ...extras], kind: 'custom' };
      return { tokens: [`+a=${a}`, `+b=${b}`, ...extras], kind: 'custom' };
    }
    return { tokens: [`+R=${a}`, ...extras], kind: 'custom' };
  }
  const datumName = typeof attrs.horizontal_datum_name === 'string' ? attrs.horizontal_datum_name : '';
  if (/European_Terrestrial_Reference_System_1989|ETRS89/i.test(datumName)) {
    return { tokens: ['+ellps=GRS80', ...extras], kind: extras.length ? 'custom' : 'grs80' };
  }
  return { tokens: ['+ellps=WGS84', ...extras], kind: extras.length ? 'custom' : 'wgs84' };
}

function cfLinearUnit(axisUnits?: { x?: string; y?: string }): 'm' | 'km' {
  const raw = axisUnits?.x ?? axisUnits?.y;
  if (typeof raw === 'string' && /^(?:km|kilomet(?:er|re)s?)$/i.test(raw.trim())) return 'km';
  return 'm';
}

/**
 * Synthesizes a PROJ.4 definition (and canonical EPSG code when exact) from CF `grid_mapping` attributes.
 * Throws an explicit error when `grid_mapping_name` names an unsupported projection rather than misinterpreting coordinates.
 */
export function cfGridMappingToProj4(
  attrs: Readonly<Record<string, unknown>>,
  axisUnits?: { x?: string; y?: string },
): { proj4: string; geographic: boolean; canonicalEpsg?: string } | undefined {
  const name = typeof attrs.grid_mapping_name === 'string' ? attrs.grid_mapping_name.trim() : undefined;
  if (!name) return undefined;
  const ellps = cfEllipsoidTokens(attrs);
  const unit = cfLinearUnit(axisUnits);
  const x0 = finiteNumber(attrs.false_easting) ?? 0;
  const y0 = finiteNumber(attrs.false_northing) ?? 0;
  const lat0 = finiteNumber(attrs.latitude_of_projection_origin);
  const lonOrigin = finiteNumber(attrs.longitude_of_projection_origin);
  const lonMeridian = finiteNumber(attrs.longitude_of_central_meridian);
  const k = finiteNumber(attrs.scale_factor_at_central_meridian) ?? finiteNumber(attrs.scale_factor_at_projection_origin);
  const sp = finiteNumberList(attrs.standard_parallel);

  switch (name) {
    case 'latitude_longitude': {
      const proj4 = ['+proj=longlat', ...ellps.tokens, '+no_defs', '+type=crs'].join(' ');
      const canonicalEpsg = ellps.kind === 'wgs84' ? 'EPSG:4326' : ellps.kind === 'grs80' ? 'EPSG:4258' : undefined;
      return { proj4, geographic: true, canonicalEpsg };
    }
    case 'transverse_mercator': {
      const cm = lonMeridian ?? lonOrigin ?? 0;
      const originLat = lat0 ?? 0;
      const scale = k ?? 1;
      const proj4 = [`+proj=tmerc`, `+lat_0=${originLat}`, `+lon_0=${cm}`, `+k=${scale}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      let canonicalEpsg: string | undefined;
      if (unit === 'm' && originLat === 0 && scale === 0.9996 && x0 === 500_000) {
        const zone = (cm + 183) / 6;
        if (Number.isInteger(zone) && zone >= 1 && zone <= 60) {
          if (ellps.kind === 'grs80' && y0 === 0 && zone === 35) canonicalEpsg = 'EPSG:3067';
          else if (ellps.kind === 'grs80' && y0 === 0 && zone >= 28 && zone <= 38) canonicalEpsg = `EPSG:${25800 + zone}`;
          else if (ellps.kind === 'wgs84' && y0 === 0) canonicalEpsg = `EPSG:${32600 + zone}`;
          else if (ellps.kind === 'wgs84' && y0 === 10_000_000) canonicalEpsg = `EPSG:${32700 + zone}`;
        }
      }
      return { proj4, geographic: false, canonicalEpsg };
    }
    case 'lambert_azimuthal_equal_area': {
      const originLat = lat0 ?? 0;
      const originLon = lonOrigin ?? lonMeridian ?? 0;
      const proj4 = [`+proj=laea`, `+lat_0=${originLat}`, `+lon_0=${originLon}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      const canonicalEpsg = ellps.kind === 'grs80' && unit === 'm' && originLat === 52 && originLon === 10 && x0 === 4_321_000 && y0 === 3_210_000
        ? 'EPSG:3035' : undefined;
      return { proj4, geographic: false, canonicalEpsg };
    }
    case 'lambert_conformal_conic': {
      if (!sp?.length) throw new Error('CF lambert_conformal_conic requires standard_parallel');
      const lat1 = sp[0]!;
      const lat2 = sp[1] ?? lat1;
      const originLat = lat0 ?? lat1;
      const originLon = lonMeridian ?? lonOrigin ?? 0;
      const proj4 = [`+proj=lcc`, `+lat_0=${originLat}`, `+lon_0=${originLon}`, `+lat_1=${lat1}`, `+lat_2=${lat2}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      const canonicalEpsg = ellps.kind === 'grs80' && unit === 'm' && originLat === 52 && originLon === 10 && lat1 === 35 && lat2 === 65 && x0 === 4_000_000 && y0 === 2_800_000
        ? 'EPSG:3034' : undefined;
      return { proj4, geographic: false, canonicalEpsg };
    }
    case 'polar_stereographic': {
      const originLat = lat0 ?? 90;
      const originLon = finiteNumber(attrs.straight_vertical_longitude_from_pole) ?? lonOrigin ?? lonMeridian ?? 0;
      const scaleParam = sp?.length ? `+lat_ts=${sp[0]!}` : `+k_0=${k ?? 1}`;
      const proj4 = [`+proj=stere`, `+lat_0=${originLat}`, scaleParam, `+lon_0=${originLon}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    case 'stereographic': {
      const originLat = lat0 ?? 0;
      const originLon = lonOrigin ?? lonMeridian ?? 0;
      const proj4 = [`+proj=stere`, `+lat_0=${originLat}`, `+lon_0=${originLon}`, `+k_0=${k ?? 1}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    case 'albers_conical_equal_area': {
      if (!sp?.length) throw new Error('CF albers_conical_equal_area requires standard_parallel');
      const lat1 = sp[0]!;
      const lat2 = sp[1] ?? lat1;
      const proj4 = [`+proj=aea`, `+lat_1=${lat1}`, `+lat_2=${lat2}`, `+lat_0=${lat0 ?? 0}`, `+lon_0=${lonMeridian ?? lonOrigin ?? 0}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    case 'mercator': {
      const originLon = lonOrigin ?? lonMeridian ?? 0;
      const scaleParam = sp?.length ? `+lat_ts=${sp[0]!}` : `+k_0=${k ?? 1}`;
      const proj4 = [`+proj=merc`, `+lon_0=${originLon}`, scaleParam, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    case 'sinusoidal': {
      const originLon = lonOrigin ?? lonMeridian ?? 0;
      const proj4 = [`+proj=sinu`, `+lon_0=${originLon}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    case 'lambert_cylindrical_equal_area': {
      const originLon = lonMeridian ?? lonOrigin ?? 0;
      const latTs = sp?.[0] ?? 0;
      const proj4 = [`+proj=cea`, `+lon_0=${originLon}`, `+lat_ts=${latTs}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      const canonicalEpsg = ellps.kind === 'wgs84' && unit === 'm' && originLon === 0 && latTs === 30 && x0 === 0 && y0 === 0
        ? 'EPSG:6933' : undefined;
      return { proj4, geographic: false, canonicalEpsg };
    }
    case 'azimuthal_equidistant': {
      const proj4 = [`+proj=aeqd`, `+lat_0=${lat0 ?? 0}`, `+lon_0=${lonOrigin ?? lonMeridian ?? 0}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    case 'orthographic': {
      const proj4 = [`+proj=ortho`, `+lat_0=${lat0 ?? 0}`, `+lon_0=${lonOrigin ?? lonMeridian ?? 0}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    case 'geostationary': {
      const h = finiteNumber(attrs.perspective_point_height);
      if (h === undefined) throw new Error('CF geostationary requires perspective_point_height');
      const sweep = attrs.sweep_angle_axis === 'x' ? 'x' : 'y';
      const proj4 = [`+proj=geos`, `+h=${h}`, `+lon_0=${lonOrigin ?? lonMeridian ?? 0}`, `+sweep=${sweep}`, `+x_0=${x0}`, `+y_0=${y0}`, ...ellps.tokens, `+units=${unit}`, '+no_defs', '+type=crs'].join(' ');
      return { proj4, geographic: false };
    }
    default:
      throw new Error(`Unsupported CF grid_mapping_name: ${name}`);
  }
}

/**
 * Resolves CRS information from CF `grid_mapping` attributes, GDAL `spatial_ref`, or Zarr/STAC `proj:*` attributes.
 * Prefers explicit EPSG authority codes (from `epsg_code`, `proj:code`, `proj:projjson`, `crs_wkt`, or `spatial_ref`),
 * and otherwise synthesizes a deterministic `CF:<name>#<hash>` or `WKT:<hash>` CRS definition.
 */
export function parseCFGridMapping(
  attrs: Readonly<Record<string, unknown>>,
  axisUnits?: { x?: string; y?: string },
): ResolvedCRS | undefined {
  const gridMappingName = typeof attrs.grid_mapping_name === 'string' && attrs.grid_mapping_name.trim()
    ? attrs.grid_mapping_name.trim() : undefined;
  const wkt = typeof attrs.crs_wkt === 'string' && attrs.crs_wkt.trim() ? attrs.crs_wkt.trim()
    : typeof attrs.spatial_ref === 'string' && attrs.spatial_ref.trim() ? attrs.spatial_ref.trim()
    : typeof attrs['proj:wkt2'] === 'string' && attrs['proj:wkt2'].trim() ? attrs['proj:wkt2'].trim() : undefined;

  const explicitEpsg = normalizeCRSCode(attrs['proj:code'])
    ?? normalizeCRSCode(attrs.epsg_code, { allowBareEpsgDigits: true })
    ?? extractProjJsonCRS(attrs['proj:projjson'] ?? attrs.projjson)
    ?? (wkt ? extractWktEpsgCode(wkt) : undefined);

  if (explicitEpsg) {
    const cfMapped = gridMappingName ? safeCfToProj4(attrs, axisUnits) : undefined;
    const geographic = cfMapped?.geographic
      ?? (explicitEpsg === 'EPSG:4326' || explicitEpsg === 'EPSG:4258'
        || (wkt ? /^\s*(?:GEOGCS|GEOGCRS|GEODCRS)\b/i.test(wkt) : undefined));
    return {
      crs: explicitEpsg,
      ...(builtinProj4Definition(explicitEpsg) ? { proj4: builtinProj4Definition(explicitEpsg) } : cfMapped?.proj4 ? { proj4: cfMapped.proj4 } : {}),
      ...(wkt ? { wkt } : {}),
      ...(gridMappingName ? { gridMappingName } : {}),
      ...(geographic !== undefined ? { geographic } : {}),
    };
  }

  if (gridMappingName) {
    const mapped = cfGridMappingToProj4(attrs, axisUnits)!;
    if (mapped.canonicalEpsg) {
      return {
        crs: mapped.canonicalEpsg,
        proj4: builtinProj4Definition(mapped.canonicalEpsg) ?? mapped.proj4,
        ...(wkt ? { wkt } : {}),
        gridMappingName,
        geographic: mapped.geographic,
      };
    }
    return {
      crs: `CF:${gridMappingName}#${fnv1aHex(mapped.proj4)}`,
      proj4: mapped.proj4,
      ...(wkt ? { wkt } : {}),
      gridMappingName,
      geographic: mapped.geographic,
    };
  }

  if (wkt) {
    const geographic = /^\s*(?:GEOGCS|GEOGCRS|GEODCRS)\b/i.test(wkt);
    return {
      crs: `WKT:${fnv1aHex(wkt)}`,
      wkt,
      geographic,
    };
  }

  return undefined;
}

function safeCfToProj4(attrs: Readonly<Record<string, unknown>>, axisUnits?: { x?: string; y?: string }) {
  try { return cfGridMappingToProj4(attrs, axisUnits); } catch { return undefined; }
}

/** Resolves a canonical `StorageDType` from an HDF5/NumPy/struct dtype string (`<f4`, `<f`, `|u1`, etc.) and optional h5wasm metadata. */
export function h5DTypeToStorageDType(
  dtype: string,
  metadata?: { type?: number; size?: number; signed?: boolean },
): StorageDType | undefined {
  const trimmed = dtype.trim();
  const struct = /^[<>|=]?([?bBhHiIlLqQefd])$/.exec(trimmed);
  if (struct) {
    switch (struct[1]) {
      case '?': return 'bool';
      case 'b': return 'int8';
      case 'B': return 'uint8';
      case 'h': return 'int16';
      case 'H': return 'uint16';
      case 'i': case 'l': return 'int32';
      case 'I': case 'L': return 'uint32';
      case 'q': return 'int64';
      case 'Q': return 'uint64';
      case 'e': return 'float16';
      case 'f': return 'float32';
      case 'd': return 'float64';
    }
  }
  const normalized = trimmed.toLowerCase();
  if (normalized === 'bool' || normalized === '|b1' || normalized === 'b1') return 'bool';
  const match = /^[<>|=]?([biuf])(\d+)$/.exec(normalized);
  if (match) {
    const kind = match[1]!;
    const bytes = Number(match[2]);
    if (kind === 'b' && bytes === 1) return 'bool';
    if (kind === 'i') {
      if (bytes === 1) return 'int8';
      if (bytes === 2) return 'int16';
      if (bytes === 4) return 'int32';
      if (bytes === 8) return 'int64';
    }
    if (kind === 'u') {
      if (bytes === 1) return 'uint8';
      if (bytes === 2) return 'uint16';
      if (bytes === 4) return 'uint32';
      if (bytes === 8) return 'uint64';
    }
    if (kind === 'f') {
      if (bytes === 2) return 'float16';
      if (bytes === 4) return 'float32';
      if (bytes === 8) return 'float64';
    }
  }
  // Classic / descriptive names
  switch (normalized) {
    case 'int8': case 'byte': return 'int8';
    case 'uint8': case 'ubyte': return 'uint8';
    case 'int16': case 'short': return 'int16';
    case 'uint16': case 'ushort': return 'uint16';
    case 'int32': case 'int': return 'int32';
    case 'uint32': case 'uint': return 'uint32';
    case 'int64': return 'int64';
    case 'uint64': return 'uint64';
    case 'float16': return 'float16';
    case 'float32': case 'float': return 'float32';
    case 'float64': case 'double': return 'float64';
  }
  if (metadata?.size) {
    if (metadata.type === 1) return metadata.size === 4 ? 'float32' : metadata.size === 8 ? 'float64' : metadata.size === 2 ? 'float16' : undefined;
    if (metadata.type === 0) {
      const signed = metadata.signed !== false;
      if (metadata.size === 1) return signed ? 'int8' : 'uint8';
      if (metadata.size === 2) return signed ? 'int16' : 'uint16';
      if (metadata.size === 4) return signed ? 'int32' : 'uint32';
      if (metadata.size === 8) return signed ? 'int64' : 'uint64';
    }
  }
  return undefined;
}

/** Resolves a canonical `StorageDType` from GeoTIFF `SampleFormat` (1=uint, 2=int, 3=float) and `BitsPerSample`. */
export function geoTIFFSampleDType(sampleFormat: number | undefined, bitsPerSample: number | undefined): StorageDType | undefined {
  if (!bitsPerSample) return undefined;
  const fmt = sampleFormat ?? 1;
  if (fmt === 3) return bitsPerSample === 32 ? 'float32' : bitsPerSample === 64 ? 'float64' : bitsPerSample === 16 ? 'float16' : undefined;
  if (fmt === 2) return bitsPerSample === 8 ? 'int8' : bitsPerSample === 16 ? 'int16' : bitsPerSample === 32 ? 'int32' : bitsPerSample === 64 ? 'int64' : undefined;
  if (fmt === 1) return bitsPerSample === 8 ? 'uint8' : bitsPerSample === 16 ? 'uint16' : bitsPerSample === 32 ? 'uint32' : bitsPerSample === 64 ? 'uint64' : undefined;
  return undefined;
}

/** Runtime decoded array dtype (`float32` vs `float64`) produced when unpacking `storageDtype` with CF `scale_factor`/`add_offset`. */
export function cfRuntimeDType(storageDtype: StorageDType | undefined, attrs: Readonly<Record<string, unknown>>): 'float32' | 'float64' {
  const scale = typeof attrs.scale_factor === 'number' ? attrs.scale_factor : 1;
  const offset = typeof attrs.add_offset === 'number' ? attrs.add_offset : 0;
  const packed = scale !== 1 || offset !== 0;
  return storageDtype !== undefined && COMPACT_FLOAT32_STORAGE.has(storageDtype) && !packed ? 'float32' : 'float64';
}
