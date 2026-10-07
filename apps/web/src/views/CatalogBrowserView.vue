<script setup lang="ts">
import {
  ArrowDownToLine, ArrowRight, Braces, ChevronDown, ChevronRight,
  CircleAlert, Check, Database, FileJson, Folder, FolderOpen, Info, Layers, Lightbulb,
  LoaderCircle, Network, PanelLeft, RefreshCw, ScanSearch, Search, Square, TriangleAlert, X,
} from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { getSTACComponentSchemaInfo, STAC_LINT_RULES, type STACLintSeverity } from '@observatory/data/metadata';
import { DataFeature, type DataComponent } from '@observatory/data';
import { resolveViewerHref } from '../viewer/asset-href';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { ndarray } from '../viewer/ndarray';
import { asViewerFeature, createFeatureSource, csvAssets, rememberFeature } from '../viewer/feature-source';
import CatalogFieldList from '../components/CatalogFieldList.vue';
import CatalogFindingList from '../components/CatalogFindingList.vue';
import CatalogMarkdown from '../components/CatalogMarkdown.vue';
import CatalogMap from '../components/CatalogMap';
import { componentTitle as getComponentTitle, getAncestorHrefs, getNodePath, useCatalogTree, type BrowserNode } from '../catalog/useCatalogTree';
import { defaultCatalogHref } from '../viewer/layer-query';
import { browserHref, createDisplayFields, getComponentDescription, getComponentIconHref, getComponentRecord, getLintFindings, getString,
  getWarningsForPointer, isRecord, toDisplayWarnings, type DisplayAsset, type DisplayField, type DisplayFinding, type DisplayWarning } from '../catalog/display-fields';
import { useClampedText } from '../clamped-text';
import { markdownText } from '../catalog/markdown';
import { locale, messages } from '../i18n';
import { formatNumber } from '@observatory/map-viewer/number-format';
import { useWorkspaceRoute } from '../viewer/data-workspace';
import CatalogSourcePreview from '../components/CatalogSourcePreview.vue';
import NetCDFNotice from '@observatory/map-viewer/components/NetCDFNotice.vue';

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

interface ScanEntry {
  findings: DisplayFinding[];
  hintCount: number;
  link: DisplayLink;
  warningCount: number;
}

interface ScanRule {
  code: string;
  documents: number;
  occurrences: number;
  severity: STACLintSeverity;
  title: string;
}

