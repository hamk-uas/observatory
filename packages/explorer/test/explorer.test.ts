import { expect, it } from 'vitest';
import { createApp, defineComponent, h } from 'vue';
import { createDataContext, defaultBuiltinCatalogs } from '@observatory/data';
import { createViewerContext, useViewerContext, type ViewerContext } from '@observatory/map-viewer/viewer/context';
import { createExplorer, useExplorer, type Explorer } from '../src/explorer';
import { explorerMessages, locale } from '../src/i18n';

it('keeps each explorer\'s configuration and texts to itself', () => {
  const single = createExplorer({ catalogHref: 'https://example.org/catalog.json', registration: false, viewer: { projection: 'EPSG:3067' },
    messages: { [locale]: { browser: { title: 'Example catalog' } } } });
  const lab = createExplorer({ routes: { viewer: '/data/' } });
  expect(single.config).toEqual({ catalogHref: 'https://example.org/catalog.json', registration: false,
    routes: { catalog: '/catalog/', viewer: '/viewer/' }, viewer: { projection: 'EPSG:3067' } });
  expect(lab.config.routes).toEqual({ catalog: '/catalog/', viewer: '/data/' });
  expect(single.messages.browser.title).toBe('Example catalog');
  expect(lab.messages.browser.title).toBe(explorerMessages[locale].browser.title);
  expect(Object.isFrozen(single.config.viewer) && Object.isFrozen(single.messages.browser)).toBe(true);
  expect(single.featureSource).not.toBe(lab.featureSource);
});

it('offers the data context\'s built-in catalogs for quick registration', () => {
  const local = { name: 'local', title: 'Local', href: 'https://local.example.org/catalog.json' };
  const context = createViewerContext({ data: createDataContext({ catalogs: [...defaultBuiltinCatalogs, local] }) });
  expect(createExplorer({ context }).quickCatalogs().map(catalog => catalog.name)).toEqual(['earthgenome', 'eopf', 'tessera', 'hiket', 'local']);
  expect(createExplorer({ context, quickCatalogs: ['local', 'eopf', 'missing'] }).quickCatalogs().map(catalog => catalog.name)).toEqual(['local', 'eopf']);
  expect(createExplorer().quickCatalogs().map(catalog => catalog.name)).not.toContain('local');
});

it('provides itself and its viewer context to the components of the app it is installed in', () => {
  const context = createViewerContext({ geometries: { area: { load: () => ({ type: 'Point', coordinates: [0, 0] }) } } });
  const explorer = createExplorer({ context });
  let seen: { explorer: Explorer; context: ViewerContext } | undefined;
  const app = createApp(defineComponent({ setup() { seen = { explorer: useExplorer(), context: useViewerContext() }; return () => h('div'); } }));
  app.use(explorer);
  app.mount(document.createElement('div'));
  try {
    expect(seen?.explorer).toBe(explorer);
    expect(seen?.context).toBe(context);
    expect(explorer.featureSource.context).toBe(context);
  } finally { app.unmount(); }
});
