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
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/xarray/v0.1.0/schema.json': () => import('./schemas/embedded/xarray/v0.1.0/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/zarr/v2/schema.json': () => import('./schemas/embedded/zarr/v2/schema.json').then(module => module.default),
    'https://hamk-uas.github.io/stac-schema-explorer/schemas/zarr/v3/schema.json': () => import('./schemas/embedded/zarr/v3/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/multiscales/refs/tags/v0.1/schema.json': () => import('./schemas/zarr-conventions/multiscales/refs/tags/v0.1/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/proj/refs/tags/v0.1/schema.json': () => import('./schemas/zarr-conventions/proj/refs/tags/v0.1/schema.json').then(module => module.default),
    'https://raw.githubusercontent.com/zarr-conventions/spatial/refs/tags/v0.1/schema.json': () => import('./schemas/zarr-conventions/spatial/refs/tags/v0.1/schema.json').then(module => module.default),
};