const contentFilter = ref('');
const mobileTreeOpen = ref(false);
const activeTab = ref<'variables' | 'contents' | 'metadata' | 'assets' | 'scan'>('contents');
const browserShellElement = ref<HTMLDivElement | null>(null);
const treeWidth = ref(320);
const isResizingTree = ref(false);
const recursiveSearchEnabled = ref(false);
const recursiveSearchResults = ref<DisplayLink[]>([]);
const isSearchingCatalog = ref(false);
const scanState = ref<'idle' | 'running' | 'done'>('idle');
const scanVisited = ref(0);
const scanTotal = ref(0);
const scanResults = shallowRef<ScanEntry[]>([]);
const scanErrors = shallowRef<BrowserNode[]>([]);
const scanStartLabel = ref('');
const previousDocumentTitle = document.title;
const router = useRouter();
const { query, active } = useWorkspaceRoute('catalog');
const debugMode = computed(() => query.value.debug === 'true');
let internallyNavigatedPath: string | undefined;
const tree = useCatalogTree(defaultCatalogHref, {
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
const previewFeature = computed(() => asViewerFeature(selectedComponent.value));
const previewPath = computed(() => selectedNode.value ? getNodePath(selectedNode.value) : []);
const variablesLabel = { en: 'Variables', fi: 'Muuttujat', sv: 'Variabler' }[locale];
const csvInspectionLabel = { en: 'CSV inspection', fi: 'CSV-tarkistus', sv: 'CSV-kontroll' }[locale];
watch(previewFeature, async feature => {
  pickerVariables.value = []; pickerWarnings.value = [];
  if (!feature) return;
  rememberFeature(feature);
  try {
    const api = await ndarray();
    if (previewFeature.value === feature) pickerVariables.value = api.listFeatureVariables(feature);
  } catch (error) { if (previewFeature.value === feature) pickerWarnings.value = [String(error)]; }
});

const MIN_TREE_WIDTH = 240;
const MAX_TREE_WIDTH = 560;
const MIN_DETAILS_WIDTH = 420;
const SPLITTER_WIDTH = 12;
const KEYBOARD_RESIZE_STEP = 24;

let resizeStartX = 0;
let resizeStartWidth = treeWidth.value;
let searchGeneration = 0;
let scanGeneration = 0;
let scanController: AbortController | undefined;

function reportFindings(node: BrowserNode): DisplayFinding[] {
  if (!node.component) return [];
  return [
    ...node.component.validationWarnings.map((warning): DisplayFinding => ({ code: 'schema', severity: 'warning', path: warning.path, message: warning.message })),
    ...getLintFindings(node.component, { isRoot: !node.parent, ancestorHrefs: getAncestorHrefs(node) }),
  ];
}

async function runScan() {
  const start = selectedNode.value;
  if (!debugMode.value || !start) return;
  const generation = ++scanGeneration;
  scanController?.abort();
  scanController = new AbortController();
  scanState.value = 'running';
  scanVisited.value = 0;
  scanResults.value = [];
  scanErrors.value = [];
  scanStartLabel.value = start.label;
  const errors: BrowserNode[] = [];
  const results = await tree.search(() => true, start, visited => { if (generation === scanGeneration) scanVisited.value = visited; },
    { signal: scanController.signal, onError: node => errors.push(node) });
  if (generation !== scanGeneration) return;
  scanTotal.value = results.length;
  const csvFindings = new Map<string, DisplayFinding[]>();
  const signal = scanController.signal;
  const candidates = results.filter(({ node }) => node.component instanceof DataFeature && csvAssets(node.component).length > 0);
  const queue = candidates.values();
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, async () => {
    for (const { node } of queue) {
      if (signal.aborted) return;
      const feature = node.component as DataFeature;
      const source = createFeatureSource();
      const release = () => source.forgetFeature(feature.href);
      signal.addEventListener('abort', release, { once: true });
      try {
        const inspected = await source.inspectFeatureCSV(feature, resolveViewerHref);
        csvFindings.set(node.key, inspected.warnings.map(message => ({ code: 'csv-inspection', severity: 'warning', path: '/assets', message })));
      } catch (error) {
        if (!signal.aborted) csvFindings.set(node.key, [{ code: 'csv-inspection', severity: 'warning', path: '/assets', message: `${csvInspectionLabel}: ${error instanceof Error ? error.message : String(error)}` }]);
      } finally {
        signal.removeEventListener('abort', release);
        release();
      }
    }
  }));
  if (generation !== scanGeneration) return;
  scanResults.value = results.flatMap(({ node, path }) => {
    const findings = [...reportFindings(node), ...(csvFindings.get(node.key) ?? [])];
    if (!findings.length) return [];
    const warningCount = findings.filter(finding => finding.severity === 'warning').length;
    return [{ link: toDisplayLink(node, path), findings, warningCount, hintCount: findings.length - warningCount }];
  });
  scanErrors.value = errors;
  scanState.value = 'done';
}

function stopScan() {
  if (scanState.value !== 'running') return;
  ++scanGeneration;
  scanController?.abort();
  scanState.value = 'idle';
}

const scanRules = computed<ScanRule[]>(() => {
  const rules = new Map<string, ScanRule>();
  for (const entry of scanResults.value) {
    const seen = new Set<string>();
    for (const finding of entry.findings) {
      const rule = rules.get(finding.code) ?? {
        code: finding.code, documents: 0, occurrences: 0, severity: finding.severity,
        title: finding.code === 'csv-inspection' ? csvInspectionLabel : finding.code in STAC_LINT_RULES ? STAC_LINT_RULES[finding.code as keyof typeof STAC_LINT_RULES].title : messages.browser.schemaWarning,
      };
      rule.occurrences += 1;
      if (!seen.has(finding.code)) { seen.add(finding.code); rule.documents += 1; }
      rules.set(finding.code, rule);
    }
  }
  return [...rules.values()].sort((left, right) => Number(right.severity === 'warning') - Number(left.severity === 'warning') || right.documents - left.documents || right.occurrences - left.occurrences);
});
const scanSummaryText = computed(() => messages.browser.scanSummary.replace('{documents}', formatNumber(scanTotal.value, locale)).replace('{flagged}', formatNumber(scanResults.value.length, locale)));
const scanProgressText = computed(() => messages.browser.scanProgress.replace('{count}', formatNumber(scanVisited.value, locale)));

