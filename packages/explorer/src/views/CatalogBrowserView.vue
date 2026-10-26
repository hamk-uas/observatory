<script setup lang="ts">
import {
  ArrowDownToLine, ArrowRight, Braces, ChevronDown, ChevronRight,
  CircleAlert, Check, Database, FileJson, Folder, FolderOpen, Info, Layers, Lightbulb,
  LoaderCircle, Network, PanelLeft, RefreshCw, ScanSearch, Search, Square, TriangleAlert, X,
} from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { getSTACComponentSchemaInfo } from '@observatory/data/metadata';
import { embeddedReaderKind, mirroredSTACHref, type DataComponent } from '@observatory/data';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { ndarray } from '../viewer/ndarray';
import { asViewerFeature } from '@observatory/map-viewer/viewer/feature-source';
import CatalogFieldList from '../components/CatalogFieldList.vue';
import CatalogEmbeddedMetadata from '../components/CatalogEmbeddedMetadata.vue';
import CatalogFindingList from '../components/CatalogFindingList.vue';
import CatalogMarkdown from '../components/CatalogMarkdown.vue';
import CatalogMap from '@observatory/map-viewer/components/CatalogMap.vue';
import { componentTitle as getComponentTitle, getNodePath, useCatalogTree, type BrowserNode } from '../catalog/useCatalogTree';
import { useExplorer } from '../explorer';
import { browserHref, createDisplayFields, getComponentDescription, getComponentIconHref, getComponentRecord,
  getWarningsForPointer, isRecord, toDisplayWarnings, type DisplayAsset, type DisplayField, type DisplayWarning } from '../catalog/display-fields';
import { useClampedText } from '@observatory/map-viewer/clamped-text';
import { markdownText } from '../catalog/markdown';
import { locale } from '../i18n';
import { metadataFixLabels } from '../viewer/viewer-labels';
import { formatNumber } from '@observatory/map-viewer/number-format';
import { useWorkspaceRoute } from '../viewer/data-workspace';
import { useCatalogScan } from '../catalog/useCatalogScan';
import { provideShowFieldNames } from '../catalog/field-names';
import { useResizableTree } from '../catalog/useResizableTree';
import CatalogSourcePreview from '../components/CatalogSourcePreview.vue';
import NetCDFNotice from '@observatory/map-viewer/components/NetCDFNotice.vue';
import CatalogRegistry from '../components/CatalogRegistry.vue';
import { catalogRootLoader, queryRegistrations, withRegistrations } from '../catalog/registrations';
import type { CatalogRegistration } from '@observatory/data';

interface DisplayLink {
  description?: string;
  iconHref?: string;
  key: string;
  node: BrowserNode;
  pathLabel?: string;
  title: string;
  typeLabel: string;
  warningCount: number;
}

const explorer = useExplorer();
const { messages, config } = explorer;
const contentFilter = ref('');
const mobileTreeOpen = ref(false);
const activeTab = ref<'variables' | 'contents' | 'metadata' | 'assets' | 'scan'>('contents');
const browserShellElement = ref<HTMLDivElement | null>(null);
const recursiveSearchEnabled = ref(false);
const recursiveSearchResults = ref<DisplayLink[]>([]);
const isSearchingCatalog = ref(false);
const previousDocumentTitle = document.title;
const router = useRouter();
const { query, active } = useWorkspaceRoute('catalog');
const debugMode = computed(() => query.value.debug === 'true');
// JSON keys next to schema titles, for STAC authors; shared through the URL like the rest of the view.
const showFieldNames = computed({
  get: () => query.value.fieldNames === 'true',
  set: value => { void router.replace({ query: { ...query.value, fieldNames: value ? 'true' : undefined } }); },
});
provideShowFieldNames(showFieldNames);
let internallyNavigatedPath: string | undefined;
// Without a configured catalog the tree's root lists the catalogs registered in the URL (`stac.<key>=<source>`).
const registrations = computed(() => queryRegistrations(query.value, explorer));
const registrationKey = computed(() => JSON.stringify(registrations.value));
const registering = computed(() => !config.catalogHref && config.registration);
const tree = useCatalogTree(() => config.catalogHref
  ?? { href: `urn:observatory:catalogs:${encodeURIComponent(registrationKey.value)}`, load: catalogRootLoader(registrations.value, explorer) }, {
  context: explorer.context.data,
  onNavigate: async node => {
    if (!active.value || query.value.node === node) return;
    internallyNavigatedPath = node;
    await router.replace({ query: { ...query.value, node } });
    await nextTick();
    internallyNavigatedPath = undefined;
  },
});
const { browserState, browserError, pathWarning, selectedNode, selectedNodeKey, selectedComponent, treeRows, toggleExpanded } = tree;
const { toDisplayField, toDisplayFields, toDisplayAssets } = createDisplayFields(locale);
const pickerVariables = ref<readonly ChunkVariable[]>([]);
const pickerWarnings = ref<string[]>([]);
const previewFeature = computed(() => asViewerFeature(selectedComponent.value, explorer.context.sourceAdapters));
const previewPath = computed(() => selectedNode.value ? getNodePath(selectedNode.value) : []);
const variablesLabel = { en: 'Variables', fi: 'Muuttujat', sv: 'Variabler' }[locale];
watch(previewFeature, async feature => {
  pickerVariables.value = []; pickerWarnings.value = [];
  if (!feature) return;
  explorer.featureSource.rememberFeature(feature);
  try {
    const api = await ndarray();
    if (previewFeature.value === feature) pickerVariables.value = api.listFeatureVariables(feature);
  } catch (error) { if (previewFeature.value === feature) pickerWarnings.value = [String(error)]; }
});

