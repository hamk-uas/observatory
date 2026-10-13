import { isRecord } from './document-fields.js';
import type { STACValidationWarning } from './validation.js';
import { MetadataRewriteSession, type MetadataRewrite, type MetadataTransform } from './metadata-rewrites.js';

export type STACMetadataRewrite = MetadataRewrite;

/**
 * Proposes session-only repairs of one loaded STAC document, given its JSON object and source URL. Return the
 * transforms that apply (or none); each one's `matches` is checked again before it runs, and changes are reported as
 * metadata-fix notices and validation warnings with an exact diff. Never relax validation beyond verified sources.
 */
export type STACDocumentRewriter = (document: Readonly<Record<string, unknown>>, href: string) => readonly MetadataTransform<Record<string, unknown>>[] | undefined;

const rewriters: STACDocumentRewriter[] = [];

/**
 * Registers repairs applied to every STAC document loaded afterwards (by {@link buildSTACFrom}, {@link buildDataFrom}
 * and the lazy navigation nodes), before validation. Rewriters run in registration order. Returns an unregister function.
 */
export function registerSTACRewriter(rewriter: STACDocumentRewriter): () => void {
    rewriters.push(rewriter);
    return () => {
        const index = rewriters.indexOf(rewriter);
        if (index >= 0) rewriters.splice(index, 1);
    };
}

/** Applies the registered {@link STACDocumentRewriter}s to a loaded document without mutating it. */
export function rewriteSTACDocument(input: unknown, href: string): { data: unknown; warnings: STACValidationWarning[]; rewrites: STACMetadataRewrite[] } {
    if (!isRecord(input) || !rewriters.length) return { data: input, warnings: [], rewrites: [] };
    const session = new MetadataRewriteSession(href, 'STAC');
    let data: Record<string, unknown> = input;
    for (const rewriter of [...rewriters]) {
        const rules = rewriter(data, href);
        if (rules?.length) data = session.run(data, rules);
    }
    return { data, warnings: session.rewrites.map(rewrite => ({ path: rewrite.asset, message: `${rewrite.message}\n${rewrite.diff}` })), rewrites: session.rewrites };
}
