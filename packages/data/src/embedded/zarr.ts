import { fetchResource, isRecord } from '../utils.js';
import type { EmbeddedFormatId, EmbeddedNode, EmbeddedNote } from './types.js';

export interface FetchJsonOptions {
    readonly signal?: AbortSignal;
    readonly maxBytes: number;
}

/** A JSON document, or `undefined` when the server says it does not exist (404/403, as object stores answer for missing keys). */
export async function fetchJson(url: string, options: FetchJsonOptions): Promise<unknown> {
    const response = await fetchResource(url, { signal: options.signal, headers: { accept: 'application/json' } });
    if (response.status === 404 || response.status === 403) {
        await response.body?.cancel();
        return undefined;
    }
    if (!response.ok) throw new Error(`Could not read ${url}: ${response.status} ${response.statusText}`);
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > options.maxBytes) {
        await response.body?.cancel();
        throw new Error(`${url} is ${length} bytes, more than the ${options.maxBytes} bytes allowed for a metadata document`);
    }
    const text = await response.text();
    if (text.length > options.maxBytes) throw new Error(`${url} is larger than the ${options.maxBytes} bytes allowed for a metadata document`);
    try {
        return JSON.parse(text);
    } catch (cause) {
        throw new Error(`${url} is not JSON`, { cause });
    }
}

export interface ZarrRead {
    readonly format: EmbeddedFormatId;
    readonly nodes: EmbeddedNode[];
    readonly sources: string[];
    readonly notes: EmbeddedNote[];
}

const lastSegment = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const sortNodes = (nodes: EmbeddedNode[]) => nodes.sort((left, right) => left.path === '' ? -1 : right.path === '' ? 1 : left.path.localeCompare(right.path));

function v3Node(path: string, metadata: Record<string, unknown>): EmbeddedNode {
    return { path, name: lastSegment(path), nodeType: metadata.node_type === 'array' ? 'array' : 'group', metadata };
}