let searchGeneration = 0;

const { treeWidth, isResizingTree, minTreeWidth, getMaxTreeWidth, onTreeResizePointerDown, onTreeResizeKeydown } = useResizableTree(browserShellElement);
const { scanState, scanErrors, scanResults, scanRules, scanStartLabel, scanSummaryText, scanProgressText, runScan, stopScan } = useCatalogScan({ tree, enabled: debugMode, toLink: toDisplayLink });

watch(debugMode, enabled => {
  if (!enabled && activeTab.value === 'scan') activeTab.value = 'metadata';
});

async function loadRoot() {
  await tree.loadRoot(query.value.node);
  if (recursiveSearchEnabled.value && contentFilter.value.trim()) {
    await refreshRecursiveSearch();
  }
}

function openNode(node: BrowserNode) {
  mobileTreeOpen.value = false;
  return tree.openNode(node);
}

function toDisplayLink(node: BrowserNode, path?: BrowserNode[]): DisplayLink {
  return {
    description: node.component ? getComponentDescription(node.component) : undefined,
    iconHref: getComponentIconHref(node.component),
    key: node.key,
    node,
    pathLabel: path && path.length > 1 ? path.slice(0, -1).map(segment => segment.label).join(' / ') : undefined,
    title: node.component ? getComponentTitle(node.component) : node.label,
    typeLabel: node.component?.type ?? node.kind,
    warningCount: node.component?.validationWarnings.length ?? 0,
  };
}

function toDisplayLinks(node: BrowserNode | null): DisplayLink[] {
  if (!node?.component) {
    return [];
  }

  return node.children.map(child => toDisplayLink(child));
}

function getAssetCount(node: BrowserNode): number {
  const assets = node.component ? getComponentRecord(node.component).assets : undefined;
  return isRecord(assets) ? Object.keys(assets).length : 0;
}

function getRewriteAddedAssets(component?: DataComponent | null): string[] {
  const assets = component ? getComponentRecord(component).assets : undefined;
  return [...new Set(component?.metadataRewrites.flatMap(rewrite => rewrite.addedAssets ?? []) ?? [])]
    .filter(key => isRecord(assets) && Object.hasOwn(assets, key));
}

function matchesCatalogSearch(node: BrowserNode, query: string) {
  if (!node.component) {
    return false;
  }

  const description = markdownText(getComponentDescription(node.component) ?? '');
  return [
    getComponentTitle(node.component),
    description,
    node.component.id,
    node.component.type,
    node.component.href,
  ].join(' ').toLocaleLowerCase(locale).includes(query);
}

async function refreshRecursiveSearch() {
  const query = contentFilter.value.trim();
  const generation = ++searchGeneration;
  if (!query || !recursiveSearchEnabled.value) {
    tree.cancelSearch();
    recursiveSearchResults.value = [];
    isSearchingCatalog.value = false;
    return;
  }

  isSearchingCatalog.value = true;
  recursiveSearchResults.value = [];
  try {
    const normalizedQuery = query.toLocaleLowerCase(locale);
    const results = await tree.search(node => matchesCatalogSearch(node, normalizedQuery), selectedNode.value);
    if (generation !== searchGeneration) {
      return;
    }
    recursiveSearchResults.value = results.map(result => toDisplayLink(result.node, result.path));
  } finally {
    if (generation === searchGeneration) {
      isSearchingCatalog.value = false;
    }
  }
}

const selectedSchemaInfo = computed(() => selectedComponent.value
  ? getSTACComponentSchemaInfo(selectedComponent.value.type, selectedComponent.value.stac_version, locale)
  : undefined);

const selectedTitle = computed(() => selectedComponent.value ? getComponentTitle(selectedComponent.value) : '');
const selectedRecord = computed(() => selectedComponent.value ? getComponentRecord(selectedComponent.value) : undefined);
const selectedChildRecords = computed(() => (selectedNode.value?.children ?? [])
  .flatMap(child => child.component ? [{ key: child.key, record: getComponentRecord(child.component) }] : []));

const mapSelectedKeys = ref<string[]>([]);

