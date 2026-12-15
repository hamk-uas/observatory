import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createDataContext } from '@observatory/data';
import * as embedded from '@observatory/data/embedded';
import { correspondenceKey, embeddedNodeFacts, embeddedNodeView } from '../src/catalog/embedded-fields';
import { explorerMessages } from '../src/i18n';
import CatalogFieldList from '../src/components/CatalogFieldList.vue';

const fixture = (name: string) => JSON.parse(readFileSync(join(process.cwd(), '../../schemas/stac-schema-explorer/test/fixtures/embedded', name), 'utf8'));
const STORE = 'https://example.org/arctic.zarr';
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

async function readArcticCH4() {
  const document = fixture('arctic-ch4.zarr.json');
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input) === `${STORE}/zarr.json`
    ? new Response(JSON.stringify(document)) : new Response('', { status: 404 })) as typeof fetch;
  const context = createDataContext();
  return { context, metadata: await embedded.readEmbeddedMetadata({ href: STORE, type: 'application/vnd.zarr; version=3' }, { context }) };
}

describe('embedded metadata fields', () => {
  it('groups the fields of a node by the format and the conventions that document them, and compares them with STAC', async () => {
    const { context, metadata } = await readArcticCH4();
    const root = metadata.nodes[0]!;
    const view = embeddedNodeView(embedded, metadata, root, { context, locale: 'en', messages: explorerMessages.en.embedded,
      target: { asset: { 'proj:code': 'EPSG:4326', 'proj:shape': [800, 7200] }, document: { title: 'Another title' } } });
    expect(view.groups.map(group => group.title)).toEqual(['Format: Zarr v3', 'Convention: proj v0.1', 'Convention: spatial v0.1',
      'Convention: CF 1.11', 'Convention: ACDD 1.3', 'Undocumented']);
    expect(view.groups[1]!.subtitle).toBe('declared in zarr_conventions');
    expect(view.groups[3]!.subtitle).toBe('declared in the Conventions attribute');
    const proj = view.groups.find(group => group.key === 'convention:proj')!;
    expect(proj.fields.find(field => field.key === 'proj:code')).toMatchObject({ label: 'CRS code', standard: true, value: 'EPSG:4326' });
    expect(view.correspondences.get(correspondenceKey('convention:proj', 'proj:code'))!.map(match => match.status)).toEqual(['same']);
    // CF documents the title attribute first; ACDD's correspondence with the STAC title still belongs to that field.
    expect(view.groups.find(group => group.key === 'convention:cf')!.fields.some(field => field.key === 'title')).toBe(true);
    expect(view.correspondences.get(correspondenceKey('convention:cf', 'title'))!.map(match => [match.entry.id, match.status, match.stacValue]))
      .toEqual([['acdd-title', 'different', 'Another title']]);
    const undocumented = view.groups.at(-1)!;
    expect(undocumented.fields.map(field => field.key)).toContain('attribution');
    expect(undocumented.fields.every(field => !field.standard && field.label === field.key)).toBe(true);
    expect(view.warnings).toEqual([]);
    const consolidated = view.groups[0]!.fields.find(field => field.key === 'consolidated_metadata')!;
    expect(consolidated.describe?.(['kind'])?.title).toBe('Kind');
  });

  it('summarises nodes by type, shape and dimensions', async () => {
    const { metadata } = await readArcticCH4();
    expect(embeddedNodeFacts(metadata.nodes.find(node => node.path === 'CH4_column_volume_mixing_ratio_dry_air')!))
      .toBe('float32, 364 × 800 × 7\u202f200 (time, latitude, longitude)');
    expect(embeddedNodeFacts(metadata.nodes[0]!)).toBe('');
  });

  it('labels undocumented fields with the given badge text', () => {
    const wrapper = mount(CatalogFieldList, {
      props: { fields: [{ key: 'x', label: 'x', standard: false, findings: [], value: 1, warnings: [] }], nonStandardLabel: 'Undocumented', nonStandardTitle: 'Nothing documents it.' },
      slots: { extra: '<span class="extra">STAC</span>' },
    });
    expect(wrapper.find('.non-standard-badge').text()).toBe('Undocumented');
    expect(wrapper.find('.non-standard-badge').attributes('title')).toBe('Nothing documents it.');
    expect(wrapper.find('.extra').exists()).toBe(true);
  });
});
