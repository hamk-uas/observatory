<script setup lang="ts">
import {
  ArrowDownToLine, ArrowRight, Braces, ChevronDown, ChevronRight,
  CircleAlert, Database, FileJson, Folder, FolderOpen, Info, Layers,
  LoaderCircle, Network, PanelLeft, RefreshCw, Search, X,
} from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
  buildDataFrom,
  DataCatalog,
  DataCollection,
  DataFeature,
  getSTACComponentFieldSchemaInfo,
  getSTACComponentSchemaInfo,
  getSTACFieldSchemaInfo,
  type DataComponent,
  type STACAsset,
} from '@observatory/data';

import { locale, messages } from '../i18n';

type BrowserNodeKind = 'root' | 'child' | 'item';
type BrowserNodeState = 'idle' | 'loading' | 'ready' | 'error';

interface BrowserNode {
  children: BrowserNode[];
  component?: DataComponent;
  error?: string;
  expanded: boolean;
  href: string;
  key: string;
  kind: BrowserNodeKind;
  label: string;
  load: () => Promise<void>;
  parent?: BrowserNode;
  state: BrowserNodeState;
}

interface TreeRow {
  depth: number;
  node: BrowserNode;
}

interface DisplayField {
  description?: string;
  key: string;
  label: string;
  value: unknown;
  warnings: DisplayWarning[];
}

interface DisplayLink {
  description?: string;
  iconHref?: string;
  key: string;
  node: BrowserNode;
  title: string;
  typeLabel: string;
  warningCount: number;
}

interface DisplayAsset {
  fields: DisplayField[];
  href: string;
  key: string;
  roles: readonly string[];
  title?: string;
}

interface DisplayWarning {
  key: string;
  message: string;
  path: string;
}

const browserState = ref<'loading' | 'ready' | 'error'>('loading');
const browserError = ref('');
const rootNode = ref<BrowserNode | null>(null);
const selectedNodeKey = ref('');
const contentFilter = ref('');
const descriptionExpanded = ref(false);
const descriptionElement = ref<HTMLParagraphElement | null>(null);
const descriptionOverflows = ref(false);
const mobileTreeOpen = ref(false);
const activeTab = ref<'contents' | 'metadata' | 'assets'>('contents');
const previousDocumentTitle = document.title;
const route = useRoute();
const router = useRouter();
let syncingFromRoute = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSTACAsset(value: unknown): value is STACAsset {
  return isRecord(value) && typeof value.href === 'string';
}

function isLink(value: unknown): value is Record<string, unknown> & { href: string; rel?: string; title?: string } {
  return isRecord(value) && typeof value.href === 'string';
}

function getComponentRecord(component: DataComponent): Record<string, unknown> {
  return component.stac as Record<string, unknown>;
}

function getString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function resolveHref(href: string, baseHref: string): string {
  try {
    return new URL(href, baseHref).toString();
  } catch {
    return href;
  }
}

function titleizeKey(key: string): string {
  if (key === 'stac_version') {
    return 'STAC version';
  }

  return key
    .replaceAll(':', ' ')
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (match) => match.toUpperCase());
}

