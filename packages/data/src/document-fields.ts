import type { STACAsset } from './stac.js';
import type { STACLink } from './types.js';

export { isRecord } from './utils.js';
import { isRecord } from './utils.js';

export function isSTACLink(value: unknown): value is STACLink {
    return isRecord(value) && typeof value.href === 'string'
        && typeof value.rel === 'string'
        && (value.title === undefined || typeof value.title === 'string');
}

export function isSTACAsset(value: unknown): value is STACAsset {
    return isRecord(value) && typeof value.href === 'string'
        && (value.title === undefined || typeof value.title === 'string')
        && (value.roles === undefined || (Array.isArray(value.roles) && value.roles.every(role => typeof role === 'string')));
}

export function resolveSTACHref(href: string, baseHref: string): string | undefined {
    try {
        return new URL(href, baseHref).toString();
    } catch {
        return undefined;
    }
}