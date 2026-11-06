import { isRecord } from '../utils.js';
import { embeddedConventions, type RegistryConvention } from './registry.js';
import type { EmbeddedConvention, EmbeddedFormatId, EmbeddedNode } from './types.js';

/** True when a node has a value at the path (keys of objects only). */
export function hasPath(value: unknown, path: readonly string[]): boolean {
    for (const segment of path) {
        if (!isRecord(value) || !(segment in value)) return false;
        value = value[segment];
    }
    return true;
}

function latest(convention: RegistryConvention) {
    return convention.versions[0]!;
}

type RegistryVersion = RegistryConvention['versions'][number];

function fromRegistry(convention: RegistryConvention, declaration: EmbeddedConvention['declaration'], nodes: string[],
    extra: Partial<EmbeddedConvention> = {}, version: RegistryVersion = latest(convention)): EmbeddedConvention {
    return {
        id: convention.id, title: convention.title, kind: convention.kind, known: true, declaration,
        documentationUri: version.schema, schemaUri: version.schema, specification: version.specification ?? convention.specification,
        nodes, ...extra,
    };
}

/** The versions of a convention recognised from node keys, with their paths: a version's own, else the convention's for the latest. */
function versionDetection(convention: RegistryConvention): { version: RegistryVersion; paths: readonly (readonly string[])[] }[] {
    return convention.versions.flatMap((version, index) => {
        const paths = version.detection ?? (index === 0 ? convention.detection : undefined);
        return paths ? [{ version, paths }] : [];
    });
}

/** The conventions declared in a node's `zarr_conventions`, identified by UUID, then schema URL, then name. */
function zarrConventions(node: EmbeddedNode): EmbeddedConvention[] {
    const attributes = node.metadata.attributes;
    const declared = isRecord(attributes) && Array.isArray(attributes.zarr_conventions) ? attributes.zarr_conventions : [];
    const out: EmbeddedConvention[] = [];
    for (const entry of declared) {
        if (!isRecord(entry)) continue;
        const uuid = typeof entry.uuid === 'string' ? entry.uuid : undefined;
        const schemaUrl = typeof entry.schema_url === 'string' ? entry.schema_url : undefined;
        const name = typeof entry.name === 'string' ? entry.name.replace(/:$/, '') : undefined;
        const known = embeddedConventions.find(convention => convention.kind === 'zarr-convention' && (
            (uuid && convention.declaration?.zarrConventions?.uuid === uuid)
            || (schemaUrl && convention.versions.some(version => version.schema === schemaUrl))
            || (!uuid && !schemaUrl && name === convention.id)));
        const version = known?.versions.find(candidate => candidate.schema === schemaUrl)?.version
            ?? (schemaUrl ? /\/refs\/tags\/([^/]+)\//.exec(schemaUrl)?.[1] : undefined);
        const specification = typeof entry.spec_url === 'string' ? entry.spec_url : undefined;
        if (known) {
            out.push(fromRegistry(known, 'zarr_conventions', [node.path], {
                declared: entry, version, schemaUri: schemaUrl ?? latest(known).schema, ...(specification ? { specification } : {}),
            }));
        } else {
            const id = uuid ?? schemaUrl ?? name ?? 'unnamed';
            out.push({ id: `zarr:${id}`, title: name ?? uuid ?? schemaUrl ?? 'Zarr convention', kind: 'zarr-convention', known: false,
                declaration: 'zarr_conventions', declared: entry, version, schemaUri: schemaUrl, specification, nodes: [node.path] });
        }
    }
    return out;
}

/** Conventions listed in the global `Conventions` attribute, separated by commas or white space. */
function attributeConventions(root: EmbeddedNode | undefined, paths: string[]): EmbeddedConvention[] {
    const attributes = root?.metadata.attributes;
    const value = isRecord(attributes) ? attributes.Conventions : undefined;
    if (typeof value !== 'string') return [];
    const out: EmbeddedConvention[] = [];
    for (const token of value.split(/[\s,]+/).filter(Boolean)) {
        let matched = false;
        for (const convention of embeddedConventions) {
            const pattern = convention.declaration?.conventionsAttribute;
            const match = pattern ? new RegExp(pattern).exec(token) : null;
            if (!match) continue;
            out.push(fromRegistry(convention, 'Conventions', paths, { declared: token, version: match.groups?.version }));
            matched = true;
            break;
        }
        if (!matched) out.push({ id: `conventions:${token}`, title: token, kind: 'attribute-convention', known: false, declaration: 'Conventions', declared: token, nodes: paths });
    }
    return out;
}

/**
 * The conventions that apply to a format document: those declared in each node's `zarr_conventions`, those of the root's
 * `Conventions` attribute (for every node) and, for conventions without a declaration mechanism, those recognised from
 * the keys of some node (also for every node). A convention declared on several nodes is listed once with all of them.
 */
export function findConventions(format: EmbeddedFormatId, nodes: readonly EmbeddedNode[]): EmbeddedConvention[] {
    const paths = nodes.map(node => node.path);
    const found: EmbeddedConvention[] = [];
    const add = (convention: EmbeddedConvention) => {
        const same = found.find(other => other.id === convention.id && other.declaration === convention.declaration && other.schemaUri === convention.schemaUri);
        if (same) (same.nodes as string[]).push(...convention.nodes.filter(path => !same.nodes.includes(path)));
        else found.push({ ...convention, nodes: [...convention.nodes] });
    };
    if (format === 'zarr-v3' || format === 'zarr-v2') nodes.flatMap(zarrConventions).forEach(add);
    if (format !== 'tiff') attributeConventions(nodes.find(node => node.path === ''), paths).forEach(add);
    for (const convention of embeddedConventions) {
        if (!convention.formats.includes(format)) continue;
        for (const { version, paths: detection } of versionDetection(convention)) {
            if (nodes.some(node => detection.some(path => hasPath(node.metadata, path)))) add(fromRegistry(convention, 'detected', paths, {}, version));
        }
    }
    return found;
}

/** Conventions the registry knows for a format that a document did not use: where to look for undocumented fields. */
export function otherConventions(format: EmbeddedFormatId, used: readonly EmbeddedConvention[]): RegistryConvention[] {
    return embeddedConventions.filter(convention => convention.formats.includes(format) && !used.some(other => other.id === convention.id));
}
