import { resolveAssetHref } from '@observatory/data';

/**
 * The URL the pages request for an asset href: `resolveAssetHref` from `@observatory/data` (resolvers an app registers
 * with `registerHrefResolver`, then `s3://` and Zenodo rules), told whether this is a development build.
 */
export function resolveViewerHref(href: string, report?: (message: string) => void, development = import.meta.env.DEV): string {
  return resolveAssetHref(href, report, development);
}
