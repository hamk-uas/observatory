import assert from 'node:assert/strict';
import test from 'node:test';

import { buildSTACFrom, STACCatalog, STACChildNode } from '../dist/index.js';

test('buildSTACFrom loads the FMI catalog URL', async () => {
  const component = await buildSTACFrom('https://lake.fmi.fi/hiket-stac/catalog.json');

  console.log('component', component);
  assert.ok(component instanceof STACCatalog);
  assert.equal(component.type, 'Catalog');
  assert.equal(component.id, 'hiket-catalog');
  assert.match(component.stac_version, /^\d+\.\d+\.\d+$/);
});

test('catalog children are lazy nodes until get() is called', async () => {
  const catalog = await buildSTACFrom('https://lake.fmi.fi/hiket-stac/catalog.json');
  assert.ok(catalog instanceof STACCatalog);

  const children = catalog.getChildren();
  assert.ok(Array.isArray(children));

  for (const node of children) {
    assert.ok(node instanceof STACChildNode);
    assert.equal(node.loaded, false);
    assert.equal(typeof node.href, 'string');
  }
});

test('catalog child nodes can load a child component', async () => {
  const catalog = await buildSTACFrom('https://lake.fmi.fi/hiket-stac/catalog.json');
  assert.ok(catalog instanceof STACCatalog);

  const [child] = catalog.getChildren();
  assert.ok(child);
  assert.equal(child.loaded, false);

  const component = await child.get();

  console.log(component);
  assert.equal(child.loaded, true);
  assert.equal(component.href, child.href);
});