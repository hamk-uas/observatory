/**
 * Metadata embedded in data assets: the `zarr.json` of a Zarr store, the attributes of a netCDF file, the tags of a
 * (Geo)TIFF. Read without the data, documented and checked by the format and convention schemas of
 * hamk-uas/stac-schema-explorer (the counterparts of STAC core and extensions), and compared with the asset's STAC.
 *
 * @module
 */
import './dispose-polyfill.js';
import { readTiff } from 'stac-schema-explorer/readers';
import { resolveAssetHref } from './asset-href.js';
import { defaultDataContext, type DataContext } from './context.js';
import type { NetCDFMetadata } from './ndarray/netcdf-metadata.js';
import { embeddedReaderKind } from './embedded-kind.js';
import { findConventions, otherConventions } from './embedded/conventions.js';
import { validateEmbeddedNodes } from './embedded/describe.js';
import { registryFormat } from './embedded/registry.js';
import type { EmbeddedConvention, EmbeddedFormatId, EmbeddedMetadata, EmbeddedNode, EmbeddedNodeType, EmbeddedNote } from './embedded/types.js';
import { readZarrMetadata } from './embedded/zarr.js';

export * from './embedded/types.js';
export { compareWithSTAC, describeEmbeddedField, nodeConventions, type DescribeEmbeddedFieldOptions, type EmbeddedFieldInfo, type EmbeddedFieldSource,
    type STACComparisonTarget, type STACCorrespondence, type STACCorrespondenceStatus } from './embedded/describe.js';
export { embeddedConventions, embeddedFormats, crosswalkEntries, type CrosswalkEntry, type RegistryConvention, type RegistryFormat } from './embedded/registry.js';
export { decodeGeoKeys, parseGDALMetadata } from 'stac-schema-explorer/readers';
export { embeddedReaderKind, type EmbeddedReaderKind } from './embedded-kind.js';

/** Nodes of stac-schema-explorer's readers (`{ path, node }`) as embedded nodes of the given kinds. */
function readerNodes(nodes: readonly { readonly path: string; readonly node: Readonly<Record<string, unknown>> }[], root: EmbeddedNodeType, child: EmbeddedNodeType): EmbeddedNode[] {
    return nodes.map(({ path, node }) => ({ path, name: typeof node.name === 'string' ? node.name : path.slice(path.lastIndexOf('/') + 1),
        nodeType: node.node_type === child ? child : root, metadata: node }));
}

/** An asset (or any data file) whose embedded metadata is to be read. */
export interface EmbeddedMetadataSource {
    readonly href: string;
    /** Media type of the asset, as in STAC. */
    readonly type?: string;
}

export interface ReadEmbeddedMetadataOptions {
    /** Data context whose href resolvers apply and whose schema registry loads (and may fetch) the schemas. */
    readonly context?: DataContext;
    readonly signal?: AbortSignal;
    /**
     * Reads a netCDF file's metadata, for example in a worker with HTTP range requests (map-viewer's
     * `readNetCDFMetadataInWorker`). By default the file is downloaded, at most `maxDownloadBytes` of it.
     */
    readonly readNetCDF?: (href: string, signal?: AbortSignal) => Promise<NetCDFMetadata>;
    /** Largest JSON metadata document read; default 32 MiB. */
    readonly maxDocumentBytes?: number;
    /** Largest netCDF file downloaded without `readNetCDF`; default 64 MiB. */
    readonly maxDownloadBytes?: number;
    /** True in a development server (passed to href resolvers). */
    readonly development?: boolean;
}

/**
 * Reads the metadata embedded in an asset (see {@link embeddedReaderKind}) without its data: the nodes of its format
 * document, the conventions they declare or that are recognised from their keys, and their validation against the format
 * and convention schemas. The schemas are loaded into `context.schemas`, so that {@link describeEmbeddedField} can then
 * document every field with that registry. Schemas of declared but unknown Zarr conventions are fetched when the
 * context's schema hosts allow it.
 */
export async function readEmbeddedMetadata(source: EmbeddedMetadataSource, options: ReadEmbeddedMetadataOptions = {}): Promise<EmbeddedMetadata> {
    const context = options.context ?? defaultDataContext;
    const kind = embeddedReaderKind(source);
    if (!kind) throw new Error(`Embedded metadata of ${source.type ?? 'this kind of'} asset cannot be read: ${source.href}`);
    const href = resolveAssetHref(source.href, { context, development: options.development });
    let format: EmbeddedFormatId;
    let nodes: EmbeddedNode[];
    let sources: string[] = [href];
    let notes: EmbeddedNote[] = [];
    if (kind === 'zarr') {
        const version = /version=(\d)/.exec(source.type ?? '')?.[1];
        const read = await readZarrMetadata(href, { signal: options.signal, maxBytes: options.maxDocumentBytes ?? 32 * 1024 * 1024,
            ...(version === '2' || version === '3' ? { version: Number(version) as 2 | 3 } : {}) });
        ({ format, nodes, sources, notes } = read);
    } else if (kind === 'tiff') {
        format = 'tiff';
        const read = await readTiff(href, options.signal);
        nodes = readerNodes(read.nodes, 'file', 'image');
        notes = read.notes;
    } else {
        format = 'netcdf';
        const read = options.readNetCDF
            ? await options.readNetCDF(href, options.signal)
            : await (await import('./ndarray/netcdf-metadata.js')).readNetCDFMetadata(href, { signal: options.signal, maxDownloadBytes: options.maxDownloadBytes });
        nodes = readerNodes(read.nodes, 'group', 'variable');
    }
    options.signal?.throwIfAborted();

    const registry = registryFormat(format);
    const schemas = context.schemas;
    const conventions: EmbeddedConvention[] = [];
    for (const convention of findConventions(format, nodes)) {
        if (convention.documentationUri) await schemas.load(convention.documentationUri);
        conventions.push(convention.schemaUri ? { ...convention, resolution: await schemas.resolve(convention.schemaUri) } : convention);
    }
    await Promise.all([registry.schema, ...otherConventions(format, conventions).map(convention => convention.versions[0]!.schema)].map(uri => schemas.load(uri)));
    const metadata = {
        format: { id: format, title: registry.title, schemaUri: registry.schema, specification: registry.specification },
        href, sources, nodes, conventions, notes,
    };
    return { ...metadata, warnings: await validateEmbeddedNodes(schemas, metadata, options.signal) };
}
