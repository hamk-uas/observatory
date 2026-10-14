import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { builtinCatalogs, DataCatalogLike, loadCatalogSource, mirroredSTACHref, parseCatalogSource, type DataComponent } from '@observatory/data';
import { lintSTACDocument } from '@observatory/data/metadata';

import { bestPracticesHref, registerLabCatalogs, registerLocalSiteMirror, siteOrigin } from '../src/catalogs';

const publicDir = resolve(import.meta.dirname, '../public');
const zarrStore = 'https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/arctic_tropomi_ch4_l3_2021.zarr';

/** Serves the site's files from `public/` for URLs below the deployment origin. */
function serveSite() {
  const requested: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    requested.push(url);
    if (!url.startsWith(siteOrigin)) return new Response('not served', { status: 404 });
    try {
      return new Response(readFileSync(resolve(publicDir, url.slice(siteOrigin.length)), 'utf8'), { status: 200 });
    } catch {
      return new Response('missing', { status: 404 });
    }
  });
  return requested;
}

async function walk(component: DataComponent, found: DataComponent[] = []): Promise<DataComponent[]> {
  found.push(component);
  if (!(component instanceof DataCatalogLike)) return found;
  for (const node of component.childNodes) await walk(await node.get(), found);
  for (const node of component.itemNodes) found.push(await node.get());
  return found;
}

beforeEach(() => { registerLabCatalogs(); });
afterEach(() => { vi.unstubAllGlobals(); });

it('offers the best-practices catalog as a built-in quick pick', () => {
  expect(builtinCatalogs().find(catalog => catalog.name === 'best-practices')).toMatchObject({ title: 'Observatory best-practices', href: bestPracticesHref });
  expect(parseCatalogSource('builtin(best-practices)')).toMatchObject({ builtin: { href: bestPracticesHref } });
});

it('is a static catalog of absolute links whose documents validate and lint clean', async () => {
  const requested = serveSite();
  const documents = await walk(await loadCatalogSource('builtin(best-practices)'));
  expect(documents.map(document => document.id)).toEqual(['best-practices', 'arctic-tropomi-ch4-l3', 'arctic-tropomi-ch4-l3-2021']);
  expect(documents.map(document => document.type)).toEqual(['Catalog', 'Collection', 'Feature']);

  for (const document of documents) {
    const raw = document.stac.raw as Record<string, unknown>;
    const links = raw.links as { rel: string; href: string }[];
    expect(links.every(link => /^https:\/\//.test(link.href)), `${document.id}: every link href is absolute`).toBe(true);
    expect(links.find(link => link.rel === 'self')?.href, `${document.id}: self link is the document URL`).toBe(document.href);
    expect(document.validationWarnings, `${document.id}: schema warnings`).toEqual([]);
    const findings = lintSTACDocument(raw, {
      sourceHref: document.href,
      isRoot: document.id === 'best-practices',
      ancestorHrefs: document.id === 'best-practices' ? [] : [bestPracticesHref],
      validationWarnings: document.validationWarnings,
    });
    expect(findings, `${document.id}: lint findings`).toEqual([]);
  }
  expect(requested.every(url => url.startsWith(siteOrigin))).toBe(true);
});

it('reads the published documents from the running site, keeping their published hrefs', async () => {
  const local = 'http://localhost:5173/';
  const requested: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    requested.push(url);
    if (!url.startsWith(local)) return new Response('not deployed', { status: 404 });
    return new Response(readFileSync(resolve(publicDir, url.slice(local.length)), 'utf8'), { status: 200 });
  });
  expect(registerLocalSiteMirror(siteOrigin)).toBeUndefined();
  const unregister = registerLocalSiteMirror('http://localhost:5173')!;
  try {
    const documents = await walk(await loadCatalogSource('builtin(best-practices)'));
    expect(documents.map(document => document.href)).toEqual([
      bestPracticesHref,
      `${siteOrigin}stac/best-practices/arctic-tropomi-ch4-l3/collection.json`,
      `${siteOrigin}stac/best-practices/arctic-tropomi-ch4-l3/arctic-tropomi-ch4-l3-2021/arctic-tropomi-ch4-l3-2021.json`,
    ]);
    expect(requested.every(url => url.startsWith(`${local}stac/`))).toBe(true);
    expect(mirroredSTACHref(bestPracticesHref)).toBe(`${local}stac/best-practices/catalog.json`);
  } finally { unregister(); }
  expect(mirroredSTACHref(bestPracticesHref)).toBeUndefined();
});

it('describes the Zarr store with its asset, grid and a daily time axis that skips only 2021-08-04', async () => {
  serveSite();
  const documents = await walk(await loadCatalogSource(bestPracticesHref));
  const item = documents.at(-1)!.stac.raw as { assets: Record<string, Record<string, any>> };
  const { data, metadata } = item.assets;
  expect(data!.href).toBe(zarrStore);
  expect(metadata!.href).toBe(`${zarrStore}/zarr.json`);
  expect(data).toMatchObject({ 'zarr:zarr_format': 3, 'zarr:node_type': 'group', 'zarr:consolidated': true, 'proj:shape': [800, 7200] });

  const calendar: string[] = [];
  for (let day = Date.UTC(2021, 0, 1); day < Date.UTC(2022, 0, 1); day += 86_400_000) {
    const iso = new Date(day).toISOString().replace('.000Z', 'Z');
    if (!iso.startsWith('2021-08-04')) calendar.push(iso);
  }
  expect(data!['cube:dimensions'].time.values).toEqual(calendar);
  expect(calendar).toHaveLength(364);
  expect(Object.keys(data!['cube:variables'])).toEqual(['CH4_column_volume_mixing_ratio_dry_air', 'CH4_column_volume_mixing_ratio_dry_air_uncertainty']);
});
