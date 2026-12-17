import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { useRoute, useRouter, type LocationQuery, type Router } from 'vue-router';
import { isDataLayer, type LayerUncertaintyBinding } from '@observatory/map-viewer/viewer/layers';
import { nextViewerAlias, parseLayerQuery, serializeLayerQuery, type LayerReference } from './layer-query';
import { createWorkspaceTabs, type WorkspaceTabs } from './workspace-tabs';
import { preserveFullscreenHistoryState } from './fullscreen-history';
import { canonicalRegistrationQuery, mergePathRegistration, type RegistrationContext } from '../catalog/registrations';
import { useExplorer } from '../explorer';

/** The shared state of a data workspace; `explorer` decides which catalog registrations added paths may carry. */
export function createDataWorkspace(explorer: RegistrationContext) {
  const tabs = shallowRef<WorkspaceTabs>();
  const peerConnected = shallowRef(false);
  /** Counts additions from the catalog applied in this (viewer) tab. */
  const additions = shallowRef(0);
  const catalog = shallowRef<LocationQuery>({});
  const viewer = shallowRef<LocationQuery>({});
  /** Optional query filter set by the viewer's fullscreen history coordinator to hold in-fullscreen edits steady across Back/Escape pops. */
  const viewerQueryFilter = shallowRef<((incoming: LocationQuery) => LocationQuery | undefined) | undefined>();
  const selection = computed(() => {
    try { return parseLayerQuery(viewer.value); }
    catch { return { features: [], layers: [] }; }
  });
  /** Adds variables of the source at `path`; `catalogs` holds the `stac.<key>` registration the path starts in. */
  function add(
    requestedPath: string[],
    variables: readonly string[],
    catalogs: Readonly<Record<string, string>> = {},
    uncertainties?: Readonly<Record<string, readonly LayerUncertaintyBinding[] | undefined>>,
  ) {
    const { path, registrations } = mergePathRegistration(requestedPath, catalogs, viewer.value, explorer);
    const current = parseLayerQuery(viewer.value);
    const used = new Set([...current.features, ...current.layers].map(entry => entry.id));
    const allocate = () => { const id = nextViewerAlias(used); used.add(id); return id; };
    const existing = current.features.find(feature => JSON.stringify(feature.path) === JSON.stringify(path));
    const feature = existing ?? { id: allocate(), path: [...path] };
    const features = existing ? current.features : [...current.features, feature];
    const added: LayerReference[] = [];
    const updatedLayers = current.layers.map(layer => {
      if (!isDataLayer(layer) || layer.featureId !== feature.id || !variables.includes(layer.variable)) return layer;
      const unc = uncertainties?.[layer.variable];
      if (unc === undefined) return layer;
      return { ...layer, uncertainty: [...unc] };
    });
    for (const variable of new Set(variables)) {
      if (!updatedLayers.some(layer => isDataLayer(layer) && layer.featureId === feature.id && layer.variable === variable)) {
        const unc = uncertainties?.[variable];
        added.push({
          id: allocate(),
          featureId: feature.id,
          variable,
          ...(unc !== undefined ? { uncertainty: [...unc] } : {}),
        });
      }
    }
    // The first layers in the URL are topmost, so new ones go in front.
    const layers = [...added, ...updatedLayers];
    const extra = Object.fromEntries(Object.entries(viewer.value).filter(([key]) => !/^[a-z]{1,2}$/.test(key) && !['edit', 'hidden', 'units', 'unc', 'listed', 'noOutline', 'noLabels', 'noFit', 'columns', 'charts', 'chartOpts', 'seriesOpts'].includes(key)));
    viewer.value = {
      ...extra,
      ...registrations,
      ...serializeLayerQuery({
        features,
        layers,
        columnLayers: current.columnLayers,
        chartGroups: current.chartGroups,
        chartOptions: current.chartOptions,
        seriesOptions: current.seriesOptions,
      }),
    };
  }
  return { catalog, viewer, viewerQueryFilter, selection, add, tabs, peerConnected, additions };
}

/** True when a viewer route query carries the one-shot `edit` handoff (`?edit=true`, `?edit=1`, or `?edit`). */
export function isEditQuery(query: LocationQuery | Readonly<Record<string, unknown>>): boolean {
  if (!Object.hasOwn(query, 'edit') || query.edit === undefined) return false;
  const raw = Array.isArray(query.edit) ? query.edit[0] : query.edit;
  if (raw === null) return true;
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '' || normalized === 'true' || normalized === '1';
}

const workspaces = new WeakMap<Router, ReturnType<typeof createDataWorkspace>>();

export function useDataWorkspace() {
  const router = useRouter();
  let workspace = workspaces.get(router);
  if (!workspace) { workspace = createDataWorkspace(useExplorer()); workspaces.set(router, workspace); }
  return workspace;
}

export function useWorkspaceRoute(kind: 'catalog' | 'viewer') {
  const route = useRoute();
  const router = useRouter();
  const workspace = useDataWorkspace();
  const explorer = useExplorer();
  const active = computed(() => route.name === kind || route.path.replace(/\/$/, '').endsWith(`/${kind}`));
  const initialEditing = kind === 'viewer' && active.value && isEditQuery(route.query);
  watch(() => route.fullPath, () => {
    if (!active.value) return;
    const hasEdit = kind === 'viewer' && Object.hasOwn(route.query, 'edit');
    const shouldEdit = hasEdit && isEditQuery(route.query);
    const { edit: _edit, ...cleanQuery } = route.query;
    const incoming = hasEdit ? cleanQuery : { ...route.query };
    const overridden = kind === 'viewer' ? workspace.viewerQueryFilter.value?.(incoming) : undefined;
    workspace[kind].value = overridden ? { ...overridden } : incoming;
    if (shouldEdit) workspace.additions.value++;
    if (overridden) return;
    // Older links name published built-in catalogs as `builtin(<name>)`; the address shows their STAC URL instead.
    // One-shot `edit` handoffs are also stripped on arrival so edit mode stays local UI state rather than shared URL state.
    const replacement = canonicalRegistrationQuery(workspace[kind].value, explorer) ?? (hasEdit ? cleanQuery : undefined);
    if (replacement) void router.replace({ query: replacement, hash: route.hash, state: preserveFullscreenHistoryState(router) });
  }, { immediate: true, flush: 'sync' });
  const tabs = createWorkspaceTabs(workspace, router, kind, explorer);
  workspace.tabs.value = tabs;
  onScopeDispose(() => { tabs.close(); if (workspace.tabs.value === tabs) workspace.tabs.value = undefined; });
  return { query: workspace[kind], active, workspace, initialEditing };
}