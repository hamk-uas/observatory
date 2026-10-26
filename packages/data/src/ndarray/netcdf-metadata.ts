import { DIMENSION_PLACEHOLDER, decodeAttributes, openNetCDFSource, resolveDims, type DimensionInfo, type H5Dataset, type H5Group, type H5Module, type LoadNetCDFOptions } from './netcdf.js';
import type { NdAttributes } from './types.js';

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

/** HDF5 attributes with which netCDF-4 stores its data model; they are not netCDF attributes. */
const INTERNAL_ATTRIBUTES = new Set(['CLASS', 'NAME', 'REFERENCE_LIST', 'DIMENSION_LIST', '_Netcdf4Dimid', '_Netcdf4Coordinates', '_nc3_strict']);

/** A JSON value: non-finite numbers become "NaN", "Infinity" and "-Infinity", as in Zarr. */
function jsonValue(value: unknown): unknown {
    if (typeof value === 'number') return Number.isFinite(value) ? value : Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
    if (Array.isArray(value)) return value.map(jsonValue);
    return value;
}

function jsonAttributes(attrs: NdAttributes): Record<string, unknown> {
    return Object.fromEntries(Object.entries(attrs).filter(([key]) => !INTERNAL_ATTRIBUTES.has(key)).map(([key, value]) => [key, jsonValue(value)]));
}

/** The netCDF type of an HDF5 dataset from h5wasm's type metadata, or from its NumPy-style dtype. */
function netcdfType(dataset: H5Dataset): string {
    const meta = dataset.metadata;
    if (meta?.type !== undefined && meta.size !== undefined) {
        if (meta.type === 0) {
            const names: Record<number, string> = { 1: 'byte', 2: 'short', 4: 'int', 8: 'int64' };
            const name = names[meta.size];
            if (!name) return 'user-defined';
            return meta.signed === false ? (name === 'byte' ? 'ubyte' : name === 'short' ? 'ushort' : name === 'int' ? 'uint' : 'uint64') : name;
        }
        if (meta.type === 1) return meta.size === 4 ? 'float' : meta.size === 8 ? 'double' : 'user-defined';
        if (meta.type === 3) return meta.vlen ? 'string' : 'char';
        return 'user-defined';
    }
    const match = /^[<>|=]?([a-zA-Z])(\d*)$/.exec(dataset.dtype);
    const types: Record<string, string> = { b: 'byte', B: 'ubyte', h: 'short', H: 'ushort', i: 'int', I: 'uint', l: 'int', L: 'uint', q: 'int64', Q: 'uint64', f: 'float', d: 'double', S: 'char' };
    return (match && types[match[1]!]) ?? 'user-defined';
}

function isUnlimited(dataset: H5Dataset): boolean {
    const max = dataset.metadata?.maxshape?.[0];
    return dataset.metadata?.maxshape != null && (max === null || max === undefined || max < 0 || max > Number.MAX_SAFE_INTEGER);
}

