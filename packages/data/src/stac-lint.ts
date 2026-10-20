import { isRecord, resolveSTACHref } from './document-fields.js';
import { lintObservatoryMetadata, observatoryDeclarationNote } from './observatory-metadata.js';
import { getSTACDocumentFieldSchemaInfo, type STACFieldScope, type STACSchemaContext } from './schema-metadata.js';
import { getVendoredExtensionUris, type SchemaRegistry } from './schema-registry.js';
import { defaultDataContext } from './context.js';
import type { STACComponentType } from './types.js';
import { escapeJsonPointerSegment as escapePointerSegment } from './utils.js';

/**
 * Rule-based review of a single STAC document, complementing schema validation. `warning` findings
 * mark fields no governing schema defines (with a recommended standard counterpart); `hint` findings
 * flag interoperability issues and optional improvements, not proof of validity. Messages are English,
 * like extension help, because their audience is the people who build the catalog.
 */
export type STACLintSeverity = 'warning' | 'hint';

export interface STACLintLink {
    readonly href: string;
    readonly title: string;
}

export interface STACLintFinding {
    /** Stable rule identifier, see {@link STAC_LINT_RULES}. */
    readonly code: STACLintRuleCode;
    /** Explanation of what was found. */
    readonly message: string;
    /** JSON Pointer to the offending value; `/` for document-level findings. */
    readonly path: string;
    /** What to use instead, when the rule knows. */
    readonly recommendation?: string;
    readonly links?: readonly STACLintLink[];
    readonly severity: STACLintSeverity;
}

export interface STACLintContext {
    /** Hrefs of the documents between the tree root (first) and this document, exclusive; `root` links must resolve to one of them. */
    readonly ancestorHrefs?: readonly string[];
    /** True for the document the browser started from; only it may omit `parent`. */
    readonly isRoot?: boolean;
    /** URL the document was loaded from; resolves relative link hrefs. */
    readonly sourceHref?: string;
    /** Schema-validation warnings already attached to the document; rules skip paths they cover. */
    readonly validationWarnings?: readonly { readonly message: string; readonly path: string }[];
    /** The registry the document was validated with (its data context's `schemas`); by default that of `defaultDataContext`. */
    readonly schemas?: SchemaRegistry;
}

export const STAC_LINT_RULES = {
    'api-link-relation': { severity: 'hint', title: 'STAC API link relation in a static document' },
    'asset-href-scheme': { severity: 'hint', title: 'Asset href is not an http(s) URL' },
    'asset-type-missing': { severity: 'hint', title: 'Asset without media type' },
    'datacube-variables-array': { severity: 'hint', title: 'cube:variables encoded as an array' },
    'display-config-in-stac': { severity: 'warning', title: 'Display configuration in STAC' },
    'extension-newer-release': { severity: 'hint', title: 'Newer extension release available' },
    'extension-uri-invalid': { severity: 'hint', title: 'Declared extension is not a schema URL' },
    'file-checksum-not-multihash': { severity: 'hint', title: 'file:checksum is not a multihash' },
    'item-datetime-vs-asset-range': { severity: 'hint', title: 'Item datetime while assets carry ranges' },
    'legacy-field': { severity: 'warning', title: 'Field replaced in a newer release' },
    'license-deprecated': { severity: 'hint', title: 'Deprecated license value' },
    'link-type-mismatch': { severity: 'hint', title: 'Uncommon media type on a STAC link' },
    'media-type-nonstandard': { severity: 'hint', title: 'Non-standard media type' },
    'non-standard-field': { severity: 'warning', title: 'Field defined by no governing schema' },
    'parent-link-missing': { severity: 'hint', title: 'No parent link' },
    'providers-host-order': { severity: 'hint', title: 'Provider host role misplaced' },
    'root-link-mismatch': { severity: 'hint', title: 'root link leaves the catalog tree' },
    'root-link-missing': { severity: 'hint', title: 'No root link' },
    'sampling-metadata': { severity: 'hint', title: 'CSV sampling grid is not explicit' },
    'stac-version-outdated': { severity: 'hint', title: 'Older STAC version' },
    'text-encoding': { severity: 'hint', title: 'Text encoding or whitespace problem' },
    'timestamp-without-offset': { severity: 'hint', title: 'Timestamp without time zone' },
    'undeclared-extension': { severity: 'warning', title: 'Extension field without declaration' },
    'variable-metadata': { severity: 'hint', title: 'Reviewed variable metadata' },
    'variable-metadata-invalid': { severity: 'warning', title: 'Ambiguous variable metadata' },
    'zarr-asset-array': { severity: 'hint', title: 'Zarr asset references an array' },
    'zarr-media-type': { severity: 'hint', title: 'Zarr media type without version' },
    'zarr-store-link': { severity: 'hint', title: 'Zarr assets without a store link' },
} as const satisfies Record<string, { severity: STACLintSeverity; title: string }>;

export type STACLintRuleCode = keyof typeof STAC_LINT_RULES;

const EXTENSION_LINKS = {
    alternate: { title: 'Alternate Assets Extension v1.2.0', href: 'https://stac-extensions.github.io/alternate-assets/v1.2.0/schema.json' },
    auth: { title: 'Authentication Extension v1.1.0', href: 'https://stac-extensions.github.io/authentication/v1.1.0/schema.json' },
    contacts: { title: 'Contacts Extension v0.1.1', href: 'https://stac-extensions.github.io/contacts/v0.1.1/schema.json' },
    eopf: { title: 'EOPF STAC Extension v1.2.0', href: 'https://cs-si.github.io/eopf-stac-extension/v1.2.0/schema.json' },
    render: { title: 'Render Extension v2.0.0', href: 'https://stac-extensions.github.io/render/v2.0.0/schema.json' },
    storage: { title: 'Storage Extension v2.0.0', href: 'https://stac-extensions.github.io/storage/v2.0.0/schema.json' },
    table: { title: 'Table Extension v1.2.0', href: 'https://stac-extensions.github.io/table/v1.2.0/schema.json' },
    xarray: { title: 'Xarray Assets Extension v1.0.0', href: 'https://stac-extensions.github.io/xarray-assets/v1.0.0/schema.json' },
} as const satisfies Record<string, STACLintLink>;

/** Prefixes of published extensions that are not vendored, so `findExtensionsDefiningField` cannot see them. */
const KNOWN_PREFIXES: Readonly<Record<string, { link: STACLintLink; name: string }>> = {
    auth: { link: EXTENSION_LINKS.auth, name: 'authentication' },
    eopf: { link: EXTENSION_LINKS.eopf, name: 'eopf-stac-extension' },
    label: { link: { title: 'Label Extension', href: 'https://github.com/stac-extensions/label' }, name: 'label' },
    mlm: { link: { title: 'Machine Learning Model Extension', href: 'https://github.com/stac-extensions/mlm' }, name: 'mlm' },
    pc: { link: { title: 'Point Cloud Extension', href: 'https://github.com/stac-extensions/pointcloud' }, name: 'pointcloud' },
    render: { link: EXTENSION_LINKS.render, name: 'render' },
    sar: { link: { title: 'SAR Extension', href: 'https://github.com/stac-extensions/sar' }, name: 'sar' },
    storage: { link: EXTENSION_LINKS.storage, name: 'storage' },
    table: { link: EXTENSION_LINKS.table, name: 'table' },
    xarray: { link: EXTENSION_LINKS.xarray, name: 'xarray-assets' },
};

/** Unprefixed keys owned by a published, unvendored extension. */
const KNOWN_EXTENSION_KEYS: Readonly<Record<string, { link: STACLintLink; name: string }>> = {
    alternate: { link: EXTENSION_LINKS.alternate, name: 'alternate-assets' },
    contacts: { link: EXTENSION_LINKS.contacts, name: 'contacts' },
};

