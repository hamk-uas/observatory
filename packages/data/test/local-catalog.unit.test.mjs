import assert from 'node:assert/strict';
import test from 'node:test';

import { DataCatalog, DataFeature, DataItemNode } from '../dist/index.js';

function fakeDataset(label) {
  const dataset = { attrs: { label }, variables: new Map(), coords: new Map(), disposed: 0, dispose() { dataset.disposed++; } };
  return dataset;
}

test('local items expose a data asset and cache their array data', async () => {
  let loads = 0;
  const node = DataItemNode.local(
    { id: 'mask-finland', title: 'Finland mask', href: 'https://example.com/data/mask-finland.tif', type: 'image/tiff; application=geotiff', bbox: [14, 58, 32, 73], properties: { units: '1' } },
    async feature => { loads++; return fakeDataset(feature.dataAssets[0].href); },
  );
  assert.equal(node.origin, 'local');
  assert.equal(node.hasData, true);
  assert.equal(node.dataLoaded, false);
  assert.equal(node.title, 'Finland mask');

  const feature = await node.get();
  assert.ok(feature instanceof DataFeature);
  assert.equal(feature.id, 'mask-finland');
  assert.equal(feature.href, 'urn:observatory:local:mask-finland');
  assert.deepEqual(feature.stac.bbox, [14, 58, 32, 73]);
  assert.equal(feature.properties.title, 'Finland mask');
  assert.equal(feature.properties.units, '1');
  assert.equal(feature.dataAssets.length, 1);
  assert.equal(feature.dataAssets[0].href, 'https://example.com/data/mask-finland.tif');
  assert.equal(feature.dataAssets[0].stac.type, 'image/tiff; application=geotiff');

  const [first, second] = await Promise.all([node.data(), node.data()]);
  assert.equal(first, second);
  assert.equal(first.attrs.label, 'https://example.com/data/mask-finland.tif');
  assert.equal(loads, 1);
  assert.equal(node.dataLoaded, true);

  node.disposeData();
  await Promise.resolve();
  assert.equal(first.disposed, 1);
  assert.equal(node.dataLoaded, false);
  const reloaded = await node.data();
  assert.notEqual(reloaded, first);
  assert.equal(loads, 2);
});

test('synthetic items compute on first data() and STAC items have no data loader', async () => {
  let computed = 0;
  const node = DataItemNode.synthetic({ id: 'annual-co2', title: 'Annual CO2 flux', description: 'Sum over Finland' }, async () => { computed++; return fakeDataset('series'); });
  assert.equal(node.origin, 'synthetic');
  assert.equal(computed, 0);
  const feature = await node.get();
  assert.equal(feature.href, 'urn:observatory:synthetic:annual-co2');
  assert.equal(feature.properties.description, 'Sum over Finland');
  assert.equal(feature.dataAssets.length, 0);
  assert.equal((await node.data()).attrs.label, 'series');
  assert.equal(computed, 1);

  const stacNode = new DataItemNode({ rel: 'item', href: 'https://example.com/item.json' });
  assert.equal(stacNode.origin, 'stac');
  assert.equal(stacNode.hasData, false);
  await assert.rejects(stacNode.data(), /no data loader/);
});

test('local catalogs hold added items and dispose their data together', async () => {
  const datasets = [];
  const loader = async () => { const dataset = fakeDataset('x'); datasets.push(dataset); return dataset; };
  const catalog = DataCatalog.local({
    id: 'example-local',
    title: 'Local data',
    itemNodes: [DataItemNode.local({ id: 'a', title: 'A', href: 'https://example.com/a.tif' }, loader)],
  });
  assert.equal(catalog.id, 'example-local');
  assert.equal(catalog.href, 'urn:observatory:local:example-local');
  assert.equal(catalog.stac.title, 'Local data');
  assert.equal(catalog.childNodes.length, 0);
  assert.equal(catalog.itemNodes.length, 1);

  catalog.addItemNode(DataItemNode.synthetic({ id: 'b', title: 'B' }, loader));
  assert.deepEqual(catalog.itemNodes.map(node => node.origin), ['local', 'synthetic']);

  await Promise.all(catalog.itemNodes.map(node => node.data()));
  assert.equal(datasets.length, 2);
  catalog.disposeData();
  await Promise.resolve();
  assert.deepEqual(datasets.map(dataset => dataset.disposed), [1, 1]);
});
