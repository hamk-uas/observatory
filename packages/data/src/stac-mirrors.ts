import { fetchResource } from './utils.js';

/**
 * Maps the URL of a STAC document to the URL to fetch it from instead, or returns `undefined` to fetch it as published:
 * for example a development server that serves local copies of documents whose absolute links point to their
 * deployed site. A mirror is an access route, not a repair, so it is not reported as a metadata fix.
 */
export type STACDocumentMirror = (href: string) => string | undefined;

const mirrors: STACDocumentMirror[] = [];

/**
 * Registers a {@link STACDocumentMirror} consulted for every STAC document and STAC API page loaded afterwards; the
 * first mirror returning a URL wins. A mirrored document keeps its published URL as its `href`, so its self link,
 * relative links and catalog paths are unchanged. Returns an unregister function.
 */
export function registerSTACMirror(mirror: STACDocumentMirror): () => void {
    mirrors.push(mirror);
    return () => {
        const index = mirrors.indexOf(mirror);
        if (index >= 0) mirrors.splice(index, 1);
    };
}

/** A fetched STAC document: its identity `href` and, when a mirror served it, the URL actually fetched. */
export interface STACDocumentResponse {
    readonly response: Response;
    /** The published URL of a mirrored document, else the URL the server answered from (after redirects). */
    readonly href: string;
    /** The mirror URL the document was fetched from, if any. */
    readonly mirroredFrom?: string;
}

/** The URL a registered {@link STACDocumentMirror} fetches a STAC document from instead of `href`, if any. */
export function mirroredSTACHref(href: string): string | undefined {
    for (const mirror of [...mirrors]) {
        const mirrored = mirror(href);
        if (mirrored !== undefined && mirrored !== href) return mirrored;
    }
    return undefined;
}

/** Fetches a STAC document or STAC API page through the registered {@link STACDocumentMirror}s. */
export async function fetchSTACDocument(href: string, init?: RequestInit): Promise<STACDocumentResponse> {
    const mirrored = mirroredSTACHref(href);
    if (mirrored !== undefined) return { response: await fetchResource(mirrored, init), href, mirroredFrom: mirrored };
    const response = await fetchResource(href, init);
    return { response, href: response.url || href };
}
