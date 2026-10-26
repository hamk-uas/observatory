import type { SchemaResolution } from '../schema-registry.js';

/** Data formats whose embedded metadata can be read. */
export type EmbeddedFormatId = 'zarr-v3' | 'zarr-v2' | 'netcdf' | 'tiff';

/** Kinds of node of a format document: Zarr groups and arrays, netCDF groups and variables, a TIFF file and its images. */
export type EmbeddedNodeType = 'group' | 'array' | 'variable' | 'file' | 'image';

/** A data format, described by its format schema (the counterpart of STAC core). */
export interface EmbeddedFormat {
    readonly id: EmbeddedFormatId;
    readonly title: string;
    /** Format schema that every node is checked against. */
    readonly schemaUri: string;
    readonly specification: string;
}

/** One node of a format document: a Zarr group or array, a netCDF group or variable, a TIFF file or image. */
export interface EmbeddedNode {
    /** Path relative to the asset: `''` for the asset's own node, `name` or `group/name` below it, an image index in TIFF. */
    readonly path: string;
    /** Last segment of the path; for the root, `/` in netCDF and `''` elsewhere. */
    readonly name: string;
    readonly nodeType: EmbeddedNodeType;
    /** The node's metadata exactly as the format and convention schemas see it. */
    readonly metadata: Readonly<Record<string, unknown>>;
}

/**
 * How a convention came to apply: declared in a node's `zarr_conventions`, declared in the global `Conventions`
 * attribute, or recognised from its keys (conventions without a declaration mechanism, such as GDAL's).
 */
export type EmbeddedConventionDeclaration = 'zarr_conventions' | 'Conventions' | 'detected';

/** Kinds of convention (the counterparts of STAC extensions), as listed in the registry. */
export type EmbeddedConventionKind = 'zarr-convention' | 'attribute-convention' | 'format-extension' | 'de-facto';

/** A convention that applies to some nodes of the document. */
export interface EmbeddedConvention {
    /** Registry identifier (`proj`, `cf`, `gdal`, …); `zarr:<uuid, schema or name>` or `conventions:<token>` when unknown. */
    readonly id: string;
    readonly title: string;
    readonly kind: EmbeddedConventionKind;
    /** True when the registry knows the convention, so its fields can be documented. */
    readonly known: boolean;
    readonly declaration: EmbeddedConventionDeclaration;
    /** The declaration as written: the `Conventions` token or the `zarr_conventions` entry. */
    readonly declared?: unknown;
    /** Declared version (`1.11` of `CF-1.11`, `v0.1` of a Zarr convention schema URL). */
    readonly version?: string;
    /** Schema the nodes are validated with: the declared `schema_url` of a Zarr convention, else the documentation schema. */
    readonly schemaUri?: string;
    /** Schema whose titles and descriptions document the convention's fields, when known. */
    readonly documentationUri?: string;
    /** Where {@link schemaUri} came from, or why it could not be loaded. */
    readonly resolution?: SchemaResolution;
    readonly specification?: string;
    /** Paths of the nodes it applies to. */
    readonly nodes: readonly string[];
}

/** A failed check of a node against its format schema or a convention schema. */
export interface EmbeddedValidationWarning {
    /** Path of the node. */
    readonly node: string;
    /** Format id or convention id of the schema. */
    readonly source: string;
    readonly schemaUri: string;
    /** JSON Pointer inside the node. */
    readonly path: string;
    readonly message: string;
}

/**
 * Something a reader should know about what was read; `code` selects an explanation an application can translate, `params`
 * carry its untranslated details.
 * - `consolidated`: nodes below the asset come from consolidated metadata (`count`, `href`).
 * - `store-root`: the asset is a node inside a Zarr store whose consolidated metadata is at `href`.
 * - `not-consolidated`: the store has no consolidated metadata, so only the asset's own node is listed.
 * - `deferred-values`: long TIFF tag arrays are summarised by their length (`tags`).
 * - `truncated`: only the first `count` of `total` nodes were read.
 */
export interface EmbeddedNote {
    readonly code: 'consolidated' | 'store-root' | 'not-consolidated' | 'deferred-values' | 'truncated';
    readonly params: Readonly<Record<string, string | number>>;
}

/** The metadata embedded in a data asset: its format, its nodes, the conventions that apply and their validation. */
export interface EmbeddedMetadata {
    readonly format: EmbeddedFormat;
    /** URL of the asset that was read (after the data context's href resolvers). */
    readonly href: string;
    /** URLs of the documents read: `zarr.json`, `.zmetadata`, or the file itself. */
    readonly sources: readonly string[];
    readonly nodes: readonly EmbeddedNode[];
    readonly conventions: readonly EmbeddedConvention[];
    readonly notes: readonly EmbeddedNote[];
    readonly warnings: readonly EmbeddedValidationWarning[];
}
