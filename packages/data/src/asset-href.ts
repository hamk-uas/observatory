/** Bucket and object key of an `s3://bucket/key` href. */
export interface S3Location {
    bucket: string;
    key: string;
}

/** Where {@link resolveS3Href} serves S3 objects from. */
export interface S3HrefOptions {
    /** Path-style endpoint of an S3-compatible service (`https://host/bucket/key`), for example a data lake's own host. */
    endpoint?: string;
    /** AWS region of the bucket. Without it, a region prefix of the bucket name (`us-west-2.opendata.source.coop`) is used, else `us-east-1`. */
    region?: string;
}

const awsRegion = /^(?:us|eu|ap|sa|ca|me|af|il|mx)-(?:gov-)?[a-z]+-\d$/;

/** Parses an `s3://bucket/key` href; other hrefs give `undefined`. */
export function parseS3Href(href: string): S3Location | undefined {
    const match = /^s3:\/\/([^/]+)\/(.+)$/.exec(href);
    return match ? { bucket: match[1]!, key: match[2]! } : undefined;
}

function encodeKey(key: string): string {
    return key.split('/').map(segment => {
        try { return encodeURIComponent(decodeURIComponent(segment)); }
        catch { return encodeURIComponent(segment); }
    }).join('/');
}

/**
 * Resolves an `s3://bucket/key` href to an HTTPS URL; other hrefs are returned unchanged. With an `endpoint` (or a
 * string, the endpoint), the path-style URL `<endpoint>/<bucket>/<key>`. Otherwise AWS S3: the virtual-hosted URL
 * `https://<bucket>.s3.<region>.amazonaws.com/<key>`, or path-style `https://s3.<region>.amazonaws.com/<bucket>/<key>` for
 * bucket names containing dots, which TLS certificates of virtual hosts cannot cover.
 */
export function resolveS3Href(href: string, options: string | S3HrefOptions = {}): string {
    const location = parseS3Href(href);
    if (!location) return href;
    const { endpoint, region } = typeof options === 'string' ? { endpoint: options, region: undefined } : options;
    const key = encodeKey(location.key);
    if (endpoint) return new URL(`${location.bucket}/${key}`, endpoint.endsWith('/') ? endpoint : `${endpoint}/`).toString();
    const prefix = location.bucket.split('.')[0]!;
    const resolvedRegion = region ?? (awsRegion.test(prefix) ? prefix : 'us-east-1');
    const host = resolvedRegion === 'us-east-1' ? 's3.amazonaws.com' : `s3.${resolvedRegion}.amazonaws.com`;
    return location.bucket.includes('.') ? `https://${host}/${location.bucket}/${key}` : `https://${location.bucket}.${host}/${key}`;
}

/** `zenodo.org/records/ID/files/NAME?download=1` has no CORS headers; the equivalent API content endpoint does. */
export function zenodoApiHref(href: string): string | undefined {
    let url: URL;
    try { url = new URL(href); } catch { return undefined; }
    const file = (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname === 'zenodo.org' ? /^\/records\/(\d+)\/files\/([^/]+)\/?$/.exec(url.pathname) : null;
    if (!file) return undefined;
    const query = new URLSearchParams(url.search);
    query.delete('download');
    const search = query.size ? `?${query}` : '';
    return `https://zenodo.org/api/records/${file[1]}/files/${file[2]}/content${search}${url.hash}`;
}

/** The href to request instead, optionally with a notice explaining a metadata correction (silent for mere access routes). */
export type HrefResolution = string | { href: string; notice?: string };

/**
 * Maps an asset href to the URL to request, or returns `undefined` to leave it to later resolvers: for example a
 * CORS proxy, a data lake's S3 endpoint or a corrected link. `development` is true in a development server.
 */
export type HrefResolver = (href: string, context: { development: boolean }) => HrefResolution | undefined;

/** Options of {@link resolveAssetHref}. */
export interface ResolveAssetHrefOptions {
    /** Whose {@link HrefResolver}s apply (`DataContext.hrefResolvers`); without one only the built-in rules. */
    context?: { readonly hrefResolvers: readonly HrefResolver[] };
    /** Receives the notice of a resolution that corrects metadata. */
    report?: (message: string) => void;
    /** True in a development server. */
    development?: boolean;
}

/**
 * The URL to request for an asset href: the context's {@link HrefResolver}s first, then the built-in rules: `s3://`
 * hrefs through {@link resolveS3Href} (AWS) and Zenodo download links through their CORS-enabled API endpoint, which is
 * a genuine metadata correction, so `report` receives a session-only fix notice.
 */
export function resolveAssetHref(href: string, options: ResolveAssetHrefOptions = {}): string {
    const { context, report, development = false } = options;
    for (const resolver of context?.hrefResolvers ?? []) {
        const resolved = resolver(href, { development });
        if (resolved === undefined) continue;
        if (typeof resolved === 'string') return resolved;
        if (resolved.notice) report?.(resolved.notice);
        return resolved.href;
    }
    if (parseS3Href(href)) return resolveS3Href(href);
    const zenodo = zenodoApiHref(href);
    if (zenodo) {
        report?.(`Emergency STAC link fix for this viewer session: the asset link ${href} is a Zenodo download link without CORS headers, so the viewer requests the CORS-enabled API link ${zenodo} instead. Source STAC and data have NOT been changed; the STAC asset href should be replaced with the API link.`);
        return zenodo;
    }
    return href;
}