const COMMON_METADATA_LINK: STACLintLink = { title: 'STAC Common Metadata', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/common-metadata.md' };
const EOPF_EXAMPLE_LINK: STACLintLink = { title: 'ESA EOPF Sentinel-2 L1C collection', href: 'https://stac.browser.user.eopf.eodc.eu/collections/sentinel-2-l1c-zarr3' };
const BASICS_LINK: STACLintLink = { title: 'Titles, descriptions and keywords', href: `${COMMON_METADATA_LINK.href}#basics` };
const PROVIDERS_LINK: STACLintLink = { title: 'Providers: responsibilities and ordering', href: `${COMMON_METADATA_LINK.href}#provider` };
const LICENSE_LINK: STACLintLink = { title: 'STAC licensing and license links', href: `${COMMON_METADATA_LINK.href}#licensing` };
const SPDX_LINK: STACLintLink = { title: 'SPDX license identifiers', href: 'https://spdx.org/licenses/' };
const DATA_VALUES_LINK: STACLintLink = { title: 'Data values: units, types and nodata', href: `${COMMON_METADATA_LINK.href}#data-values` };
const BANDS_LINK: STACLintLink = { title: 'STAC bands and Band Objects', href: `${COMMON_METADATA_LINK.href}#bands` };
const DATETIME_LINK: STACLintLink = { title: 'STAC dates and times', href: `${COMMON_METADATA_LINK.href}#date-and-time` };
const RFC3339_LINK: STACLintLink = { title: 'RFC 3339: timestamps and time-zone offsets', href: 'https://www.rfc-editor.org/rfc/rfc3339.html#section-5.6' };
const COMMONMARK_LINK: STACLintLink = { title: 'CommonMark formatting', href: 'https://spec.commonmark.org/0.29/' };
const EXTENSIONS_GUIDE_LINK: STACLintLink = { title: 'STAC extensions: declarations and custom fields', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/extensions/README.md' };
const GEOJSON_HEIGHT_LINK: STACLintLink = { title: 'GeoJSON coordinates and ellipsoidal height', href: 'https://www.rfc-editor.org/rfc/rfc7946.html#section-3.1.1' };
const ASSETS_LINK: STACLintLink = { title: 'STAC assets: media types and roles', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/assets.md' };
const MEDIA_TYPES_LINK: STACLintLink = { title: 'STAC media-type recommendations', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/best-practices.md#working-with-media-types' };
const IANA_MEDIA_LINK: STACLintLink = { title: 'IANA media-type registry', href: 'https://www.iana.org/assignments/media-types/media-types.xhtml' };
const LINK_RELATIONS_LINK: STACLintLink = { title: 'STAC link relations', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/links.md#relation-types' };
const IANA_RELATIONS_LINK: STACLintLink = { title: 'IANA link relations: about, via, describedby and cite-as', href: 'https://www.iana.org/assignments/link-relations/link-relations.xhtml' };
const MULTIHASH_LINK: STACLintLink = { title: 'Multihash: algorithm, digest length and encoding', href: 'https://github.com/multiformats/multihash#format' };
const DATACUBE_VARIABLES_LINK: STACLintLink = { title: 'Datacube: variables, dimensions and units', href: 'https://github.com/stac-extensions/datacube/blob/v2.3.0/README.md#variable-object' };
const CF_LINK: STACLintLink = { title: 'CF: standard names for measured quantities', href: 'https://github.com/stac-extensions/cf/blob/v1.0.0/README.md#cfstandard_name' };
const ZARR_BEST_PRACTICES = 'https://github.com/radiantearth/stac-best-practices/blob/main/best-practices-zarr.md';
const ZARR_ASSETS_LINK: STACLintLink = { title: 'STAC Zarr best practices: asset organization', href: `${ZARR_BEST_PRACTICES}#asset-organization` };
const ZARR_MEDIA_TYPE_LINK: STACLintLink = { title: 'STAC Zarr best practices: media type', href: `${ZARR_BEST_PRACTICES}#media-type` };
const ZARR_STORE_LINK: STACLintLink = { title: 'STAC Zarr best practices: store link relationship', href: `${ZARR_BEST_PRACTICES}#store-link-relationship` };

const RULE_LINKS: Partial<Record<STACLintRuleCode, readonly STACLintLink[]>> = {
    'api-link-relation': [LINK_RELATIONS_LINK, { title: 'STAC API: endpoints and link relations', href: 'https://github.com/radiantearth/stac-api-spec/blob/v1.0.0/overview.md' }],
    'asset-type-missing': [ASSETS_LINK, MEDIA_TYPES_LINK],
    'display-config-in-stac': [{ title: 'Map viewer: variable display presets', href: 'https://github.com/hamk-uas/observatory/blob/main/packages/map-viewer/README.md#variable-display-presets' }],
    'extension-uri-invalid': [EXTENSIONS_GUIDE_LINK],
    'file-checksum-not-multihash': [MULTIHASH_LINK],
    'license-deprecated': [LICENSE_LINK, SPDX_LINK],
    'link-type-mismatch': [MEDIA_TYPES_LINK, LINK_RELATIONS_LINK],
    'media-type-nonstandard': [MEDIA_TYPES_LINK, IANA_MEDIA_LINK],
    'parent-link-missing': [LINK_RELATIONS_LINK],
    'root-link-mismatch': [LINK_RELATIONS_LINK],
    'root-link-missing': [LINK_RELATIONS_LINK],
    'stac-version-outdated': [
        { title: 'STAC 1.1 changelog', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/CHANGELOG.md' },
        { title: 'Band migration to STAC 1.1', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/best-practices.md#band-migration' },
    ],
    'text-encoding': [{ title: 'JSON text encoding: UTF-8', href: 'https://www.rfc-editor.org/rfc/rfc8259.html#section-8.1' }],
    'timestamp-without-offset': [RFC3339_LINK, DATETIME_LINK],
    'undeclared-extension': [EXTENSIONS_GUIDE_LINK],
    'zarr-asset-array': [ZARR_ASSETS_LINK],
    'zarr-media-type': [ZARR_MEDIA_TYPE_LINK],
    'zarr-store-link': [ZARR_STORE_LINK],
};

interface FieldRecommendation {
    /** Extension (schema path segment) whose declaration makes the field standard once its schema loads; suppresses the finding when declared. */
    readonly declaredBy?: string;
    /** Vendored extension names (path segment of the schema URI) to link; resolved at runtime. */
    readonly extensions?: readonly string[];
    /** A superseded standard field rather than a custom one. */
    readonly legacy?: boolean;
    readonly links?: readonly STACLintLink[];
    readonly recommendation: string;
    readonly scopes?: readonly STACFieldScope[];
    readonly types?: readonly STACComponentType[];
}

const CHECKSUM: FieldRecommendation = {
    recommendation: 'For a file digest, use File Info `file:checksum` with a multihash value (MD5 = `d50110` + 32 hex digits, SHA-256 = `1220` + 64 hex digits) and declare the extension in `stac_extensions`.',
    extensions: ['file'],
    links: [MULTIHASH_LINK, EXTENSIONS_GUIDE_LINK],
};
const PROVIDERS: FieldRecommendation = {
    recommendation: 'Preserve creator/author attribution, affiliations and contact details using the Contacts Extension, even without email addresses. Use `providers` separately for verified data-responsibility roles (`licensor`, `producer`, `processor`, `host`), with `name`, `url` and `description`. Do not automatically convert `creator` to `producer`, infer `licensor` from affiliation, or equate publisher with `host`; do not discard attribution or invent a provider role.',
    links: [PROVIDERS_LINK, EXTENSION_LINKS.contacts, EOPF_EXAMPLE_LINK],
};
const LICENSE: FieldRecommendation = {
    recommendation: 'Licence terms are expressed with core `license` (an SPDX identifier or `"other"`) plus a link with `rel: "license"` to the terms; explain further in `description`.',
    links: [LICENSE_LINK, SPDX_LINK],
};
const STORAGE_V1: FieldRecommendation = {
    recommendation: 'Storage Extension v1 field. v2.0.0 replaced the per-asset fields with `storage:schemes` (a map of scheme objects with `type`, `platform`, `bucket`, `region`) on the Item or Collection and `storage:refs` on each asset; declare the v2.0.0 schema.',
    links: [EXTENSION_LINKS.storage],
    legacy: true,
};
const NODATA: FieldRecommendation = {
    recommendation: 'Use Common Metadata `nodata` (STAC 1.1.0) on the asset or Band Object; `"nan"`, `"inf"` and `"-inf"` are allowed as strings.',
    links: [DATA_VALUES_LINK, BANDS_LINK],
};
const DATETIME: FieldRecommendation = { recommendation: 'Use Common Metadata `datetime` (RFC 3339, UTC), or `start_datetime` + `end_datetime` for a range.', links: [DATETIME_LINK, RFC3339_LINK] };
const START: FieldRecommendation = { recommendation: 'Use Common Metadata `start_datetime` (always together with `end_datetime`; RFC 3339, UTC).', links: [DATETIME_LINK, RFC3339_LINK] };
const END: FieldRecommendation = { recommendation: 'Use Common Metadata `end_datetime` (always together with `start_datetime`; RFC 3339, UTC).', links: [DATETIME_LINK, RFC3339_LINK] };
const CREATED_UPDATED: FieldRecommendation = { recommendation: 'Use Common Metadata `created` / `updated` (RFC 3339, UTC); on assets and links they refer to the data, elsewhere to the metadata.', links: [DATETIME_LINK, RFC3339_LINK] };
const KEYWORDS: FieldRecommendation = { recommendation: 'Use Common Metadata `keywords` (array of strings; STAC 1.1.0 also allows it in Item properties).', links: [BASICS_LINK] };
const TITLE: FieldRecommendation = { recommendation: 'Use Common Metadata `title`.', links: [BASICS_LINK] };
const DESCRIPTION: FieldRecommendation = { recommendation: 'Use Common Metadata `description` (CommonMark).', links: [BASICS_LINK, COMMONMARK_LINK] };
const PLATFORM: FieldRecommendation = { recommendation: 'Use Common Metadata `platform` (e.g. `"sentinel-5p"`), with `constellation` and `mission` where they apply; this is how the ESA EOPF STAC names satellites.', links: [COMMON_METADATA_LINK, EOPF_EXAMPLE_LINK] };
const INSTRUMENTS: FieldRecommendation = { recommendation: 'Use Common Metadata `instruments` (array of lower-case instrument names, e.g. `["tropomi"]`).', links: [COMMON_METADATA_LINK] };
const GSD: FieldRecommendation = { recommendation: 'Use Common Metadata `gsd` only for nominal ground sample distance at the sensor, in metres. Derived raster resolution may use `raster:spatial_resolution` in metres; grid spacing in CRS units belongs in Projection `proj:transform` or Datacube dimensions. Do not rename without checking units and meaning.', links: [COMMON_METADATA_LINK], extensions: ['raster', 'projection', 'datacube'] };
const PRODUCT_TYPE: FieldRecommendation = {
    recommendation: 'Use Product `product:type` only for a product class, as the ESA EOPF STAC does (e.g. `"S02MSIL1C"`), and declare the Product Extension. A dataset identifier is not necessarily a product class; thematic tags belong in `keywords`.',
    extensions: ['product'],
    links: [BASICS_LINK, EOPF_EXAMPLE_LINK],
};
const MEDIA_TYPE: FieldRecommendation = { recommendation: 'The media type of an asset or link goes in its core `type` field (IANA media type, e.g. `application/netcdf`).', links: [ASSETS_LINK, MEDIA_TYPES_LINK, IANA_MEDIA_LINK] };
const FILE_SIZE: FieldRecommendation = { recommendation: 'Use File Info `file:size` (bytes) and declare the extension.', extensions: ['file'] };
const SCI_DOI: FieldRecommendation = { recommendation: 'Use Scientific Citation `sci:doi` (bare DOI, no URL prefix) with a `cite-as` link, and declare the extension.', extensions: ['scientific'], links: [IANA_RELATIONS_LINK] };
const CF_STANDARD_NAME: FieldRecommendation = { recommendation: `Use CF \`cf:standard_name\` inside the Band Object or \`cube:variables\` entry, and declare the CF Extension. For \`table:columns\`, also declare the Observatory extension, which adds CF column placement. ${observatoryDeclarationNote()}`, links: [CF_LINK, BANDS_LINK, DATACUBE_VARIABLES_LINK] };
const PROJ_CODE: FieldRecommendation = {
    recommendation: 'Projection v2.0.0 identifies the CRS with `proj:code` (e.g. `"EPSG:3067"`), or `proj:wkt2` / `proj:projjson` when no authority code exists; declare the extension.',
    extensions: ['projection'],
    legacy: true,
};
const LINK_ABOUT: FieldRecommendation = { recommendation: 'Publish URLs as entries of `links`, with `rel: "about"` for documentation, `"via"` for the origin of the metadata or `"describedby"` for external metadata records.', links: [LINK_RELATIONS_LINK, IANA_RELATIONS_LINK] };

const FIELD_RECOMMENDATIONS: Readonly<Record<string, FieldRecommendation>> = {
    // Non-standard keys seen in a 2026-09-22 census of a production catalog
    access_restriction: {
        recommendation: 'For technical authentication, use the Authentication Extension (`auth:schemes` on the Collection or Item, `auth:refs` on assets and links). Actual legal terms belong in `license` plus a `license` link. Preserve ordering or other restrictions in `description` when neither field represents them.',
        links: [EXTENSION_LINKS.auth, COMMON_METADATA_LINK],
    },
    alternate: {
        recommendation: '`alternate` is the Alternate Assets Extension; declare its schema in `stac_extensions` so the alternate hrefs are validated and labelled.',
        links: [EXTENSION_LINKS.alternate],
        scopes: ['asset'],
        declaredBy: 'alternate-assets',
    },
    contacts: {
        recommendation: 'Preserve dataset creator attribution in `contacts` with `creator` roles where supplied by the source; retain other published roles, affiliations and contact details. Creator credit does not imply responsibility for enquiries or individual field measurements. Declare `https://stac-extensions.github.io/contacts/v0.1.1/schema.json` in `stac_extensions`. Contacts supports publication attribution even without email addresses. Use `providers` separately for verified production, processing, licensing or hosting responsibilities; do not automatically convert `creator` to `producer` or replace individual creators with their organisation.',
        links: [EXTENSION_LINKS.contacts, PROVIDERS_LINK],
        declaredBy: 'contacts',
    },
    crs: {
        recommendation: 'If the only spatial coordinates in this metadata are the STAC bounding box and `crs` merely describes that box, consider removing `crs`: STAC already defines the bounding box coordinate reference system as WGS 84 with longitude/latitude ordering. `crs` is an OGC API - Features Collection field and may list API-supported output CRSs, not the native asset CRS. Preserve API capability metadata at the API. For a verified native data CRS, use Projection `proj:code` (or `proj:wkt2` / `proj:projjson`) on Items/assets and summarise those values in Collection `summaries`; do not blindly rename the array.',
        extensions: ['projection'],
        links: [
            { title: 'STAC Collection spatial extent', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/collection-spec/collection-spec.md#spatial-extent-object' },
            { title: 'OGC API - Features: supported coordinate reference systems', href: 'https://docs.ogc.org/is/18-058r1/18-058r1.html' },
            { title: 'Collection summaries', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/collection-spec/collection-spec.md#summaries' },
        ],
        scopes: ['component'],
    },
    dataset: {
        recommendation: 'For constituent or thematic labels such as `co2` and `ch4`, use `keywords`; describe measured variables in `cube:variables` with units and, where applicable, CF metadata. Use Product `product:type` only if the value actually identifies a product class, not merely a dataset or constituent.',
        scopes: ['properties'],
        links: [
            { title: 'Keywords: descriptive tags', href: `${COMMON_METADATA_LINK.href}#basics` },
            DATACUBE_VARIABLES_LINK,
            CF_LINK,
            { title: 'Product: product type and other fields', href: 'https://github.com/stac-extensions/product/blob/v1.0.0/README.md#fields' },
            EOPF_EXAMPLE_LINK,
        ],
    },
    'gtk:access_constraints': {
        recommendation: 'Actual legal licence terms belong in `license` plus a `license` link; technical authentication can use `auth:schemes`. Preserve ordering and other access restrictions in `description` when these fields do not capture their meaning.',
        links: [COMMON_METADATA_LINK, EXTENSION_LINKS.auth],
    },
    'gtk:purpose': { recommendation: 'The intended use of a dataset is prose: fold it into `description` (CommonMark). STAC has no dedicated field.', links: [BASICS_LINK, COMMONMARK_LINK] },
    'gtk:use_limitation': { recommendation: 'Preserve fitness-for-use, scale and scientific limitations in `description`. Only actual legal licence terms belong in `license` and a `license` link; these meanings are not interchangeable.', links: [COMMON_METADATA_LINK] },
    'in_situ:sensor_height_above_ground': {
        recommendation: `Preserve height above ground separately from absolute altitude, with units and its reference surface. Keep the numeric metre value as \`in_situ:sensor_height_above_ground\` only after verifying the ground reference; otherwise rename it to \`in_situ:sampling_height\`. GeoJSON z is WGS 84 ellipsoidal height in metres, not height above local ground. ${observatoryDeclarationNote()}`,
        links: [GEOJSON_HEIGHT_LINK, EXTENSIONS_GUIDE_LINK],
    },
    'in_situ:station_altitude': {
        recommendation: `Preserve the numeric metre value in \`in_situ:station_altitude\` independently of sensor height and existing geometry z. Add \`in_situ:station_altitude_vertical_datum\` only with a verified datum/CRS identifier; omit it when unknown. Do not overwrite a sensor location with station altitude. GeoJSON z requires WGS 84 ellipsoidal height in metres, which may differ from altitude above sea level. ${observatoryDeclarationNote()}`,
        links: [GEOJSON_HEIGHT_LINK, EXTENSIONS_GUIDE_LINK],
    },
    'storage:endpoint_url': {
        recommendation: 'Defined by no Storage Extension release. Put the endpoint in Storage v2.0.0 `storage:schemes.<name>.platform` on the Item or Collection and point each asset at the scheme with `storage:refs`.',
        links: [EXTENSION_LINKS.storage],
    },
    'storage:platform': STORAGE_V1,
    'storage:region': STORAGE_V1,
    'storage:requester_pays': STORAGE_V1,
    'storage:tier': STORAGE_V1,
    'zenodo:checksum': CHECKSUM,
    // Common renamings of STAC core / Common Metadata fields
    abstract: DESCRIPTION,
    acquisition_date: DATETIME,
    author: PROVIDERS,
    authors: PROVIDERS,
    begin: START,
    bytes: FILE_SIZE,
    checksum: CHECKSUM,
    contact: PROVIDERS,
    content_type: MEDIA_TYPE,
    copyright: LICENSE,
    created_at: CREATED_UPDATED,
    creator: PROVIDERS,
    date: DATETIME,
    date_modified: CREATED_UPDATED,
    datatype: { recommendation: 'Use Common Metadata `data_type` (STAC 1.1.0), e.g. `"float32"`.', links: [COMMON_METADATA_LINK] },
    dtype: { recommendation: 'Use Common Metadata `data_type` (STAC 1.1.0), e.g. `"float32"`.', links: [COMMON_METADATA_LINK] },
    email: PROVIDERS,
    end: END,
    end_date: END,
    end_time: END,
    file_size: FILE_SIZE,
    filesize: FILE_SIZE,
    format: MEDIA_TYPE,
    hash: CHECKSUM,
    homepage: LINK_ABOUT,
    institution: PROVIDERS,
    label: { ...TITLE, scopes: ['component', 'properties'] },
    last_modified: CREATED_UPDATED,
    licence: LICENSE,
    link: LINK_ABOUT,
    md5: CHECKSUM,
    media_type: MEDIA_TYPE,
    mime_type: MEDIA_TYPE,
    mimetype: MEDIA_TYPE,
    modified: CREATED_UPDATED,
    name: { ...TITLE, scopes: ['component', 'properties'] },
    organisation: PROVIDERS,
    organization: PROVIDERS,
    producer: PROVIDERS,
    provider: PROVIDERS,
    publisher: PROVIDERS,
    rights: LICENSE,
    role: { recommendation: 'The field is `roles`, an array of strings (`data`, `metadata`, `thumbnail`, `overview`, …).', links: [ASSETS_LINK] },
    sha1: CHECKSUM,
    sha256: CHECKSUM,
    size: FILE_SIZE,
    start: START,
    start_date: START,
    start_time: START,
    subjects: KEYWORDS,
    summary: DESCRIPTION,
    tags: KEYWORDS,
    terms_of_use: LICENSE,
    themes: KEYWORDS,
    thumbnail: { recommendation: 'Publish previews as assets with role `thumbnail` (small) or `overview` (larger), not as a property.', links: [ASSETS_LINK] },
    time: DATETIME,
    time_end: END,
    time_start: START,
    timestamp: DATETIME,
    topics: KEYWORDS,
    updated_at: CREATED_UPDATED,
    url: LINK_ABOUT,
    website: LINK_ABOUT,
    // Earth-observation fields with extension counterparts (as used by the ESA EOPF STAC)
    baseline: { recommendation: 'Use Processing `processing:version` for the processing baseline (EOPF: `"05.12"`) and declare the extension.', extensions: ['processing'], links: [EOPF_EXAMPLE_LINK] },
    cell_methods: { recommendation: 'Use CF `cf:cell_methods` (array aligned with the variable dimensions) and declare the CF Extension.', extensions: ['cf'] },
    citation: { recommendation: 'Use Scientific Citation `sci:citation` and declare the extension.', extensions: ['scientific'] },
    cloud_cover: { recommendation: 'Use EO `eo:cloud_cover` (percent, 0–100) and declare the EO Extension.', extensions: ['eo'] },
    cloudcover: { recommendation: 'Use EO `eo:cloud_cover` (percent, 0–100) and declare the EO Extension.', extensions: ['eo'] },
    columns: { recommendation: 'Describe tabular data with Table `table:columns` (Column Objects with `name`, `description`, `type`) and declare the extension.', links: [EXTENSION_LINKS.table] },
    dimensions: { recommendation: 'Use Datacube `cube:dimensions` (object keyed by dimension name) and declare the extension.', extensions: ['datacube'] },
    doi: SCI_DOI,
    'eo:bands': { recommendation: 'STAC 1.1.0 Common Metadata `bands` replaced `eo:bands`; EO fields such as `eo:common_name` go inside each Band Object.', links: [BANDS_LINK], extensions: ['eo'], legacy: true },
    epsg: PROJ_CODE,
    fill_value: NODATA,
    _FillValue: NODATA,
    history: { recommendation: 'Use Processing `processing:lineage` (free text) or `processing:software` and declare the extension.', extensions: ['processing'] },
    instrument: INSTRUMENTS,
    level: { recommendation: 'Use Processing `processing:level` (EOPF: `"L1C"`) and declare the extension.', extensions: ['processing'], links: [EOPF_EXAMPLE_LINK] },
    lineage: { recommendation: 'Use Processing `processing:lineage` and declare the extension.', extensions: ['processing'] },
    long_name: { recommendation: 'Use `description` on the Band Object or `cube:variables` entry; STAC has no `long_name`.', links: [BANDS_LINK, DATACUBE_VARIABLES_LINK] },
    mgrs_tile: { recommendation: 'Use Grid `grid:code` (EOPF: `"MGRS-26WNE"`) and, if needed, the MGRS Extension fields; declare the extensions.', extensions: ['grid', 'mgrs'], links: [EOPF_EXAMPLE_LINK] },
    missing_value: NODATA,
    no_data: NODATA,
    nodata_value: NODATA,
    orbit_direction: { recommendation: 'Use Satellite `sat:orbit_state` (`ascending` / `descending`) and declare the extension.', extensions: ['sat'] },
    orbit_state: { recommendation: 'Use Satellite `sat:orbit_state` and declare the extension.', extensions: ['sat'] },
    pixel_size: GSD,
    processing_baseline: { recommendation: 'Use Processing `processing:version` (EOPF: `"05.12"`) and declare the extension.', extensions: ['processing'], links: [EOPF_EXAMPLE_LINK] },
    processing_level: { recommendation: 'Use Processing `processing:level` (EOPF: `"L1C"`) and declare the extension.', extensions: ['processing'], links: [EOPF_EXAMPLE_LINK] },
    processing_version: { recommendation: 'Use Processing `processing:version` and declare the extension.', extensions: ['processing'] },
    product: PRODUCT_TYPE,
    product_type: PRODUCT_TYPE,
    producttype: PRODUCT_TYPE,
    'proj:epsg': PROJ_CODE,
    'proj:wkt': { recommendation: 'Projection v2.0.0 spells it `proj:wkt2`.', extensions: ['projection'], legacy: true },
    publications: { recommendation: 'Use Scientific Citation `sci:publications` (array of `{doi, citation}`) and declare the extension.', extensions: ['scientific'] },
    'raster:bands': { recommendation: 'STAC 1.1.0 Common Metadata `bands` replaced `raster:bands`; Raster fields such as `raster:scale` go inside each Band Object.', links: [BANDS_LINK], extensions: ['raster'], legacy: true },
    relative_orbit: { recommendation: 'Use Satellite `sat:relative_orbit` and declare the extension.', extensions: ['sat'] },
    resolution: GSD,
    satellite: PLATFORM,
    sensor: INSTRUMENTS,
    snow_cover: { recommendation: 'Use EO `eo:snow_cover` (percent, 0–100) and declare the EO Extension.', extensions: ['eo'] },
    software: { recommendation: 'Use Processing `processing:software` (object mapping software name to version) and declare the extension.', extensions: ['processing'] },
    spacecraft: PLATFORM,
    spatial_resolution: GSD,
    standard_name: CF_STANDARD_NAME,
    sun_azimuth: { recommendation: 'Use View Geometry `view:sun_azimuth` and declare the extension.', extensions: ['view'] },
    sun_elevation: { recommendation: 'Use View Geometry `view:sun_elevation` and declare the extension.', extensions: ['view'] },
    tile: { recommendation: 'Use Grid `grid:code` (e.g. `"MGRS-26WNE"`) and declare the extension.', extensions: ['grid'], links: [EOPF_EXAMPLE_LINK] },
    tile_id: { recommendation: 'Use Grid `grid:code` (e.g. `"MGRS-26WNE"`) and declare the extension.', extensions: ['grid'], links: [EOPF_EXAMPLE_LINK] },
    timeliness: { recommendation: 'Use Product `product:timeliness` (ISO 8601 duration) and `product:timeliness_category`, and declare the extension.', extensions: ['product'] },
    units: { recommendation: 'Common Metadata spells it `unit` (STAC 1.1.0), on assets, Band Objects and `cube:variables` entries.', links: [DATA_VALUES_LINK, BANDS_LINK, DATACUBE_VARIABLES_LINK] },
    variables: { recommendation: 'Use Datacube `cube:variables` (object keyed by variable name) and declare the extension.', extensions: ['datacube'] },
    wkt: { recommendation: 'Use Projection `proj:wkt2` and declare the extension.', extensions: ['projection'] },
};

const MEDIA_TYPE_FIXES: Readonly<Record<string, string>> = {
    'application/geojson': 'application/geo+json',
    'application/html': 'text/html',
    'application/netcdf4': 'application/netcdf',
    'application/x-netcdf': 'application/netcdf',
    'image/geotiff': 'image/tiff; application=geotiff',
    'image/tif': 'image/tiff',
    'text/json': 'application/json',
};

const STAC_LINK_TYPES = new Set(['application/json', 'application/geo+json']);
const API_RELATIONS = new Set(['items', 'search', 'conformance', 'service-desc', 'service-doc', 'data', 'queryables', 'sortables']);
const TIMESTAMP_WITHOUT_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const MOJIBAKE = /â€|Ã[\u0080-\u00BF]|Â[\u00A0-\u00BF]|\?\?\?|\uFFFD/;

const RULE_SEVERITY = (code: STACLintRuleCode): STACLintSeverity => STAC_LINT_RULES[code].severity;


function vendoredExtensionLink(name: string): STACLintLink | undefined {
    const uri = getVendoredExtensionUris().find((candidate) => candidate.includes(`/${name}/`));
    if (!uri) return undefined;
    const version = /\/(v\d+(?:\.\d+)*)\//.exec(uri)?.[1] ?? '';
    return { href: uri, title: `${name} ${version}`.trim() };
}

function parseVersion(uri: string): { name: string; version: number[] } | undefined {
    const match = /^https:\/\/stac-extensions\.github\.io\/([^/]+)\/v(\d+(?:\.\d+)*)\/schema\.json$/.exec(uri);
    return match ? { name: match[1]!, version: match[2]!.split('.').map(Number) } : undefined;
}

function documentationLink(link: STACLintLink): STACLintLink {
    const extension = parseVersion(link.href);
    if (extension) {
        const version = `v${extension.version.join('.')}`;
        const sections: Readonly<Record<string, string>> = {
            'classification/v2.0.0': 'classification-types',
            'file/v2.1.0': 'asset--link-object-fields',
            'grid/v1.1.0': 'item-properties-fields',
            'language/v1.0.0': 'fields-for-catalogs-collections-and-item-properties',
            'mgrs/v1.0.0': 'item-properties',
            'sat/v1.2.0': 'item-properties',
            'scientific/v1.0.0': 'item-properties-and-collection-fields',
            'table/v1.2.0': 'item-properties-and-collection-fields',
            'xarray-assets/v1.0.0': 'item-properties-and-collection-fields',
        };
        return { ...link, href: `https://github.com/stac-extensions/${extension.name}/blob/${version}/README.md#${sections[`${extension.name}/${version}`] ?? 'fields'}` };
    }
    if (link.href === EXTENSION_LINKS.eopf.href) {
        return { ...link, href: 'https://github.com/CS-SI/eopf-stac-extension/blob/v1.2.0/README.md#item-properties-or-asset-fields' };
    }
    return link;
}

function compareVersions(left: number[], right: number[]): number {
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
        const delta = (left[index] ?? 0) - (right[index] ?? 0);
        if (delta !== 0) return delta;
    }
    return 0;
}

class Findings {
    readonly list: STACLintFinding[] = [];
    private readonly warned: Set<string>;

    constructor(warnings: STACLintContext['validationWarnings']) {
        this.warned = new Set((warnings ?? []).map((warning) => warning.path));
    }

    add(code: STACLintRuleCode, path: string, message: string, recommendation?: string, links?: readonly STACLintLink[]): void {
        const references = [...new Map([...(links ?? []), ...(RULE_LINKS[code] ?? [])].map(documentationLink).map(link => [link.href, link])).values()];
        this.list.push({ code, path, message, recommendation, links: references.length ? references : undefined, severity: RULE_SEVERITY(code) });
    }

    hasValidationWarning(path: string): boolean {
        return this.warned.has(path);
    }
}

function describeExtension(uri: string): string {
    const parsed = parseVersion(uri);
    return parsed ? `${parsed.name} v${parsed.version.join('.')}` : uri;
}

function recommendationLinks(recommendation: FieldRecommendation): STACLintLink[] {
    return [
        ...(recommendation.extensions ?? []).flatMap((name) => { const link = vendoredExtensionLink(name); return link ? [link] : []; }),
        ...(recommendation.links ?? []),
    ].map(documentationLink);
}

function declaresUnloadedExtension(context: STACSchemaContext, name: string): boolean {
    const { stacExtensions } = context;
    const schemas = context.schemas ?? defaultDataContext.schemas;
    return Array.isArray(stacExtensions) && stacExtensions.some((uri) => {
        if (typeof uri !== 'string' || schemas.has(uri)) return false;
        try {
            const url = new URL(uri);
            return url.protocol === 'https:' && ['stac-extensions.github.io', 'cs-si.github.io'].includes(url.hostname)
                && url.pathname.split('/')[1] === name;
        } catch { return false; }
    });
}

function checkField(findings: Findings, context: STACSchemaContext, scope: STACFieldScope, key: string, path: string, value: unknown): void {
    const info = getSTACDocumentFieldSchemaInfo(context, scope, key);
    if (info.defined) return;
    if (checkDisplayField(findings, key, path)) return;

    const curated: FieldRecommendation | undefined = key === 'access_restriction' && value === 'Authentication required via Fairdata services'
        ? {
            recommendation: 'Include in `description`: "Data download must be done manually via Fairdata Etsin, using the provided link." Retain the public Etsin dataset page in `links`.',
            links: [BASICS_LINK, LINK_RELATIONS_LINK],
        }
        : Object.hasOwn(FIELD_RECOMMENDATIONS, key) ? FIELD_RECOMMENDATIONS[key] : undefined;
    const applies = curated && (!curated.scopes || curated.scopes.includes(scope)) && (!curated.types || curated.types.includes(context.type));
    const prefix = key.includes(':') ? key.slice(0, key.indexOf(':')) : undefined;
    // Declared but unloaded (offline, fetch failed): the `/stac_extensions/<i>` validation warning already explains it.
    const known = prefix ? (Object.hasOwn(KNOWN_PREFIXES, prefix) ? KNOWN_PREFIXES[prefix] : undefined)
        : (Object.hasOwn(KNOWN_EXTENSION_KEYS, key) ? KNOWN_EXTENSION_KEYS[key] : undefined);
    const declaredCandidate = info.candidates?.some((candidate) => { const name = parseVersion(candidate.uri)?.name; return name ? declaresUnloadedExtension(context, name) : false; });
    if ((applies && curated.declaredBy && declaresUnloadedExtension(context, curated.declaredBy)) || (known && declaresUnloadedExtension(context, known.name)) || declaredCandidate) return;

    if (applies) {
        findings.add(curated.legacy ? 'legacy-field' : 'non-standard-field', path,
            curated.legacy ? `\`${key}\` comes from a superseded extension release and no declared schema defines it.` : `\`${key}\` is defined by neither STAC core nor a declared extension.`,
            `Candidate mapping; confirm meaning, units and value shape before changing metadata. ${curated.recommendation}`, recommendationLinks(curated));
        return;
    }
    if (info.candidates?.length) {
        const names = info.candidates.map((candidate) => candidate.title).join(', ');
        findings.add('undeclared-extension', path, `\`${key}\` is not defined here by the resolved schemas; ${names} defines a field with this name.`,
            `Check the field's scope, value and extension version before declaring or migrating to: ${info.candidates.map((candidate) => `\`${candidate.uri}\``).join(', ')}.`,
            info.candidates.map((candidate) => ({ href: candidate.uri, title: candidate.title })));
        return;
    }
    if (known) {
        findings.add('undeclared-extension', path, `\`${key}\` resembles a field of ${known.link.title}, but the resolved schemas do not define it here.`,
            'Check the spelling, placement and chosen release before declaring or changing an extension; a matching prefix alone does not prove this field exists.', [known.link]);
        return;
    }
    if (prefix) {
        findings.add('non-standard-field', path, `\`${key}\` is not defined here by the resolved schemas; this browser has no known match for the \`${prefix}\` prefix.`,
            `Publish a JSON Schema for the \`${prefix}\` extension at a stable https URL and list it in \`stac_extensions\`, or replace the field with a standard counterpart.`, [EXTENSIONS_GUIDE_LINK]);
        return;
    }
    findings.add('non-standard-field', path, `\`${key}\` is an unprefixed custom field not recognised here. Additional properties are permitted, but namespacing avoids collisions.`,
        'Use a standard field if one exists; otherwise prefix the field (`<prefix>:name`) and publish a schema for the prefix. The ESA EOPF STAC is a good reference for standard field choices.',
        [COMMON_METADATA_LINK, EXTENSIONS_GUIDE_LINK, EOPF_EXAMPLE_LINK]);
}

/** Reports a `viewer:*` display field (colour scale or range); returns whether the key is one. */
function checkDisplayField(findings: Findings, key: string, path: string): boolean {
    if (!key.startsWith('viewer:')) return false;
    findings.add('display-config-in-stac', path, `\`${key}\` is viewer display configuration, which no STAC extension defines.`,
        'Remove it from the published STAC. Colour scales and display ranges belong to each observatory\'s configuration, with shared defaults for quantities STAC identifies unambiguously (for example `cf:standard_name` with `unit`) and per-view changes saved in the view.');
    return true;
}

/** Display fields inside objects that field-level checks do not visit: `cube:variables`, `cube:dimensions` and `bands` entries. */
function checkNestedDisplayFields(findings: Findings, container: Record<string, unknown>, basePath: string): void {
    for (const field of ['cube:variables', 'cube:dimensions'] as const) {
        const entries = container[field];
        if (!isRecord(entries)) continue;
        for (const [name, entry] of Object.entries(entries)) {
            if (!isRecord(entry)) continue;
            for (const key of Object.keys(entry)) checkDisplayField(findings, key, `${basePath}/${field}/${escapePointerSegment(name)}/${escapePointerSegment(key)}`);
        }
    }
    if (Array.isArray(container.bands)) {
        container.bands.forEach((band, index) => {
            if (isRecord(band)) for (const key of Object.keys(band)) checkDisplayField(findings, key, `${basePath}/bands/${index}/${escapePointerSegment(key)}`);
        });
    }
}

function checkText(findings: Findings, value: unknown, path: string): void {
    if (typeof value !== 'string') return;
    if (value !== value.trim()) {
        findings.add('text-encoding', path, 'The text has leading or trailing whitespace.', 'Trim the value; browsers display it verbatim.');
    }
    if (MOJIBAKE.test(value)) {
        findings.add('text-encoding', path, 'The text contains characters typical of a UTF-8 encoding error (e.g. `â€™`, `Ã¤`, `???`).', 'Write the JSON as UTF-8 from the original text; STAC documents are always UTF-8.');
    }
}

function checkTimestamp(findings: Findings, value: unknown, path: string, datacube = false): void {
    if (typeof value === 'string' && TIMESTAMP_WITHOUT_OFFSET.test(value) && !findings.hasValidationWarning(path)) {
        findings.add('timestamp-without-offset', path, datacube
            ? `\`${value}\` does not state a time zone. Datacube temporal metadata assumes UTC; this is a semantic check, not a JSON Schema format error.`
            : `\`${value}\` has no time zone; RFC 3339 requires one.`,
            'Determine the original time zone and convert to UTC. Append `Z` only if the value is already known to be UTC.',
            datacube ? [{ title: 'Datacube temporal dimensions: ISO 8601 and UTC', href: 'https://github.com/stac-extensions/datacube/blob/v2.3.0/README.md#temporal-dimension-object' }] : undefined);
    }
}

function isMultihash(value: string): boolean {
    if (!/^(?:[0-9a-f]{2})+$/i.test(value)) return false;
    const bytes = value.match(/../g)!.map(byte => Number.parseInt(byte, 16));
    let offset = 0;
    function readVarint(): number | undefined {
        let result = 0;
        for (let shift = 0; shift <= 49 && offset < bytes.length; shift += 7) {
            const byte = bytes[offset++]!;
            result += (byte & 127) * 2 ** shift;
            if (!Number.isSafeInteger(result)) return undefined;
            if (byte < 128) return shift > 0 && byte === 0 ? undefined : result;
        }
        return undefined;
    }
    const algorithm = readVarint();
    const length = readVarint();
    if (algorithm === undefined || length === undefined || length !== bytes.length - offset) return false;
    const expected = new Map([[0xd5, 16], [0x11, 20], [0x12, 32], [0x13, 64]]).get(algorithm);
    return expected === undefined || expected === length;
}

function checkAsset(findings: Findings, context: STACSchemaContext, asset: Record<string, unknown>, path: string, sourceHref: string | undefined): void {
    if (context.type === 'Feature' || context.type === 'Collection') checkDatacube(findings, asset, path, context.stacExtensions);
    checkNestedDisplayFields(findings, asset, path);
    for (const key of Object.keys(asset)) {
        checkField(findings, context, 'asset', key, `${path}/${escapePointerSegment(key)}`, asset[key]);
    }
    const href = asset.href;
    if (typeof href === 'string' && sourceHref) {
        const resolved = resolveSTACHref(href, sourceHref);
        const scheme = resolved ? new URL(resolved).protocol : undefined;
        if (scheme && scheme !== 'http:' && scheme !== 'https:') {
            findings.add('asset-href-scheme', `${path}/href`, `The asset href uses \`${scheme}//\`, which browsers and most clients cannot fetch directly.`,
                'Publish an https href and keep the object-store location under Alternate Assets `alternate.s3.href`, or describe the bucket with Storage v2.0.0 `storage:schemes` on the Item plus `storage:refs` on the asset so clients can derive the endpoint instead of hard-coding it.',
                [EXTENSION_LINKS.alternate, EXTENSION_LINKS.storage]);
        }
    }
    if (asset.type === undefined) {
        findings.add('asset-type-missing', path, 'The asset has no media type.', 'Add `type` so clients can choose a reader without probing the file, e.g. `application/netcdf`, `image/tiff; application=geotiff`, `text/csv`, `application/vnd.zarr; version=3`.');
    } else if (typeof asset.type === 'string') {
        checkMediaType(findings, asset.type, `${path}/type`, asset['zarr:zarr_format']);
    }
    if (asset['zarr:node_type'] === 'array') {
        findings.add('zarr-asset-array', `${path}/zarr:node_type`, 'The Zarr asset references an array; the STAC Zarr best practices have an asset reference a group.',
            'Point the asset at the group holding the array (equivalent to an xarray Dataset or DataTree) and describe its variables with Datacube `cube:variables`, or with `bands` for multi-channel data, rather than one asset per array.');
    }
    if (typeof asset['file:checksum'] === 'string' && !isMultihash(asset['file:checksum'])) {
        findings.add('file-checksum-not-multihash', `${path}/file:checksum`, '`file:checksum` must be a hex-encoded multihash; an algorithm prefix such as `md5:` is not multihash.',
            'Encode as multihash: MD5 = `d50110` + 32 hex digits, SHA-1 = `1114` + 40, SHA-256 = `1220` + 64.', [vendoredExtensionLink('file')].filter((link): link is STACLintLink => Boolean(link)));
    }
    checkTimestamp(findings, asset.start_datetime, `${path}/start_datetime`);
    checkTimestamp(findings, asset.end_datetime, `${path}/end_datetime`);
}

const ZARR_MEDIA_TYPE = /^application\/(zarr|x-zarr|vnd\+zarr|vnd\.zarr)\s*(;.*)?$/i;

/** True for an asset that is a Zarr store or group: a Zarr media type or Zarr extension fields. */
function isZarrAsset(asset: Record<string, unknown>): boolean {
    return (typeof asset.type === 'string' && ZARR_MEDIA_TYPE.test(asset.type.trim())) || asset['zarr:node_type'] !== undefined || asset['zarr:zarr_format'] !== undefined;
}

function checkMediaType(findings: Findings, type: string, path: string, zarrFormat?: unknown): void {
    const zarr = ZARR_MEDIA_TYPE.exec(type.trim());
    if (zarr) {
        const parameters = (zarr[2] ?? '').split(';').map(parameter => parameter.trim()).filter(Boolean);
        const versioned = parameters.some(parameter => /^version\s*=\s*[23]$/i.test(parameter));
        const standard = zarr[1]!.toLowerCase() === 'vnd.zarr';
        if (standard && versioned) return;
        const version = zarrFormat === 2 || zarrFormat === 3 ? `version=${zarrFormat}` : 'version=3';
        const suggestion = ['application/vnd.zarr', ...(versioned ? [] : [version]), ...parameters].join('; ');
        const versionNote = versioned || zarrFormat === 2 || zarrFormat === 3 ? '' : ' Use `version=2` for a Zarr v2 store.';
        findings.add(standard ? 'zarr-media-type' : 'media-type-nonstandard', path, standard
            ? `\`${type}\` does not state the Zarr format version.`
            : `\`${type}\` is not the Zarr media type of the STAC Zarr best practices.`,
            `Use \`${suggestion}\`.${versionNote} A multiscales group can add \`; profile=multiscales\`.`, [ZARR_MEDIA_TYPE_LINK]);
        return;
    }
    const normalizedType = type.trim().toLowerCase();
    const fix = Object.hasOwn(MEDIA_TYPE_FIXES, normalizedType) ? MEDIA_TYPE_FIXES[normalizedType] : undefined;
    if (fix && fix !== type) {
        findings.add('media-type-nonstandard', path, `\`${type}\` has a more interoperable media-type spelling.`, `Use \`${fix}\`.`);
    }
}

/** Items and Collections with Zarr assets should link the store root with `rel: "store"`. */
function checkZarrStoreLink(findings: Findings, doc: Record<string, unknown>): void {
    const assets = isRecord(doc.assets) ? Object.values(doc.assets).filter(isRecord) : [];
    if (!assets.some(isZarrAsset)) return;
    const links = Array.isArray(doc.links) ? doc.links : [];
    if (links.some(link => isRecord(link) && link.rel === 'store')) return;
    findings.add('zarr-store-link', '/links', 'The document has Zarr assets but no `store` link to the root of their Zarr store.',
        'Add `{"rel": "store", "href": "<store root>", "type": "application/vnd.zarr; version=3"}` so clients can find the root of the Zarr hierarchy; for a virtual store, link its entry point (reference file or Icechunk store).');
}

function checkLinks(findings: Findings, doc: Record<string, unknown>, context: STACLintContext): void {
    const links = Array.isArray(doc.links) ? doc.links : [];
    let hasRoot = false;
    let hasParent = false;
    links.forEach((link, index) => {
        if (!isRecord(link)) return;
        const path = `/links/${index}`;
        const rel = typeof link.rel === 'string' ? link.rel : '';
        if (rel === 'parent') hasParent = true;
        if (rel === 'root') {
            hasRoot = true;
            if (context.sourceHref && typeof link.href === 'string') {
                const resolved = resolveSTACHref(link.href, context.sourceHref);
                // A nested producer STAC may be its own root; anything off the path from the tree root is suspect.
                const accepted = context.isRoot ? [context.sourceHref] : context.ancestorHrefs ? [...context.ancestorHrefs, context.sourceHref] : undefined;
                if (resolved && accepted && !accepted.includes(resolved)) {
                    findings.add('root-link-mismatch', `${path}/href`, context.isRoot
                        ? `The \`root\` link of the root document resolves to \`${resolved}\` instead of the document itself.`
                        : `The \`root\` link resolves to \`${resolved}\`, which is neither the root of this tree nor one of the document's ancestors.`,
                        'Check that `root` identifies the existing root Catalog of the publishing STAC. A nested producer may have its own root; cross-catalog navigation can also legitimately lead outside the current ancestor chain. This hint does not fetch the target or prove it is invalid.');
                }
            }
        }
        if (API_RELATIONS.has(rel) || rel.startsWith('http://www.opengis.net/def/rel/ogc/')) {
            findings.add('api-link-relation', `${path}/rel`, `\`${rel}\` is a STAC API / OGC API – Features relation; static catalogs link their Items with \`rel: "item"\`.`,
                'Keep API relations only when the endpoint is meant to be used by clients of this static copy; otherwise list the Items as `item` links (or `child` Collections).');
        }
        if (['child', 'item', 'parent', 'root', 'collection', 'self'].includes(rel) && typeof link.type === 'string' && !STAC_LINK_TYPES.has(link.type)) {
            findings.add('link-type-mismatch', `${path}/type`, `A \`${rel}\` link points at a STAC document but declares \`${link.type}\`.`, 'Use `application/json` for Catalogs and Collections and `application/geo+json` for Items.');
        }
        if (typeof link.type === 'string') checkMediaType(findings, link.type, `${path}/type`);
    });
    if (!hasRoot) {
        findings.add('root-link-missing', '/links', 'The document has no `root` link.', 'Add `{"rel": "root", "href": "<root catalog>", "type": "application/json"}` so clients can find the catalog root from any document.');
    }
    if (!hasParent && (context.isRoot === false || (!context.isRoot && Boolean(context.ancestorHrefs?.length)))) {
        findings.add('parent-link-missing', '/links', 'The document has no `parent` link although it was reached as a child.', 'Add a `parent` link to the Catalog or Collection that lists this document; only the root Catalog omits it.');
    }
}

function checkExtensions(findings: Findings, doc: Record<string, unknown>, prefixedKeys: readonly string[], plainKeys: readonly string[]): void {
    if (typeof doc.stac_version === 'string' && /^1\.0\.\d+/.test(doc.stac_version)) {
        findings.add('stac-version-outdated', '/stac_version', `STAC ${doc.stac_version} is superseded by 1.1.0.`,
            'Consider STAC 1.1.0 and review its changelog and band-migration guidance; 1.0 documents need not be changed solely for this hint. Coordinate extension upgrades and band-field migrations, then validate the result.');
    }
    const vendored = getVendoredExtensionUris().map(parseVersion).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    if (!Array.isArray(doc.stac_extensions)) return;
    doc.stac_extensions.forEach((uri, index) => {
        const path = `/stac_extensions/${index}`;
        if (typeof uri !== 'string') return;
        if (!URL.canParse(uri) || /^https?:\/\/github\.io\/?$/.test(uri)) {
            const prefixes = [...new Set(prefixedKeys.map((key) => key.slice(0, key.indexOf(':'))))];
            const matching = [
                ...prefixes.flatMap((prefix) => { const known = KNOWN_PREFIXES[prefix]?.link ?? vendoredExtensionLink(prefix); return known ? [known] : []; }),
                ...Object.entries(KNOWN_EXTENSION_KEYS).flatMap(([key, known]) => plainKeys.includes(key) ? [known.link] : []),
            ];
            findings.add('extension-uri-invalid', path, `\`${uri}\` is malformed or a known placeholder rather than an extension schema. Core fields are still recognised.`,
                matching.length
                    ? `Replace it with the schema URIs of the extensions this document actually uses: ${matching.map((link) => `\`${link.href}\``).join(', ')}.`
                    : 'Replace it with the `https://…/schema.json` URI of each extension the document uses, or remove it.',
                matching);
            return;
        }
        const declared = parseVersion(uri);
        if (!declared) return;
        const newer = vendored.find((entry) => entry.name === declared.name && compareVersions(entry.version, declared.version) > 0);
        if (newer) {
            findings.add('extension-newer-release', path, `${describeExtension(uri)} is declared; this browser includes the newer v${newer.version.join('.')} release.`,
                `An upgrade to \`https://stac-extensions.github.io/${newer.name}/v${newer.version.join('.')}/schema.json\` is optional. Check the extension changelog and client compatibility before changing the declaration.`,
                [{ href: `https://github.com/stac-extensions/${newer.name}/blob/v${newer.version.join('.')}/CHANGELOG.md`, title: `${newer.name} changelog` }]);
        }
    });
}

function checkProviders(findings: Findings, providers: unknown, path: string): void {
    if (!Array.isArray(providers)) return;
    const hosts = providers.flatMap((provider, index) => isRecord(provider) && Array.isArray(provider.roles) && provider.roles.includes('host') ? [index] : []);
    if (hosts.length > 1) {
        findings.add('providers-host-order', path, `${hosts.length} providers carry the \`host\` role; Common Metadata allows at most one.`, 'Keep `host` on the organisation that actually serves the files and list it last.', [COMMON_METADATA_LINK]);
    } else if (hosts.length === 1 && hosts[0] !== providers.length - 1) {
        findings.add('providers-host-order', `${path}/${hosts[0]}`, 'The `host` provider is not the last element of `providers`.', 'Providers are listed in chronological order with the host last.', [COMMON_METADATA_LINK]);
    }
}

function checkDatacube(findings: Findings, doc: Record<string, unknown>, basePath: string, extensions: unknown): void {
    const variables = doc['cube:variables'];
    if (Array.isArray(variables)) {
        const names = variables.flatMap((variable) => isRecord(variable) && typeof variable.name === 'string' ? [variable.name] : []);
        const declared = Array.isArray(extensions) ? extensions.find(uri => typeof uri === 'string'
            && /^https:\/\/stac-extensions\.github\.io\/datacube\/v2\.[23]\.0\/schema\.json#?$/.test(uri)) : undefined;
        const version = declared?.includes('/v2.2.0/') ? 'v2.2.0' : 'v2.3.0';
        findings.add('datacube-variables-array', `${basePath}/cube:variables`, '`cube:variables` is an array; the Datacube Extension requires an object keyed by variable name.',
            `Rewrite as \`{${JSON.stringify(names[0] ?? '<variable>')}: {...}}\`, preserving every variable's metadata and ensuring names are unique rather than overwriting duplicates. Supply \`dimensions\` from the data's actual axes; use an empty array for a scalar. In v2.2.0 and v2.3.0, the JSON Schema requires \`dimensions\` and validates optional \`variable_type\` ("data" or "auxiliary"), while the README instead describes required \`type\`. Check consumer expectations; do not blindly rename or add both fields. Declare CF separately if using \`cf:standard_name\`.`,
            [{ ...DATACUBE_VARIABLES_LINK, href: `https://github.com/stac-extensions/datacube/blob/${version}/README.md#variable-object` }, CF_LINK]);
    }
    const dimensions = doc['cube:dimensions'];
    if (isRecord(dimensions)) {
        for (const [name, dimension] of Object.entries(dimensions)) {
            if (!isRecord(dimension) || dimension.type !== 'temporal' || !Array.isArray(dimension.extent)
                || !dimension.extent.every(value => value === null || typeof value === 'string')) continue;
            const dimensionPath = `${basePath}/cube:dimensions/${escapePointerSegment(name)}`;
            dimension.extent.forEach((value, index) => checkTimestamp(findings, value, `${dimensionPath}/extent/${index}`, true));
            if (Array.isArray(dimension.values)) dimension.values.forEach((value, index) => checkTimestamp(findings, value, `${dimensionPath}/values/${index}`, true));
        }
    }
}

function checkItemTemporal(findings: Findings, properties: Record<string, unknown>, assets: Record<string, unknown> | undefined): void {
    if (properties.datetime === null || properties.start_datetime !== undefined || properties.end_datetime !== undefined || !assets) return;
    const ranged = Object.values(assets).filter((asset) => isRecord(asset) && typeof asset.start_datetime === 'string' && typeof asset.end_datetime === 'string');
    if (!ranged.length) return;
    findings.add('item-datetime-vs-asset-range', '/properties/datetime', `The Item has a nominal \`datetime\` while ${ranged.length} of its assets carry time ranges. This can be valid; check whether Item-level coverage would improve discovery.`,
        'If the Item represents an interval, add `start_datetime`/`end_datetime` for that coverage. Keep a meaningful nominal `datetime`, or use null when none exists. Only use Timestamps `published` for an actual publication time.',
        [
            { title: 'Item datetime: observation time or null', href: 'https://github.com/radiantearth/stac-spec/blob/v1.1.0/item-spec/item-spec.md#datetime' },
            { title: 'Time ranges: start_datetime and end_datetime', href: `${COMMON_METADATA_LINK.href}#date-and-time-range` },
            { title: 'Timestamps: publication time (published)', href: 'https://github.com/stac-extensions/timestamps/blob/v1.1.0/README.md#fields' },
        ]);
}

/** Reviews one loaded STAC document. Independent of schema validation; pass its warnings to avoid duplicate reports. */
export function lintSTACDocument(doc: Record<string, unknown>, context: STACLintContext = {}): readonly STACLintFinding[] {
    const type = doc.type;
    if ((type !== 'Catalog' && type !== 'Collection' && type !== 'Feature') || typeof doc.stac_version !== 'string') return [];
    const findings = new Findings(context.validationWarnings);
    const schemaContext: STACSchemaContext = { type, stacVersion: doc.stac_version, stacExtensions: doc.stac_extensions, schemas: context.schemas };
    const prefixedKeys: string[] = [];
    const plainKeys: string[] = [];
    const note = (key: string) => { (key.includes(':') ? prefixedKeys : plainKeys).push(key); };

    for (const key of Object.keys(doc)) {
        note(key);
        checkField(findings, schemaContext, 'component', key, `/${escapePointerSegment(key)}`, doc[key]);
    }
    checkText(findings, doc.title, '/title');
    checkText(findings, doc.description, '/description');
    if (type === 'Collection') { checkDatacube(findings, doc, '', doc.stac_extensions); checkNestedDisplayFields(findings, doc, ''); }
    checkProviders(findings, doc.providers, '/providers');
    if (typeof doc.license === 'string' && ['proprietary', 'various'].includes(doc.license)) {
        findings.add('license-deprecated', '/license', `\`"${doc.license}"\` is a deprecated license value.`, 'Use an SPDX identifier or expression, or `"other"` together with a `license` link to the terms.', [COMMON_METADATA_LINK]);
    }

    const properties = isRecord(doc.properties) ? doc.properties : undefined;
    if (properties) {
        for (const key of Object.keys(properties)) {
            note(key);
            checkField(findings, schemaContext, 'properties', key, `/properties/${escapePointerSegment(key)}`, properties[key]);
        }
        checkText(findings, properties.title, '/properties/title');
        checkText(findings, properties.description, '/properties/description');
        if (type === 'Feature') { checkDatacube(findings, properties, '/properties', doc.stac_extensions); checkNestedDisplayFields(findings, properties, '/properties'); }
        checkProviders(findings, properties.providers, '/properties/providers');
        checkItemTemporal(findings, properties, isRecord(doc.assets) ? doc.assets : undefined);
    }

    for (const [collectionKey, group] of [['assets', doc.assets], ['item_assets', doc.item_assets]] as const) {
        if (!isRecord(group)) continue;
        for (const [key, asset] of Object.entries(group)) {
            if (!isRecord(asset)) continue;
            Object.keys(asset).forEach(note);
            checkAsset(findings, schemaContext, asset, `/${collectionKey}/${escapePointerSegment(key)}`, context.sourceHref);
        }
    }

    checkLinks(findings, doc, context);
    checkZarrStoreLink(findings, doc);
    checkExtensions(findings, doc, prefixedKeys, plainKeys);
    findings.list.push(...lintObservatoryMetadata(doc));
    findings.list.sort((left, right) => left.path.localeCompare(right.path, 'en', { numeric: true }));
    return findings.list;
}

/** Keys of {@link FIELD_RECOMMENDATIONS}; exported so documentation and tests can enumerate the curated table. */
export function getSTACFieldRecommendations(): ReadonlyMap<string, { recommendation: string; links: readonly STACLintLink[] }> {
    return new Map(Object.entries(FIELD_RECOMMENDATIONS).map(([key, entry]) => [key, { recommendation: entry.recommendation, links: recommendationLinks(entry) }]));
}