watch(debugMode, enabled => {
  if (!enabled) {
    stopScan();
    if (activeTab.value === 'scan') activeTab.value = 'metadata';
  }
});

function getMaxTreeWidth() {
  const shellWidth = browserShellElement.value?.clientWidth ?? window.innerWidth;
  const available = shellWidth - MIN_DETAILS_WIDTH - SPLITTER_WIDTH;
  return Math.max(MIN_TREE_WIDTH, Math.min(MAX_TREE_WIDTH, available));
}

function clampTreeWidth(width: number) {
  return Math.min(Math.max(width, MIN_TREE_WIDTH), getMaxTreeWidth());
}

function stopTreeResize() {
  if (!isResizingTree.value) {
    return;
  }
  isResizingTree.value = false;
  document.body.style.removeProperty('user-select');
  document.body.style.removeProperty('cursor');
  window.removeEventListener('pointermove', onTreeResizePointerMove);
  window.removeEventListener('pointerup', stopTreeResize);
}

function onTreeResizePointerMove(event: PointerEvent) {
  if (!isResizingTree.value) {
    return;
  }
  treeWidth.value = clampTreeWidth(resizeStartWidth + (event.clientX - resizeStartX));
}

function onTreeResizePointerDown(event: PointerEvent) {
  if (event.button !== 0) {
    return;
  }
  event.preventDefault();
  isResizingTree.value = true;
  resizeStartX = event.clientX;
  resizeStartWidth = treeWidth.value;
  document.body.style.userSelect = 'none';
  document.body.style.cursor = 'col-resize';
  window.addEventListener('pointermove', onTreeResizePointerMove);
  window.addEventListener('pointerup', stopTreeResize);
}

function onTreeResizeKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    treeWidth.value = clampTreeWidth(treeWidth.value - KEYBOARD_RESIZE_STEP);
    return;
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    treeWidth.value = clampTreeWidth(treeWidth.value + KEYBOARD_RESIZE_STEP);
    return;
  }
  if (event.key === 'Home') {
    event.preventDefault();
    treeWidth.value = MIN_TREE_WIDTH;
    return;
  }
  if (event.key === 'End') {
    event.preventDefault();
    treeWidth.value = getMaxTreeWidth();
  }
}

function onWindowResize() {
  treeWidth.value = clampTreeWidth(treeWidth.value);
}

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
  mapSelectedKeys.value = [];
  contentFilter.value = '';
  recursiveSearchResults.value = [];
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
    recursiveSearchResults.value = [];
    isSearchingCatalog.value = false;
  }
});

onMounted(() => {
  document.title = messages.browser.title;
  void loadRoot();
  window.addEventListener('resize', onWindowResize);
  onWindowResize();
});

onBeforeUnmount(() => {
  stopScan();
  stopTreeResize();
  window.removeEventListener('resize', onWindowResize);
  document.title = previousDocumentTitle;
});

watch(() => query.value.node, value => {
  if (value === internallyNavigatedPath) return;
  void tree.selectPath(value);
});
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
        :aria-valuemin="MIN_TREE_WIDTH"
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
              <a class="utility-button" :href="selectedComponent.href" rel="noreferrer" target="_blank"><Braces :size="16" aria-hidden="true" />{{ messages.browser.openJson }}<ArrowRight :size="14" class="external-arrow" aria-hidden="true" /></a>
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

          <NetCDFNotice :rewrites="selectedComponent.metadataRewrites" compact />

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
                <CatalogFieldList v-if="asset.fields.length" :fields="asset.fields" :base-href="selectedComponent.href" />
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
              <section v-if="scanErrors.length" class="detail-section"><h3>{{ messages.browser.scanLoadErrors }}</h3><ul class="scan-error-list"><li v-for="node of scanErrors" :key="node.key"><CircleAlert :size="14" aria-hidden="true" /><a :href="node.href" rel="noreferrer" target="_blank">{{ node.href }}</a><span>{{ node.error }}</span></li></ul></section>
              <section v-if="scanResults.length" class="detail-section">
                <h3>{{ messages.browser.scanDocuments }}</h3>
                <ul class="scan-list"><li v-for="entry of scanResults" :key="entry.link.key" class="scan-entry"><details>
                  <summary>
                    <span class="entry-icon entry-title-icon" :class="{ 'entry-collection': entry.link.typeLabel === 'Collection', 'entry-item': entry.link.node.kind === 'item' }"><FileJson v-if="entry.link.node.kind === 'item'" :size="18" aria-hidden="true" /><Layers v-else-if="entry.link.typeLabel === 'Collection'" :size="18" aria-hidden="true" /><Folder v-else :size="18" aria-hidden="true" /></span>
                    <span class="scan-entry-copy"><span class="link-title">{{ entry.link.title }}</span><span v-if="entry.link.pathLabel" class="link-path">{{ entry.link.pathLabel }}</span></span>
                    <span class="scan-counts"><span v-if="entry.warningCount" class="scan-count scan-count-warning" :title="messages.browser.scanWarnings"><TriangleAlert :size="13" aria-hidden="true" />{{ formatNumber(entry.warningCount, locale) }}</span><span v-if="entry.hintCount" class="scan-count scan-count-hint" :title="messages.browser.hints"><Lightbulb :size="13" aria-hidden="true" />{{ formatNumber(entry.hintCount, locale) }}</span></span>
                    <ChevronDown class="scan-chevron" :size="16" aria-hidden="true" />
                  </summary>
                  <div class="scan-entry-body"><div class="scan-entry-actions"><button class="utility-button" type="button" @click="openNode(entry.link.node)"><ArrowRight :size="14" aria-hidden="true" />{{ messages.browser.openTreeNode }}</button><a v-if="entry.link.node.component" class="utility-button" :href="entry.link.node.component.href" rel="noreferrer" target="_blank"><Braces :size="14" aria-hidden="true" />{{ messages.browser.openJson }}</a></div><CatalogFindingList :findings="entry.findings" show-path /></div>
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

