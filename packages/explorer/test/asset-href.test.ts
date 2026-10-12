import { expect, it, vi } from 'vitest';
import { paituliProxy, resolveViewerHref } from '../src/viewer/asset-href';

it.each(['http://nic.funet.fi', 'https://www.nic.funet.fi'])('proxies only the Paituli origin %s with its path and query intact, without a warning', origin => {
  const path = '/index/geodata/test%20file.tif?version=1';
  const report = vi.fn();
  expect(resolveViewerHref(origin + path, report, false)).toBe(paituliProxy + path);
  expect(resolveViewerHref(origin + path, report, true)).toBe(location.origin + '/paituli-data' + path);
  expect(report).not.toHaveBeenCalled();
});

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

it('preserves unrelated origins and the existing S3 resolver', () => {
  for (const href of ['https://example.org/a.tif', 'https://www.nic.funet.fi.example.org/a.tif', paituliProxy + '/a.tif']) {
    expect(resolveViewerHref(href, undefined, false)).toBe(href);
  }
  expect(resolveViewerHref('s3://bucket/data.nc', undefined, false)).toBe('https://lake.fmi.fi/bucket/data.nc');
});
