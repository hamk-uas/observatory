import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue';
import { STAC_LINT_RULES, type STACLintSeverity } from '@observatory/data/metadata';
import { DataFeature } from '@observatory/data';
import { createFeatureSource, csvAssets } from '@observatory/map-viewer/viewer/feature-source';
import { formatNumber } from '@observatory/map-viewer/number-format';
import { getAncestorHrefs, type BrowserNode, type useCatalogTree } from './useCatalogTree';
import { getLintFindings, type DisplayFinding } from './display-fields';
import { locale } from '../i18n';
import { useExplorer } from '../explorer';

export interface ScanEntry<Link> {
  findings: DisplayFinding[];
  hintCount: number;
  link: Link;
  warningCount: number;
}

export interface ScanRule {
  code: string;
  documents: number;
  occurrences: number;
  severity: STACLintSeverity;
  title: string;
}

const csvInspectionLabel = { en: 'CSV inspection', fi: 'CSV-tarkistus', sv: 'CSV-kontroll' }[locale];

/** Schema warnings and lint findings of a loaded tree node, with its position for positional rules. */
export function reportFindings(node: BrowserNode): DisplayFinding[] {
  if (!node.component) return [];
  return [
    ...node.component.validationWarnings.map((warning): DisplayFinding => ({ code: 'schema', severity: 'warning', path: warning.path, message: warning.message })),
    ...getLintFindings(node.component, { isRoot: !node.parent, ancestorHrefs: getAncestorHrefs(node) }),
  ];
}

/**
 * The debug **Scan**: visits the linked documents below the selected node, collects their schema warnings and lint
 * findings, and inspects the first CSV asset of CSV-backed Items (up to four at a time). Stopping, disabling debug mode
 * or unmounting aborts the scan and its inspections.
 */
export function useCatalogScan<Link>(options: {
  tree: ReturnType<typeof useCatalogTree>;
  enabled: Ref<boolean>;
  toLink: (node: BrowserNode, path?: BrowserNode[]) => Link;
}) {
  const { tree, enabled, toLink } = options;
  const explorer = useExplorer();
  const { messages } = explorer;
  const scanState = ref<'idle' | 'running' | 'done'>('idle');
  const scanVisited = ref(0);
  const scanTotal = ref(0);
  const scanResults = shallowRef<ScanEntry<Link>[]>([]);
  const scanErrors = shallowRef<BrowserNode[]>([]);
  const scanStartLabel = ref('');
  let scanGeneration = 0;
  let scanController: AbortController | undefined;

  async function runScan() {
    const start = tree.selectedNode.value;
    if (!enabled.value || !start) return;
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
        const source = createFeatureSource(explorer.context);
        const release = () => source.forgetFeature(feature.href);
        signal.addEventListener('abort', release, { once: true });
        try {
          const inspected = await source.inspectFeatureCSV(feature, explorer.resolveHref);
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
      return [{ link: toLink(node, path), findings, warningCount, hintCount: findings.length - warningCount }];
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

  watch(enabled, value => { if (!value) stopScan(); });
  onBeforeUnmount(stopScan);

  return { scanState, scanVisited, scanTotal, scanResults, scanErrors, scanStartLabel, runScan, stopScan, scanRules, scanSummaryText, scanProgressText };
}