<style scoped>
.scan-description { margin: 0 0 1rem; color: var(--muted); font-size: var(--font-size-ui); line-height: 1.6; }
.scan-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }
.scan-status { display: inline-flex; flex-shrink: 1; max-width: 100%; align-items: center; gap: 0.4rem; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.utility-button:disabled, :deep(.catalog-source-preview .utility-button:disabled) { opacity: 0.6; cursor: default; }
.rule-table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: var(--font-size-ui); }
.rule-table th, .rule-table td { padding: 0.55rem 0.6rem; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
.rule-table th { color: var(--muted); font-size: var(--font-size-label); font-weight: 600; overflow-wrap: anywhere; }
.rule-table th:first-child { width: 54%; }
.rule-table td { overflow-wrap: anywhere; }
.rule-table .numeric { text-align: right; font-variant-numeric: tabular-nums; }
.rule-table td.numeric { white-space: nowrap; }
.rule-title { display: inline-flex; align-items: center; gap: 0.4rem; font-weight: 600; }
.rule-title svg { flex: 0 0 auto; }
.rule-warning .rule-title svg { color: var(--warning); }
.rule-hint .rule-title svg { color: var(--link); }
.rule-code { display: block; margin-top: 0.15rem; color: var(--muted); font-family: ui-monospace, 'Cascadia Code', monospace; font-size: var(--font-size-label); }
.scan-error-list { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; font-size: var(--font-size-label); color: var(--warning); }
.scan-error-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; overflow-wrap: anywhere; }
.scan-error-list a { color: var(--link); }
.scan-list { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
.scan-entry { border: 1px solid var(--line); border-radius: 0.5rem; background: var(--surface-raised); }
.scan-entry summary { display: grid; grid-template-columns: auto minmax(0, 1fr) auto 1rem; align-items: center; gap: 0.75rem; padding: 0.75rem 1rem; cursor: pointer; list-style: none; }
.scan-entry summary::-webkit-details-marker { display: none; }
.scan-entry-copy { display: grid; gap: 0.15rem; min-width: 0; }
.scan-entry-copy .link-path { margin: 0; }
.scan-counts { display: inline-flex; gap: 0.6rem; font-size: var(--font-size-label); font-weight: 600; font-variant-numeric: tabular-nums; }
.scan-count { display: inline-flex; align-items: center; gap: 0.25rem; }
.scan-count-warning { color: var(--warning); }
.scan-count-hint { color: var(--link); }
.scan-chevron { color: var(--muted); transition: transform 140ms ease; }
.scan-entry details[open] .scan-chevron { transform: rotate(180deg); }
.scan-entry-body { padding: 0 1rem 1rem; border-top: 1px solid var(--line); }
.scan-entry-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.85rem 0 0.25rem; }
.browser {
  --ink: var(--text);
  --muted: var(--text-muted);
  --line: var(--border);
  --accent: var(--link);
  --soft: var(--surface);
  background: var(--surface-raised);
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: var(--font-size-body);
  letter-spacing: 0;
}

