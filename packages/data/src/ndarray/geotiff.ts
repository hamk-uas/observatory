import { fromArrayBuffer } from 'geotiff';
import type { NdAttributeValue, NdCoordinate, NdDataset, NdTypedArray } from './types.js';
import type { GridAxes } from './grid.js';
import { createDataArray, createDataset } from './data-array.js';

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
    const geographic = geoKeys?.GTModelTypeGeoKey === GEOGRAPHIC_MODEL;
    const epsg = geographic ? geoKeys?.GeographicTypeGeoKey : geoKeys?.ProjectedCSTypeGeoKey;
    const axes = options.axes ?? (geographic ? { x: 'lon', y: 'lat' } : { x: 'x', y: 'y' });

    const raster = await image.readRasters({ interleave: true }) as ArrayLike<number>;
    const values: NdTypedArray = raster instanceof Float64Array ? Float64Array.from(raster) : Float32Array.from(raster);
    const nodata = image.getGDALNoData() ?? options.nodata;
    if (nodata !== undefined && nodata !== null) {
        for (let index = 0; index < values.length; index++) if (values[index] === nodata) values[index] = Number.NaN;
    }

    const coordUnits = geographic ? { x: 'degrees_east', y: 'degrees_north' } : { x: 'm', y: 'm' };
    const coords: NdCoordinate[] = [
        { name: axes.x, dim: axes.x, values: centres(originX, stepX, width), attrs: { units: coordUnits.x } },
        { name: axes.y, dim: axes.y, values: centres(originY, stepY, height), attrs: { units: coordUnits.y } },
    ];
    const attrs: Record<string, NdAttributeValue> = { ...options.attrs };
    if (typeof epsg === 'number') attrs.crs = `EPSG:${epsg}`;
    const array = await createDataArray({ name: options.name ?? 'band_1', values, shape: [height, width], dims: [axes.y, axes.x], attrs, coords });
    const datasetAttrs: Record<string, NdAttributeValue> = {};
    if (typeof source === 'string') datasetAttrs.source = source;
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
