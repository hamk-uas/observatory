import { onScopeDispose, reactive, watch, type Ref } from 'vue';
import { DataItemNode } from '@observatory/data';
import type { NdDataArray, NdDataset } from '@observatory/data/ndarray';
import { createTimeAxis, parseUTC } from '@observatory/data/temporal';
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

/** Names the failing step, so a browser-specific failure reports where it happened. */
async function stage<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new Error(`${name} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/**
 * Sums the yearly JSBACH-HIMMELI flux grids over Finland as CO2 mass (flux × cell area × molar
 * mass, masked) and registers the resulting time series as a synthetic item in the catalog.
 * The rasters load and the computation runs once `active` first becomes true.
 */
export function useAnnualCO2Series(local: LocalCatalog, datasets: YearDatasets, active: Ref<boolean>, years = timelineYears) {
  const state = reactive<AnnualSeriesState>({ status: 'idle', error: '', years, values: [] });

  async function compute(): Promise<NdDataset> {
    const nd = await stage('Loading the ndarray module', () => ndarray());
    const [area, mask, ...grids] = await Promise.all([
      stage('Reading the grid cell area GeoTIFF', () => local.pixelArea.data()),
      stage('Reading the Finland mask GeoTIFF', () => local.maskFinland.data()),
      ...years.map(year => stage(`Loading the ${year} flux grid`, () => datasets.get(String(year)))),
    ]);
    const areaVariable = onlyVariable(area, 'pixel-area');
    const maskVariable = onlyVariable(mask, 'mask-finland');
    const totals = new Float64Array(years.length).fill(Number.NaN);
    for (const [index, grid] of grids.entries()) {
      if (!grid) continue;
      const year = years[index];
      const flux = nd.selectDisplayVariable(grid);
      if (!flux) throw new Error(`No 2-D flux variable for ${year}`);
      const mass = await stage(`Converting the ${year} flux to CO2 mass`, () => nd.co2MassRaster(flux, areaVariable));
      try {
        const total = await stage(`Summing ${year} over Finland`, () => nd.sumMasked(mass, maskVariable));
        try {
          totals[index] = (await stage(`Reading the ${year} total`, () => total.toTypedArray()))[0] ?? Number.NaN;
        } finally {
          total.dispose();
        }
      } finally {
        mass.dispose();
      }
    }
    const axis = createTimeAxis(years.map(year => parseUTC(`${String(year).padStart(4, '0')}-01-01T00:00:00Z`)),
      { integration: { start: {}, end: { years: 1 } } });
    const time = { name: 'time', dim: 'time', ...axis, attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z', calendar: 'proleptic_gregorian' } };
    const series = await stage('Building the annual series', () => nd.createDataArray({
      name: 'CO2_flux_net',
      values: totals,
      shape: [years.length],
      dims: ['time'],
      attrs: { units: annualSeriesUnits, long_name: 'Annual net CO2 flux over Finland' },
      coords: [time],
    }));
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
      console.error('Annual net CO2 flux over Finland failed to load', error, {
        cause: error instanceof Error ? error.cause : undefined,
        userAgent: navigator.userAgent,
        webgpu: 'gpu' in navigator,
        float16Array: typeof Float16Array,
        wasm: typeof WebAssembly,
      });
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
