import crosswalkDocument from '../schemas/embedded/crosswalk.json';
import registryDocument from '../schemas/embedded/registry.json';
import type { EmbeddedConventionKind, EmbeddedFormatId, EmbeddedNodeType } from './types.js';

/** A format of the registry (`registry.json` of hamk-uas/stac-schema-explorer). */
export interface RegistryFormat {
    readonly id: EmbeddedFormatId;
    readonly title: string;
    readonly schema: string;
    readonly specification: string;
    readonly description: string;
    readonly mediaTypes: readonly string[];
    readonly nodeTypes: readonly EmbeddedNodeType[];
}

/** A convention of the registry and how it is declared or recognised. */
export interface RegistryConvention {
    readonly id: string;
    readonly kind: EmbeddedConventionKind;
    readonly title: string;
    readonly description: string;
    readonly formats: readonly EmbeddedFormatId[];
    readonly authored: boolean;
    readonly specification: string;
    readonly declaration?: { readonly zarrConventions?: { readonly uuid: string }; readonly conventionsAttribute?: string };
    /** Paths into a node; a node with any of them uses the convention (its latest version, unless a version has its own). */
    readonly detection?: readonly (readonly string[])[];
    /** Known versions, latest first; `detection` recognises an older version with other attributes. */
    readonly versions: readonly { readonly version: string; readonly schema: string; readonly specification?: string; readonly detection?: readonly (readonly string[])[] }[];
}

/** Where a field of embedded metadata corresponds to a STAC field (`crosswalk.json`). */
export interface CrosswalkEntry {
    readonly id: string;
    readonly embedded: {
        readonly schema: string;
        /** Path into a node; `*` matches any key or index. */
        readonly path: readonly string[];
        /** `root`, `any`, or the node types the entry applies to. */
        readonly nodes: 'root' | 'any' | readonly EmbeddedNodeType[];
    };
    readonly stac: {
        /** STAC extension schema of the field; absent for STAC core. */
        readonly schema?: string;
        /** Paths tried in order; `{name}` is the node name, `{0}` the value of the first `*`. */
        readonly paths: readonly (readonly (string | number)[])[];
        /** Where to look: the asset object, then the document that holds it. */
        readonly in: readonly ('asset' | 'document')[];
    };
    readonly relation: 'same' | 'converted' | 'related';
    readonly conversion?: 'comma-list' | 'datetime' | 'epsg-code' | 'gdal-geotransform' | 'number';
    readonly note: string;
}

export const embeddedFormats = registryDocument.formats as readonly RegistryFormat[];
export const embeddedConventions = registryDocument.conventions as readonly RegistryConvention[];
export const crosswalkEntries = crosswalkDocument.entries as readonly CrosswalkEntry[];

export function registryFormat(id: EmbeddedFormatId): RegistryFormat {
    const format = embeddedFormats.find(candidate => candidate.id === id);
    if (!format) throw new Error(`Unknown embedded metadata format: ${id}`);
    return format;
}
