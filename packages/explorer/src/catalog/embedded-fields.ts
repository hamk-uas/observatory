import type { DataContext } from '@observatory/data';
import { formatNumber } from '@observatory/data/number-format';
import type { EmbeddedFieldInfo, EmbeddedMetadata, EmbeddedNode, STACComparisonTarget, STACCorrespondence } from '@observatory/data/embedded';
import { formatLabel } from '@observatory/map-viewer/labels';
import { escapeJsonPointerSegment, isRecord } from '@observatory/data';
import { isUnderPointer, toDisplayWarnings, type DisplayField, type DisplayWarning } from './display-fields';
import type { ExplorerMessages } from '../i18n';

type EmbeddedModule = typeof import('@observatory/data/embedded');

/** Node members whose entries are listed as fields of their own: attributes of Zarr and netCDF nodes, TIFF tags and GeoKeys. */
const CONTAINERS = new Set(['attributes', 'tags', 'geo_keys']);

export interface EmbeddedFieldGroup {
    /** `format`, `convention:<id>` or `undocumented`. */
    readonly key: string;
    readonly kind: 'format' | 'convention' | 'undocumented';
    readonly title: string;
    /** How a convention applies to the data. */
    readonly subtitle?: string;
    readonly fields: DisplayField[];
}

export interface EmbeddedNodeView {
    readonly groups: readonly EmbeddedFieldGroup[];
    /** STAC correspondences by field (group key and field key). */
    readonly correspondences: ReadonlyMap<string, readonly STACCorrespondence[]>;
    /** Validation warnings about the node itself rather than one of its fields. */
    readonly warnings: readonly DisplayWarning[];
}

export const correspondenceKey = (group: string, field: string) => `${group}\u0000${field}`;

const caches = new WeakMap<DataContext, Map<string, EmbeddedMetadata>>();

/** Embedded metadata read in this session with a data context, by source; the caller bounds its size. */
export function embeddedMetadataCache(context: DataContext): Map<string, EmbeddedMetadata> {
    let cache = caches.get(context);
    if (!cache) caches.set(context, cache = new Map());
    return cache;
}

/**
 * The fields of one node of embedded metadata, grouped by what documents them: the format schema, each convention that
 * applies (declared before recognised), and finally fields nothing documents. Each field carries its validation warnings
 * and, through {@link EmbeddedNodeView.correspondences}, the STAC fields it corresponds to.
 */
