import type { RasterMetadataRewrite } from './netcdf-client';

export function metadataRewriteWarning(rewrites: readonly RasterMetadataRewrite[], compatibility = false): string {
  const stac = compatibility || rewrites.some(rewrite => (rewrite.target ?? 'STAC') === 'STAC');
  const zarr = rewrites.some(rewrite => rewrite.target === 'Zarr');
  const targets = [stac ? 'STAC' : '', zarr ? 'Zarr' : ''].filter(Boolean).join(' and ');
  return `Emergency ${targets} metadata ${stac && zarr ? 'fixes' : 'fix'} applied for this viewer session. Published ${targets} ${stac && zarr ? 'are' : 'is'} unchanged.`;
}
