import type { STACAsset } from './stac.js';
import type { STACLink } from './types.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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