.browser button,
.browser a,
.browser summary {
  -webkit-tap-highlight-color: transparent;
}

.browser button,
.browser summary {
  cursor: pointer;
}

.browser svg {
  flex-shrink: 0;
  stroke-width: 1.7;
}

.browser-topbar {
  display: flex;
  align-items: center;
  gap: 1.5rem;
  min-height: 4.25rem;
  padding: 1rem 1.75rem;
  border-bottom: 1px solid var(--line);
  background: var(--soft);
}

.browser-heading {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-width: 0;
}

.browser-heading > svg {
  color: var(--accent);
}

.browser h1 {
  margin: 0;
  color: var(--heading);
  font-size: 1.25rem;
  font-weight: 750;
  overflow-wrap: anywhere;
}

.tree-mobile-toggle {
  display: none;
  margin-left: auto;
}

.browser-shell {
  display: grid;
  grid-template-columns: var(--tree-width, 20rem) 12px minmax(0, 1fr);
  align-items: start;
  min-height: calc(100dvh - 8rem);
}

.browser-tree {
  position: sticky;
  top: 3.8rem;
  display: flex;
  flex-direction: column;
  align-self: stretch;
  height: calc(100dvh - 3.8rem);
  min-height: 20rem;
  padding: 1.4rem 0.75rem 1rem;
  background: var(--soft);
}

.tree-divider {
  position: relative;
  width: 12px;
  height: 100%;
  cursor: col-resize;
  touch-action: none;
  background: color-mix(in srgb, var(--soft) 55%, var(--surface-raised));
}

.tree-divider::before {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: var(--line);
  content: '';
}

.tree-divider::after {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 3px;
  height: 2.75rem;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: var(--line);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--soft) 85%, var(--surface-raised));
  opacity: 0.8;
  content: '';
}

.tree-divider:hover::after,
.tree-divider:focus-visible::after,
.browser-shell.is-resizing .tree-divider::after {
  background: var(--green);
  opacity: 1;
}

.tree-divider:focus-visible {
  outline: 2px solid var(--green-border);
  outline-offset: -2px;
}

.tree-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0 0.5rem 1rem;
}

.tree-header h2 {
  margin: 0;
  font-size: var(--font-size-ui);
  font-weight: 700;
  color: var(--muted);
}

.count {
  display: inline-grid;
  place-items: center;
  min-width: 1.5rem;
  height: 1.5rem;
  padding: 0 0.35rem;
  border-radius: 4px;
  background: var(--navy-tint);
  color: var(--heading);
  font-size: var(--font-size-label);
  font-variant-numeric: tabular-nums;
}

.tree-list {
  margin: 0;
  padding: 0 0 1.5rem;
  overflow-y: auto;
  scrollbar-width: thin;
  list-style: none;
}

.tree-item + .tree-item {
  margin-top: 0.15rem;
}

.tree-row {
  display: flex;
  align-items: center;
  min-height: 2.5rem;
  padding-left: calc(var(--tree-depth) * 0.65rem);
  border-radius: 4px;
  color: var(--muted);
  transition: background 140ms ease;
}

.tree-row:hover {
  background: var(--navy-tint);
}

.tree-toggle,
.tree-toggle-placeholder {
  display: grid;
  place-items: center;
  width: 1.5rem;
  height: 2.5rem;
  flex-shrink: 0;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: inherit;
}

.tree-node {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  min-height: 2.5rem;
  padding: 0.45rem 0.5rem 0.45rem 0;
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: inherit;
  text-align: left;
}

.tree-row.is-selected {
  background: var(--green-selected);
  color: var(--green-deep);
  box-shadow: inset 2px 0 var(--green);
}

