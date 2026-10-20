import { expect, it } from 'vitest';
import { builtinCatalogs, builtinCatalogSource, catalogSourceTitle, readCatalogRegistrations, suggestCatalogKey } from '@observatory/data';

import { labCatalogs, labDataContext } from '../src/catalogs';

it('offers the published sample catalogs as quick picks registered by their STAC URL', () => {
  for (const catalog of labCatalogs) {
    expect(builtinCatalogs(labDataContext)).toContainEqual(catalog);
    expect(builtinCatalogSource(catalog)).toBe(catalog.href);
    expect(catalogSourceTitle(catalog.href!, labDataContext)).toBe(catalog.title);
    expect(suggestCatalogKey(catalog.href!, [], labDataContext)).toBe(catalog.name);
  }
  expect(readCatalogRegistrations({ 'stac.ch4': 'builtin(arctic-tropomi-ch4)' }, { context: labDataContext })).toEqual([
    { key: 'ch4', source: 'https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/stac/collection.json' },
  ]);
  expect(labDataContext.schemas.hosts).toBe('any');
});