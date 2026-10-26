/** Kind of reader whose embedded metadata an asset needs; a Zarr store's version is found when it is read. */
export type EmbeddedReaderKind = 'zarr' | 'netcdf' | 'tiff';

const ZARR_DOCUMENT = /\/(zarr\.json|\.zmetadata|\.zgroup|\.zarray|\.zattrs)$/i;

/**
 * Which reader of `@observatory/data/embedded` can read an asset's embedded metadata, from its media type, or from its
 * file name when it has none: Zarr stores (and their `zarr.json` or `.zmetadata` documents), netCDF files and TIFF files.
 * `undefined` for other assets. Cheap: it lets a page offer the reader without loading it.
 */
export function embeddedReaderKind(source: { readonly href: string; readonly type?: string }): EmbeddedReaderKind | undefined {
    let path: string;
    try {
        path = new URL(source.href, 'https://example.invalid/').pathname;
    } catch {
        return undefined;
    }
    const type = source.type?.toLowerCase().replace(/\s+/g, '') ?? '';
    const [essence = ''] = type.split(';');
    if (essence.includes('zarr')) return 'zarr';
    if (['application/netcdf', 'application/x-netcdf', 'application/x-netcdf4'].includes(essence)) return 'netcdf';
    if (essence === 'image/tiff' || essence === 'image/geotiff') return 'tiff';
    if (ZARR_DOCUMENT.test(path)) return 'zarr';
    if (essence && essence !== 'application/octet-stream') return undefined;
    if (/\.zarr\/?$/i.test(path)) return 'zarr';
    if (/\.(nc|nc4|netcdf|cdf)(\.gz)?$/i.test(path)) return 'netcdf';
    if (/\.tiff?$/i.test(path)) return 'tiff';
    return undefined;
}
