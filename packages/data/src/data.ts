import type { STACChildComponentRef, STACItemComponentRef, STACLink } from './types.js';
import type { STACAsset } from './stac.js';
import type { NdDataset } from './ndarray/types.js';
import { buildSTACFrom, buildSTACFromJSON, STACCatalog, STACCatalogLike, STACCollection, STACComponent, STACFeature, type LoadOptions } from './stac.js';
import { isRecord, isSTACLink, resolveSTACHref } from './document-fields.js';
import { LazyResource } from './lazy-resource.js';
import { fetchSTACDocument } from './stac-mirrors.js';
import { defaultDataContext, type DataContext } from './context.js';

type DataProperties = Readonly<Record<string, unknown>>;

/** Where a hierarchy node comes from: a fetched STAC document, locally described data, or a computed product. */
export type DataOrigin = 'stac' | 'local' | 'synthetic';

/** Loads the array data behind an item once its feature metadata is available. */
export type DataLoader = (feature: DataFeature) => Promise<NdDataset>;

/** Describes a data file that is not published through STAC. */
export interface LocalItemInput {
    id: string;
    title: string;
    description?: string;
    /** Absolute URL of the data file. */
    href: string;
    /** Media type of the data file, e.g. `image/tiff; application=geotiff`. */
    type?: string;
    /** `[west, south, east, north]` footprint. */
    bbox?: readonly number[];
    properties?: DataProperties;
}

/** Describes a product computed from other data. */
export interface SyntheticItemInput {
    id: string;
    title: string;
    description?: string;
    properties?: DataProperties;
}

export interface LocalCatalogInput {
    id: string;
    title?: string;
    description?: string;
    itemNodes?: readonly DataItemNode[];
    /** Child catalogs and collections, for example registered catalogs created with {@link DataChildNode.create}. */
    childNodes?: readonly DataChildNode[];
    /** Data context of the catalog; {@link defaultDataContext} by default. */
    context?: DataContext;
}

/** Options of a {@link DataChildNode} that is not a plain STAC `child` link. */
export interface DataChildNodeOptions {
    /** Supplies the component instead of fetching the href, for example from an already fetched document or a constructed catalog. */
    load?: () => Promise<DataComponent>;
    /**
     * The node's ID in catalog paths, replacing the loaded component's `id`. Registered catalogs use their registration
     * key, so paths stay stable and unique however the catalogs name themselves.
     */
    pathId?: string;
    /** Data context the component is fetched with; {@link defaultDataContext} by default. */
    context?: DataContext;
}

export interface DataItemNodeOptions {
    origin?: DataOrigin;
    context?: DataContext;
    /** Supplies the feature instead of fetching `href`. */
    feature?: () => Promise<DataFeature>;
    data?: DataLoader;
}

function syntheticHref(kind: 'local' | 'synthetic', id: string): string {
    return `urn:observatory:${kind}:${encodeURIComponent(id)}`;
}

function inheritProperties(
    ownProperties: Readonly<Record<string, unknown>> | undefined,
    parentProperties?: DataProperties,
): DataProperties {
    if (!ownProperties && !parentProperties) {
        return {};
    }

    const properties = parentProperties ? Object.create(parentProperties) : {};
    for (const [key, value] of Object.entries(ownProperties ?? {})) {
        Object.defineProperty(properties, key, { enumerable: true, configurable: true, writable: true, value });
    }
    return properties;
}

export function materializeProperties(properties: DataProperties): DataProperties {
    const entries: [string, unknown][] = [];
    for (const key in properties) entries.push([key, properties[key]]);
    return Object.fromEntries(entries);
}

function toAssetProperties(asset: STACAsset): Readonly<Record<string, unknown>> {
    const { href: _href, roles: _roles, title: _title, ...properties } = asset;
    return properties;
}

function toChildNodes(links: readonly STACLink[] | undefined, baseHref: string, context: DataContext): DataChildNode[] {
    return links
        ?.filter((link): link is STACChildComponentRef => link.rel === 'child')
        .flatMap(link => {
            const href = resolveSTACHref(link.href, baseHref);
            return href ? [new DataChildNode(link, href, { context })] : [];
        }) ?? [];
}

function toItemNodes(
    links: readonly STACLink[] | undefined,
    baseHref: string,
    parentProperties: DataProperties,
    context: DataContext,
): DataItemNode[] {
    return links
        ?.filter((link): link is STACItemComponentRef => link.rel === 'item')
        .flatMap(link => {
            const href = resolveSTACHref(link.href, baseHref);
            return href ? [new DataItemNode(link, href, parentProperties, { context })] : [];
        }) ?? [];
}

