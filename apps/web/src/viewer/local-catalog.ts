import { DataCatalog, DataItemNode, type DataFeature } from '@observatory/data';
import type { NdDataset } from '@observatory/data/ndarray';
import { assetHref } from '../site-links';
import { ndarray } from './ndarray';

export const carbonBalanceItemHref = 'https://lake.fmi.fi/hiket-stac/ecosystem-modelling/fmi/jsbach-himmeli/co2-flux/jsbach-himmeli-co2.json';
export const s3Endpoint = 'https://lake.fmi.fi';

/** `[west, south, east, north]` of the 0.1° JSBACH-HIMMELI grid that the local rasters share. */
export const jsbachExtent: readonly [number, number, number, number] = [14, 58, 32, 73];
const GEOTIFF = 'image/tiff; application=geotiff';

export interface LocalRasterSpec {
  id: string;
  /** Variable name given to the raster's single band. */
  variable: string;
  title: string;
  description: string;
  file: string;
  units: string;
}

export const localRasters: readonly LocalRasterSpec[] = [
  { id: 'pixel-area', variable: 'pixel_area', title: 'Grid cell area', description: 'Surface area of each JSBACH-HIMMELI grid cell.', file: 'data/pixel-area.tif', units: 'm2' },
  { id: 'mask-finland', variable: 'mask_finland', title: 'Finland mask', description: '1 for cells belonging to Finland, 0 elsewhere.', file: 'data/mask-finland.tif', units: '1' },
  { id: 'mask-maakunta', variable: 'mask_maakunta', title: 'Region mask', description: 'Region (maakunta) code of each cell, 0 outside Finland.', file: 'data/mask-maakunta.tif', units: '1' },
];

export type RasterLoader = (spec: LocalRasterSpec, feature: DataFeature) => Promise<NdDataset>;

async function loadRaster(spec: LocalRasterSpec, feature: DataFeature): Promise<NdDataset> {
  const asset = feature.dataAssets[0];
  if (!asset) throw new Error(`${feature.id} has no data asset`);
  const { loadGeoTIFF } = await ndarray();
  return loadGeoTIFF(asset.href, { name: spec.variable, attrs: { units: spec.units, long_name: spec.title } });
}

/** The viewer's catalog: the JSBACH-HIMMELI STAC item plus the out-of-STAC rasters it is combined with. */
export interface LocalCatalog {
  catalog: DataCatalog;
  flux: DataItemNode;
  pixelArea: DataItemNode;
  maskFinland: DataItemNode;
  maskMaakunta: DataItemNode;
}

export function createLocalCatalog(load: RasterLoader = loadRaster): LocalCatalog {
  const flux = new DataItemNode({ rel: 'item', href: carbonBalanceItemHref, title: 'JSBACH-HIMMELI net CO2 flux' });
  const [pixelArea, maskFinland, maskMaakunta] = localRasters.map(spec => DataItemNode.local({
    id: spec.id,
    title: spec.title,
    description: spec.description,
    href: new URL(assetHref(spec.file), window.location.href).toString(),
    type: GEOTIFF,
    bbox: jsbachExtent,
    properties: { units: spec.units },
  }, feature => load(spec, feature))) as [DataItemNode, DataItemNode, DataItemNode];
  const catalog = DataCatalog.local({
    id: 'hiket-viewer',
    title: 'HIKET viewer data',
    description: 'Data shown in the viewer: STAC items, local rasters and products computed from them.',
    itemNodes: [flux, pixelArea, maskFinland, maskMaakunta],
  });
  return { catalog, flux, pixelArea, maskFinland, maskMaakunta };
}
