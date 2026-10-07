import { createPatch } from 'diff';
import { isRecord } from './document-fields.js';

export interface MetadataRewrite {
    target: 'STAC' | 'Zarr';
    asset: string;
    message: string;
    diff: string;
    /** STAC asset keys introduced by this transformation, detected before notifying consumers. */
    addedAssets?: readonly string[];
}

export interface MetadataRewriteRule {
    asset: string;
    reason: string;
}

export interface MetadataTransform<T> extends MetadataRewriteRule {
    matches: (input: Readonly<T>) => boolean;
    transform: (draft: T) => T;
}

/** Applies JSON metadata changes and records their notices before releasing the result. */
export class MetadataRewriteSession {
    readonly rewrites: MetadataRewrite[] = [];

    constructor(
        private readonly source: string,
        private readonly target: MetadataRewrite['target'],
        private readonly report?: (rewrite: MetadataRewrite) => void,
    ) {}

    run<T>(input: T, rules: readonly MetadataTransform<T>[]): T {
        return rules.reduce((data, rule) => rule.matches(data) ? this.apply(rule, data, rule.transform) : data, input);
    }

    apply<T, U = T>(rule: MetadataRewriteRule, input: T, transform: (draft: T) => U): U {
        if (!rule.asset.trim() || !rule.reason.trim()) throw new Error('Metadata rewrites require an identifier and a reason');
        const before = JSON.stringify(input, null, 2);
        // Clone JSON rather than the object graph: metadata can arrive through Vue proxies.
        const draft: T = before === undefined ? input : JSON.parse(before);
        const result = transform(draft);
        const after = JSON.stringify(result, null, 2);
        if (before === after) return result;
        const originalAssets = isRecord(input) && isRecord(input.assets) ? input.assets : {};
        const addedAssets = this.target === 'STAC' && isRecord(result) && isRecord(result.assets)
            ? Object.keys(result.assets).filter(key => !Object.hasOwn(originalAssets, key)) : [];
        const rewrite: MetadataRewrite = {
            target: this.target, asset: rule.asset,
            message: `Emergency ${this.target} metadata fix applied for this viewer session. ${rule.reason} Published ${this.target} and data values are unchanged.`,
            diff: createPatch(rule.asset, `${before ?? '(missing)'}\n`, `${after ?? '(missing)'}\n`, 'Published', 'Session'),
            ...(addedAssets.length ? { addedAssets } : {}),
        };
        this.report?.(rewrite);
        this.rewrites.push(rewrite);
        console.warn(rewrite.message, { source: this.source, diff: rewrite.diff });
        return result;
    }
}
