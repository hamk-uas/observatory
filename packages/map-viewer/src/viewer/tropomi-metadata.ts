const products = {
  ch4: { name: 'CH4_column_volume_mixing_ratio_dry_air', shape: [800, 7200], range: [1500, 2100], uncertainty: [0, 15] },
  co: { name: 'CO_column_number_density', shape: [160, 1440], range: [0, 5], uncertainty: [0, 0.5] },
  no2: { name: 'tropospheric_NO2_column_number_density', shape: [800, 7200], range: [-3, 10], uncertainty: [0, 3] },
  sif: { name: 'solar_induced_fluorescence', shape: [800, 3600], range: [-2, 5], uncertainty: [0, 1] },
} as const;
type Product = keyof typeof products;

export function tropomiDisplayDefaults(name: string) {
  for (const product of Object.values(products)) {
    const range = name === product.name ? product.range : name === `${product.name}_uncertainty` ? product.uncertainty : undefined;
    if (range) return { 'viewer:color-scale': 'sequential', 'viewer:color-range': [...range] };
  }
  return {};
}

// Every cell in all 36 stores' meshes was checked on 2026-10-05, not inferred from their STAC extents.
export function tropomiZarrRewrite(href: string) {
  const url = new URL(href);
  const match = /^\/arctic_tropomi_(ch4|co|no2|sif)_l3_(\d{4})\.zarr\/?$/.exec(url.pathname);
  if (!match) return undefined;
  const product = match[1] as Product;
  const year = Number(match[2]);
  if (url.protocol !== 'https:' || url.hostname !== `arctic-tropomi-${product}-l3.lake.fmi.fi` || url.port || year < 2018 || year > 2026) return undefined;
  const { shape } = products[product];
  return {
    attributes: {
      'proj:code': 'EPSG:4326',
      'spatial:dimensions': ['latitude', 'longitude'],
      'spatial:registration': 'pixel',
      'spatial:shape': [...shape],
      'spatial:bbox': [-180, 50, 180, 90],
      'spatial:transform': [360 / shape[1], 0, -180, 0, 40 / shape[0], 50],
      zarr_conventions: [
        { name: 'spatial', uuid: '689b58e2-cf7b-45e0-9fff-9cfc0883d6b4',
          schema_url: 'https://raw.githubusercontent.com/zarr-conventions/spatial/refs/tags/v0.1/schema.json',
          spec_url: 'https://github.com/zarr-conventions/spatial/blob/v0.1/README.md' },
        { name: 'proj', uuid: 'f17cb550-5864-4468-aeb7-f3180cfb622f',
          schema_url: 'https://raw.githubusercontent.com/zarr-conventions/proj/5ca5b2f92e5c7245f957d9128b289ee535f0720d/schema.json',
          spec_url: 'https://github.com/zarr-conventions/proj/blob/5ca5b2f92e5c7245f957d9128b289ee535f0720d/README.md' },
      ],
    },
    dimensions: ['time', 'latitude', 'longitude'],
  };
}