async function selectMapNodes(keys: string[]) {
  const selection = selectedChildRecords.value.filter(entry => keys.includes(entry.key)).map(entry => entry.key);
  if (!selection.length) return;
  if (selection.every(key => mapSelectedKeys.value.includes(key))) {
    mapSelectedKeys.value = [];
    return;
  }
  mapSelectedKeys.value = selection;
  const currentSelection = mapSelectedKeys.value;
  contentFilter.value = '';
  activeTab.value = 'contents';
  await nextTick();
  if (mapSelectedKeys.value !== currentSelection) return;
  const first = [...(browserShellElement.value?.querySelectorAll<HTMLElement>('[data-map-key]') ?? [])]
    .find(element => element.dataset.mapKey === selection[0]);
  first?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
const selectedAssetRecords = computed(() => isRecord(selectedRecord.value?.assets) ? selectedRecord.value.assets : {});
const assetRecord = (key: string) => {
  const record = selectedAssetRecords.value[key];
  return isRecord(record) ? record : undefined;
};
/** The href and media type of an asset whose data carry embedded metadata that can be read (Zarr, netCDF, TIFF). */
const assetSource = (key: string) => {
  const record = assetRecord(key);
  if (typeof record?.href !== 'string') return undefined;
  const source = { href: record.href, ...(typeof record.type === 'string' ? { type: record.type } : {}) };
  return embeddedReaderKind(source) ? source : undefined;
};
/** What assets' embedded metadata is compared with besides the asset: an Item's properties with its top-level keys, or a Collection. */
const comparisonDocument = computed(() => {
  const record = selectedRecord.value;
  if (!record) return undefined;
  return record.type === 'Feature' && isRecord(record.properties) ? { ...record, ...record.properties } : record;
});
const selectedComponentIconHref = computed(() => getComponentIconHref(selectedComponent.value));

const selectedDescription = computed(() => {
  if (!selectedComponent.value) {
    return undefined;
  }

  return getComponentDescription(selectedComponent.value);
});

const {
  element: descriptionElement,
  toggle: descriptionToggle,
  expanded: descriptionExpanded,
  clamps: descriptionClamps,
} = useClampedText(selectedDescription);

const selectedValidationWarnings = computed<DisplayWarning[]>(() => selectedComponent.value
  ? toDisplayWarnings(selectedComponent.value.validationWarnings)
  : []);

const selectedSummaryFields = computed<DisplayField[]>(() => {
  if (!selectedComponent.value) {
    return [];
  }

  return [
    ...(['id', 'type', 'stac_version'] as const).map(key => toDisplayField(selectedComponent.value!, key, selectedComponent.value![key], 'component')),
    {
      key: 'sourceHref',
      derived: true,
      label: messages.browser.source,
      standard: true,
      findings: [],
      value: selectedComponent.value.href,
      href: browserHref(selectedComponent.value.href, selectedComponent.value.href),
      warnings: [],
    },
  ];
});

const selectedMetadataFields = computed<DisplayField[]>(() => {
  if (!selectedComponent.value) {
    return [];
  }

  return toDisplayFields(
    selectedComponent.value,
    getComponentRecord(selectedComponent.value),
    'component',
    ['assets', 'description', 'id', 'links', 'properties', 'sourceHref', 'stac_version', 'title', 'type']
      .filter(key => getWarningsForPointer(selectedComponent.value!, `/${key}`).length === 0),
    '',
  );
});

const selectedProperties = computed<DisplayField[]>(() => {
  if (!selectedComponent.value) {
    return [];
  }

  const rawProperties = getComponentRecord(selectedComponent.value).properties;
  return isRecord(rawProperties)
    ? toDisplayFields(selectedComponent.value, rawProperties, 'properties', [], '/properties')
    : [];
});

const selectedChildren = computed<DisplayLink[]>(() => toDisplayLinks(selectedNode.value));
const selectedAssets = computed<DisplayAsset[]>(() => selectedComponent.value ? toDisplayAssets(selectedComponent.value) : []);
const nonStandardFieldCount = computed(() => [...selectedMetadataFields.value, ...selectedProperties.value, ...selectedAssets.value.flatMap(asset => asset.fields)]
  .filter(field => !field.standard).length);
const hasActiveContentFilter = computed(() => contentFilter.value.trim().length > 0);
const hasActiveRecursiveSearch = computed(() => recursiveSearchEnabled.value && hasActiveContentFilter.value);
const filteredChildren = computed(() => {
  const query = contentFilter.value.trim().toLocaleLowerCase(locale);
  if (!query) {
    return selectedChildren.value;
  }

  return selectedChildren.value.filter((child) =>
    `${child.title} ${child.description ?? ''} ${child.typeLabel}`.toLocaleLowerCase(locale).includes(query),
  );
});
const visibleContents = computed(() => hasActiveRecursiveSearch.value ? recursiveSearchResults.value : filteredChildren.value);
const apiItemCount = computed(() => selectedNode.value?.children.filter(child => child.api).length ?? 0);
const breadcrumbs = computed(() => {
  const path: BrowserNode[] = [];
  let current = selectedNode.value;
  while (current) {
    path.unshift(current);
    current = current.parent ?? null;
  }
  return path;
});
const tabs = computed(() => [
  ...(previewFeature.value ? [{ key: 'variables' as const, label: variablesLabel, count: null, icon: null }] : []),
  { key: 'contents' as const, label: messages.browser.children, count: visibleContents.value.length, icon: Folder },
  ...(selectedAssets.value.length ? [{ key: 'assets' as const, label: messages.browser.assets, count: selectedAssets.value.length, icon: ArrowDownToLine }] : []),
  { key: 'metadata' as const, label: messages.browser.metadata, count: null, icon: Info },
  ...(debugMode.value ? [{ key: 'scan' as const, label: messages.browser.scan, count: scanState.value === 'done' ? scanResults.value.length : null, icon: ScanSearch }] : []),
]);

function moveTab(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    return;
  }
  event.preventDefault();
  const currentIndex = tabs.value.findIndex((tab) => tab.key === activeTab.value);
  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.value.length - 1
    : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.value.length) % tabs.value.length;
  activeTab.value = tabs.value[nextIndex]!.key;
  const tablist = event.currentTarget as HTMLElement;
  tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus();
}