.tree-label {
  overflow: hidden;
  font-size: var(--font-size-ui);
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-logo {
  width: 1.125rem;
  height: 1.125rem;
  object-fit: contain;
  border-radius: 0.25rem;
}

.tree-logo-warning {
  outline: 1px solid var(--warning);
  outline-offset: 1px;
}

.tree-count {
  margin-left: auto;
  font-size: var(--font-size-label);
  font-variant-numeric: tabular-nums;
}

.tree-count + .tree-count {
  margin-left: 0;
}

.tree-asset-count {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
}

.rewrite-addition {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  color: var(--warning);
  font-size: var(--font-size-label);
}

.browser-details {
  min-width: 0;
  width: 100%;
  max-width: 90rem;
  padding-bottom: 3rem;
  margin-inline: auto;
}

.breadcrumbs {
  padding: 0.9rem 2.25rem;
  border-bottom: 1px solid var(--line);
}

.breadcrumbs ol,
.breadcrumbs li {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.breadcrumbs ol {
  flex-wrap: wrap;
  margin: 0;
  padding: 0;
  list-style: none;
}

.breadcrumbs li {
  min-width: 0;
  color: var(--muted);
}

.breadcrumbs button {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  min-width: 0;
  padding: 0.15rem 0;
  background: none;
  border: 0;
  color: var(--muted);
  font-size: var(--font-size-small);
  text-align: left;
  overflow-wrap: anywhere;
}

.breadcrumbs button[aria-current] {
  color: var(--ink);
  font-weight: 650;
}

.detail-header {
  padding: 1.5rem 2.25rem 1.25rem;
}

.browser-details > .catalog-map {
  width: calc(100% - 4.5rem);
  margin: 0 2.25rem 1.25rem;
}

@media (max-width: 48rem) {
  .browser-details > .catalog-map { width: calc(100% - 2rem); margin-inline: 1rem; }
}

.detail-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 0.85rem;
}

.detail-title-row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-width: 0;
}

.detail-logo {
  width: 2.5rem;
  height: 2.5rem;
  object-fit: contain;
  border-radius: 0.5rem;
  background: #fff;
  border: 1px solid var(--border);
  padding: 0.25rem;
}

.type-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--green-border);
  border-radius: 4px;
  background: var(--green-tint);
  color: var(--green-deep);
  font-size: var(--font-size-label);
  font-weight: 700;
}

.type-collection {
  background: var(--navy-tint);
  border-color: var(--border);
  color: var(--heading);
}

.utility-button, :deep(.catalog-source-preview .utility-button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  min-height: 2.25rem;
  padding: 0.7rem 1.35rem;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--navy-tint) 70%, var(--surface-raised));
  box-shadow: var(--shadow-card);
  color: var(--heading);
  font-size: var(--font-size-ui);
  font-weight: 600;
  text-decoration: none;
  transition: background 160ms ease, transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease;
}

.utility-button:hover, :deep(.catalog-source-preview .utility-button:hover) {
  border-color: var(--muted);
  background: color-mix(in srgb, var(--navy-tint) 88%, var(--surface-raised));
  transform: translateY(-2px);
  box-shadow: var(--shadow-card-hover);
}

.external-arrow {
  transform: rotate(-45deg);
}

.detail-header h2 {
  margin: 0;
  min-width: 0;
  color: var(--heading);
  font-size: 1.875rem;
  font-weight: 750;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.detail-description {
  max-width: 90ch;
  margin: 0.85rem 0 0;
  color: var(--muted);
  font-size: var(--font-size-body);
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.detail-description.is-clamped {
  display: -webkit-box;
  line-clamp: 3;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.text-button {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.4rem 0;
  background: none;
  border: 0;
  color: var(--accent);
  font-size: var(--font-size-ui);
  font-weight: 700;
}

.text-button:hover,
.breadcrumbs button:hover {
  text-decoration: underline;
}

.rotated {
  transform: rotate(180deg);
}

.variable-symbol { flex: 0 0 16px; font-size: 20px; }
.detail-tabs {
  display: flex;
  gap: 1.5rem;
  padding: 0 2.25rem;
  border-bottom: 1px solid var(--line);
}

.detail-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  position: relative;
  min-height: 3rem;
  padding: 0.75rem 0;
  background: none;
  border: 0;
  color: var(--muted);
  font-size: var(--font-size-ui);
  font-weight: 650;
}

.detail-tabs button[aria-selected='true'] {
  color: var(--accent);
}

.detail-tabs button[aria-selected='true']::after {
  position: absolute;
  bottom: -1px;
  right: 0;
  left: 0;
  height: 2px;
  background: var(--accent);
  content: '';
}

.tab-panel {
  padding: 1.25rem 2.25rem;
  animation: panel-enter 180ms ease-out;
}

.contents-toolbar {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 1rem;
  margin-bottom: 1.1rem;
}

.search-field {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex: 1 1 20rem;
  width: 20rem;
  max-width: 100%;
  height: 2.75rem;
  padding: 0 0.7rem;
  border: 1px solid var(--line);
  border-radius: 5px;
  color: var(--muted);
  background: var(--surface-raised);
}

.search-field:focus-within {
  border-color: var(--accent);
  outline: 2px solid var(--green-border);
  outline-offset: 1px;
}

.search-field input {
  min-width: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--ink);
  font-size: 1rem;
}

.search-field input::placeholder {
  color: var(--muted);
}

.search-field input::-webkit-search-cancel-button {
  display: none;
}

.icon-button {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 1.75rem;
  height: 1.75rem;
  padding: 0;
  border: 0;
  border-radius: 4px;
  color: var(--muted);
  background: none;
}

.icon-button:hover {
  background: var(--navy-tint);
}

.result-count {
  flex-shrink: 0;
  color: var(--muted);
  font-size: var(--font-size-label);
  font-variant-numeric: tabular-nums;
}

.result-count-line {
  display: block;
  margin-top: 0.25rem;
}

.recursive-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  min-height: 2.75rem;
  color: var(--ink);
  font-size: var(--font-size-ui);
  user-select: none;
}

