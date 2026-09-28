import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { useRoute, useRouter, type LocationQuery, type Router } from 'vue-router';
import { nextViewerAlias, parseLayerQuery, serializeLayerQuery } from './layer-query';
import { createWorkspaceTabs, type WorkspaceTabs } from './workspace-tabs';

export function createDataWorkspace() {
  const tabs = shallowRef<WorkspaceTabs>();
  const peerConnected = shallowRef(false);
  const catalog = shallowRef<LocationQuery>({});
  const viewer = shallowRef<LocationQuery>({});
  const selection = computed(() => {
    try { return parseLayerQuery(viewer.value); }
    catch { return { features: [], layers: [] }; }
  });
  function add(path: string[], variables: readonly string[]) {
    const current = parseLayerQuery(viewer.value);
    const used = new Set([...current.features, ...current.layers].map(entry => entry.id));
    const allocate = () => { const id = nextViewerAlias(used); used.add(id); return id; };
    const existing = current.features.find(feature => JSON.stringify(feature.path) === JSON.stringify(path));
    const feature = existing ?? { id: allocate(), path: [...path] };
    const features = existing ? current.features : [...current.features, feature];
    const layers = [...current.layers];
    for (const variable of new Set(variables)) {
      if (!layers.some(layer => layer.featureId === feature.id && layer.variable === variable)) layers.push({ id: allocate(), featureId: feature.id, variable });
    }
    const extra = Object.fromEntries(Object.entries(viewer.value).filter(([key]) => !/^[a-z]{1,2}$/.test(key)));
    viewer.value = { ...extra, ...serializeLayerQuery({ features, layers }) };
  }
  return { catalog, viewer, selection, add, tabs, peerConnected };
}

const workspaces = new WeakMap<Router, ReturnType<typeof createDataWorkspace>>();

export function useDataWorkspace() {
  const router = useRouter();
  let workspace = workspaces.get(router);
  if (!workspace) { workspace = createDataWorkspace(); workspaces.set(router, workspace); }
  return workspace;
}

export function useWorkspaceRoute(kind: 'catalog' | 'viewer') {
  const route = useRoute();
  const router = useRouter();
  const workspace = useDataWorkspace();
  const active = computed(() => route.name === kind || route.path.replace(/\/$/, '').endsWith(`/${kind}`));
  watch(() => route.fullPath, () => {
    if (active.value) workspace[kind].value = { ...route.query };
  }, { immediate: true, flush: 'sync' });
  const tabs = createWorkspaceTabs(workspace, router, kind);
  workspace.tabs.value = tabs;
  onScopeDispose(() => { tabs.close(); if (workspace.tabs.value === tabs) workspace.tabs.value = undefined; });
  return { query: workspace[kind], active, workspace };
}