import { resolveS3Href } from '@observatory/data';

export const paituliProxy = 'https://hiket-paituli-cors-proxy-bkehewd2d6a2h6eq.a02.azurefd.net';
export const paituliDevPath = '/paituli-data';

/** `zenodo.org/records/ID/files/NAME?download=1` has no CORS headers; the equivalent API content endpoint does. */
function zenodoApiHref(url: URL): string | undefined {
  const file = url.hostname === 'zenodo.org' ? /^\/records\/(\d+)\/files\/([^/]+)\/?$/.exec(url.pathname) : null;
  if (!file) return undefined;
  const query = new URLSearchParams(url.search);
  query.delete('download');
  const search = query.size ? `?${query}` : '';
  return `https://zenodo.org/api/records/${file[1]}/files/${file[2]}/content${search}${url.hash}`;
}

/**
 * Paituli requests are proxied silently, a permanent CORS workaround. Zenodo links are a genuine STAC
 * correction, so `report` receives a visible session-only fix warning.
 */
export function resolveViewerHref(href: string, report?: (message: string) => void, development = import.meta.env.DEV): string {
  const resolved = resolveS3Href(href, 'https://lake.fmi.fi');
  const url = new URL(resolved);
  if (['http:', 'https:'].includes(url.protocol)) {
    const zenodo = zenodoApiHref(url);
    if (zenodo) {
      report?.(`Emergency STAC link fix for this viewer session: the asset link ${href} is a Zenodo download link without CORS headers, so the viewer requests the CORS-enabled API link ${zenodo} instead. Source STAC and data have NOT been changed; the STAC asset href should be replaced with the API link.`);
      return zenodo;
    }
  }
  if (!['http:', 'https:'].includes(url.protocol) || !['nic.funet.fi', 'www.nic.funet.fi'].includes(url.hostname)) return resolved;
  const base = development ? new URL(paituliDevPath, globalThis.location.origin).href : paituliProxy;
  return `${base}${url.pathname}${url.search}${url.hash}`;
}
