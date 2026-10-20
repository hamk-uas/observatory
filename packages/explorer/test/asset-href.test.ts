import { expect, it, vi } from 'vitest';
import { createDataContext, resolveAssetHref, type DataContext } from '@observatory/data';
import { createViewerContext } from '@observatory/map-viewer/viewer/context';
import { createExplorer } from '../src/explorer';

const resolveViewerHref = (href: string, report?: (message: string) => void, development = false, context?: DataContext) => resolveAssetHref(href, { context, report, development });

it.each([
  ['https://zenodo.org/records/7850309/files/NBEave.xlsx?download=1', 'https://zenodo.org/api/records/7850309/files/NBEave.xlsx/content'],
  ['http://zenodo.org/records/7850309/files/NBEave.xlsx', 'https://zenodo.org/api/records/7850309/files/NBEave.xlsx/content'],
  ['https://zenodo.org/records/7850309/files/NBE%20ave.xlsx?download=1&token=a%2Bb#part', 'https://zenodo.org/api/records/7850309/files/NBE%20ave.xlsx/content?token=a%2Bb#part'],
])('rewrites the CORS-less Zenodo download link %s to its API content endpoint with a fix warning', (href, expected) => {
  const report = vi.fn();
  expect(resolveViewerHref(href, report, false)).toBe(expected);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report.mock.calls[0]![0]).toContain('Emergency STAC link fix for this viewer session');
  expect(report.mock.calls[0]![0]).toContain(href);
  expect(report.mock.calls[0]![0]).toContain(expected);
  expect(report.mock.calls[0]![0]).toContain('have NOT been changed');
  expect(resolveViewerHref(href, undefined, true)).toBe(expected);
  report.mockClear();
  expect(resolveViewerHref(expected, report, false)).toBe(expected);
  expect(report).not.toHaveBeenCalled();
});

it('rewrites only Zenodo record file downloads', () => {
  const report = vi.fn();
  for (const href of [
    'https://zenodo.org/api/records/7850309/files/NBEave.xlsx/content', 'https://zenodo.org/records/7850309',
    'https://zenodo.org/records/7850309/files/dir/NBEave.xlsx', 'https://zenodo.org/records/abc/files/NBEave.xlsx',
    'https://zenodo.org.example.org/records/7850309/files/NBEave.xlsx?download=1', 'https://sandbox.zenodo.org/records/7850309/files/NBEave.xlsx',
  ]) expect(resolveViewerHref(href, report, false)).toBe(href);
  expect(report).not.toHaveBeenCalled();
});

it('resolves s3 hrefs on AWS, inferring region prefixes of bucket names', () => {
  expect(resolveViewerHref('s3://bucket/data.nc', undefined, false)).toBe('https://bucket.s3.amazonaws.com/data.nc');
  expect(resolveViewerHref('s3://us-west-2.opendata.source.coop/tessera/v1/zarr.json', undefined, false))
    .toBe('https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/tessera/v1/zarr.json');
  expect(resolveViewerHref('https://example.org/a.tif', undefined, false)).toBe('https://example.org/a.tif');
});

it("consults a data context's resolvers first, in order, with the development flag and optional notices", () => {
  const report = vi.fn();
  const context = createDataContext({ hrefResolvers: [
    (href, { development }) => href.startsWith('https://nocors.example.org/')
      ? href.replace('https://nocors.example.org', development ? '/proxy' : 'https://proxy.example.org') : undefined,
    href => href === 's3://lake/a.nc' ? { href: 'https://lake.example.org/lake/a.nc', notice: 'fixed' } : undefined,
  ] });
  expect(resolveViewerHref('https://nocors.example.org/a.tif', report, false, context)).toBe('https://proxy.example.org/a.tif');
  expect(resolveViewerHref('https://nocors.example.org/a.tif', report, true, context)).toBe('/proxy/a.tif');
  expect(report).not.toHaveBeenCalled();
  expect(resolveViewerHref('s3://lake/a.nc', report, false, context)).toBe('https://lake.example.org/lake/a.nc');
  expect(report).toHaveBeenCalledWith('fixed');
  // Other contexts do not see the resolvers.
  expect(resolveViewerHref('https://nocors.example.org/a.tif', undefined, false)).toBe('https://nocors.example.org/a.tif');
  // An explorer resolves through its viewer context's data context, flagging development builds.
  const explorer = createExplorer({ context: createViewerContext({ data: context }) });
  expect(explorer.resolveHref('https://nocors.example.org/a.tif')).toBe(import.meta.env.DEV ? '/proxy/a.tif' : 'https://proxy.example.org/a.tif');
  expect(createExplorer().resolveHref('https://nocors.example.org/a.tif')).toBe('https://nocors.example.org/a.tif');
});