watch(selectedComponent, (_, __, onCleanup) => {
  tree.cancelSearch();
  mapSelectedKeys.value = [];
  contentFilter.value = '';
  recursiveSearchResults.value = [];
  isSearchingCatalog.value = false;
  descriptionExpanded.value = false;
  activeTab.value = previewFeature.value ? 'variables' : selectedChildren.value.length ? 'contents' : selectedAssets.value.length ? 'assets' : 'metadata';
  let cancelled = false;
  onCleanup(() => { cancelled = true; });
  const children = selectedNode.value?.children ?? [];
  void (async () => {
    for (const child of children) {
      if (cancelled) return;
      if (child.state !== 'error') await child.load();
    }
  })();
});

watch(contentFilter, () => {
  if (hasActiveContentFilter.value) {
    activeTab.value = 'contents';
  }
  if (recursiveSearchEnabled.value) {
    void refreshRecursiveSearch();
  } else {
    tree.cancelSearch();
    recursiveSearchResults.value = [];
    isSearchingCatalog.value = false;
  }
});

watch(recursiveSearchEnabled, () => {
  if (hasActiveContentFilter.value) {
    activeTab.value = 'contents';
  }
  if (recursiveSearchEnabled.value) {
    void refreshRecursiveSearch();
  } else {
    tree.cancelSearch();
    recursiveSearchResults.value = [];
    isSearchingCatalog.value = false;
  }
});

onMounted(() => {
  document.title = messages.browser.title;
  void loadRoot();
});

onBeforeUnmount(() => {
  document.title = previousDocumentTitle;
});

watch(() => query.value.node, value => {
  if (value === internallyNavigatedPath) return;
  void tree.selectPath(value);
});

watch(registrationKey, (current, previous) => { if (current !== previous) void loadRoot(); });

function updateRegistrations(next: CatalogRegistration[]) {
  void router.replace({ query: withRegistrations(query.value, next, explorer) });
}
const isWebHref = (href: string) => /^https?:/i.test(href);
// Off the published site, a STAC mirror of the data context serves the document from the running server.
const selectedMirrorHref = computed(() => {
  const component = selectedComponent.value;
  return component && isWebHref(component.href) ? mirroredSTACHref(component.href, component.context) : undefined;
});
const atRoot = computed(() => !!selectedNode.value && selectedNode.value === tree.rootNode.value);
</script>

