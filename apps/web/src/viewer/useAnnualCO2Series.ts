import { onScopeDispose, reactive, watch, type Ref } from 'vue';
import { DataItemNode } from '@observatory/data';
import type { NdDataArray, NdDataset } from '@observatory/data/ndarray';
import { timelineYears } from '../years';
import type { LocalCatalog } from './local-catalog';
import { ndarray } from './ndarray';
import type { YearDatasets } from './useCarbonBalanceGrid';

export const annualSeriesUnits = 'Mt a-1';

export interface AnnualSeriesState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string;
  years: readonly number[];
  /** Net CO2 mass flux over Finland per year in {@link annualSeriesUnits}; NaN where a year has no grid. */
  values: readonly number[];
}

function onlyVariable(dataset: NdDataset, label: string): NdDataArray {
  const [array] = dataset.variables.values();
  if (!array) throw new Error(`${label} has no variables`);
  return array;
}

/**
 * Sums the yearly JSBACH-HIMMELI flux grids over Finland as CO2 mass (flux × cell area × molar
 * mass, masked) and registers the resulting time series as a synthetic item in the catalog.
 * The rasters load and the computation runs once `active` first becomes true.
 */
export function useAnnualCO2Series(local: LocalCatalog, datasets: YearDatasets, active: Ref<boolean>, years = timelineYears) {
  const state = reactive<AnnualSeriesState>({ status: 'idle', error: '', years, values: [] });

  async function compute(): Promise<NdDataset> {
    const nd = await ndarray();
    const [area, mask, ...grids] = await Promise.all([
      local.pixelArea.data(),
      local.maskFinland.data(),
      ...years.map(year => datasets.get(String(year))),
    ]);
    const areaVariable = onlyVariable(area, 'pixel-area');
    const maskVariable = onlyVariable(mask, 'mask-finland');
    const totals = new Float64Array(years.length).fill(Number.NaN);
    for (const [index, grid] of grids.entries()) {
      if (!grid) continue;
      const flux = nd.selectDisplayVariable(grid);
      if (!flux) throw new Error(`No 2-D flux variable for ${years[index]}`);
      const mass = await nd.co2MassRaster(flux, areaVariable);
      try {
        const total = await nd.sumMasked(mass, maskVariable);
        try {
          totals[index] = (await total.toTypedArray())[0] ?? Number.NaN;
        } finally {
          total.dispose();
        }
      } finally {
        mass.dispose();
      }
    }
    const time = { name: 'time', dim: 'time', values: Float64Array.from(years), attrs: { units: 'year' } };
    const series = await nd.createDataArray({
      name: 'CO2_flux_net',
      values: totals,
      shape: [years.length],
      dims: ['time'],
      attrs: { units: annualSeriesUnits, long_name: 'Annual net CO2 flux over Finland' },
      coords: [time],
    });
    return nd.createDataset({ attrs: { title: 'Annual net CO2 flux, Finland' }, variables: [series] });
  }

  const node = DataItemNode.synthetic({
    id: 'annual-co2-flux-finland',
    title: 'Annual net CO2 flux, Finland',
    description: 'JSBACH-HIMMELI net CO2 flux × grid cell area × molar mass of CO2, summed over the Finland mask.',
    properties: { units: annualSeriesUnits, 'observatory:inputs': [local.flux.href, local.pixelArea.href, local.maskFinland.href] },
  }, compute);
  local.catalog.addItemNode(node);

  async function run(): Promise<void> {
    state.status = 'loading';
    state.error = '';
    try {
      // The region mask is not needed for the national total but belongs to the map view's working set.
      void local.maskMaakunta.data().catch(() => {});
      const dataset = await node.data();
      const values = Array.from(await onlyVariable(dataset, node.title ?? node.href).toTypedArray());
      state.values = values;
      state.status = 'ready';
      console.log(`Annual net CO2 flux over Finland (${annualSeriesUnits})`, Object.fromEntries(years.map((year, index) => [year, values[index]])));
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      state.status = 'error';
    }
  }

  let started = false;
  watch(active, isActive => {
    if (isActive && !started) {
      started = true;
      void run();
    }
  }, { immediate: true });

  onScopeDispose(() => local.catalog.disposeData());

  return { state, node, retry: run };
}
