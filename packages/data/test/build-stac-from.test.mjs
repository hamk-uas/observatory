import assert from 'node:assert/strict';
import test from 'node:test';

import { buildDataFrom, buildSTACFrom, DataCatalog, DataChildNode, STACCatalog } from '../dist/index.js';

const eopf = 'https://stac.core.eopf.eodc.eu/';
const earthGenome = 'https://stac.earthgenome.org/';

test('buildSTACFrom loads a STAC API landing page as a Catalog', async () => {
  const component = await buildSTACFrom(eopf);

  assert.ok(component instanceof STACCatalog);
  assert.equal(component.type, 'Catalog');
  assert.equal(component.id, 'eopf-sample-service-stac-api');
  assert.equal(component.sourceHref, eopf);
  assert.match(component.stac_version, /^\d+\.\d+\.\d+$/);
});

test('buildDataFrom wraps a catalog in a lazy data hierarchy', async () => {
  const catalog = await buildDataFrom(eopf);
  assert.ok(catalog instanceof DataCatalog);
  assert.ok(catalog.stac instanceof STACCatalog);

  const children = catalog.childNodes;
  assert.ok(children.length > 0);
  for (const node of children) {
    assert.ok(node instanceof DataChildNode);
    assert.equal(node.loaded, false);
    assert.equal(typeof node.href, 'string');
  }
});

test('catalog child nodes can load a child component', async () => {
  const catalog = await buildDataFrom(eopf);
  assert.ok(catalog instanceof DataCatalog);

  const [child] = catalog.childNodes;
  assert.ok(child);
  assert.equal(child.loaded, false);

  const component = await child.get();

  assert.equal(child.loaded, true);
  assert.equal(component.href, child.href);
});

test('a STAC API landing page without child links lists its /collections as children', async () => {
  const catalog = await buildDataFrom(earthGenome);
  assert.ok(catalog instanceof DataCatalog);
  assert.ok(catalog.childNodes.length > 0);
  assert.ok(catalog.childNodes.every(node => node.href.startsWith(`${earthGenome}collections/`)));
});