function toDataAssets(
    assets: Readonly<Record<string, STACAsset>>,
    baseHref: string,
    parentProperties: DataProperties,
): DataAsset[] {
    return Object.entries(assets).flatMap(([key, asset]) => {
        if (typeof asset.href !== 'string' || asset.roles?.includes('data') !== true) {
            return [];
        }

        const href = resolveSTACHref(asset.href, baseHref);
        return href ? [new DataAsset(key, asset, href, parentProperties)] : [];
    });
}

function toDataComponent(
    stac: STACComponent,
    parentProperties: DataProperties = {},
): DataComponent {
    if (stac instanceof STACCatalog) {
        return new DataCatalog(stac);
    }

    if (stac instanceof STACCollection) {
        return new DataCollection(stac);
    }

    if (stac instanceof STACFeature) {
        return new DataFeature(stac, parentProperties);
    }

    throw new Error(`Unsupported STAC type: ${stac.type}`);
}

async function loadDataFrom(href: string, context: DataContext, parentProperties: DataProperties = {}): Promise<DataComponent> {
    const stac = await buildSTACFrom(href, { context });
    const component = toDataComponent(stac, parentProperties);
    if (component instanceof DataCatalog && !component.childNodes.length) await addApiCollections(component);
    return component;
}

const maxCollectionPages = 100;

/**
 * A STAC API landing page lists its collections at the `data` link (`/collections`) rather than as `child` links.
 * Those collections become child nodes, built from the listed documents without fetching each one again.
 */
async function addApiCollections(catalog: DataCatalog): Promise<void> {
    const link = catalog.stac.links.find(candidate => {
        const type = Reflect.get(candidate, 'type');
        return candidate.rel === 'data' && (type === undefined || (typeof type === 'string' && type.includes('json')));
    });
    let next = link && resolveSTACHref(link.href, catalog.href);
    const seen = new Set<string>();
    for (let page = 0; next && !seen.has(next) && page < maxCollectionPages; page++) {
        seen.add(next);
        const { response, href: pageHref } = await fetchSTACDocument(next, catalog.context);
        if (!response.ok) throw new Error(`Failed to load STAC API collections from ${pageHref}: ${response.status} ${response.statusText}`);
        const body = await response.json() as unknown;
        if (!isRecord(body) || !Array.isArray(body.collections)) return;
        for (const raw of body.collections) {
            if (!isRecord(raw) || typeof raw.id !== 'string') continue;
            const self = Array.isArray(raw.links) ? raw.links.find(candidate => isSTACLink(candidate) && candidate.rel === 'self') : undefined;
            const href = (isSTACLink(self) ? resolveSTACHref(self.href, pageHref) : undefined) ?? `${pageHref.replace(/[?#].*$/, '').replace(/\/$/, '')}/${encodeURIComponent(raw.id)}`;
            const title = typeof raw.title === 'string' && raw.title ? raw.title : raw.id;
            catalog.addChildNode(DataChildNode.create(href, { title, context: catalog.context, load: async () => toDataComponent(await buildSTACFromJSON(raw, href, { context: catalog.context })) }));
        }
        const following = Array.isArray(body.links) ? body.links.find(candidate => isSTACLink(candidate) && candidate.rel === 'next') : undefined;
        next = isSTACLink(following) ? resolveSTACHref(following.href, pageHref) : undefined;
    }
}

/**
 * Base wrapper for loaded data hierarchy nodes.
 *
 * Each node references its underlying pure STAC object through {@link stac}.
 */
export abstract class DataComponent<TSTAC extends STACComponent = STACComponent> {
    constructor(readonly stac: TSTAC) {}

    get href() { return this.stac.sourceHref; }
    get id() { return this.stac.id; }
    get stac_version() { return this.stac.stac_version; }
    get type() { return this.stac.type; }
    get validationWarnings() { return this.stac.validationWarnings; }
    get metadataRewrites() { return this.stac.metadataRewrites; }
    /** The data context the component was loaded with; its links load with the same context. */
    get context(): DataContext { return this.stac.context; }
}

/**
 * Lazy navigation node for a single STAC child link.
 *
 * The underlying data component is not fetched until {@link DataChildNode.get}
 * is called for the first time. Concurrent callers share a single in-flight
 * request; a failed request is cleared so it can be retried.
 */
export class DataChildNode {
    readonly #resource: LazyResource<DataComponent>;
    /** ID of this node in catalog paths when it differs from the loaded component's `id` (see {@link DataChildNodeOptions.pathId}). */
    readonly pathId: string | undefined;

