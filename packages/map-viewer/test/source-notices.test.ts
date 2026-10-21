import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import SourceNotices from '../src/components/SourceNotices.vue';
import { defaultMetadataFixLabels, defaultViewerNoticeLabels } from '../src/labels';
import { sourceNoticeMessage } from '../src/viewer/source-notices';

const labels = { notices: defaultViewerNoticeLabels, metadataFix: defaultMetadataFixLabels };
const report = { warnings: [], failed: false, rewrites: [], compatibility: false };

describe('source notices', () => {
  it('summarizes metadata fixes, failures, viewer assumptions and other warnings', () => {
    expect(sourceNoticeMessage(report, labels)).toBeUndefined();
    expect(sourceNoticeMessage({ ...report, rewrites: [{ target: 'Zarr' }] }, labels)).toBe(defaultMetadataFixLabels.zarr);
    expect(sourceNoticeMessage({ ...report, failed: true, warnings: ['x'], rewrites: [{}] }, labels)).toBe(`${defaultViewerNoticeLabels.failed} ${defaultMetadataFixLabels.stac}`);
    expect(sourceNoticeMessage({ ...report, failed: true, warnings: ['x'] }, labels)).toBe(`${defaultViewerNoticeLabels.failed} ${defaultViewerNoticeLabels.unchanged}`);
    expect(sourceNoticeMessage({ ...report, warnings: ['Emergency sampling fix for this viewer session: …'] }, labels)).toBe(defaultViewerNoticeLabels.fixed);
    expect(sourceNoticeMessage({ ...report, compatibility: true }, labels)).toBe(defaultViewerNoticeLabels.fixed);
    expect(sourceNoticeMessage({ ...report, warnings: ['Something else'] }, labels)).toBe(defaultViewerNoticeLabels.warnings);
  });

  it('renders one alert per source with its catalog link and emits dismiss', async () => {
    const wrapper = mount(SourceNotices, { props: { labels, notices: [
      { key: 'a', title: 'Source A', message: 'Fixed.', catalogHref: '/catalog/?node=a', catalogPath: ['a'] },
      { key: 'b', title: 'Source B', message: 'Warned.' },
    ] } });
    expect(wrapper.get('.viewer-notices').attributes('aria-label')).toBe(defaultViewerNoticeLabels.region);
    const notices = wrapper.findAll('.source-notice[role="alert"]');
    expect(notices.map(notice => notice.get('p').text())).toEqual(['Source A: Fixed.', 'Source B: Warned.']);
    expect(notices[0]!.get('a').attributes('href')).toBe('/catalog/?node=a');
    expect(notices[0]!.get('a').text()).toBe(defaultMetadataFixLabels.details);
    expect(notices[1]!.find('a').exists()).toBe(false);
    await wrapper.get('.notice-close').trigger('click');
    expect(wrapper.emitted('dismiss')).toHaveLength(1);
  });
});