/** The nodes of a Zarr v3 node document: itself and, from its consolidated metadata, everything below it. */
function v3Nodes(document: Record<string, unknown>, prefix = ''): { nodes: EmbeddedNode[]; consolidated: number } {
    const consolidated = isRecord(document.consolidated_metadata) ? document.consolidated_metadata : undefined;
    const children = consolidated && isRecord(consolidated.metadata) ? consolidated.metadata : {};
    // Descendants become nodes of their own; the root keeps a consolidated_metadata without them.
    const { metadata: _children, ...summary } = consolidated ?? {};
    const root = consolidated ? { ...document, consolidated_metadata: summary } : document;
    const nodes: EmbeddedNode[] = prefix ? [] : [v3Node('', root)];
    let count = 0;
    for (const [path, node] of Object.entries(children)) {
        if (!isRecord(node)) continue;
        if (prefix && path !== prefix && !path.startsWith(`${prefix}/`)) continue;
        const relative = prefix ? path.slice(prefix.length).replace(/^\//, '') : path;
        nodes.push(v3Node(relative, node));
        count++;
    }
    return { nodes: sortNodes(nodes), consolidated: count };
}

/** Zarr v2 nodes from consolidated `.zmetadata` content (`<path>/.zgroup`, `.zarray`, `.zattrs` keys). */
function v2Nodes(metadata: Record<string, unknown>, prefix = ''): EmbeddedNode[] {
    const paths = new Map<string, { group?: Record<string, unknown>; array?: Record<string, unknown>; attributes?: Record<string, unknown> }>();
    for (const [key, value] of Object.entries(metadata)) {
        const match = /^(?:(.*)\/)?\.(zgroup|zarray|zattrs)$/.exec(key);
        if (!match || !isRecord(value)) continue;
        const path = match[1] ?? '';
        if (prefix && path !== prefix && !path.startsWith(`${prefix}/`)) continue;
        const relative = prefix ? path.slice(prefix.length).replace(/^\//, '') : path;
        const entry = paths.get(relative) ?? {};
        if (match[2] === 'zgroup') entry.group = value;
        else if (match[2] === 'zarray') entry.array = value;
        else entry.attributes = value;
        paths.set(relative, entry);
    }
    const nodes: EmbeddedNode[] = [];
    for (const [path, entry] of paths) {
        const base = entry.array ?? entry.group;
        if (!base) continue;
        const nodeType = entry.array ? 'array' : 'group';
        nodes.push({ path, name: lastSegment(path), nodeType, metadata: { ...base, node_type: nodeType, attributes: entry.attributes ?? {} } });
    }
    return sortNodes(nodes);
}

/** Store URLs above `base` whose last path segment ends in `.zarr`, nearest first: where a store's root metadata may be. */
function storeRoots(base: string): { root: string; prefix: string }[] {
    const url = new URL(base);
    const segments = url.pathname.split('/').filter(Boolean);
    const out: { root: string; prefix: string }[] = [];
    for (let index = segments.length - 2; index >= 0; index--) {
        if (!/\.zarr$/i.test(segments[index]!)) continue;
        const root = new URL(url);
        root.pathname = `/${segments.slice(0, index + 1).join('/')}`;
        root.search = '';
        out.push({ root: root.toString(), prefix: segments.slice(index + 1).map(decodeURIComponent).join('/') });
    }
    return out;
}

/**
 * Reads the metadata of a Zarr store or of a node inside one: the `zarr.json` of Zarr v3, or the `.zmetadata`, `.zgroup`,
 * `.zarray` and `.zattrs` of Zarr v2. `href` may also be such a metadata document itself. Nodes below the asset are listed
 * only when the store has consolidated metadata, since a store cannot be listed in general.
 */
export async function readZarrMetadata(href: string, options: FetchJsonOptions & { version?: 2 | 3 }): Promise<ZarrRead> {
    const document = /\/(zarr\.json|\.zmetadata|\.zgroup|\.zarray|\.zattrs)$/.exec(new URL(href).pathname)?.[1];
    const base = (document ? href.slice(0, href.lastIndexOf('/')) : href).replace(/\/+$/, '');
    const sources: string[] = [];
    const notes: EmbeddedNote[] = [];
    const get = async (url: string) => {
        const value = await fetchJson(url, options);
        if (value !== undefined) sources.push(url);
        return value;
    };

    if (options.version !== 2 && (!document || document === 'zarr.json')) {
        const node = await get(`${base}/zarr.json`);
        if (isRecord(node) && node.zarr_format === 3) {
            const { nodes, consolidated } = v3Nodes(node);
            if (consolidated) notes.push({ code: 'consolidated', params: { count: consolidated, href: `${base}/zarr.json` } });
            else if (node.node_type === 'group') {
                // A group inside a store: the consolidated metadata of the store root also describes what is below it.
                for (const { root, prefix } of storeRoots(base)) {
                    const rootNode = await get(`${root}/zarr.json`);
                    if (!isRecord(rootNode) || rootNode.zarr_format !== 3) continue;
                    const below = v3Nodes(rootNode, prefix);
                    if (below.consolidated) {
                        nodes.push(...below.nodes.filter(child => child.path !== ''));
                        notes.push({ code: 'store-root', params: { href: `${root}/zarr.json`, path: prefix } });
                    }
                    break;
                }
                if (!notes.length) notes.push({ code: 'not-consolidated', params: { href: `${base}/zarr.json` } });
            }
            return { format: 'zarr-v3', nodes: sortNodes(nodes), sources, notes };
        }
    }

    if (options.version !== 3) {
        const consolidated = !document || document === '.zmetadata' ? await get(`${base}/.zmetadata`) : undefined;
        if (isRecord(consolidated) && isRecord(consolidated.metadata)) {
            const nodes = v2Nodes(consolidated.metadata);
            notes.push({ code: 'consolidated', params: { count: Math.max(0, nodes.length - 1), href: `${base}/.zmetadata` } });
            return { format: 'zarr-v2', nodes, sources, notes };
        }
        for (const { root, prefix } of storeRoots(base)) {
            const rootMetadata = await get(`${root}/.zmetadata`);
            if (!isRecord(rootMetadata) || !isRecord(rootMetadata.metadata)) continue;
            const nodes = v2Nodes(rootMetadata.metadata, prefix);
            if (!nodes.some(node => node.path === '')) continue;
            notes.push({ code: 'store-root', params: { href: `${root}/.zmetadata`, path: prefix } });
            return { format: 'zarr-v2', nodes, sources, notes };
        }
        const group = await get(`${base}/.zgroup`);
        const array = isRecord(group) ? undefined : await get(`${base}/.zarray`);
        const own = isRecord(group) ? group : isRecord(array) ? array : undefined;
        if (own && own.zarr_format === 2) {
            const attributes = await get(`${base}/.zattrs`);
            const nodeType = isRecord(group) ? 'group' : 'array';
            notes.push({ code: 'not-consolidated', params: { href: `${base}/.zattrs` } });
            return { format: 'zarr-v2', nodes: [{ path: '', name: '', nodeType, metadata: { ...own, node_type: nodeType, attributes: isRecord(attributes) ? attributes : {} } }], sources, notes };
        }
    }
    throw new Error(`No Zarr metadata found at ${base}: neither zarr.json (v3) nor .zmetadata, .zgroup or .zarray (v2)`);
}
