import type { STACChildComponentRef, STACItemComponentRef, STACLink } from './types.js';
import type { STACAsset } from './stac.js';
import { buildSTACFrom, STACCatalog, STACCatalogLike, STACCollection, STACComponent, STACFeature } from './stac.js';

type DataProperties = Readonly<Record<string, unknown>>;

function inheritProperties(
    ownProperties: Readonly<Record<string, unknown>> | undefined,
    parentProperties?: DataProperties,
): DataProperties {
    if (!ownProperties && !parentProperties) {
        return {};
    }

    const properties = parentProperties ? Object.create(parentProperties) : {};
    return Object.assign(properties, ownProperties ?? {});
}

function toAssetProperties(asset: STACAsset): Readonly<Record<string, unknown>> {
    const { href: _href, roles: _roles, title: _title, ...properties } = asset;
    return properties;
}

function toChildNodes(links: readonly STACLink[] | undefined, baseHref: string): DataChildNode[] {
    return links
        ?.filter((link): link is STACChildComponentRef => link.rel === 'child')
        .map(link => new DataChildNode(link, new URL(link.href, baseHref).toString())) ?? [];
}

function toItemNodes(
    links: readonly STACLink[] | undefined,
    baseHref: string,
    parentProperties: DataProperties,
): DataItemNode[] {
    return links
        ?.filter((link): link is STACItemComponentRef => link.rel === 'item')
        .map(link => new DataItemNode(link, new URL(link.href, baseHref).toString(), parentProperties)) ?? [];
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

        return [new DataAsset(key, asset, new URL(asset.href, baseHref).toString(), parentProperties)];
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

async function loadDataFrom(href: string, parentProperties: DataProperties = {}): Promise<DataComponent> {
    const stac = await buildSTACFrom(href);
    return toDataComponent(stac, parentProperties);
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
}

/**
 * Lazy navigation node for a single STAC child link.
 *
 * The underlying data component is not fetched until {@link DataChildNode.get}
 * is called for the first time. Concurrent callers share a single in-flight
 * request; a failed request is cleared so it can be retried.
 */
export class DataChildNode {
    #component?: Promise<DataComponent>;
    #loaded = false;

    constructor(
        private readonly ref: STACChildComponentRef,
        private readonly resolvedHref: string = ref.href,
    ) {}

    get href() { return this.resolvedHref; }
    get title() { return this.ref.title; }
    get loaded() { return this.#loaded; }

    async get(): Promise<DataComponent> {
        this.#component ??= loadDataFrom(this.resolvedHref);
        try {
            const component = await this.#component;
            this.#loaded = true;
            return component;
        } catch (error) {
            this.#component = undefined;
            throw error;
        }
    }
}

/**
 * Lazy navigation node for a single STAC item link.
 *
 * The underlying data feature is not fetched until {@link DataItemNode.get} is
 * called for the first time. Concurrent callers share a single in-flight
 * request; a failed request is cleared so it can be retried.
 */
export class DataItemNode {
    #component?: Promise<DataFeature>;
    #loaded = false;

    constructor(
        private readonly ref: STACItemComponentRef,
        private readonly resolvedHref: string = ref.href,
        private readonly parentProperties: DataProperties = {},
    ) {}

    get href() { return this.resolvedHref; }
    get title() { return this.ref.title; }
    get loaded() { return this.#loaded; }

    async get(): Promise<DataFeature> {
        this.#component ??= this.#loadFeature();
        try {
            const component = await this.#component;
            this.#loaded = true;
            return component;
        } catch (error) {
            this.#component = undefined;
            throw error;
        }
    }

    async #loadFeature(): Promise<DataFeature> {
        const component = await loadDataFrom(this.resolvedHref, this.parentProperties);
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
}

/** Shared base wrapper for loaded catalogs and collections. */
export abstract class DataCatalogLike<TSTAC extends STACCatalogLike = STACCatalogLike> extends DataComponent<TSTAC> {
    readonly #childNodes: readonly DataChildNode[];

    constructor(stac: TSTAC) {
        super(stac);
        this.#childNodes = toChildNodes(stac.links, this.href);
    }

    get childNodes(): readonly DataChildNode[] {
        return this.#childNodes;
    }
}

/** A loaded top-level STAC catalog with lazy child navigation. */
export class DataCatalog extends DataCatalogLike<STACCatalog> {}

/** A loaded STAC collection with lazy child and item navigation. */
export class DataCollection extends DataCatalogLike<STACCollection> {
    readonly #itemNodes: readonly DataItemNode[];
    readonly #properties: DataProperties;

    constructor(stac: STACCollection) {
        super(stac);
        this.#properties = inheritProperties(stac.properties);
        this.#itemNodes = toItemNodes(stac.links, this.href, this.#properties);
    }

    get itemNodes(): readonly DataItemNode[] {
        return this.#itemNodes;
    }

    get properties(): DataProperties {
        return this.#properties;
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

    get properties(): DataProperties {
        return this.#properties;
    }
}

/**
 * Fetches a STAC document from `href` and wraps it in the lazy data hierarchy.
 */
export async function buildDataFrom(href: string): Promise<DataComponent> {
    return loadDataFrom(href);
}
