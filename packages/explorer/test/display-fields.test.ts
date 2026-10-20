import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { nextTick, ref } from 'vue';
import { DataFeature, STACFeature } from '@observatory/data';
import { browserHref, createDisplayFields, getLintFindings } from '../src/catalog/display-fields';
import { showFieldNamesKey } from '../src/catalog/field-names';
import CatalogFieldList from '../src/components/CatalogFieldList.vue';
import CatalogFindingList from '../src/components/CatalogFindingList.vue';
import CatalogMarkdown from '../src/components/CatalogMarkdown.vue';
import { markdownText } from '../src/catalog/markdown';
import type { DisplayFinding } from '../src/catalog/display-fields';
import observatorySchemaHref from '../../data/src/schemas/observatory/schema.json?url&no-inline';
import { previewFinding } from '../src/catalog/finding-preview';

describe('raw metadata rendering', () => {
  it('previews patches and conditional fields against source JSON without modifying it', () => {
    const document = { assets: { 'a/b': { name: 'temperature', unit: 'degC', description: 'Observed temperature' } }, stac_extensions: ['existing'] };
    const original = JSON.stringify(document);
    const finding = { code: 'variable-metadata' as const, severity: 'hint' as const, path: '/assets/a~1b', message: 'Review',
      recommendation: 'Literal JSON Patch additions/removals; retain all other metadata:\n\n```json\n[{"op":"add","path":"/assets/a~1b/unit","value":"degree_Celsius"}]\n```' };
    const preview = previewFinding(finding, document).recommendation!;
    expect(preview).toContain('```diff');
    expect(preview).toContain('-  "unit": "degC",');
    expect(preview).toContain('+  "unit": "degree_Celsius",');
    expect(preview).toContain('   "name": "temperature",');
    expect(preview).not.toContain('"op":');
    const conditional = previewFinding({ ...finding, recommendation: 'Provider confirmation required.\n\n```json\n{"cf:standard_name":"air_temperature"}\n```' }, document);
    expect(conditional.recommendation).toContain('Provider confirmation required.');
    expect(conditional.recommendation).toContain('+  "cf:standard_name": "air_temperature"');
    const declaration = previewFinding({ ...finding, path: '/stac_extensions', recommendation: '```json\n[{"op":"add","path":"/stac_extensions/-","value":"new-schema"}]\n```' }, document);
    expect(declaration.recommendation).toContain('"stac_extensions": [');
    expect(declaration.recommendation).toContain('+    "new-schema"');
    expect(JSON.stringify(document)).toBe(original);
    const removal = previewFinding({ ...finding, recommendation: '```json\n[{"op":"remove","path":"/assets/a~1b/unit"}]\n```' }, document);
    expect(removal.recommendation).toContain('-  "unit": "degC",');
    expect(removal.recommendation).toContain('"description": "Observed temperature"');
    const multiple = previewFinding({ ...finding, recommendation: `${finding.recommendation}\n\nOnly after confirmation:\n\n\`\`\`json\n{"cf:standard_name":"air_temperature"}\n\`\`\`` }, document);
    expect(multiple.recommendation?.match(/```diff/g)).toHaveLength(2);
    expect(multiple.recommendation).toContain('Only after confirmation:');
    expect(previewFinding({ ...finding, recommendation: '```json\nnot JSON\n```' }, document).recommendation).toContain('not JSON');
  });

  it('renders accessible editor-style diffs with line numbers and escaped JSON syntax', () => {
    const wrapper = mount(CatalogMarkdown, { props: { text: '```diff\n@@ -1,3 +1,3 @@\n {\n-  "unit": "degC"\n+  "unit": "<script>alert(1)</script>"\n }\n```' } });
    expect(wrapper.find('.change-preview').attributes()).toMatchObject({ role: 'region', tabindex: '0', 'aria-label': 'Suggested JSON changes' });
    expect(wrapper.find('.diff-removed .diff-marker').text()).toBe('-');
    expect(wrapper.find('.diff-added .diff-marker').text()).toBe('+');
    expect(wrapper.find('.diff-removed .diff-sr').text()).toBe('Removed:');
    expect(wrapper.find('.diff-added .diff-sr').text()).toBe('Added:');
    expect(wrapper.findAll('.diff-added .diff-number').map(number => number.text())).toEqual(['', '2']);
    expect(wrapper.findAll('.diff-removed .diff-number').map(number => number.text())).toEqual(['2', '']);
    expect(wrapper.find('.diff-added .json-key').text()).toBe('"unit":');
    expect(wrapper.find('script').exists()).toBe(false);
    expect(wrapper.find('.diff-added .json-string').text()).toContain('<script>');
  });

  it('renders safe CommonMark and resolves links and images against the source document', async () => {
    const wrapper = mount(CatalogMarkdown, { props: { baseHref: 'https://example.com/data/collection.json',
      text: '# Heading\n\n**Strong** and *emphasis* with `code`.\n\n- First\n- Second\n\n> Quoted\n\n```json\n{"data": true}\n```\n\n[Guide](../guide.md) ![Map](map.png)\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) ![bad](data:image/png;base64,AAAA)' } });
    expect(wrapper.find('h1').text()).toBe('Heading');
    expect(wrapper.find('strong').text()).toBe('Strong');
    expect(wrapper.find('em').text()).toBe('emphasis');
    expect(wrapper.findAll('li')).toHaveLength(2);
    expect(wrapper.find('blockquote').text()).toBe('Quoted');
    expect(wrapper.find('pre code').text()).toContain('{"data": true}');
    expect(wrapper.find('a').attributes()).toMatchObject({ href: 'https://example.com/guide.md', rel: 'noopener noreferrer', target: '_blank' });
    expect(wrapper.findAll('img')).toHaveLength(1);
    expect(wrapper.find('img').attributes('src')).toBe('https://example.com/data/map.png');
    expect(wrapper.find('script').exists()).toBe(false);
    expect(wrapper.findAll('a')).toHaveLength(1);
    await wrapper.setProps({ text: '**Updated**', inline: true });
    expect(wrapper.element.tagName).toBe('SPAN');
    expect(wrapper.find('strong').text()).toBe('Updated');
    expect(markdownText('## **Title**\n\nA [guide](https://example.com) and `code`.')).toBe('Title\nA guide and code.');
  });

  it('renders field descriptions and schema help while leaving warned description values raw', () => {
    const field = { key: 'description', label: 'Description', standard: true, value: '**Flux** [guide](guide.md)',
      description: 'Schema **help** with `code`.', findings: [], warnings: [] };
    const wrapper = mount(CatalogFieldList, { props: { fields: [field], baseHref: 'https://example.com/data/collection.json' } });
    expect(wrapper.find('.field-definition strong').text()).toBe('help');
    expect(wrapper.find('dd strong').text()).toBe('Flux');
    expect(wrapper.find('dd a').attributes('href')).toBe('https://example.com/data/guide.md');
    const raw = mount(CatalogFieldList, { props: { fields: [{ ...field, warnings: [{ key: 'warning', path: '/description', message: 'Invalid value' }] }] } });
    expect(raw.find('dd strong').exists()).toBe(false);
    expect(raw.find('dd').text()).toBe(field.value);
  });

  it('lists warnings with associated hints first, then standalone hints, preserving icons and duplicate counts', () => {
    const warning: DisplayFinding = { code: 'schema', severity: 'warning', path: '/cube:variables',
      message: 'Datacube variables must be an object keyed by variable name, not an array.' };
    const hint: DisplayFinding = { code: 'datacube-variables-array', severity: 'hint', path: warning.path,
      message: '`cube:variables` is an array.', recommendation: 'Preserve metadata and supply `dimensions`.',
      links: [{ title: 'Datacube', href: 'https://github.com/stac-extensions/datacube/blob/v2.2.0/README.md#variable-object' },
        { title: 'CF', href: 'https://github.com/stac-extensions/cf/blob/v1.0.0/README.md#cfstandard_name' }] };
    const unrelated = { ...hint, path: '/title', message: 'Unrelated hint.' };
    const otherWarning = { ...warning, path: '/title', message: 'Another schema constraint.' };
    const standalone = { ...hint, path: '/aaa', message: 'Standalone hint.' };
    const findings = [standalone, hint, otherWarning, unrelated, warning];
    const wrapper = mount(CatalogFindingList, { props: { findings, showPath: true } });
    const rows = wrapper.findAll('.finding');
    expect(rows).toHaveLength(5);
    expect(rows.map(row => row.find('.finding-path').text())).toEqual(['/cube:variables', '/cube:variables', '/title', '/title', '/aaa']);
    expect(rows.map(row => row.find('.finding-icon').attributes('title'))).toEqual(['Schema warning', 'Hint', 'Schema warning', 'Hint', 'Hint']);
    expect(rows.every(row => row.find('.finding-icon svg').exists())).toBe(true);
    expect(rows[0]!.text()).toContain(warning.message);
    expect(rows[1]!.text()).toContain('cube:variables is an array.');
    expect(rows[1]!.text()).toContain('Preserve metadata and supply dimensions.');
    expect(rows[1]!.findAll('a').map(link => link.attributes('href'))).toEqual(hint.links!.map(link => link.href));
    expect(wrapper.find('.finding-occurrences').exists()).toBe(false);
    expect(findings).toEqual([standalone, hint, otherWarning, unrelated, warning]);
    const repeated = mount(CatalogFindingList, { props: { showPath: true, findings: [warning, hint,
      { ...warning, path: '/properties/cube:variables' }, { ...hint, path: '/properties/cube:variables' }] } });
    expect(repeated.findAll('.finding')).toHaveLength(2);
    expect(repeated.findAll('.finding-occurrences summary').map(summary => summary.text())).toEqual(['Occurrences: 2', 'Occurrences: 2']);
    expect(repeated.find('.finding-occurrences').findAll('.finding-path').map(path => path.text())).toEqual([warning.path, '/properties/cube:variables']);
  });

  it('groups identical suggestions, counts their occurrences and preserves paths and distinct advice', async () => {
    const finding: DisplayFinding = { code: 'timestamp-without-offset', severity: 'hint', path: '/table/0/time',
      message: '`time` has no time zone.', recommendation: 'Confirm UTC before adding Z.',
      links: [{ title: 'RFC 3339', href: 'https://www.rfc-editor.org/rfc/rfc3339' }] };
    const findings: DisplayFinding[] = [finding, { ...finding, path: '/table/1/time' },
      { ...finding, path: '/table/2/time', recommendation: 'Different advice.' },
      { ...finding, path: '/table/3/time', severity: 'warning' },
      { ...finding, path: '/table/4/time', links: [{ title: 'Other documentation', href: 'https://example.com/docs' }] }];
    const wrapper = mount(CatalogFindingList, { props: { findings } });
    expect(wrapper.findAll('.finding')).toHaveLength(4);
    expect(wrapper.find('.finding-count').text()).toBe('Occurrences: 2');
    expect(wrapper.find('.finding code').text()).toBe('time');
    expect(wrapper.find('.finding a').attributes('href')).toBe(finding.links![0]!.href);
    await wrapper.setProps({ showPath: true });
    expect(wrapper.find('.finding-occurrences summary').text()).toBe('Occurrences: 2');
    expect(wrapper.findAll('.finding-occurrences .finding-path').map(path => path.text())).toEqual(['/table/0/time', '/table/1/time']);
    await wrapper.setProps({ findings: [finding] });
    expect(wrapper.findAll('.finding')).toHaveLength(1);
    expect(wrapper.find('.finding-path').text()).toBe('/table/0/time');
    expect(wrapper.find('.finding-occurrences').exists()).toBe(false);
  });

  it('does not attach document-level warnings to individual fields or remove their schema help', () => {
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json',
      validationWarnings: [{ path: '/', message: 'Document warning' }] }));
    const field = createDisplayFields('en').toDisplayField(feature, 'datetime', '2020-01-01T00:00:00Z', 'properties', '/properties/datetime');
    expect(field.warnings).toEqual([]);
    expect(field.description).toBeTruthy();
  });

  it('preserves malformed roles, null assets, and warning paths without rendering crashes', () => {
    const assets = { malformed: { href: 'https://example.com/data.nc', roles: 'data' }, empty: null };
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', assets: assets as never,
      validationWarnings: [{ path: '/assets/malformed/roles', message: 'must be array' }, { path: '/assets/empty', message: 'must be object' }] }));
    const display = createDisplayFields('en').toDisplayAssets(feature);
    expect(display[0]!.roles).toEqual([]);
    expect(display[0]!.fields[0]!.value).toBe('data');
    const wrapper = mount(CatalogFieldList, { props: { fields: display.flatMap(asset => asset.fields) } });
    expect(wrapper.text()).toContain('must be array');
    expect(wrapper.text()).toContain('null');
    expect(wrapper.findAll('.field-definition')).toHaveLength(0);
  });

  it('marks fields that no declared extension defines as non-standard and keeps their raw key', () => {
    const projection = 'https://stac-extensions.github.io/projection/v2.0.0/schema.json';
    const properties = { datetime: '2020-01-01T00:00:00Z', 'proj:code': 'EPSG:3067', dataset: 'co2' };
    const declared = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', stac_extensions: [projection], properties }));
    const undeclared = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', properties }));
    const { toDisplayFields } = createDisplayFields('en');
    const byKey = (feature: DataFeature) => Object.fromEntries(toDisplayFields(feature, properties, 'properties', [], '/properties').map(field => [field.key, field]));

    expect(byKey(declared)['proj:code']).toMatchObject({ label: 'Projection code', standard: true });
    expect(byKey(undeclared)['proj:code']).toMatchObject({ label: 'proj:code', standard: false, description: undefined });
    expect(byKey(declared).dataset).toMatchObject({ label: 'dataset', standard: false });
    expect(byKey(declared).datetime.standard).toBe(true);

    const wrapper = mount(CatalogFieldList, { props: { fields: Object.values(byKey(undeclared)) } });
    expect(wrapper.findAll('.non-standard-badge')).toHaveLength(2);
  });

  it('labels keys inside values from the schemas and shows JSON keys on request', async () => {
    const datacube = 'https://stac-extensions.github.io/datacube/v2.3.0/schema.json';
    const properties = { 'cube:dimensions': { time: { type: 'temporal', extent: ['2021-01-01T00:00:00Z', null] } },
      providers: [{ name: 'A', roles: ['host'] }, { name: 'B', roles: ['producer'] }] };
    const feature = (extensions: string[]) => new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', stac_extensions: extensions, properties }));
    const fields = (extensions: string[]) => createDisplayFields('en').toDisplayFields(feature(extensions), properties, 'properties', [], '/properties');
    const showFieldNames = ref(false);
    const wrapper = mount(CatalogFieldList, { props: { fields: fields([datacube]) },
      global: { provide: { [showFieldNamesKey as symbol]: showFieldNames } } });
    try {
      const terms = () => wrapper.findAll('dl.value-object > .value-entry > dt .field-label').map(term => term.text());
      // The dimension name is the author's (raw key), the keys inside it are the extension's (titled, not monospace).
      expect(terms()).toEqual(['time', 'Dimension type', 'Extent']);
      expect(wrapper.findAll('dl.value-object > .value-entry > dt .field-label').map(term => term.classes('raw-key'))).toEqual([true, false, false]);
      expect(wrapper.find('dl.value-object .field-description').text()).toContain('always temporal');
      expect(wrapper.findAll('thead th .field-label').map(header => header.text())).toEqual(['Organization name', 'Organization roles']);
      expect(wrapper.findAll('thead th .field-label').every(header => !header.classes('raw-key'))).toBe(true);
      expect(wrapper.find('.field-key').exists()).toBe(false);
      showFieldNames.value = true;
      await nextTick();
      expect(wrapper.findAll('thead th .field-key').map(key => key.text())).toEqual(['name', 'roles']);
      expect(wrapper.findAll('dt .field-key').map(key => key.text())).toEqual(expect.arrayContaining(['cube:dimensions', 'type', 'extent', 'providers']));
      // Without the declaration the extension's field stays raw, inside and out.
      const raw = mount(CatalogFieldList, { props: { fields: fields([]) } });
      expect(raw.findAll('dl.value-object > .value-entry > dt .field-label').map(term => term.text())).toEqual(['time', 'type', 'extent']);
      expect(raw.findAll('dl.value-object > .value-entry > dt .field-label').every(term => term.classes('raw-key'))).toBe(true);
    } finally { wrapper.unmount(); }
  });

  it('attaches lint findings with recommendations to undeclared and unknown fields', () => {
    const assets = { data: { href: 'https://example.com/data.nc', type: 'application/netcdf', roles: ['data'], 'file:size': 545026705, 'zenodo:checksum': 'md5:b26d' } };
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', assets }));
    const [asset] = createDisplayFields('en').toDisplayAssets(feature);
    const byKey = Object.fromEntries(asset!.fields.map(field => [field.key, field]));
    expect(byKey['file:size']!.findings.map(finding => finding.code)).toEqual(['undeclared-extension']);
    expect(byKey['file:size']!.findings[0]!.links?.[0]?.href).toBe('https://github.com/stac-extensions/file/blob/v2.1.0/README.md#asset--link-object-fields');
    expect(byKey['zenodo:checksum']!.findings[0]).toMatchObject({ code: 'non-standard-field' });
    expect(byKey['zenodo:checksum']!.findings[0]!.recommendation).toContain('file:checksum');
    expect(asset!.findings).toEqual([]);

    const wrapper = mount(CatalogFieldList, { props: { fields: asset!.fields } });
    const findings = wrapper.findAll('.finding');
    expect(findings).toHaveLength(2);
    expect(wrapper.text()).toContain('Check the field\'s scope, value and extension version');
    expect(wrapper.find('.finding a').attributes('href')).toBe('https://github.com/stac-extensions/file/blob/v2.1.0/README.md#asset--link-object-fields');
  });

  it('reports asset-level hints on the asset and href hints on the shown href field', () => {
    const assets = { data: { href: 's3://bucket/data.zarr', roles: ['data'] } };
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', assets }));
    const [asset] = createDisplayFields('en').toDisplayAssets(feature);
    expect(asset!.findings.map(finding => finding.code)).toEqual(['asset-type-missing']);
    // A non-http href is not a download link, so it is listed as a field and carries the scheme hint itself.
    expect(asset!.fields.find(field => field.key === 'href')!.findings.map(finding => finding.code)).toEqual(['asset-href-scheme']);
  });

  it('links dataset and datetime recommendations to readable field documentation', () => {
    const properties = { datetime: '2020-01-01T00:00:00Z', dataset: 'co2' };
    const assets = { data: { href: 'https://example.com/data.nc', type: 'application/netcdf',
      start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z' } };
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', properties, assets }));
    const fields = createDisplayFields('en').toDisplayFields(feature, properties, 'properties', [], '/properties');
    const wrapper = mount(CatalogFieldList, { props: { fields } });
    const links = wrapper.findAll('.finding-links a');
    expect(links.map(link => link.text())).toEqual(expect.arrayContaining([
      'Keywords: descriptive tags', 'Datacube: variables, dimensions and units',
      'CF: standard names for measured quantities', 'Product: product type and other fields',
      'Item datetime: observation time or null', 'Time ranges: start_datetime and end_datetime',
      'Timestamps: publication time (published)',
    ]));
    expect(links.every(link => !link.attributes('href').includes('schema.json'))).toBe(true);
    expect(links.filter(link => link.attributes('href').includes('github.com')).every(link => link.attributes('href').includes('#'))).toBe(true);
  });

  it('links ICOS height hints to the combined schema without changing field conformance or unrelated hints', () => {
    const properties = { 'in_situ:station_altitude': 565, 'in_situ:sensor_height_above_ground': 12, dataset: 'n2o' };
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', properties }));
    const fields = createDisplayFields('en').toDisplayFields(feature, properties, 'properties', [], '/properties');
    const wrapper = mount(CatalogFieldList, { props: { fields } });
    const schemaLinks = wrapper.findAll('.finding-links a').filter(link => link.attributes('href') === observatorySchemaHref);
    expect(schemaLinks).toHaveLength(2);
    expect(schemaLinks.every(link => link.text().includes('local copy, not a declaration URL'))).toBe(true);
    expect(fields.filter(field => field.key.startsWith('in_situ:')).every(field => !field.standard)).toBe(true);
    expect(fields.find(field => field.key === 'dataset')!.findings.every(finding => !finding.links?.some(link => link.href === observatorySchemaHref))).toBe(true);
    const report = mount(CatalogFindingList, { props: { findings: getLintFindings(feature), showPath: true } });
    expect(report.findAll('.finding-links a').filter(link => link.attributes('href') === observatorySchemaHref)).toHaveLength(2);
  });

  it('does not make executable or malformed URLs clickable', () => {
    expect(browserHref('javascript:alert(1)', 'https://example.com')).toBeUndefined();
    expect(browserHref('http://[', 'https://example.com')).toBeUndefined();
    expect(browserHref('./data.nc', 'https://example.com/path/item.json')).toBe('https://example.com/path/data.nc');
  });

  it('does not cache positional findings across tree occurrences', () => {
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', links: [] }));
    expect(getLintFindings(feature).some(finding => finding.code === 'parent-link-missing')).toBe(false);
    expect(getLintFindings(feature, { isRoot: false }).some(finding => finding.code === 'parent-link-missing')).toBe(true);
    expect(getLintFindings(feature, { isRoot: true }).some(finding => finding.code === 'parent-link-missing')).toBe(false);
  });
});