function describeHDF5(root: H5Group, h5: H5Module): NetCDFMetadataNode[] {
    const nodes: NetCDFMetadataNode[] = [];
    const visit = (group: H5Group, path: string, inherited: DimensionInfo[]) => {
        const datasets: [string, H5Dataset][] = [];
        const groups: [string, H5Group][] = [];
        for (const key of group.keys()) {
            const child = group.get(key);
            if (child instanceof h5.Dataset) datasets.push([key, child as unknown as H5Dataset]);
            else if (h5.Group && child instanceof h5.Group) groups.push([key, child as unknown as H5Group]);
        }
        const own: DimensionInfo[] = [];
        const unlimited = new Set<string>();
        const placeholders = new Set<string>();
        for (const [name, dataset] of datasets) {
            const attrs = decodeAttributes(dataset.attrs);
            if (attrs.CLASS !== 'DIMENSION_SCALE') continue;
            own.push({ name, length: dataset.shape?.[0] ?? 0, dimid: typeof attrs._Netcdf4Dimid === 'number' ? attrs._Netcdf4Dimid : undefined });
            if (isUnlimited(dataset)) unlimited.add(name);
            if (typeof attrs.NAME === 'string' && attrs.NAME.startsWith(DIMENSION_PLACEHOLDER)) placeholders.add(name);
        }
        const attrs = decodeAttributes(group.attrs);
        nodes.push({ path, node: {
            node_type: 'group',
            name: path ? path.slice(path.lastIndexOf('/') + 1) : '/',
            ...(path ? {} : { format: '_nc3_strict' in attrs ? 'netCDF-4 classic model' : 'netCDF-4' }),
            dimensions: Object.fromEntries(own.map(dim => [dim.name, { size: dim.length, ...(unlimited.has(dim.name) ? { unlimited: true } : {}) }])),
            attributes: jsonAttributes(attrs),
        } });
        // Variables see the dimensions of their group and its ancestors; nearer ones shadow farther ones of the same name.
        const visible = [...own, ...inherited.filter(dim => !own.some(other => other.name === dim.name))];
        for (const [name, dataset] of datasets) {
            if (placeholders.has(name)) continue;
            const variableAttrs = decodeAttributes(dataset.attrs);
            const shape = dataset.shape ?? [];
            const chunks = dataset.metadata?.chunks;
            const filters = dataset.filters ?? [];
            nodes.push({ path: path ? `${path}/${name}` : name, node: {
                node_type: 'variable',
                name,
                data_type: netcdfType(dataset),
                dimensions: shape.length ? resolveDims(dataset, variableAttrs, visible) : [],
                shape: [...shape],
                ...(chunks ? { chunk_shape: [...chunks] } : {}),
                ...(filters.length ? { filters: filters.map(filter => ({ id: filter.id, name: filter.name, ...(filter.cd_values?.length ? { parameters: [...filter.cd_values] } : {}) })) } : {}),
                attributes: jsonAttributes(variableAttrs),
            } });
        }
        for (const [name, child] of groups) visit(child, path ? `${path}/${name}` : name, visible);
    };
    visit(root, '', []);
    return nodes;
}

async function describeClassic(bytes: Uint8Array): Promise<NetCDFMetadataNode[]> {
    const { NetCDFReader } = await import('netcdfjs');
    const reader = new NetCDFReader(bytes);
    const attributes = (list: { name: string; value: unknown }[]) => Object.fromEntries(list.map(attribute => [attribute.name, jsonValue(attribute.value)]));
    const record = reader.recordDimension;
    const dimensionName = (index: number) => reader.dimensions[index]!.name;
    const nodes: NetCDFMetadataNode[] = [{ path: '', node: {
        node_type: 'group',
        name: '/',
        format: reader.version === '64-bit offset format' ? '64-bit offset' : 'classic',
        dimensions: Object.fromEntries(reader.dimensions.map((dimension, index) => [dimension.name, index === record?.id
            ? { size: record.length, unlimited: true } : { size: dimension.size }])),
        attributes: attributes(reader.globalAttributes),
    } }];
    for (const variable of reader.variables) {
        nodes.push({ path: variable.name, node: {
            node_type: 'variable',
            name: variable.name,
            data_type: variable.type,
            dimensions: variable.dimensions.map(dimensionName),
            shape: variable.dimensions.map(index => index === record?.id ? record.length : reader.dimensions[index]!.size),
            attributes: attributes(variable.attributes),
        } });
    }
    return nodes;
}

/**
 * Reads the groups, dimensions, variables and attributes of a netCDF file (classic, 64-bit offset or netCDF-4) without its
 * data. With `rangeRequests` in a worker, a netCDF-4 file is read by HTTP range requests: only its metadata blocks are
 * fetched. Otherwise a file is downloaded, at most `maxDownloadBytes` of it.
 */
export async function readNetCDFMetadata(source: ArrayBuffer | Uint8Array | string, options: ReadNetCDFMetadataOptions = {}): Promise<NetCDFMetadata> {
    const limit = options.maxDownloadBytes ?? 64 * 1024 * 1024;
    const fetchImpl = options.fetch ?? fetch;
    const bounded: typeof fetch = async (input, init) => {
        const response = await fetchImpl(input, init);
        const length = Number(response.headers.get('content-length'));
        if (response.ok && Number.isFinite(length) && length > limit) {
            await response.body?.cancel();
            throw new Error(`The netCDF file is ${length} bytes, more than the ${limit} bytes it may be downloaded with to read its metadata`);
        }
        return response;
    };
    const ranged = options.rangeRequests && !(typeof source === 'string' && /\.gz(?:[?#]|$)/i.test(source));
    const opened = await openNetCDFSource(source, { ...options, fetch: ranged ? fetchImpl : bounded });
    if ('classic' in opened) return { nodes: await describeClassic(opened.classic) };
    try {
        return { nodes: describeHDF5(opened.file, opened.h5) };
    } finally {
        opened.dispose();
    }
}
