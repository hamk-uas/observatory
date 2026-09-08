import { publicAssetHref } from './site-config';

export function assetHref(path: string): string {
  return publicAssetHref(path, window.location.pathname);
}