    constructor(
        private readonly ref: STACChildComponentRef,
        private readonly resolvedHref: string = ref.href,
        options: DataChildNodeOptions = {},
    ) {
        const context = options.context ?? defaultDataContext;
        this.#resource = new LazyResource(options.load ?? (() => loadDataFrom(this.resolvedHref, context)));
        this.pathId = options.pathId;
    }

    /** A child node for `href` (an absolute URL or a synthetic URN) with an optional title, loader and path ID. */
    static create(href: string, options: DataChildNodeOptions & { title?: string } = {}): DataChildNode {
        const { title, ...rest } = options;
        return new DataChildNode({ rel: 'child', href, ...(title ? { title } : {}) }, href, rest);
    }

    get href() { return this.resolvedHref; }
    get title() { return this.ref.title; }
    get loaded() { return this.#resource.loaded; }

    get(): Promise<DataComponent> {
        return this.#resource.get();
    }
}

/**
 * Lazy navigation node for a single STAC item link.
 *
 * The underlying data feature is not fetched until {@link DataItemNode.get} is
 * called for the first time. Concurrent callers share a single in-flight
 * request; a failed request is cleared so it can be retried.
 *
 * Nodes created with {@link DataItemNode.local} or {@link DataItemNode.synthetic}
 * additionally cache the item's array data, loaded on first {@link DataItemNode.data}.
 */
export class DataItemNode {
    readonly #resource: LazyResource<DataFeature>;
    readonly #data: LazyResource<NdDataset> | undefined;
    readonly #context: DataContext;
    readonly origin: DataOrigin;

    constructor(
        private readonly ref: STACItemComponentRef,
        private readonly resolvedHref: string = ref.href,
        private readonly parentProperties: DataProperties = {},
        options: DataItemNodeOptions = {},
    ) {
        this.origin = options.origin ?? 'stac';
        this.#context = options.context ?? defaultDataContext;
        this.#resource = new LazyResource(options.feature ?? (() => this.#loadFeature()));
        const load = options.data;
        this.#data = load && new LazyResource(async () => load(await this.get()));
    }

    /** Wraps a data file outside STAC as an item whose single `data` asset points at `href`. */
    static local(input: LocalItemInput, loadData: DataLoader): DataItemNode {
        const feature = new DataFeature(new STACFeature({
            type: 'Feature',
            stac_version: '1.0.0',
            id: input.id,
            sourceHref: syntheticHref('local', input.id),
            ...(input.bbox ? { bbox: [...input.bbox] } : {}),
            geometry: null,
            properties: { title: input.title, datetime: null, ...(input.description ? { description: input.description } : {}), ...input.properties },
            links: [],
            assets: { data: { href: input.href, title: input.title, roles: ['data'], ...(input.type ? { type: input.type } : {}) } },
        }));
        return new DataItemNode({ rel: 'item', href: input.href, title: input.title }, feature.href, {}, { origin: 'local', feature: async () => feature, data: loadData });
    }

    /** Wraps a computed product as an item; `compute` runs on first {@link DataItemNode.data}. */
    static synthetic(input: SyntheticItemInput, compute: (feature: DataFeature) => Promise<NdDataset>): DataItemNode {
        const href = syntheticHref('synthetic', input.id);
        const feature = new DataFeature(new STACFeature({
            type: 'Feature',
            stac_version: '1.0.0',
            id: input.id,
            sourceHref: href,
            geometry: null,
            properties: { title: input.title, datetime: null, ...(input.description ? { description: input.description } : {}), ...input.properties },
            links: [],
            assets: {},
        }));
        return new DataItemNode({ rel: 'item', href, title: input.title }, href, {}, { origin: 'synthetic', feature: async () => feature, data: compute });
    }