export function embeddedNodeView(module: EmbeddedModule, metadata: EmbeddedMetadata, node: EmbeddedNode, options: {
    context: DataContext; locale: string; messages: ExplorerMessages['embedded']; target: STACComparisonTarget;
}): EmbeddedNodeView {
    const describeOptions = { schemas: options.context.schemas, locale: options.locale };
    const paths: (readonly string[])[] = [];
    for (const [key, value] of Object.entries(node.metadata)) {
        if (CONTAINERS.has(key) && isRecord(value)) Object.keys(value).forEach(child => paths.push([key, child]));
        else paths.push([key]);
    }
    const nodeWarnings = metadata.warnings.filter(warning => warning.node === node.path);
    const claimed = new Set<object>();
    const correspondences = module.compareWithSTAC(metadata, node, options.target);
    const groups = new Map<string, EmbeddedFieldGroup>();
    const groupOf = (info: EmbeddedFieldInfo): EmbeddedFieldGroup => {
        const source = info.defined ? info.source : undefined;
        const key = source ? (source.kind === 'format' ? 'format' : `convention:${source.id}`) : 'undocumented';
        let group = groups.get(key);
        if (!group) {
            const convention = source?.kind === 'convention' ? metadata.conventions.find(candidate => candidate.id === source.id) : undefined;
            group = !source ? { key, kind: 'undocumented', title: options.messages.undocumented, fields: [] }
                : source.kind === 'format' ? { key, kind: 'format', title: formatLabel(options.messages.sourceFormat, { title: source.title }), fields: [] }
                    : { key, kind: 'convention', fields: [],
                        title: formatLabel(options.messages.sourceConvention, { title: `${source.title}${convention?.version ? ` ${convention.version}` : ''}` }),
                        subtitle: convention ? options.messages.declaration[convention.declaration] : undefined };
            groups.set(key, group);
        }
        return group;
    };
    const fieldCorrespondences = new Map<string, STACCorrespondence[]>();
    for (const path of paths) {
        const info = module.describeEmbeddedField(metadata, node, path, describeOptions);
        const group = groupOf(info);
        const key = path.at(-1)!;
        const fieldKey = group.fields.some(field => field.key === key) ? path.join('.') : key;
        const pointer = `/${path.map(escapeJsonPointerSegment).join('/')}`;
        const warnings = nodeWarnings.filter(warning => isUnderPointer(warning.path, pointer));
        warnings.forEach(warning => claimed.add(warning));
        const candidates = !info.defined && info.candidates?.length
            ? formatLabel(options.messages.candidates, { conventions: info.candidates.map(candidate => candidate.title).join(', ') }) : undefined;
        group.fields.push({
            key: fieldKey,
            label: info.defined && info.title ? info.title : key,
            description: info.defined ? info.description : candidates ?? options.messages.undocumentedField,
            describe: info.defined ? sub => {
                const nested = module.describeEmbeddedField(metadata, node, [...path, ...sub], describeOptions);
                return nested.defined ? { title: nested.title, description: nested.description } : undefined;
            } : undefined,
            standard: info.defined,
            findings: [],
            value: path.reduce<unknown>((value, segment) => isRecord(value) ? value[segment] : undefined, node.metadata),
            warnings: toDisplayWarnings(warnings.map(warning => ({ path: warning.path, message: `${warning.source}: ${warning.message}` }))),
        });
        const matches = correspondences.filter(match => path.every((segment, index) => match.path[index] === segment));
        if (matches.length) fieldCorrespondences.set(correspondenceKey(group.key, fieldKey), matches);
    }
    const order = (group: EmbeddedFieldGroup) => group.kind === 'format' ? -1 : group.kind === 'undocumented' ? metadata.conventions.length
        : metadata.conventions.findIndex(convention => `convention:${convention.id}` === group.key);
    return {
        groups: [...groups.values()].sort((left, right) => order(left) - order(right)),
        correspondences: fieldCorrespondences,
        warnings: toDisplayWarnings(nodeWarnings.filter(warning => !claimed.has(warning))
            .map(warning => ({ path: warning.path || '/', message: `${warning.source}: ${warning.message}` }))),
    };
}

/** A short description of a node for its summary line: data type and shape, or image size. */
export function embeddedNodeFacts(node: EmbeddedNode, locale = 'en'): string {
    const { metadata } = node;
    const formatDim = (value: unknown) => typeof value === 'number' || typeof value === 'bigint' ? formatNumber(value, locale) : String(value);
    const shape = Array.isArray(metadata.shape) ? metadata.shape.map(formatDim).join(' × ') : undefined;
    const type = typeof metadata.data_type === 'string' ? metadata.data_type : typeof metadata.dtype === 'string' ? metadata.dtype : undefined;
    const dimensions = Array.isArray(metadata.dimension_names) ? metadata.dimension_names
        : Array.isArray(metadata.dimensions) ? metadata.dimensions : undefined;
    if (node.nodeType === 'image' && isRecord(metadata.tags)) {
        const { ImageWidth: width, ImageLength: height } = metadata.tags;
        return typeof width === 'number' && typeof height === 'number' ? `${formatNumber(width, locale)} × ${formatNumber(height, locale)}` : '';
    }
    return [type, shape && (dimensions?.length === Array.from(metadata.shape as unknown[]).length ? `${shape} (${dimensions.join(', ')})` : shape)].filter(Boolean).join(', ');
}
