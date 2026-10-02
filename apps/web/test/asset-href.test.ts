import { expect, it } from 'vitest';
import { paituliProxy, resolveViewerHref } from '../src/viewer/asset-href';

it.each(['http://nic.funet.fi', 'https://www.nic.funet.fi'])('proxies only the Paituli origin %s with its path and query intact', origin => {
  const path = '/index/geodata/test%20file.tif?version=1';
  expect(resolveViewerHref(origin + path, false)).toBe(paituliProxy + path);
  expect(resolveViewerHref(origin + path, true)).toBe(location.origin + '/paituli-data' + path);
});

it('preserves unrelated origins and the existing S3 resolver', () => {
  for (const href of ['https://example.org/a.tif', 'https://www.nic.funet.fi.example.org/a.tif', paituliProxy + '/a.tif']) {
    expect(resolveViewerHref(href, false)).toBe(href);
  }
  expect(resolveViewerHref('s3://bucket/data.nc', false)).toBe('https://lake.fmi.fi/bucket/data.nc');
});