.recursive-toggle input {
  width: 1rem;
  height: 1rem;
  accent-color: var(--accent);
}

.search-state {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-height: 8rem;
  color: var(--muted);
}

.search-state p {
  margin: 0;
}

.load-more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  margin-top: 0.75rem;
}

.link-list {
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--line);
  list-style: none;
}

.link-item.is-map-selected {
  background: color-mix(in srgb, var(--accent) 12%, var(--surface-raised));
  box-shadow: inset 3px 0 var(--accent);
}

.map-selection-check { color: var(--accent); }

.link-item {
  border-bottom: 1px solid var(--line);
}

.link-button {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 1.25rem;
  align-items: center;
  gap: 1rem;
  min-height: 6.25rem;
  padding: 1.1rem 0.4rem;
  background: transparent;
  border: 0;
  color: inherit;
  text-align: left;
  transition: background 140ms ease;
}

.link-button:hover {
  background: var(--soft);
}

.entry-icon {
  display: grid;
  place-items: center;
  width: 2.75rem;
  height: 2.75rem;
  border: 1px solid var(--green-border);
  border-radius: 6px;
  color: var(--link);
  background: var(--green-tint);
}

.entry-collection {
  border-color: var(--border);
  color: var(--heading);
  background: var(--navy-tint);
}

.entry-item {
  border-color: var(--border);
  color: var(--muted);
  background: var(--soft);
}

.entry-warning {
  border-color: var(--warning-border);
}

.entry-logo {
  width: 1.75rem;
  height: 1.75rem;
  object-fit: contain;
}

.entry-copy {
  min-width: 0;
}

.link-title-row {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-width: 0;
}

.entry-title-icon {
  width: 1.75rem;
  height: 1.75rem;
  flex-shrink: 0;
}

.link-title {
  display: block;
  color: var(--heading);
  font-size: var(--font-size-body);
  font-weight: 750;
  overflow-wrap: anywhere;
}

.link-description {
  display: -webkit-box;
  line-clamp: 2;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-top: 0.3rem;
  color: var(--muted);
  font-size: 1rem;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.link-path {
  display: block;
  margin-top: 0.45rem;
  color: var(--muted);
  font-size: var(--font-size-label);
  overflow-wrap: anywhere;
}

.link-rel {
  color: var(--muted);
  font-size: var(--font-size-label);
}

.entry-arrow {
  color: var(--muted);
  transition: transform 140ms ease;
}

.link-button:hover .entry-arrow {
  transform: translateX(3px);
  color: var(--accent);
}

.detail-section h3 {
  margin: 1.5rem 0 0.75rem;
  color: var(--heading);
  font-size: var(--font-size-body);
}

.schema-definition {
  padding: 0.85rem 1rem;
  border-left: 2px solid var(--green);
  background: var(--soft);
  color: var(--muted);
  font-size: var(--font-size-ui);
}

.validation-summary {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 0.75rem;
  padding: 0.95rem 1rem;
  margin-bottom: 1rem;
  border: 1px solid var(--warning-border);
  border-radius: 0.5rem;
  background: var(--warning-bg);
  color: var(--warning);
}

.validation-title,
.validation-copy {
  margin: 0;
}

.validation-title {
  font-size: var(--font-size-ui);
  font-weight: 700;
}

.validation-copy {
  margin-top: 0.25rem;
  font-size: var(--font-size-small);
  line-height: 1.5;
}

.schema-definition summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  list-style: none;
}

