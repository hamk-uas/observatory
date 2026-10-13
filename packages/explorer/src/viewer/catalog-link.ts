import { useRouter, type LocationQuery } from 'vue-router';
import type { CatalogLink } from '@observatory/map-viewer/viewer/layers';
import { encodeNodePath } from '../catalog/node-path';
import { pathRegistrationQuery } from '../catalog/registrations';
import { explorerConfig } from '../config';

/**
 * STAC Browser (catalog view) links by catalog path, optionally within a data workspace. With `registrations` (a query
 * holding `stac.<key>` registrations) a link also carries the registration of the catalog the path starts in.
 */
export function useCatalogLink(workspace: () => string | undefined = () => undefined, registrations: () => LocationQuery = () => ({})): CatalogLink {
  const router = useRouter();
  return path => router.resolve({ path: explorerConfig.routes.catalog, query: { node: encodeNodePath(path), ...pathRegistrationQuery(path, registrations()), ...(workspace() ? { workspace: workspace() } : {}) } }).href;
}
