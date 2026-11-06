/* This file is generated from vendored schema copies. */

/** Loaders of the schemas of metadata embedded in data assets, by `$id`; each is a separate chunk loaded on first use. */
export const lazySchemaLoaders: Readonly<Record<string, () => Promise<unknown>>> = {
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/acdd/v1.3/schema.json': () => import('./schemas/embedded/acdd/v1.3/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/cf/v1.13/schema.json': () => import('./schemas/embedded/cf/v1.13/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/eopf/v0.1.0/schema.json': () => import('./schemas/embedded/eopf/v0.1.0/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/gdal/v0.1.0/schema.json': () => import('./schemas/embedded/gdal/v0.1.0/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/geotiff/v1.1/schema.json': () => import('./schemas/embedded/geotiff/v1.1/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/netcdf/v0.1.0/schema.json': () => import('./schemas/embedded/netcdf/v0.1.0/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/tiff/v0.1.0/schema.json': () => import('./schemas/embedded/tiff/v0.1.0/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/unc/draft-v0.2/schema.json': () => import('./schemas/embedded/unc/draft-v0.2/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/unc/v0.1/schema.json': () => import('./schemas/embedded/unc/v0.1/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/xarray/v0.1.0/schema.json': () => import('./schemas/embedded/xarray/v0.1.0/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/zarr/v2/schema.json': () => import('./schemas/embedded/zarr/v2/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/zarr/v3/schema.json': () => import('./schemas/embedded/zarr/v3/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/R-CF/zarr_convention_geolocation/main/schema.json': () => import('./schemas/zarr-conventions/R-CF/zarr_convention_geolocation/main/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/R-CF/zarr_convention_geolocation/refs/tags/v1.0.0/schema.json': () => import('./schemas/zarr-conventions/R-CF/zarr_convention_geolocation/refs/tags/v1.0.0/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/R-CF/zarr_convention_ref/main/schema.json': () => import('./schemas/zarr-conventions/R-CF/zarr_convention_ref/main/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/R-CF/zarr_convention_ref/refs/tags/v2.0.0/schema.json': () => import('./schemas/zarr-conventions/R-CF/zarr_convention_ref/refs/tags/v2.0.0/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/R-CF/zarr_conventions_cs/33df41a6164e5af1761b32c6686b342bfe4beb3c/schema.json': () => import('./schemas/zarr-conventions/R-CF/zarr_conventions_cs/33df41a6164e5af1761b32c6686b342bfe4beb3c/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/clbarnes/zarr-convention-uom/refs/tags/v1/schema.json': () => import('./schemas/zarr-conventions/clbarnes/zarr-convention-uom/refs/tags/v1/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/geo-proj/main/schema.json': () => import('./schemas/zarr-conventions/geo-proj/main/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/multiscales/refs/tags/v0.1/schema.json': () => import('./schemas/zarr-conventions/multiscales/refs/tags/v0.1/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/nz/7c923cf7b5467c1a873ca93c9223bf08d60efc07/schema.json': () => import('./schemas/zarr-conventions/nz/7c923cf7b5467c1a873ca93c9223bf08d60efc07/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/proj/refs/tags/v0.1/schema.json': () => import('./schemas/zarr-conventions/proj/refs/tags/v0.1/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/spatial/refs/tags/v0.1/schema.json': () => import('./schemas/zarr-conventions/spatial/refs/tags/v0.1/schema.json').then(module => module.default),
};
