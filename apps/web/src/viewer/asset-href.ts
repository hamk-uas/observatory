import { resolveS3Href } from '@observatory/data';

export const paituliProxy = 'https://hiket-paituli-cors-proxy-bkehewd2d6a2h6eq.a02.azurefd.net';
export const paituliDevPath = '/paituli-data';

export function resolveViewerHref(href: string, development = import.meta.env.DEV): string {
  const resolved = resolveS3Href(href, 'https://lake.fmi.fi');
  const url = new URL(resolved);
  if (!['http:', 'https:'].includes(url.protocol) || !['nic.funet.fi', 'www.nic.funet.fi'].includes(url.hostname)) return resolved;
  const base = development ? new URL(paituliDevPath, globalThis.location.origin).href : paituliProxy;
  return `${base}${url.pathname}${url.search}${url.hash}`;
}
