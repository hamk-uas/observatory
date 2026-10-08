import { useRouter } from 'vue-router';
import type { CatalogLink } from '@observatory/map-viewer/viewer/layers';
import { encodeNodePath } from '../catalog/node-path';
import { routePaths } from '../site-config';

/** STAC Browser (catalog view) links by catalog path, optionally within a data workspace. */
export function useCatalogLink(workspace: () => string | undefined = () => undefined): CatalogLink {
  const router = useRouter();
  return path => router.resolve({ path: routePaths.catalog, query: { node: encodeNodePath(path), ...(workspace() ? { workspace: workspace() } : {}) } }).href;
}