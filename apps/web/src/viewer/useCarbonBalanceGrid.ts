import { onScopeDispose, reactive, watch, type Ref } from 'vue';
import { buildDataFrom, DataFeature, resolveS3Href } from '@observatory/data';
import type { NdDataset } from '@observatory/data/ndarray';
import { gridToRgba, rasterDataUrl } from './colormap';

export const carbonBalanceItemHref = 'https://lake.fmi.fi/hiket-stac/ecosystem-modelling/fmi/jsbach-himmeli/co2-flux/jsbach-himmeli-co2.json';
export const s3Endpoint = 'https://lake.fmi.fi';

/** Ready-to-draw raster for the map: an image URL plus its georeference. */
export interface GridRaster {
  url: string;
  /** `[minX, minY, maxX, maxY]` in `projection` units. */
  extent: readonly [number, number, number, number];
  projection: string;
  /** Colour range `[min, max]` of the diverging map. */
  range: readonly [number, number];
  units: string;
  variable: string;
}

export interface GridState {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';
  error: string;
  raster: GridRaster | null;
}

export interface GridLoader {
  /** Resolves the NetCDF href for a year, or undefined when the item has no such asset. */
  assetHref(year: string): Promise<string | undefined>;
  loadDataset(href: string): Promise<NdDataset>;
  /** Converts a loaded dataset into a drawable raster. */
  toRaster(dataset: NdDataset): Promise<GridRaster>;
}

export function createGridLoader(load = buildDataFrom): GridLoader {
  let item: Promise<DataFeature> | undefined;
  return {
    assetHref(year) {
      item ??= load(carbonBalanceItemHref).then(component => {
        if (!(component instanceof DataFeature)) throw new Error(`Expected a STAC Item at ${carbonBalanceItemHref}`);
        return component;
      });
      item.catch(() => { item = undefined; });
      return item.then(feature => {
        const asset = feature.dataAssets.find(candidate => candidate.key === `${year}-yearly`);
        return asset ? resolveS3Href(asset.href, s3Endpoint) : undefined;
      });
    },
    async loadDataset(href) {
      const { loadNetCDF } = await import('@observatory/data/ndarray');
      return loadNetCDF(href);
    },
    async toRaster(dataset) {
      const { gridGeometry, selectDisplayVariable } = await import('@observatory/data/ndarray');
      const variable = selectDisplayVariable(dataset);
      if (!variable) throw new Error('No 2-D variable found');
      const geometry = gridGeometry(variable);
      const image = gridToRgba(await variable.toTypedArray(), geometry);
      return {
        url: rasterDataUrl(image),
        extent: geometry.extent,
        projection: 'EPSG:4326',
        range: image.range,
        units: typeof variable.attrs.units === 'string' ? variable.attrs.units : '',
        variable: variable.name,
      };
    },
  };
}

/**
 * Loads the JSBACH-HIMMELI yearly CO2 flux grid for `year` and exposes it as a map raster.
 * Datasets are cached per year and disposed when the scope ends.
 */
export function useCarbonBalanceGrid(year: Ref<string>, loader: GridLoader = createGridLoader()) {
  const state = reactive<GridState>({ status: 'idle', error: '', raster: null });
  const cache = new Map<string, Promise<{ dataset: NdDataset; raster: GridRaster }>>();
  let generation = 0;
  let disposed = false;

  async function load(): Promise<void> {
    const requested = year.value;
    const current = ++generation;
    state.status = 'loading';
    state.error = '';
    try {
      const href = await loader.assetHref(requested);
      if (current !== generation || disposed) return;
      if (!href) {
        state.raster = null;
        state.status = 'unavailable';
        return;
      }
      let entry = cache.get(requested);
      if (!entry) {
        entry = loader.loadDataset(href).then(async dataset => {
          try {
            return { dataset, raster: await loader.toRaster(dataset) };
          } catch (error) {
            dataset.dispose();
            throw error;
          }
        });
        cache.set(requested, entry);
        entry.catch(() => cache.delete(requested));
      }
      const { raster } = await entry;
      if (current !== generation || disposed) return;
      state.raster = raster;
      state.status = 'ready';
    } catch (error) {
      if (current !== generation || disposed) return;
      state.raster = null;
      state.error = error instanceof Error ? error.message : String(error);
      state.status = 'error';
    }
  }

  watch(year, () => { void load(); }, { immediate: true });

  onScopeDispose(() => {
    disposed = true;
    generation++;
    for (const entry of cache.values()) entry.then(({ dataset }) => dataset.dispose(), () => {});
    cache.clear();
  });

  return { state, retry: load };
}
