import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildDataFrom, DataFeature, resolveS3Href } from '../dist/index.js';
import { gridGeometry, loadNetCDF, selectDisplayVariable } from '../dist/ndarray.js';

const itemHref = 'https://lake.fmi.fi/hiket-stac/ecosystem-modelling/fmi/jsbach-himmeli/co2-flux/jsbach-himmeli-co2.json';

test('loads the JSBACH-HIMMELI 2015 yearly CO2 flux grid', async () => {
  const h5 = await import('h5wasm/node');
  await h5.ready;
  const dir = await mkdtemp(join(tmpdir(), 'observatory-ndarray-live-'));
  const item = await buildDataFrom(itemHref);
  assert.ok(item instanceof DataFeature);
  const asset = item.dataAssets.find(candidate => candidate.key === '2015-yearly');
  assert.ok(asset, 'item exposes a 2015-yearly asset');

  const dataset = await loadNetCDF(resolveS3Href(asset.href, 'https://lake.fmi.fi'), { h5, scratchDir: dir });
  try {
    const flux = selectDisplayVariable(dataset);
    assert.ok(flux);
    assert.equal(flux.name, 'CO2_flux_net');
    assert.deepEqual(flux.dims, ['time', 'lat', 'lon']);
    const geometry = gridGeometry(flux);
    assert.ok(geometry.extent[0] >= 14 && geometry.extent[2] <= 32);
    assert.ok(geometry.extent[1] >= 58 && geometry.extent[3] <= 73);
    const values = await flux.toTypedArray();
    let finite = 0;
    for (const value of values) if (Number.isFinite(value)) finite++;
    assert.ok(finite > 0 && finite < values.length, 'grid has both data and masked cells');
  } finally {
    dataset.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
