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

/**
 * Applies the context's {@link STACDocumentRewriter}s (`DataContext.rewriters`, in order) to a loaded document without
 * mutating it. The loaders run this for every STAC document before validation.
 */
export function rewriteSTACDocument(input: unknown, href: string, context: { readonly rewriters: readonly STACDocumentRewriter[] } | undefined): { data: unknown; warnings: STACValidationWarning[]; rewrites: STACMetadataRewrite[] } {
    const rewriters = context?.rewriters ?? [];
    if (!isRecord(input) || !rewriters.length) return { data: input, warnings: [], rewrites: [] };
    const session = new MetadataRewriteSession(href, 'STAC');
    let data: Record<string, unknown> = input;
    for (const rewriter of rewriters) {
        const rules = rewriter(data, href);
        if (rules?.length) data = session.run(data, rules);
    }
    return { data, warnings: session.rewrites.map(rewrite => ({ path: rewrite.asset, message: `${rewrite.message}\n${rewrite.diff}` })), rewrites: session.rewrites };
}
