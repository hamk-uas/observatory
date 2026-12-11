import { fromArrayBuffer } from 'geotiff';
import type { NdAttributeValue, NdCoordinate, NdDataset, NdTypedArray } from './types.js';
import type { GridAxes } from './grid.js';
import { createDataArray, createDataset } from './data-array.js';
import { geoTIFFSampleDType, parseGeoTIFFCRS } from '../crs.js';

export interface LoadGeoTIFFOptions {
    /** Variable name for the band; defaults to `band_1`. */
    name?: string;
    /** Fetch implementation used when `source` is a URL. */
    fetch?: typeof fetch;
    /** Missing-value marker used when the file declares no GDAL nodata. */
    nodata?: number;
    /** Dimension names; defaults to `lat`/`lon` for geographic CRSs and `y`/`x` otherwise. */
    axes?: GridAxes;
    /** Attributes merged onto the variable (e.g. `units`). */
    attrs?: Readonly<Record<string, NdAttributeValue>>;
}

const GEOGRAPHIC_MODEL = 2;
const FLOAT32_MAX = 3.4028234663852886e+38;

/**
 * Matches GDAL's `GDALAdjustNoDataCloseToFloatMax` + `static_cast<float>` in `gtiffdataset_read.cpp`:
 * snaps values within `1e-10 * FLT_MAX` to `±FLT_MAX` so strings like `-3.4028235e+38` do not overflow
 * to `-Infinity`, then round-trips through IEEE-754 binary32 (`Math.fround`).
 */
export function normalizeGeoTIFFNoData(nodata: number, isFloat32: boolean): number {
    if (!isFloat32 || Number.isNaN(nodata)) return nodata;
    if (Math.abs(nodata - -FLOAT32_MAX) < 1e-10 * FLOAT32_MAX) return -FLOAT32_MAX;
    if (Math.abs(nodata - FLOAT32_MAX) < 1e-10 * FLOAT32_MAX) return FLOAT32_MAX;
    return Math.fround(nodata);
}

/**
 * Decodes a single-band GeoTIFF into a dataset with cell-centre coordinates.
 *
 * Rows keep the file's order (normally north-up, so the y coordinate descends);
 * nodata becomes NaN.
 */
export async function loadGeoTIFF(source: ArrayBuffer | Uint8Array | string, options: LoadGeoTIFFOptions = {}): Promise<NdDataset> {
    const buffer = typeof source === 'string' ? await fetchBuffer(source, options.fetch ?? fetch) : toArrayBuffer(source);
    const tiff = await fromArrayBuffer(buffer);
    const image = await tiff.getImage();
    if (image.getSamplesPerPixel() !== 1) throw new Error(`Expected a single-band GeoTIFF, got ${image.getSamplesPerPixel()} samples per pixel`);

    const width = image.getWidth();
    const height = image.getHeight();
    const [originX, originY] = image.getOrigin();
    const [stepX, stepY] = image.getResolution();
    const geoKeys = image.getGeoKeys() as Record<string, unknown> | undefined;
    const hasGeoKey = geoKeys?.ProjectedCSTypeGeoKey !== undefined || geoKeys?.GeographicTypeGeoKey !== undefined || geoKeys?.GTModelTypeGeoKey === 3;
    const resolvedCrs = hasGeoKey ? parseGeoTIFFCRS(geoKeys) : undefined;
    const geographic = resolvedCrs ? resolvedCrs.geographic : geoKeys?.GTModelTypeGeoKey === GEOGRAPHIC_MODEL;
    const axes = options.axes ?? (geographic ? { x: 'lon', y: 'lat' } : { x: 'x', y: 'y' });

    const raster = await image.readRasters({ interleave: true }) as ArrayLike<number>;
    const values: NdTypedArray = raster instanceof Float64Array ? Float64Array.from(raster) : Float32Array.from(raster);
    const nodata = image.getGDALNoData() ?? options.nodata;
    if (nodata !== undefined && nodata !== null && !Number.isNaN(nodata)) {
        const target = normalizeGeoTIFFNoData(nodata, raster instanceof Float32Array);
        for (let index = 0; index < values.length; index++) {
            if (values[index] === target) values[index] = Number.NaN;
        }
    }

    const coordUnits = geographic ? { x: 'degrees_east', y: 'degrees_north' } : { x: 'm', y: 'm' };
    const coords: NdCoordinate[] = [
        { name: axes.x, dim: axes.x, values: centres(originX, stepX, width), attrs: { units: coordUnits.x } },
        { name: axes.y, dim: axes.y, values: centres(originY, stepY, height), attrs: { units: coordUnits.y } },
    ];
    const attrs: Record<string, NdAttributeValue> = { ...options.attrs };
    if (resolvedCrs) attrs.crs = resolvedCrs.crs;
    const storageDtype = geoTIFFSampleDType(
        typeof image.getSampleFormat === 'function' ? image.getSampleFormat(0) : undefined,
        typeof image.getBitsPerSample === 'function' ? image.getBitsPerSample(0) : undefined,
    );
    if (storageDtype && attrs.storage_dtype === undefined) attrs.storage_dtype = storageDtype;
    const array = await createDataArray({ name: options.name ?? 'band_1', values, shape: [height, width], dims: [axes.y, axes.x], attrs, coords });
    const datasetAttrs: Record<string, NdAttributeValue> = {};
    if (typeof source === 'string') datasetAttrs.source = source;
    if (resolvedCrs) datasetAttrs.crs = resolvedCrs.crs;
    return createDataset({ attrs: datasetAttrs, variables: [array], coords });
}

function centres(origin: number, step: number, length: number): Float64Array {
    return Float64Array.from({ length }, (_, index) => origin + step * (index + 0.5));
}

async function fetchBuffer(url: string, fetchImpl: typeof fetch): Promise<ArrayBuffer> {
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
    return response.arrayBuffer();
}

function toArrayBuffer(source: ArrayBuffer | Uint8Array): ArrayBuffer {
    if (source instanceof Uint8Array) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer;
    return source;
}
