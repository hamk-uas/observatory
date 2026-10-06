import { expect, it } from 'vitest';
import { paituliProxy, resolveViewerHref } from '../src/viewer/asset-href';

it.each(['http://nic.funet.fi', 'https://www.nic.funet.fi'])('proxies only the Paituli origin %s with its path and query intact', origin => {
  const path = '/index/geodata/test%20file.tif?version=1';
  expect(resolveViewerHref(origin + path, false)).toBe(paituliProxy + path);
  expect(resolveViewerHref(origin + path, true)).toBe(location.origin + '/paituli-data' + path);
});

it.each([
  ['https://zenodo.org/records/7850309/files/NBEave.xlsx?download=1', 'https://zenodo.org/api/records/7850309/files/NBEave.xlsx/content'],
  ['http://zenodo.org/records/7850309/files/NBEave.xlsx', 'https://zenodo.org/api/records/7850309/files/NBEave.xlsx/content'.replace('https', 'http')],
  ['https://zenodo.org/records/7850309/files/NBE%20ave.xlsx?download=1&token=a%2Bb#part', 'https://zenodo.org/api/records/7850309/files/NBE%20ave.xlsx/content?token=a%2Bb#part'],
])('rewrites the CORS-less Zenodo download link %s to its API content endpoint', (href, expected) => {
  expect(resolveViewerHref(href, false)).toBe(expected);
  expect(resolveViewerHref(href, true)).toBe(expected);
  expect(resolveViewerHref(expected, false)).toBe(expected);
});

it('rewrites only Zenodo record file downloads', () => {
  for (const href of [
    'https://zenodo.org/api/records/7850309/files/NBEave.xlsx/content', 'https://zenodo.org/records/7850309',
    'https://zenodo.org/records/7850309/files/dir/NBEave.xlsx', 'https://zenodo.org/records/abc/files/NBEave.xlsx',
    'https://zenodo.org.example.org/records/7850309/files/NBEave.xlsx?download=1', 'https://sandbox.zenodo.org/records/7850309/files/NBEave.xlsx',
  ]) expect(resolveViewerHref(href, false)).toBe(href);
});

it('preserves unrelated origins and the existing S3 resolver', () => {
  for (const href of ['https://example.org/a.tif', 'https://www.nic.funet.fi.example.org/a.tif', paituliProxy + '/a.tif']) {
    expect(resolveViewerHref(href, false)).toBe(href);
  }
  expect(resolveViewerHref('s3://bucket/data.nc', false)).toBe('https://lake.fmi.fi/bucket/data.nc');
});