<template>
  <section class="browser">
    <header class="browser-topbar">
      <div class="browser-heading">
        <Network :size="22" aria-hidden="true" />
        <h1>{{ messages.browser.title }}</h1>
      </div>
      <button class="tree-mobile-toggle" type="button" :aria-expanded="mobileTreeOpen" aria-controls="catalog-tree" @click="mobileTreeOpen = !mobileTreeOpen">
        <PanelLeft :size="18" aria-hidden="true" />{{ messages.browser.tree }}
      </button>
    </header>

    <div v-if="browserState === 'loading'" class="browser-status" role="status" aria-live="polite" aria-busy="true">
      <LoaderCircle class="spinning" :size="24" aria-hidden="true" />
      <p>{{ messages.browser.loading }}</p>
      <div class="loading-lines" aria-hidden="true"><span /><span /><span /></div>
    </div>
    <div v-else-if="browserState === 'error'" class="browser-status browser-status-error" role="alert">
      <CircleAlert :size="24" aria-hidden="true" />
      <p>{{ browserError }}</p>
      <button class="utility-button" type="button" @click="loadRoot"><RefreshCw :size="16" aria-hidden="true" />{{ messages.browser.retry }}</button>
    </div>
    <template v-else>
    <p v-if="pathWarning" class="path-warning" role="alert"><CircleAlert :size="16" aria-hidden="true" />{{ messages.browser.ambiguousNodeId.replace('{id}', pathWarning) }}</p>
    <div
      ref="browserShellElement"
      class="browser-shell"
      :class="{ 'is-resizing': isResizingTree }"
      :style="{ '--tree-width': `${treeWidth}px` }"
    >
      <aside id="catalog-tree" class="browser-tree" :class="{ 'is-open': mobileTreeOpen }" :aria-label="messages.browser.tree">
        <div class="tree-header">
          <h2>{{ messages.browser.tree }}</h2>
        </div>
        <ol class="tree-list">
          <li v-for="row of treeRows" :key="row.node.key" class="tree-item">
            <div class="tree-row" :class="{ 'is-selected': selectedNodeKey === row.node.key }" :style="{ '--tree-depth': Math.min(row.depth, 5) }">
              <button
                v-if="row.node.component && row.node.children.length > 0"
                class="tree-toggle"
                type="button"
                :aria-label="`${row.node.expanded ? messages.browser.collapse : messages.browser.expand} ${row.node.label}`"
                :aria-expanded="row.node.expanded"
                :title="row.node.expanded ? messages.browser.collapse : messages.browser.expand"
                @click="toggleExpanded(row.node)"
              >
                <ChevronDown v-if="row.node.expanded" :size="14" aria-hidden="true" />
                <ChevronRight v-else :size="14" aria-hidden="true" />
              </button>
              <span v-else class="tree-toggle-placeholder" />
              <button
                class="tree-node"
                type="button"
                :aria-current="selectedNodeKey === row.node.key ? 'true' : undefined"
                :title="row.node.label"
                @click="openNode(row.node)"
              >
                <LoaderCircle v-if="row.node.state === 'loading'" class="spinning" :size="16" aria-hidden="true" />
                <CircleAlert v-else-if="row.node.state === 'error'" :size="16" aria-hidden="true" />
                <img
                  v-else-if="getComponentIconHref(row.node.component)"
                  class="tree-logo"
                  :class="{ 'tree-logo-warning': row.node.component?.validationWarnings.length }"
                  :src="getComponentIconHref(row.node.component)"
                  alt=""
                  aria-hidden="true"
                />
                <FileJson v-else-if="row.node.kind === 'item'" :size="16" aria-hidden="true" />
                <Layers v-else-if="row.node.component?.type === 'Collection'" :size="16" aria-hidden="true" />
                <FolderOpen v-else-if="row.node.expanded" :size="16" aria-hidden="true" />
                <Folder v-else :size="16" aria-hidden="true" />
                <span class="tree-label">{{ row.node.label }}</span>
                <span v-if="row.node.children.length" class="tree-count">{{ formatNumber(row.node.children.length, locale) }}</span>
                <span v-if="getAssetCount(row.node)" class="tree-count tree-asset-count" :aria-label="`${messages.browser.assets}: ${formatNumber(getAssetCount(row.node), locale)}`" :title="`${messages.browser.assets}: ${formatNumber(getAssetCount(row.node), locale)}`"><ArrowDownToLine :size="13" aria-hidden="true" />{{ formatNumber(getAssetCount(row.node), locale) }}</span>
              </button>
            </div>
          </li>
        </ol>
      </aside>

      <div
        class="tree-divider"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        :aria-label="messages.browser.tree"
        :aria-valuemin="minTreeWidth"
        :aria-valuemax="getMaxTreeWidth()"
        :aria-valuenow="Math.round(treeWidth)"
        @pointerdown="onTreeResizePointerDown"
        @keydown="onTreeResizeKeydown"
      />

      <section class="browser-details" :aria-label="messages.browser.details" :aria-busy="selectedNode?.state === 'loading'">
        <nav class="breadcrumbs" :aria-label="messages.browser.breadcrumbs">
          <ol>
            <li v-for="(node, index) of breadcrumbs" :key="node.key">
              <ChevronRight v-if="index" :size="14" aria-hidden="true" />
              <button type="button" :aria-current="node.key === selectedNodeKey ? 'location' : undefined" @click="openNode(node)">
                <Database v-if="index === 0" :size="14" aria-hidden="true" />{{ node.label }}
              </button>
            </li>
          </ol>
        </nav>
        <template v-if="selectedComponent">
          <header class="detail-header">
            <div class="detail-toolbar">
              <span class="type-badge" :class="{ 'type-collection': selectedComponent.type === 'Collection' }">
                <Layers v-if="selectedComponent.type === 'Collection'" :size="14" aria-hidden="true" />
                <FileJson v-else-if="selectedComponent.type === 'Feature'" :size="14" aria-hidden="true" />
                <Folder v-else :size="14" aria-hidden="true" />{{ selectedComponent.type }}
              </span>
              <a v-if="isWebHref(selectedComponent.href)" class="utility-button" :href="selectedComponent.href" rel="noreferrer" target="_blank"><Braces :size="16" aria-hidden="true" />{{ messages.browser.openJson }}<ArrowRight :size="14" class="external-arrow" aria-hidden="true" /></a>
              <a v-if="selectedMirrorHref" class="utility-button" :href="selectedMirrorHref" :title="messages.browser.openMirroredJsonTitle" rel="noreferrer" target="_blank"><Braces :size="16" aria-hidden="true" />{{ messages.browser.openMirroredJson }}<ArrowRight :size="14" class="external-arrow" aria-hidden="true" /></a>
            </div>
            <div class="detail-title-row">
              <img v-if="selectedComponentIconHref" class="detail-logo" :src="selectedComponentIconHref" alt="" aria-hidden="true" />
              <h2>{{ selectedTitle }}</h2>
            </div>
            <div v-if="selectedDescription" class="description-block">
              <div id="catalog-description" ref="descriptionElement" class="detail-description" :class="{ 'is-clamped': descriptionClamps && !descriptionExpanded }"><CatalogMarkdown :text="selectedDescription" :base-href="selectedComponent.href" /></div>
              <button v-if="descriptionClamps" ref="descriptionToggle" class="text-button" type="button" :aria-expanded="descriptionExpanded" aria-controls="catalog-description" @click="descriptionExpanded = !descriptionExpanded">
                {{ descriptionExpanded ? messages.browser.showLess : messages.browser.showMore }}<ChevronDown :size="14" :class="{ rotated: descriptionExpanded }" aria-hidden="true" />
              </button>
            </div>
          </header>

          <CatalogRegistry v-if="registering && atRoot" :registrations="registrations" @update="updateRegistrations" />

          <NetCDFNotice :rewrites="selectedComponent.metadataRewrites" compact :labels="metadataFixLabels[locale]" />

          <CatalogMap :record="selectedRecord" :records="selectedChildRecords" :selected-keys="mapSelectedKeys" :label="selectedTitle" @select="selectMapNodes" />

          <div class="detail-tabs" role="tablist" :aria-label="messages.browser.details" @keydown="moveTab">
            <button v-for="tab of tabs" :id="`tab-${tab.key}`" :key="tab.key" type="button" role="tab" :aria-selected="activeTab === tab.key" :aria-controls="`panel-${tab.key}`" :tabindex="activeTab === tab.key ? 0 : -1" @click="activeTab = tab.key">
              <math v-if="tab.key === 'variables'" class="variable-symbol" aria-hidden="true"><mi mathvariant="italic">x</mi></math><component v-else :is="tab.icon" :size="16" aria-hidden="true" />{{ tab.label }}<span v-if="tab.count !== null" class="count">{{ formatNumber(tab.count, locale) }}</span>
            </button>
          </div>

          <div v-if="previewFeature" v-show="activeTab === 'variables'" id="panel-variables" class="tab-panel" role="tabpanel" aria-labelledby="tab-variables" tabindex="0">
            <p v-for="warning in pickerWarnings" :key="warning" role="alert">{{ warning }}</p>
            <CatalogSourcePreview :key="previewFeature.href" :feature="previewFeature" :path="previewPath" :variables="pickerVariables" :selected="[]" />
          </div>

          <div v-show="activeTab === 'contents'" id="panel-contents" class="tab-panel" role="tabpanel" aria-labelledby="tab-contents" tabindex="0">
            <div class="contents-toolbar">
              <label class="search-field">
                <Search :size="17" aria-hidden="true" />
                <input v-model="contentFilter" type="search" :placeholder="messages.browser.filter" :aria-label="messages.browser.filter" />
                <button v-if="contentFilter" class="icon-button" type="button" :title="messages.browser.clearSearch" :aria-label="messages.browser.clearSearch" @click="contentFilter = ''"><X :size="15" aria-hidden="true" /></button>
              </label>
              <label class="recursive-toggle">
                <input v-model="recursiveSearchEnabled" type="checkbox" />
                <span>{{ messages.browser.recursiveSearch }}</span>
              </label>
            </div>
            <span v-if="hasActiveContentFilter && !isSearchingCatalog" class="result-count result-count-line" role="status" aria-live="polite">
              {{ hasActiveRecursiveSearch ? messages.browser.recursiveResults : messages.browser.localResults }}: {{ formatNumber(visibleContents.length, locale) }}
            </span>

            <div v-if="hasActiveRecursiveSearch && isSearchingCatalog" class="search-state" role="status" aria-live="polite" aria-busy="true">
              <LoaderCircle class="spinning" :size="20" aria-hidden="true" />
              <p>{{ messages.browser.searching }}</p>
            </div>
            <ul v-else-if="visibleContents.length" class="link-list">
              <li v-for="link of visibleContents" :key="link.key" class="link-item" :class="{ 'is-map-selected': mapSelectedKeys.includes(link.key) }" :data-map-key="link.key">
                <button class="link-button" type="button" @click="openNode(link.node)">
                  <span class="entry-copy">
                    <span class="link-title-row">
                      <span class="entry-icon entry-title-icon" :class="{ 'entry-collection': link.typeLabel === 'Collection', 'entry-item': link.node.kind === 'item', 'entry-warning': link.warningCount > 0 }">
                        <LoaderCircle v-if="link.node.state === 'loading'" class="spinning" :size="18" aria-hidden="true" />
                        <CircleAlert v-else-if="link.node.state === 'error'" :size="18" aria-hidden="true" />
                        <img v-else-if="link.iconHref" class="entry-logo" :src="link.iconHref" alt="" aria-hidden="true" />
                        <FileJson v-else-if="link.node.kind === 'item'" :size="18" aria-hidden="true" />
                        <Layers v-else-if="link.typeLabel === 'Collection'" :size="18" aria-hidden="true" />
                        <Folder v-else :size="18" aria-hidden="true" />
                      </span>
                      <span class="link-title">{{ link.title }}</span>
                      <Check v-if="mapSelectedKeys.includes(link.key)" class="map-selection-check" :size="18" aria-hidden="true" />
                    </span>
                    <span v-if="hasActiveRecursiveSearch && link.pathLabel" class="link-path">{{ link.pathLabel }}</span>
                    <span v-if="link.node.state === 'error'" class="link-description entry-error">{{ link.node.error }}</span>
                    <span v-else-if="link.description" class="link-description">{{ markdownText(link.description) }}</span>
                  </span>
                  <span class="link-rel">{{ link.typeLabel }}</span>
                  <ArrowRight class="entry-arrow" :size="18" aria-hidden="true" />
                </button>
              </li>
            </ul>
            <div v-else class="empty-state">
              <Search :size="24" aria-hidden="true" />
              <p>{{ hasActiveRecursiveSearch ? messages.browser.noRecursiveResults : hasActiveContentFilter ? messages.browser.noResults : messages.browser.noChildren }}</p>
              <button v-if="hasActiveContentFilter" type="button" class="text-button" @click="contentFilter = ''">{{ messages.browser.clearSearch }}</button>
            </div>
            <div v-if="selectedNode?.more && !hasActiveRecursiveSearch" class="load-more" role="status" aria-live="polite">
              <span v-if="selectedNode.more.error" class="entry-error">{{ selectedNode.more.error }}</span>
              <span v-if="selectedNode.more.matched !== undefined" class="result-count">{{ formatNumber(apiItemCount, locale) }} {{ messages.browser.itemsOf }} {{ formatNumber(selectedNode.more.matched, locale) }}</span>
              <button v-if="selectedNode.more.next" type="button" class="utility-button" :disabled="selectedNode.more.state === 'loading'" @click="tree.loadMore(selectedNode)">
                <LoaderCircle v-if="selectedNode.more.state === 'loading'" class="spinning" :size="16" aria-hidden="true" />{{ messages.browser.loadMoreItems }}
              </button>
            </div>
          </div>

          <div v-show="activeTab === 'metadata'" id="panel-metadata" class="tab-panel" role="tabpanel" aria-labelledby="tab-metadata" tabindex="0">
            <aside v-if="selectedValidationWarnings.length > 0" class="validation-summary" role="note">
              <CircleAlert :size="18" aria-hidden="true" />
              <div>
                <p class="validation-title">{{ messages.browser.schemaWarnings }}</p>
                <p class="validation-copy">{{ messages.browser.schemaWarningRaw }}</p>
              </div>
              <span class="count">{{ formatNumber(selectedValidationWarnings.length, locale) }}</span>
            </aside>
            <aside v-if="nonStandardFieldCount > 0" class="validation-summary" role="note">
              <TriangleAlert :size="18" aria-hidden="true" />
              <div>
                <p class="validation-title">{{ messages.browser.nonStandardFields }}</p>
                <p class="validation-copy">{{ messages.browser.nonStandardField }}</p>
              </div>
              <span class="count">{{ formatNumber(nonStandardFieldCount, locale) }}</span>
            </aside>
            <label class="field-names-toggle">
              <input v-model="showFieldNames" type="checkbox" />
              <span>{{ messages.browser.showFieldNames }}</span>
            </label>
            <details v-if="selectedSchemaInfo?.description" class="schema-definition">
              <summary><Info :size="16" aria-hidden="true" />{{ selectedSchemaInfo.title ?? selectedComponent.type }}</summary>
              <CatalogMarkdown :text="selectedSchemaInfo.description" />
            </details>
            <section v-for="group of [{ key: 'metadata', title: messages.browser.metadata, fields: [...selectedSummaryFields, ...selectedMetadataFields] }, { key: 'properties', title: messages.browser.properties, fields: selectedProperties }]" :key="group.key" class="detail-section">
              <template v-if="group.fields.length">
                <h3>{{ group.title }}</h3>
                <CatalogFieldList :fields="group.fields" :base-href="selectedComponent.href" />
              </template>
            </section>
          </div>

          <div v-if="selectedAssets.length" v-show="activeTab === 'assets'" id="panel-assets" class="tab-panel" role="tabpanel" aria-labelledby="tab-assets" tabindex="0">
            <div class="asset-list">
              <article v-for="asset of selectedAssets" :key="asset.key" class="asset-entry">
                <div class="asset-head">
                  <span class="entry-icon entry-item"><FileJson :size="21" aria-hidden="true" /></span>
                  <div class="asset-title"><h3>{{ asset.title ?? asset.key }}</h3><p>{{ asset.key }}</p>
                    <span v-if="getRewriteAddedAssets(selectedComponent).includes(asset.key)" class="rewrite-addition">
                      <TriangleAlert :size="13" aria-hidden="true" />{{ messages.browser.rewriteAddition }}
                    </span>
                  </div>
                  <a v-if="asset.href" class="utility-button" :href="asset.href" rel="noreferrer" target="_blank"><ArrowDownToLine :size="16" aria-hidden="true" />{{ messages.browser.download }}</a>
                </div>
                <p v-if="asset.roles.length > 0" class="asset-roles">{{ asset.roles.join(', ') }}</p>
                <CatalogMap :record="selectedAssetRecords[asset.key]" :inherited="selectedRecord" :label="asset.title ?? asset.key" />
                <section v-if="asset.fields.length" class="asset-fields" :aria-label="messages.embedded.assetFields">
                  <h4 class="asset-section-title"><Braces :size="16" aria-hidden="true" />{{ messages.embedded.assetFields }}</h4>
                  <CatalogFieldList :fields="asset.fields" :base-href="selectedComponent.href" />
                </section>
                <CatalogEmbeddedMetadata v-if="assetSource(asset.key)" v-bind="assetSource(asset.key)!" :base-href="selectedComponent.href"
                  :asset="assetRecord(asset.key)" :document="comparisonDocument" />
              </article>
            </div>
          </div>
          <div v-if="debugMode" v-show="activeTab === 'scan'" id="panel-scan" class="tab-panel" role="tabpanel" aria-labelledby="tab-scan" tabindex="0">
            <p class="scan-description">{{ messages.browser.scanDescription }}</p>
            <div class="scan-toolbar">
              <button class="utility-button" type="button" :disabled="scanState === 'running'" @click="runScan"><ScanSearch :size="16" aria-hidden="true" />{{ selectedNode?.parent ? messages.browser.scanStart : messages.browser.scanStartRoot }}</button>
              <button v-if="scanState === 'running'" class="utility-button" type="button" @click="stopScan"><Square :size="14" aria-hidden="true" />{{ messages.browser.scanStop }}</button>
              <span v-if="scanState === 'running'" class="result-count scan-status" role="status" aria-live="polite" aria-busy="true"><LoaderCircle class="spinning" :size="16" aria-hidden="true" />{{ scanProgressText }}</span>
              <span v-else-if="scanState === 'done'" class="result-count scan-status" role="status" aria-live="polite">{{ scanStartLabel }}: {{ scanSummaryText }}</span>
            </div>
            <template v-if="scanState === 'done'">
              <div v-if="!scanResults.length && !scanErrors.length" class="empty-state"><Check :size="24" aria-hidden="true" /><p>{{ messages.browser.scanClean }}</p></div>
              <section v-if="scanRules.length" class="detail-section">
                <h3>{{ messages.browser.scanByRule }}</h3>
                <table class="rule-table">
                  <thead><tr><th scope="col">{{ messages.browser.scan }}</th><th scope="col" class="numeric">{{ messages.browser.scanDocumentCount }}</th><th scope="col" class="numeric">{{ messages.browser.scanOccurrences }}</th></tr></thead>
                  <tbody><tr v-for="rule of scanRules" :key="rule.code" :class="`rule-${rule.severity}`"><td><span class="rule-title"><Lightbulb v-if="rule.severity === 'hint'" :size="14" aria-hidden="true" /><TriangleAlert v-else :size="14" aria-hidden="true" />{{ rule.title }}</span><code class="rule-code">{{ rule.code }}</code></td><td class="numeric">{{ formatNumber(rule.documents, locale) }}</td><td class="numeric">{{ formatNumber(rule.occurrences, locale) }}</td></tr></tbody>
                </table>
              </section>
              <section v-if="scanErrors.length" class="detail-section"><h3>{{ messages.browser.scanLoadErrors }}</h3><ul class="scan-error-list"><li v-for="node of scanErrors" :key="node.key"><CircleAlert :size="14" aria-hidden="true" /><a v-if="isWebHref(node.href)" :href="browserHref(node.href, node.href)" rel="noreferrer" target="_blank">{{ node.href }}</a><span v-else>{{ node.href }}</span><span>{{ node.error }}</span></li></ul></section>
              <section v-if="scanResults.length" class="detail-section">
                <h3>{{ messages.browser.scanDocuments }}</h3>
                <ul class="scan-list"><li v-for="entry of scanResults" :key="entry.link.key" class="scan-entry"><details>
                  <summary>
                    <span class="entry-icon entry-title-icon" :class="{ 'entry-collection': entry.link.typeLabel === 'Collection', 'entry-item': entry.link.node.kind === 'item' }"><FileJson v-if="entry.link.node.kind === 'item'" :size="18" aria-hidden="true" /><Layers v-else-if="entry.link.typeLabel === 'Collection'" :size="18" aria-hidden="true" /><Folder v-else :size="18" aria-hidden="true" /></span>
                    <span class="scan-entry-copy"><span class="link-title">{{ entry.link.title }}</span><span v-if="entry.link.pathLabel" class="link-path">{{ entry.link.pathLabel }}</span></span>
                    <span class="scan-counts"><span v-if="entry.warningCount" class="scan-count scan-count-warning" :title="messages.browser.scanWarnings"><TriangleAlert :size="13" aria-hidden="true" />{{ formatNumber(entry.warningCount, locale) }}</span><span v-if="entry.hintCount" class="scan-count scan-count-hint" :title="messages.browser.hints"><Lightbulb :size="13" aria-hidden="true" />{{ formatNumber(entry.hintCount, locale) }}</span></span>
                    <ChevronDown class="scan-chevron" :size="16" aria-hidden="true" />
                  </summary>
                  <div class="scan-entry-body"><div class="scan-entry-actions"><button class="utility-button" type="button" @click="openNode(entry.link.node)"><ArrowRight :size="14" aria-hidden="true" />{{ messages.browser.openTreeNode }}</button><a v-if="entry.link.node.component && isWebHref(entry.link.node.component.href)" class="utility-button" :href="browserHref(entry.link.node.component.href, entry.link.node.component.href)" rel="noreferrer" target="_blank"><Braces :size="14" aria-hidden="true" />{{ messages.browser.openJson }}</a></div><CatalogFindingList :findings="entry.findings" show-path /></div>
                </details></li></ul>
              </section>
            </template>
          </div>
        </template>

        <div v-else-if="selectedNode?.state === 'error'" class="browser-status browser-status-error" role="alert"><CircleAlert :size="24" aria-hidden="true" /><p>{{ selectedNode.error }}</p><button class="utility-button" type="button" @click="openNode(selectedNode)"><RefreshCw :size="16" aria-hidden="true" />{{ messages.browser.retry }}</button></div>
        <div v-else class="browser-status" role="status"><LoaderCircle class="spinning" :size="24" aria-hidden="true" /><p>{{ messages.browser.loadingNode }}</p></div>
      </section>
    </div>
    </template>
  </section>
</template>

<style scoped src="./CatalogBrowserView.css"></style>