    get href() { return this.resolvedHref; }
    get title() { return this.ref.title; }
    get loaded() { return this.#resource.loaded; }
    /** True when the node knows how to load array data. */
    get hasData() { return this.#data !== undefined; }
    get dataLoaded() { return this.#data?.loaded ?? false; }

    get(): Promise<DataFeature> {
        return this.#resource.get();
    }

    /** Array data for this item, loaded once and cached until {@link DataItemNode.disposeData}. */
    data(): Promise<NdDataset> {
        if (!this.#data) return Promise.reject(new Error(`Item ${this.resolvedHref} has no data loader`));
        return this.#data.get();
    }

    /** Frees cached array data (also once a pending load settles); a later {@link DataItemNode.data} reloads. */
    disposeData(): void {
        this.#data?.reset()?.then(dataset => dataset.dispose(), () => {});
    }

    async #loadFeature(): Promise<DataFeature> {
        const component = await loadDataFrom(this.resolvedHref, this.#context, this.parentProperties);
        if (!(component instanceof DataFeature)) {
            throw new Error(`STAC item link ${this.resolvedHref} did not resolve to a Feature`);
        }
        return component;
    }
}

/** A loaded data asset with metadata inherited from its parent feature. */
export class DataAsset {
    readonly properties: DataProperties;
    readonly href: string;

    constructor(
        readonly key: string,
        readonly stac: STACAsset,
        resolvedHref: string,
        parentProperties: DataProperties = {},
    ) {
        this.href = resolvedHref;
        this.properties = inheritProperties(toAssetProperties(stac), parentProperties);
    }

    get roles(): readonly string[] { return this.stac.roles ?? []; }
    get title() { return this.stac.title; }
    get ownProperties(): DataProperties { return toAssetProperties(this.stac); }
    get effectiveProperties(): DataProperties { return materializeProperties(this.properties); }
}

/** Shared base wrapper for loaded catalogs and collections. */
export abstract class DataCatalogLike<TSTAC extends STACCatalogLike = STACCatalogLike> extends DataComponent<TSTAC> {
    readonly #childNodes: DataChildNode[];
    readonly #itemNodes: DataItemNode[];

    constructor(stac: TSTAC, parentProperties: DataProperties = {}) {
        super(stac);
        this.#childNodes = toChildNodes(stac.links, this.href, stac.context);
        this.#itemNodes = toItemNodes(stac.links, this.href, parentProperties, stac.context);
    }

    get childNodes(): readonly DataChildNode[] {
        return this.#childNodes;
    }

    get itemNodes(): readonly DataItemNode[] {
        return this.#itemNodes;
    }

    /** Adds a child catalog or collection alongside those linked from the STAC document. */
    addChildNode(node: DataChildNode): void {
        this.#childNodes.push(node);
    }

    /** Adds an item (typically local or synthetic) alongside those linked from the STAC document. */
    addItemNode(node: DataItemNode): void {
        this.#itemNodes.push(node);
    }

    /** Frees array data cached in this catalog's item nodes. */
    disposeData(): void {
        for (const node of this.#itemNodes) node.disposeData();
    }
}

/** A loaded top-level STAC catalog with lazy child navigation. */
export class DataCatalog extends DataCatalogLike<STACCatalog> {
    /** Creates an in-memory catalog for data that is not published through STAC. */
    static local(input: LocalCatalogInput): DataCatalog {
        const catalog = new DataCatalog(new STACCatalog({
            type: 'Catalog',
            stac_version: '1.0.0',
            id: input.id,
            sourceHref: syntheticHref('local', input.id),
            ...(input.title ? { title: input.title } : {}),
            description: input.description ?? '',
            links: [],
        }, input.context));
        for (const node of input.childNodes ?? []) catalog.addChildNode(node);
        for (const node of input.itemNodes ?? []) catalog.addItemNode(node);
        return catalog;
    }
}

/** A loaded STAC collection with lazy child and item navigation. */
export class DataCollection extends DataCatalogLike<STACCollection> {
    readonly #properties: DataProperties;
    readonly #itemsHref: string | undefined;

    constructor(stac: STACCollection) {
        const defaults = Object.fromEntries(['description', 'table:columns', 'cube:variables', 'cube:dimensions', 'item_assets']
            .filter(key => stac.raw[key] !== undefined).map(key => [key, stac.raw[key]]));
        const properties = inheritProperties(stac.properties, defaults);
        super(stac, properties);
        this.#properties = properties;
        this.#itemsHref = findItemsApiHref(stac.links, this.href);
    }

    get ownProperties(): DataProperties { return this.stac.properties; }
    get effectiveProperties(): DataProperties { return materializeProperties(this.properties); }

    get properties(): DataProperties {
        return this.#properties;
    }

    /** URL of the STAC API `items` endpoint linked from this collection, when there is one. */
    get itemsHref(): string | undefined {
        return this.#itemsHref;
    }

    /** Loads a page of the linked `items` endpoint; without `href` the first page. Follow {@link DataItemsPage.next} for more. */
    async loadItemsPage(href: string | undefined = this.#itemsHref): Promise<DataItemsPage> {
        if (!href) throw new Error(`Collection ${this.href} has no items API link`);
        return loadItemsPage(href, this.#properties, this.context);
    }

    /** Looks an item up by ID at the linked `items` endpoint; resolves to `undefined` when the API has no such item. */
    async findApiItem(id: string): Promise<DataItemNode | undefined> {
        if (!this.#itemsHref) return undefined;
        const base = new URL(this.#itemsHref);
        base.search = '';
        base.hash = '';
        const href = `${base.href.replace(/\/$/, '')}/${encodeURIComponent(id)}`;
        const { response, href: itemHref } = await fetchSTACDocument(href, this.context);
        if (response.status === 404) return undefined;
        if (!response.ok) throw new Error(`Failed to load STAC item from ${itemHref}: ${response.status} ${response.statusText}`);
        return toApiItemNode(await response.json() as unknown, itemHref, this.#properties, this.context);
    }
}

/** A loaded STAC feature with inherited metadata and filtered data assets. */
export class DataFeature extends DataComponent<STACFeature> {
    readonly #dataAssets: readonly DataAsset[];
    readonly #properties: DataProperties;

    constructor(stac: STACFeature, parentProperties: DataProperties = {}) {
        super(stac);
        this.#properties = inheritProperties(stac.properties, parentProperties);
        this.#dataAssets = toDataAssets(stac.assets, this.href, this.#properties);
    }

    get dataAssets(): readonly DataAsset[] {
        return this.#dataAssets;
    }

    get ownProperties(): DataProperties { return this.stac.properties; }
    get effectiveProperties(): DataProperties { return materializeProperties(this.properties); }

    get properties(): DataProperties {
        return this.#properties;
    }
}

/** One page of items from a STAC API `items` endpoint. */
export interface DataItemsPage {
    nodes: DataItemNode[];
    /** URL of the following page, when the server offers one. */
    next?: string;
    /** Total number of items the server reports for the endpoint. */
    matched?: number;
}

function findItemsApiHref(links: readonly STACLink[], baseHref: string): string | undefined {
    const link = links.find(candidate => {
        const type = Reflect.get(candidate, 'type');
        return candidate.rel === 'items' && (type === undefined || (typeof type === 'string' && type.includes('json')));
    });
    return link && resolveSTACHref(link.href, baseHref);
}

function toApiItemNode(raw: unknown, fallbackHref: string, parentProperties: DataProperties, context: DataContext): DataItemNode | undefined {
    if (!isRecord(raw) || typeof raw.id !== 'string') return undefined;
    const self = Array.isArray(raw.links) ? raw.links.find(link => isSTACLink(link) && link.rel === 'self') : undefined;
    const href = (isSTACLink(self) ? resolveSTACHref(self.href, fallbackHref) : undefined) ?? fallbackHref;
    const title = isRecord(raw.properties) && typeof raw.properties.title === 'string' ? raw.properties.title : raw.id;
    return new DataItemNode({ rel: 'item', href, title }, href, parentProperties, {
        context,
        feature: async () => {
            const stac = await buildSTACFromJSON(raw, href, { context });
            if (!(stac instanceof STACFeature)) throw new Error(`STAC API item ${href} is not a Feature`);
            return new DataFeature(stac, parentProperties);
        },
    });
}

async function loadItemsPage(href: string, parentProperties: DataProperties, context: DataContext): Promise<DataItemsPage> {
    const { response, href: pageHref } = await fetchSTACDocument(href, context);
    if (!response.ok) throw new Error(`Failed to load STAC items from ${pageHref}: ${response.status} ${response.statusText}`);
    const page = await response.json() as unknown;
    if (!isRecord(page) || !Array.isArray(page.features)) throw new Error(`STAC items from ${pageHref} are not a FeatureCollection`);
    const nodes = page.features.flatMap(feature => {
        const node = toApiItemNode(feature, pageHref, parentProperties, context);
        return node ? [node] : [];
    });
    const next = Array.isArray(page.links) ? page.links.find(link => isSTACLink(link) && link.rel === 'next') : undefined;
    return {
        nodes,
        ...(isSTACLink(next) ? { next: resolveSTACHref(next.href, pageHref) } : {}),
        ...(typeof page.numberMatched === 'number' ? { matched: page.numberMatched } : {}),
    };
}

/**
 * Fetches a STAC document from `href` and wraps it in the lazy data hierarchy. The hierarchy loads with
 * `options.context` ({@link defaultDataContext} by default), its children included.
 */
export async function buildDataFrom(href: string, options: LoadOptions = {}): Promise<DataComponent> {
    return loadDataFrom(href, options.context ?? defaultDataContext);
}