.schema-definition summary::-webkit-details-marker {
  display: none;
}

.schema-definition p {
  margin: 0.6rem 0 0;
  color: var(--muted);
  font-size: var(--font-size-ui);
  font-weight: 400;
  line-height: 1.7;
}

.asset-entry + .asset-entry {
  margin-top: 2rem;
}

.asset-head {
  display: flex;
  align-items: center;
  gap: 0.85rem;
  margin-bottom: 1rem;
}

.asset-head > .entry-icon {
  flex-shrink: 0;
}

.asset-title {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.asset-title h3 {
  margin: 0;
  color: var(--heading);
  font-size: var(--font-size-body);
}

.asset-title p,
.asset-roles {
  margin: 0.25rem 0 0.5rem;
  color: var(--muted);
  font-size: var(--font-size-small);
}

.asset-head .utility-button {
  flex-shrink: 0;
}

.browser-status,
.empty-state {
  display: flex;
  align-items: center;
  flex-direction: column;
  justify-content: center;
  gap: 0.5rem;
  min-height: 16rem;
  padding: 2.5rem;
  color: var(--muted);
  text-align: center;
  overflow-wrap: anywhere;
}

.browser > .browser-status {
  min-height: 65dvh;
}

.path-warning {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0;
  padding: 0.75rem 1.75rem;
  color: var(--warning);
  background: var(--warning-bg);
  border-bottom: 1px solid var(--warning-border);
  font-size: var(--font-size-small);
}

.browser-status-error,
.entry-error {
  color: var(--warning);
}

.loading-lines {
  display: grid;
  gap: 0.75rem;
  width: 24rem;
  max-width: 100%;
  margin-top: 1rem;
}

.loading-lines span {
  height: 0.65rem;
  border-radius: 4px;
  background: var(--navy-tint);
}

.loading-lines span:last-child {
  width: 65%;
}

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

@keyframes panel-enter {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 64rem) {
  .browser-shell {
    grid-template-columns: clamp(15rem, 32vw, var(--tree-width, 17rem)) 12px minmax(0, 1fr);
  }

  .breadcrumbs,
  .detail-header,
  .detail-tabs,
  .tab-panel {
    padding-inline: 1.5rem;
  }

  .link-button {
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr) 1.25rem;
  }

  .link-rel {
    display: none;
  }

  .contents-toolbar {
    flex-direction: column;
  }

  .search-field {
    flex: 0 1 auto;
    width: 100%;
  }
}

@media (max-width: 48rem) {
  .browser-topbar {
    flex-wrap: wrap;
    gap: 0.75rem;
    padding: 1rem;
  }

  .browser-heading {
    flex: 1;
  }

  .browser h1 {
    font-size: 1.125rem;
  }

  .tree-mobile-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    min-height: 2.5rem;
    padding: 0.7rem 1.15rem;
    font-size: var(--font-size-ui);
  }

  .browser-shell {
    grid-template-columns: 1fr;
  }

  .tree-divider {
    display: none;
  }

  .browser-tree {
    display: none;
    position: static;
    height: auto;
    min-height: 0;
    max-height: 55dvh;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }

  .browser-tree.is-open {
    display: flex;
  }

  .tree-label {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .tree-list {
    padding-bottom: 0;
  }

  .breadcrumbs,
  .detail-header,
  .detail-tabs,
  .tab-panel {
    padding-inline: 1rem;
  }

  .detail-header h2 {
    font-size: 1.5rem;
  }

  .detail-tabs {
    gap: 1.1rem;
    flex-wrap: wrap;
  }

  .detail-tabs button {
    gap: 0.35rem;
    font-size: var(--font-size-ui);
  }

  .detail-tabs button > svg,
  .detail-tabs button > math {
    display: none;
  }

  .link-button {
    min-height: 6rem;
    gap: 0.75rem;
  }

  .asset-head {
    flex-wrap: wrap;
  }

  .detail-title-row {
    gap: 0.6rem;
  }

  .detail-logo {
    width: 2rem;
    height: 2rem;
  }

  .asset-title {
    flex-basis: calc(100% - 3.6rem);
  }

  .asset-head .utility-button {
    margin-left: 3.6rem;
  }

  .browser-status {
    padding: 1.5rem;
  }
}

@media (max-width: 23rem) {
  .browser-topbar {
    flex-direction: column;
    align-items: stretch;
  }

  .tree-mobile-toggle {
    align-self: start;
  }
}
</style>
