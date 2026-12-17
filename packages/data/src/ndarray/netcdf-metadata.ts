import '../dispose-polyfill.js';
import { readNetCDF } from 'stac-schema-explorer/readers';
import type { LoadNetCDFOptions } from './netcdf.js';

/** One group or variable of a netCDF file, as described by the netCDF format schema of embedded metadata. */
export interface NetCDFMetadataNode {
    /** Path of the node within the file: `''` for the root group, `name` or `group/name` below it. */
    readonly path: string;
    /** The node as JSON: `node_type`, `name`, dimensions, type, shape, storage and `attributes`. */
    readonly node: Readonly<Record<string, unknown>>;
}

/** The netCDF data model of a file as JSON, without its data values: what `ncdump -h` shows. */
export interface NetCDFMetadata {
    readonly nodes: readonly NetCDFMetadataNode[];
}

export interface ReadNetCDFMetadataOptions extends Pick<LoadNetCDFOptions, 'signal' | 'rangeRequests' | 'fetch' | 'h5' | 'scratchDir'> {
    /** Largest file downloaded when it cannot be read by range requests; default 64 MiB. */
    maxDownloadBytes?: number;
}

/**
 * Reads the groups, dimensions, variables and attributes of a netCDF file (classic, 64-bit offset or netCDF-4, also
 * gzip-compressed) without its data. With `rangeRequests` in a worker, a netCDF-4 file is read by HTTP range requests: only
 * its metadata blocks are fetched. Otherwise a file is downloaded, at most `maxDownloadBytes` of it. The reader is
 * stac-schema-explorer's (`stac-schema-explorer/readers`), beside the netCDF format schema that describes its nodes.
 */
export async function readNetCDFMetadata(source: ArrayBuffer | Uint8Array | string, options: ReadNetCDFMetadataOptions = {}): Promise<NetCDFMetadata> {
    return { nodes: await readNetCDF(source, options) };
}
