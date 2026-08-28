import assert from 'node:assert/strict';
import test from 'node:test';

import { buildSTACFrom, STACCatalog } from '../dist/index.js';

test('buildSTACFrom loads the FMI catalog URL', async () => {
  const component = await buildSTACFrom({
    href: 'https://lake.fmi.fi/hiket-stac/catalog.json'
  });

  console.log('component', component);
  assert.ok(component instanceof STACCatalog);
  assert.equal(component.type, 'Catalog');
  assert.equal(component.id, 'hiket-catalog');
  assert.match(component.stac_version, /^\d+\.\d+\.\d+$/);
});