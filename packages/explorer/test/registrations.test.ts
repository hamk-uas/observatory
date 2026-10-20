import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import CatalogRegistry from '../src/components/CatalogRegistry.vue';
import { canonicalRegistrationQuery, queryRegistrations } from '../src/catalog/registrations';
import { createExplorer, explorerKey } from '../src/explorer';

const explorer = createExplorer({ registration: true });

const eopf = 'https://stac.core.eopf.eodc.eu/';

it('rewrites older builtin(<name>) links of published catalogs to their STAC URL and keeps everything else', () => {
  const query = { 'stac.eopf': 'builtin(eopf)', 'stac.tessera': 'builtin(tessera)', 'stac.bad': 'builtin(none)', node: 'eopf' };
  expect(queryRegistrations(query, explorer)).toEqual([{ key: 'eopf', source: eopf }, { key: 'tessera', source: 'builtin(tessera)' }]);
  expect(canonicalRegistrationQuery(query, explorer)).toEqual({ ...query, 'stac.eopf': eopf });
  expect(canonicalRegistrationQuery({ 'stac.eopf': eopf, 'stac.tessera': 'builtin(tessera)', node: 'eopf' }, explorer)).toBeUndefined();
});

it('registers sample catalogs by their STAC URL and lists the URL of every registered STAC', async () => {
  const wrapper = mount(CatalogRegistry, { props: { registrations: [{ key: 'tessera', source: 'builtin(tessera)' }] }, global: { provide: { [explorerKey as symbol]: explorer } } });
  expect(wrapper.find('h4').text()).toBe('Sample catalogs');
  const chip = wrapper.findAll('.registry-chip').find(button => button.text().includes('EOPF'))!;
  await chip.trigger('click');
  expect(wrapper.emitted('update')![0]![0]).toEqual([{ key: 'tessera', source: 'builtin(tessera)' }, { key: 'eopf', source: eopf }]);

  await wrapper.setProps({ registrations: [{ key: 'eopf', source: eopf }, { key: 'tessera', source: 'builtin(tessera)' }] });
  const rows = wrapper.findAll('.registry-list li');
  expect(rows[0]!.find('.registry-title').text()).toBe('EOPF Sentinel Zarr Samples');
  expect(rows[0]!.find('.registry-source').text()).toBe(eopf);
  expect(rows[1]!.find('.registry-title').text()).toBe('TESSERA embeddings');
  expect(rows[1]!.find('.registry-source').exists()).toBe(false);
  // Registration keys stay in the URL only: each row is the title and, for published STAC, its URL.
  expect(rows.map(row => row.findAll('span').map(span => span.text()))).toEqual([['EOPF Sentinel Zarr Samples', eopf], ['TESSERA embeddings']]);
  expect(wrapper.find('code').exists()).toBe(false);
  expect(rows[0]!.get('.registry-remove').attributes('aria-label')).toBe('Remove EOPF Sentinel Zarr Samples');
  const eopfChip = wrapper.findAll('.registry-chip').find(button => button.text().includes('EOPF'))!;
  expect(eopfChip.attributes('disabled')).toBeDefined();
  expect(eopfChip.text()).toBe('EOPF Sentinel Zarr Samples');
  await wrapper.get('input').setValue(eopf);
  await wrapper.get('form').trigger('submit');
  expect(wrapper.get('[role=alert]').text()).toBe('Already registered as EOPF Sentinel Zarr Samples.');
});
