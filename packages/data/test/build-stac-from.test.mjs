import assert from 'node:assert/strict';
import test from 'node:test';

import { buildDataFrom, buildSTACFrom, DataCatalog, DataChildNode, STACCatalog } from '../dist/index.js';

test('buildSTACFrom loads the FMI catalog URL', async () => {
  const component = await buildSTACFrom('https://lake.fmi.fi/hiket-stac/catalog.json');

  assert.ok(component instanceof STACCatalog);
  assert.equal(component.type, 'Catalog');
  assert.equal(component.id, 'hiket-catalog');
  assert.equal(component.sourceHref, 'https://lake.fmi.fi/hiket-stac/catalog.json');
  assert.match(component.stac_version, /^\d+\.\d+\.\d+$/);
});

test('buildDataFrom wraps the FMI catalog in a lazy data hierarchy', async () => {
  const catalog = await buildDataFrom('https://lake.fmi.fi/hiket-stac/catalog.json');
  assert.ok(catalog instanceof DataCatalog);
  assert.ok(catalog.stac instanceof STACCatalog);

  const children = catalog.childNodes;
  assert.ok(Array.isArray(children));

  for (const node of children) {
    assert.ok(node instanceof DataChildNode);
    assert.equal(node.loaded, false);
    assert.equal(typeof node.href, 'string');
  }
});

test('catalog child nodes can load a child component', async () => {
  const catalog = await buildDataFrom('https://lake.fmi.fi/hiket-stac/catalog.json');
  assert.ok(catalog instanceof DataCatalog);

  const [child] = catalog.childNodes;
  assert.ok(child);
  assert.equal(child.loaded, false);

  const component = await child.get();

  assert.equal(child.loaded, true);
  assert.equal(component.href, child.href);
});