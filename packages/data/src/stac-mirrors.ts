import { fetchResource } from './utils.js';

/**
 * Maps the URL of a STAC document to the URL to fetch it from instead, or returns `undefined` to fetch it as published:
 * for example a development server that serves local copies of documents whose absolute links point to their
 * deployed site. A mirror is an access route, not a repair, so it is not reported as a metadata fix.
 */
export type STACDocumentMirror = (href: string) => string | undefined;

/** Whose {@link STACDocumentMirror}s apply (`DataContext.mirrors`). */
/** The part of a data context mirror lookups read; undefined uses no mirrors. */
export type MirrorContext = { readonly mirrors: readonly STACDocumentMirror[] } | undefined;

/** A fetched STAC document: its identity `href` and, when a mirror served it, the URL actually fetched. */
export interface STACDocumentResponse {
    readonly response: Response;
    /** The published URL of a mirrored document, else the URL the server answered from (after redirects). */
    readonly href: string;
    /** The mirror URL the document was fetched from, if any. */
    readonly mirroredFrom?: string;
}

/**
 * The URL one of the context's {@link STACDocumentMirror}s fetches a STAC document from instead of `href`, if any; the
 * first mirror returning a URL wins. A mirrored document keeps its published URL as its `href`, so its self link,
 * relative links and catalog paths are unchanged.
 */
export function mirroredSTACHref(href: string, context: MirrorContext): string | undefined {
    for (const mirror of context?.mirrors ?? []) {
        const mirrored = mirror(href);
        if (mirrored !== undefined && mirrored !== href) return mirrored;
    }
    return undefined;
}

/** Fetches a STAC document or STAC API page through the context's {@link STACDocumentMirror}s. */
export async function fetchSTACDocument(href: string, context: MirrorContext, init?: RequestInit): Promise<STACDocumentResponse> {
    const mirrored = mirroredSTACHref(href, context);
    if (mirrored !== undefined) return { response: await fetchResource(mirrored, init), href, mirroredFrom: mirrored };
    const response = await fetchResource(href, init);
    return { response, href: response.url || href };
}
