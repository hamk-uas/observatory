import { computed, ref, shallowRef, watch, type Ref } from 'vue';
import type { DataFeature } from '@observatory/data';
import { readXlsxDocument } from '@observatory/data/xlsx';
import { createFeatureSource } from '@observatory/map-viewer/viewer/feature-source';
import type { SeriesClient } from '@observatory/map-viewer/viewer/series-client.ts';
import type { LayerChart } from '@observatory/map-viewer/viewer/layers';
import { resolveViewerHref } from './asset-href';
import { parsePrebas, prebasItemHref, prebasSeriesKey, prebasUnit, type PrebasClimate, type PrebasData, type PrebasHarvest } from './prebas';

export function usePrebasSeries(enabled: Ref<boolean>, region: Ref<string>, title: Ref<string>, client: Pick<SeriesClient, 'computed' | 'close'>) {
  const climate = ref<PrebasClimate>('RCP4.5');
  const harvest = ref<PrebasHarvest>('BaseHarv');
  const data = shallowRef<PrebasData>();
  const description = ref('');
  // The STAC Item, for the chart's information panel (sources and rights).
  const feature = shallowRef<DataFeature>();
  const error = ref('');
  const loading = ref(false);
  const warnings = ref<string[]>([]);
  watch(enabled, async (active, _previous, onCleanup) => {
    if (!active || data.value) return;
    const controller = new AbortController();
    onCleanup(() => { controller.abort(); loading.value = false; });
    loading.value = true; error.value = ''; warnings.value = [];
    const warn = (message: string) => { if (!controller.signal.aborted && !warnings.value.includes(message)) warnings.value.push(message); };
    try {
      const item = await createFeatureSource().loadViewerFeature(prebasItemHref, undefined, controller.signal);
      feature.value = item;
      item.metadataRewrites.forEach(rewrite => warn(rewrite.message));
      const asset = item.dataAssets.find(asset => asset.key === 'data');
      if (!asset) throw new Error('PREBAS NBE has no published data asset');
      const areaAsset = item.dataAssets.find(asset => asset.key === 'areas');
      if (!areaAsset) throw new Error('PREBAS NBE has no forest-area asset in its STAC metadata');
      const [nbe, areas] = await Promise.all([
        readXlsxDocument(resolveViewerHref(asset.href, warn), { signal: controller.signal }),
        readXlsxDocument(resolveViewerHref(areaAsset.href, warn), { signal: controller.signal }),
      ]);
      controller.signal.throwIfAborted();
      const parsed = parsePrebas(nbe, areas);
      description.value = String(item.effectiveProperties.description ?? '');
      data.value = parsed;
    } catch (cause) {
      if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (!controller.signal.aborted) loading.value = false;
    }
  }, { immediate: true });
  const selected = computed(() => enabled.value && data.value
    ? data.value.series.get(prebasSeriesKey(climate.value, harvest.value, region.value)) : undefined);
  const source = computed(() => `prebas:${prebasSeriesKey(climate.value, harvest.value, region.value)}`);
  watch([selected, source], ([series, id], _previous, onCleanup) => {
    if (!series) return;
    client.computed(id, 'NBE', series, false, true);
    onCleanup(() => client.close(id));
  }, { immediate: true, flush: 'sync' });
  const bounds = computed<readonly [number, number]>(() => data.value
    ? [Date.UTC(data.value.years[0]!, 0, 1), Date.UTC(data.value.years.at(-1)! + 1, 0, 1)] : [0, 1]);
  const charts = computed<LayerChart[]>(() => selected.value ? [{
    id: source.value, title: title.value, layers: [{
      id: source.value, source: source.value, featureId: 'prebas', variable: 'NBE', order: 0, sourceTitle: title.value,
      definition: { name: title.value, metadata: { unit: prebasUnit, description: selected.value.attrs.description } },
      descriptions: [
        { text: `${title.value} · ${climate.value} · ${harvest.value} · mean\n\n${selected.value.attrs.description}` },
        { text: description.value, baseHref: prebasItemHref },
        { text: `[PREBAS data and forest areas](https://zenodo.org/records/7850309) · [Methods](https://doi.org/10.1007/s13280-023-01906-4)` },
      ],
    }],
  }] : []);
  return { climate, harvest, bounds, charts, error, loading, warnings, feature };
}
