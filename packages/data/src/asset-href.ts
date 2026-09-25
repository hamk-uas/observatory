/**
 * Resolves an `s3://bucket/key` asset href to an HTTPS URL on a path-style S3 endpoint.
 * Other hrefs are returned unchanged.
 */
export function resolveS3Href(href: string, endpoint: string): string {
    const match = /^s3:\/\/([^/]+)\/(.+)$/.exec(href);
    if (!match) return href;
    const [, bucket, key] = match;
    const base = endpoint.endsWith('/') ? endpoint : `${endpoint}/`;
    const encodedKey = key.split('/').map(segment => {
        try { return encodeURIComponent(decodeURIComponent(segment)); }
        catch { return encodeURIComponent(segment); }
    }).join('/');
    return new URL(`${bucket}/${encodedKey}`, base).toString();
}
