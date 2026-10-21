import type { RasterMetadataRewrite } from './netcdf-client';
import { defaultMetadataFixLabels, type MetadataFixLabels } from '../labels';

export function metadataRewriteWarning(rewrites: readonly Pick<RasterMetadataRewrite, 'target'>[], compatibility = false, labels: MetadataFixLabels = defaultMetadataFixLabels): string {
  const stac = compatibility || rewrites.some(rewrite => (rewrite.target ?? 'STAC') === 'STAC');
  const zarr = rewrites.some(rewrite => rewrite.target === 'Zarr');
  return stac && zarr ? labels.stacAndZarr : zarr ? labels.zarr : labels.stac;
}