function escapeJsonPointerSegment(segment: string): string {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

function buildJsonPointer(pathPrefix: string, key: string): string {
  return `${pathPrefix}/${escapeJsonPointerSegment(key)}`;
}

function toDisplayWarnings(warnings: readonly { message: string; path: string }[]): DisplayWarning[] {
  return warnings.map((warning, index) => ({
    key: `${warning.path}:${warning.message}:${index}`,
    message: warning.message,
    path: warning.path,
  }));
}

function getWarningsForPointer(component: DataComponent, pointer: string): DisplayWarning[] {
  return toDisplayWarnings(component.validationWarnings.filter((warning) =>
    warning.path === pointer || warning.path.startsWith(`${pointer}/`),
  ));
}

function getFieldInfo(component: DataComponent, key: string, scope: 'component' | 'generic', hasWarnings = false): { description?: string; label: string } {
  if (hasWarnings) {
    return {
      label: titleizeKey(key),
    };
  }

  const schemaInfo = scope === 'component'
    ? getSTACComponentFieldSchemaInfo(component.type, component.stac_version, key, locale) ?? getSTACFieldSchemaInfo(component.stac_version, key, locale)
    : getSTACFieldSchemaInfo(component.stac_version, key, locale);

  if (key === 'sourceHref') {
    return { label: messages.browser.source };
  }

  return {
    description: schemaInfo?.description,
    label: schemaInfo?.title ?? titleizeKey(key),
  };
}

function getComponentTitle(component: DataComponent): string {
  const record = getComponentRecord(component);
  const propertiesTitle = isRecord(record.properties) ? getString(record.properties, 'title') : undefined;
  return getString(record, 'title') ?? propertiesTitle ?? (component.id || component.type);
}

function getComponentIconHref(component: DataComponent | null | undefined): string | undefined {
  if (!component) {
    return undefined;
  }

  const links = getComponentRecord(component).links;
  if (!Array.isArray(links)) {
    return undefined;
  }

  const iconLink = links.find((link) => isLink(link) && link.rel === 'icon');
  return iconLink ? resolveHref(iconLink.href, component.href) : undefined;
}

function createChildren(component: DataComponent, parent?: BrowserNode): BrowserNode[] {
  const children: BrowserNode[] = [];

  if (component instanceof DataCatalog || component instanceof DataCollection) {
    for (const child of component.childNodes) {
      children.push(createLazyNode(
        'child',
        child.href,
        child.title ?? child.href.split('/').filter(Boolean).at(-1) ?? child.href,
        async () => child.get(),
        parent,
      ));
    }
  }

  if (component instanceof DataCollection) {
    for (const item of component.itemNodes) {
      children.push(createLazyNode(
        'item',
        item.href,
        item.title ?? item.href.split('/').filter(Boolean).at(-1) ?? item.href,
        async () => item.get(),
        parent,
      ));
    }
  }

  return children;
}

function createLoadedNode(component: DataComponent, kind: BrowserNodeKind, label: string): BrowserNode {
  const node = reactive<BrowserNode>({
    children: [],
    component,
    expanded: kind === 'root',
    href: component.href,
    key: component.href,
    kind,
    label,
    load: async () => {},
    state: 'ready',
  });
  node.children = createChildren(component, node);
  return node;
}

function createLazyNode(kind: BrowserNodeKind, href: string, label: string, loader: () => Promise<DataComponent>, parent?: BrowserNode): BrowserNode {
  const node = reactive<BrowserNode>({
    children: [],
    expanded: false,
    href,
    key: href,
    kind,
    label,
    load: async () => {
      if (node.state === 'loading' || node.state === 'ready') {
        return;
      }

      node.state = 'loading';
      node.error = undefined;

      try {
        const component = await loader();
        node.component = component;
        node.label = getComponentTitle(component);
        node.children = createChildren(component, node);
        node.state = 'ready';
      } catch (error) {
        node.error = error instanceof Error ? error.message : String(error);
        node.state = 'error';
      }
    },
    parent,
    state: 'idle',
  });

  return node;
}

function flattenTree(node: BrowserNode, depth = 0): TreeRow[] {
  const rows = [{ depth, node }];

  if (!node.expanded) {
    return rows;
  }

  for (const child of node.children) {
    rows.push(...flattenTree(child, depth + 1));
  }

  return rows;
}

function findNode(node: BrowserNode, key: string): BrowserNode | undefined {
  if (node.key === key) {
    return node;
  }

  for (const child of node.children) {
    const match = findNode(child, key);
    if (match) {
      return match;
    }
  }

  return undefined;
}

function getNodePathIds(node: BrowserNode | null): string[] {
  const ids: string[] = [];
  let current = node;

  while (current?.parent) {
    if (current.component?.id) {
      ids.unshift(current.component.id);
    }
    current = current.parent;
  }

  return ids;
}

function parseNodeQuery(value: unknown): string[] {
  const rawValue = Array.isArray(value) ? value[0] : value;
  if (typeof rawValue !== 'string' || rawValue.length === 0) {
    return [];
  }

  return rawValue.split('/').filter((segment) => segment.length > 0);
}

async function syncRouteToNode(node: BrowserNode | null) {
  if (syncingFromRoute) {
    return;
  }

  const currentPath = parseNodeQuery(route.query.node).join('/');
  const nextPath = getNodePathIds(node).join('/');
  if (currentPath === nextPath) {
    return;
  }

  const query = { ...route.query };
  if (nextPath.length > 0) {
    query.node = nextPath;
  } else {
    delete query.node;
  }

  await router.replace({ query });
}

async function resolveNodePath(root: BrowserNode, nodeIds: readonly string[]) {
  let current = root;

  for (const nodeId of nodeIds) {
    await preloadChildren(current);
    const next = current.children.find((child) => child.component?.id === nodeId);
    if (!next) {
      break;
    }

    selectedNodeKey.value = next.key;
    if (next.state === 'idle') {
      await next.load();
    }
    if (next.component && next.children.length > 0) {
      next.expanded = true;
    }
    current.expanded = true;
    current = next;
  }
}

async function openNode(node: BrowserNode) {
  selectedNodeKey.value = node.key;
  mobileTreeOpen.value = false;

  if (node.state === 'idle' || node.state === 'error') {
    await node.load();
  }

  if (node.component && node.children.length > 0) {
    node.expanded = true;
    await preloadChildren(node);
  }

  await syncRouteToNode(node);
}

async function preloadChildren(node: BrowserNode | null) {
  if (!node?.component || node.children.length === 0) {
    return;
  }

  await Promise.all(node.children.map((child) => child.load()));
}

async function toggleExpanded(node: BrowserNode) {
  node.expanded = !node.expanded;

  if (node.expanded) {
    await preloadChildren(node);
  }
}

async function loadRoot() {
  browserState.value = 'loading';
  browserError.value = '';

  try {
    const component = await buildDataFrom('https://lake.fmi.fi/hiket-stac/catalog.json');
    const root = createLoadedNode(component, 'root', getComponentTitle(component) || messages.browser.root);
    rootNode.value = root;
    selectedNodeKey.value = root.key;
    await preloadChildren(root);
    await resolveNodePath(root, parseNodeQuery(route.query.node));
    browserState.value = 'ready';
  } catch (error) {
    browserState.value = 'error';
    browserError.value = error instanceof Error ? error.message : String(error);
  }
}

function toDisplayFields(component: DataComponent, record: Record<string, unknown>, scope: 'component' | 'generic', skipKeys: readonly string[], pathPrefix = ''): DisplayField[] {
  return Object.entries(record)
    .filter(([key, value]) => !skipKeys.includes(key) && value !== undefined)
    .map(([key, value]) => {
      const warnings = getWarningsForPointer(component, buildJsonPointer(pathPrefix, key));
      const info = getFieldInfo(component, key, scope, warnings.length > 0);
      return {
        description: info.description,
        key,
        label: info.label,
        value,
        warnings,
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label));
}

function toDisplayLinks(node: BrowserNode | null): DisplayLink[] {
  if (!node?.component) {
    return [];
  }

  return node.children.map((child) => ({
    description: child.component ? getString(getComponentRecord(child.component), 'description') : undefined,
    iconHref: getComponentIconHref(child.component),
    key: child.key,
    node: child,
    title: child.component ? getComponentTitle(child.component) : child.label,
    typeLabel: child.component?.type ?? child.kind,
    warningCount: child.component?.validationWarnings.length ?? 0,
  }));
}

function toDisplayAssets(component: DataComponent): DisplayAsset[] {
  const rawAssets = getComponentRecord(component).assets;
  if (!isRecord(rawAssets)) {
    return [];
  }

  return Object.entries(rawAssets).flatMap(([key, value]) => {
    if (!isSTACAsset(value)) {
      return [];
    }

    return [{
      fields: toDisplayFields(component, value, 'generic', ['href', 'roles', 'title'], `/assets/${escapeJsonPointerSegment(key)}`),
      href: resolveHref(value.href, component.href),
      key,
      roles: value.roles ?? [],
      title: typeof value.title === 'string' ? value.title : undefined,
    }];
  });
}

function isComplexValue(value: unknown): boolean {
  return isRecord(value) || (Array.isArray(value) && value.some((item) => typeof item === 'object' && item !== null));
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (value === null) {
    return 'null';
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  if (Array.isArray(value) && value.every((item) => item === null || ['boolean', 'number', 'string'].includes(typeof item))) {
    return value.map((item) => item === null ? 'null' : String(item)).join(', ');
  }

  return JSON.stringify(value, null, 2);
}

const treeRows = computed(() => rootNode.value ? flattenTree(rootNode.value) : []);

const selectedNode = computed(() => {
  if (!rootNode.value) {
    return null;
  }

  return findNode(rootNode.value, selectedNodeKey.value) ?? rootNode.value;
});

const selectedComponent = computed(() => selectedNode.value?.component ?? null);

const selectedSchemaInfo = computed(() => selectedComponent.value
  ? getSTACComponentSchemaInfo(selectedComponent.value.type, selectedComponent.value.stac_version, locale)
  : undefined);

const selectedTitle = computed(() => selectedComponent.value ? getComponentTitle(selectedComponent.value) : '');
const selectedComponentIconHref = computed(() => getComponentIconHref(selectedComponent.value));

const selectedDescription = computed(() => {
  if (!selectedComponent.value) {
    return undefined;
  }

  return getString(getComponentRecord(selectedComponent.value), 'description');
});

const selectedValidationWarnings = computed<DisplayWarning[]>(() => selectedComponent.value
  ? toDisplayWarnings(selectedComponent.value.validationWarnings)
  : []);

const selectedSummaryFields = computed<DisplayField[]>(() => {
  if (!selectedComponent.value) {
    return [];
  }

  return [
    {
      key: 'id',
      label: getFieldInfo(selectedComponent.value, 'id', 'component', getWarningsForPointer(selectedComponent.value, '/id').length > 0).label,
      description: getFieldInfo(selectedComponent.value, 'id', 'component', getWarningsForPointer(selectedComponent.value, '/id').length > 0).description,
      value: selectedComponent.value.id,
      warnings: getWarningsForPointer(selectedComponent.value, '/id'),
    },
    {
      key: 'type',
      label: getFieldInfo(selectedComponent.value, 'type', 'component', getWarningsForPointer(selectedComponent.value, '/type').length > 0).label,
      description: getFieldInfo(selectedComponent.value, 'type', 'component', getWarningsForPointer(selectedComponent.value, '/type').length > 0).description,
      value: selectedComponent.value.type,
      warnings: getWarningsForPointer(selectedComponent.value, '/type'),
    },
    {
      key: 'stac_version',
      label: getFieldInfo(selectedComponent.value, 'stac_version', 'component', getWarningsForPointer(selectedComponent.value, '/stac_version').length > 0).label,
      description: getFieldInfo(selectedComponent.value, 'stac_version', 'component', getWarningsForPointer(selectedComponent.value, '/stac_version').length > 0).description,
      value: selectedComponent.value.stac_version,
      warnings: getWarningsForPointer(selectedComponent.value, '/stac_version'),
    },
    {
      key: 'sourceHref',
      label: messages.browser.source,
      value: selectedComponent.value.href,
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
    ['assets', 'description', 'id', 'links', 'properties', 'sourceHref', 'stac_version', 'title', 'type'],
    '',
  );
});

const selectedProperties = computed<DisplayField[]>(() => {
  if (!selectedComponent.value) {
    return [];
  }

  const rawProperties = getComponentRecord(selectedComponent.value).properties;
  return isRecord(rawProperties)
    ? toDisplayFields(selectedComponent.value, rawProperties, 'generic', [], '/properties')
    : [];
});

const selectedChildren = computed<DisplayLink[]>(() => toDisplayLinks(selectedNode.value));
const selectedAssets = computed<DisplayAsset[]>(() => selectedComponent.value ? toDisplayAssets(selectedComponent.value) : []);
const hasActiveContentFilter = computed(() => contentFilter.value.trim().length > 0);
const filteredChildren = computed(() => {
  const query = contentFilter.value.trim().toLocaleLowerCase(locale);
  return selectedChildren.value.filter((child) =>
    `${child.title} ${child.description ?? ''} ${child.typeLabel}`.toLocaleLowerCase(locale).includes(query),
  );
});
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
  ...(selectedChildren.value.length ? [{ key: 'contents' as const, label: messages.browser.children, count: selectedChildren.value.length, icon: Folder }] : []),
  ...(selectedAssets.value.length ? [{ key: 'assets' as const, label: messages.browser.assets, count: selectedAssets.value.length, icon: ArrowDownToLine }] : []),
  { key: 'metadata' as const, label: messages.browser.metadata, count: null, icon: Info },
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

watch(selectedComponent, () => {
  contentFilter.value = '';
  descriptionExpanded.value = false;
  activeTab.value = selectedChildren.value.length ? 'contents' : selectedAssets.value.length ? 'assets' : 'metadata';
});

watch([descriptionElement, selectedDescription, descriptionExpanded], ([element], _previous, onCleanup) => {
  if (!element) {
    descriptionOverflows.value = false;
    return;
  }
  const measureDescription = () => {
    descriptionOverflows.value = element.scrollHeight > element.clientHeight + 1;
  };
  measureDescription();
  const observer = new ResizeObserver(measureDescription);
  observer.observe(element);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

onMounted(() => {
  document.title = messages.browser.title;
  void loadRoot();
});

onBeforeUnmount(() => {
  document.title = previousDocumentTitle;
});

watch(selectedNode, (node) => {
  void preloadChildren(node);
});

watch(
  () => route.query.node,
  async (value) => {
    if (!rootNode.value) {
      return;
    }

    syncingFromRoute = true;
    try {
      selectedNodeKey.value = rootNode.value.key;
      await resolveNodePath(rootNode.value, parseNodeQuery(value));
    } finally {
      syncingFromRoute = false;
    }
  },
);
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
    <div v-else class="browser-shell">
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
                <span v-if="row.node.children.length" class="tree-count">{{ row.node.children.length }}</span>
              </button>
            </div>
          </li>
        </ol>
      </aside>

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
              <p id="catalog-description" ref="descriptionElement" class="detail-description" :class="{ 'is-clamped': !descriptionExpanded }">{{ selectedDescription }}</p>
              <button v-if="descriptionExpanded || descriptionOverflows" class="text-button" type="button" :aria-expanded="descriptionExpanded" aria-controls="catalog-description" @click="descriptionExpanded = !descriptionExpanded">
                {{ descriptionExpanded ? messages.browser.showLess : messages.browser.showMore }}<ChevronDown :size="14" :class="{ rotated: descriptionExpanded }" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div class="detail-tabs" role="tablist" :aria-label="messages.browser.details" @keydown="moveTab">
            <button v-for="tab of tabs" :id="`tab-${tab.key}`" :key="tab.key" type="button" role="tab" :aria-selected="activeTab === tab.key" :aria-controls="`panel-${tab.key}`" :tabindex="activeTab === tab.key ? 0 : -1" @click="activeTab = tab.key">
              <component :is="tab.icon" :size="16" aria-hidden="true" />{{ tab.label }}<span v-if="tab.count !== null" class="count">{{ tab.count }}</span>
            </button>
          </div>

          <div v-if="selectedChildren.length" v-show="activeTab === 'contents'" id="panel-contents" class="tab-panel" role="tabpanel" aria-labelledby="tab-contents" tabindex="0">
            <div class="contents-toolbar">
              <label class="search-field">
                <Search :size="17" aria-hidden="true" />
                <input v-model="contentFilter" type="search" :placeholder="messages.browser.filter" :aria-label="messages.browser.filter" />
                <button v-if="contentFilter" class="icon-button" type="button" :title="messages.browser.clearSearch" :aria-label="messages.browser.clearSearch" @click="contentFilter = ''"><X :size="15" aria-hidden="true" /></button>
              </label>
              <span v-if="hasActiveContentFilter" class="result-count" role="status" aria-live="polite">{{ filteredChildren.length }} / {{ selectedChildren.length }}</span>
            </div>
            <ul v-if="filteredChildren.length" class="link-list">
              <li v-for="link of filteredChildren" :key="link.key" class="link-item">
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
                    </span>
                    <span v-if="link.node.state === 'error'" class="link-description entry-error">{{ link.node.error }}</span>
                    <span v-else-if="link.description" class="link-description">{{ link.description }}</span>
                  </span>
                  <span class="link-rel">{{ link.typeLabel }}</span>
                  <ArrowRight class="entry-arrow" :size="18" aria-hidden="true" />
                </button>
              </li>
            </ul>
            <div v-else class="empty-state"><Search :size="24" aria-hidden="true" /><p>{{ messages.browser.noResults }}</p><button type="button" class="text-button" @click="contentFilter = ''">{{ messages.browser.clearSearch }}</button></div>
          </div>

          <div v-show="activeTab === 'metadata'" id="panel-metadata" class="tab-panel" role="tabpanel" aria-labelledby="tab-metadata" tabindex="0">
            <aside v-if="selectedValidationWarnings.length > 0" class="validation-summary" role="note">
              <CircleAlert :size="18" aria-hidden="true" />
              <div>
                <p class="validation-title">{{ messages.browser.schemaWarnings }}</p>
                <p class="validation-copy">{{ messages.browser.schemaWarningRaw }}</p>
              </div>
              <span class="count">{{ selectedValidationWarnings.length }}</span>
            </aside>
            <details v-if="selectedSchemaInfo?.description" class="schema-definition">
              <summary><Info :size="16" aria-hidden="true" />{{ selectedSchemaInfo.title ?? selectedComponent.type }}</summary>
              <p>{{ selectedSchemaInfo.description }}</p>
            </details>
            <section v-for="group of [{ key: 'metadata', title: messages.browser.metadata, fields: [...selectedSummaryFields, ...selectedMetadataFields] }, { key: 'properties', title: messages.browser.properties, fields: selectedProperties }]" :key="group.key" class="detail-section">
              <template v-if="group.fields.length">
                <h3>{{ group.title }}</h3>
                <dl class="field-list">
                  <div v-for="field of group.fields" :key="field.key" class="field-row">
                    <dt>
                      <details v-if="field.description" class="field-definition"><summary>{{ field.label }}<Info :size="13" aria-hidden="true" /></summary><p>{{ field.description }}</p></details>
                      <span v-else>{{ field.label }}</span>
                      <ul v-if="field.warnings.length" class="warning-list">
                        <li v-for="warning of field.warnings" :key="warning.key"><CircleAlert :size="13" aria-hidden="true" /><span class="warning-path">{{ warning.path }}</span><span>{{ warning.message }}</span></li>
                      </ul>
                    </dt>
                    <dd>
                      <a v-if="field.key === 'sourceHref'" :href="String(field.value)" rel="noreferrer" target="_blank">{{ field.value }}</a>
                      <pre v-else-if="isComplexValue(field.value)" class="field-code">{{ formatValue(field.value) }}</pre>
                      <span v-else>{{ formatValue(field.value) }}</span>
                    </dd>
                  </div>
                </dl>
              </template>
            </section>
          </div>

          <div v-if="selectedAssets.length" v-show="activeTab === 'assets'" id="panel-assets" class="tab-panel" role="tabpanel" aria-labelledby="tab-assets" tabindex="0">
            <div class="asset-list">
              <article v-for="asset of selectedAssets" :key="asset.key" class="asset-entry">
                <div class="asset-head">
                  <span class="entry-icon entry-item"><FileJson :size="21" aria-hidden="true" /></span>
                  <div class="asset-title"><h3>{{ asset.title ?? asset.key }}</h3><p>{{ asset.key }}</p></div>
                  <a class="utility-button" :href="asset.href" rel="noreferrer" target="_blank"><ArrowDownToLine :size="16" aria-hidden="true" />{{ messages.browser.download }}</a>
                </div>
                <p v-if="asset.roles.length > 0" class="asset-roles">{{ asset.roles.join(', ') }}</p>
                <dl v-if="asset.fields.length > 0" class="field-list">
                  <div v-for="field of asset.fields" :key="field.key" class="field-row">
                    <dt>
                      <details v-if="field.description" class="field-definition"><summary>{{ field.label }}<Info :size="13" aria-hidden="true" /></summary><p>{{ field.description }}</p></details>
                      <span v-else>{{ field.label }}</span>
                      <ul v-if="field.warnings.length" class="warning-list">
                        <li v-for="warning of field.warnings" :key="warning.key"><CircleAlert :size="13" aria-hidden="true" /><span class="warning-path">{{ warning.path }}</span><span>{{ warning.message }}</span></li>
                      </ul>
                    </dt>
                    <dd>
                      <pre v-if="isComplexValue(field.value)" class="field-code">{{ formatValue(field.value) }}</pre>
                      <span v-else>{{ formatValue(field.value) }}</span>
                    </dd>
                  </div>
                </dl>
              </article>
            </div>
          </div>
        </template>

        <div v-else-if="selectedNode?.state === 'error'" class="browser-status browser-status-error" role="alert"><CircleAlert :size="24" aria-hidden="true" /><p>{{ selectedNode.error }}</p><button class="utility-button" type="button" @click="openNode(selectedNode)"><RefreshCw :size="16" aria-hidden="true" />{{ messages.browser.retry }}</button></div>
        <div v-else class="browser-status" role="status"><LoaderCircle class="spinning" :size="24" aria-hidden="true" /><p>{{ messages.browser.loadingNode }}</p></div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.browser {
  --ink: var(--text);
  --muted: var(--text-muted);
  --line: var(--border);
  --accent: var(--green);
  --soft: var(--surface);
  background: #fff;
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
  color: var(--navy);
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
  grid-template-columns: 20rem minmax(0, 1fr);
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
  border-right: 1px solid var(--line);
  background: var(--soft);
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
  color: var(--navy-soft);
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
  outline: 1px solid #a34740;
  outline-offset: 1px;
}

.tree-count {
  margin-left: auto;
  font-size: var(--font-size-label);
  font-variant-numeric: tabular-nums;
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

.detail-toolbar {
  display: flex;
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
  color: var(--navy-soft);
}

.utility-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  min-height: 2.25rem;
  padding: 0.7rem 1.35rem;
  border: 1px solid color-mix(in srgb, var(--navy) 12%, white);
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--navy-tint) 70%, white);
  box-shadow: var(--shadow-card);
  color: var(--navy-soft);
  font-size: var(--font-size-ui);
  font-weight: 600;
  text-decoration: none;
  transition: background 160ms ease, transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease;
}

.utility-button:hover {
  border-color: color-mix(in srgb, var(--navy) 18%, white);
  background: color-mix(in srgb, var(--navy-tint) 88%, white);
  transform: translateY(-2px);
  box-shadow: var(--shadow-card-hover);
}

.external-arrow {
  transform: rotate(-45deg);
}

.detail-header h2 {
  margin: 0;
  min-width: 0;
  color: var(--navy);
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
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 1.1rem;
}

.search-field {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 25rem;
  max-width: 100%;
  height: 2.75rem;
  padding: 0 0.7rem;
  border: 1px solid var(--line);
  border-radius: 5px;
  color: var(--muted);
  background: #fff;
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

.link-list {
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--line);
  list-style: none;
}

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
  color: var(--green);
  background: var(--green-tint);
}

.entry-collection {
  border-color: var(--border);
  color: var(--navy-soft);
  background: var(--navy-tint);
}

.entry-item {
  border-color: var(--border);
  color: var(--muted);
  background: var(--soft);
}

.entry-warning {
  border-color: color-mix(in srgb, #a34740 40%, white);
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
  color: var(--navy);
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
  color: var(--navy);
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
  border: 1px solid color-mix(in srgb, #a34740 24%, white);
  border-radius: 0.5rem;
  background: color-mix(in srgb, #a34740 7%, white);
  color: #8f3c37;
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

.schema-definition summary,
.field-definition summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  list-style: none;
}

.schema-definition summary::-webkit-details-marker,
.field-definition summary::-webkit-details-marker {
  display: none;
}

.schema-definition p,
.field-definition p {
  margin: 0.6rem 0 0;
  color: var(--muted);
  font-size: var(--font-size-ui);
  font-weight: 400;
  line-height: 1.7;
}

.field-list {
  margin: 0;
  border-top: 1px solid var(--line);
}

.field-row {
  display: grid;
  grid-template-columns: minmax(9rem, 0.8fr) minmax(0, 2fr);
  gap: 1.5rem;
  padding: 1rem 0;
  border-bottom: 1px solid var(--line);
  font-size: 1rem;
  overflow-wrap: anywhere;
}

.field-row dt {
  color: var(--muted);
  font-weight: 600;
}

.warning-list {
  display: grid;
  gap: 0.35rem;
  margin: 0.5rem 0 0;
  padding: 0;
  list-style: none;
  color: #8f3c37;
  font-size: var(--font-size-label);
  font-weight: 500;
}

.warning-list li {
  display: flex;
  align-items: flex-start;
  gap: 0.35rem;
  overflow-wrap: anywhere;
}

.warning-path {
  font-family: ui-monospace, 'Cascadia Code', monospace;
  font-weight: 600;
}

.field-row dd {
  min-width: 0;
  margin: 0;
}

.field-row a {
  color: var(--navy-soft);
  text-underline-offset: 3px;
}

.field-code {
  margin: 0;
  padding: 1rem;
  border-radius: 4px;
  background: var(--soft);
  color: var(--navy-soft);
  font-family: ui-monospace, 'Cascadia Code', monospace;
  font-size: var(--font-size-small);
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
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
  color: var(--navy);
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

.browser-status-error,
.entry-error {
  color: #a34740;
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
    grid-template-columns: 17rem minmax(0, 1fr);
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

  .detail-tabs button > svg {
    display: none;
  }

  .link-button {
    min-height: 6rem;
    gap: 0.75rem;
  }

  .field-row {
    grid-template-columns: 1fr;
    gap: 0.5rem;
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
