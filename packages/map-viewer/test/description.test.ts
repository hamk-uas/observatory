import { afterEach, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import DescriptionText from '../src/components/DescriptionText.vue';

afterEach(() => vi.unstubAllGlobals());

it('renders CommonMark descriptions with safe source-relative links and responsive media', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(DescriptionText, { props: {
    text: '## Flux\n\n**Measured** with *uncertainty* and `CO2`. [Guide](./guide.md).\n\n- Daily\n- Annual\n\n> Original units\n\n```json\n{"flux": 1}\n```\n\n![Fields](./fields.jpg)\n\n<script>alert(1)</script>\n\n[Unsafe](javascript:alert%281%29) ![Unsafe](data:text/html,unsafe)',
    baseHref: 'https://example.org/station/item.json',
  } });
  try {
    expect(wrapper.get('h2').text()).toBe('Flux');
    expect(wrapper.get('strong').text()).toBe('Measured');
    expect(wrapper.get('em').text()).toBe('uncertainty');
    expect(wrapper.findAll('li')).toHaveLength(2);
    expect(wrapper.get('blockquote').text()).toBe('Original units');
    expect(wrapper.get('pre code').text()).toBe('{"flux": 1}');
    expect(wrapper.get('a').attributes()).toMatchObject({ href: 'https://example.org/station/guide.md', target: '_blank', rel: 'noopener noreferrer' });
    expect(wrapper.get('img').attributes()).toMatchObject({ src: 'https://example.org/station/fields.jpg', loading: 'lazy', referrerpolicy: 'no-referrer' });
    expect(wrapper.findAll('a')).toHaveLength(1);
    expect(wrapper.findAll('img')).toHaveLength(1);
    expect(wrapper.find('script').exists()).toBe(false);
    await wrapper.setProps({ text: '**Updated** [Guide](next.md)', baseHref: 'https://example.org/other/item.json' });
    expect(wrapper.get('strong').text()).toBe('Updated');
    expect(wrapper.get('a').attributes('href')).toBe('https://example.org/other/next.md');
    await wrapper.setProps({ text: undefined });
    expect(wrapper.find('.description-text').exists()).toBe(false);
    await wrapper.setProps({ sources: [
      { text: '  Shared context  ' }, { text: 'Shared context', baseHref: 'https://example.org/collection.json' },
      { text: '[Guide](./guide.md)', baseHref: 'https://example.org/collection.json' },
      { text: '[Guide](./guide.md)', baseHref: 'https://example.org/yearly/item.json' },
      { text: '  ' },
    ] });
    expect(wrapper.findAll('p').map(p => p.text())).toEqual(['Shared context', 'Guide', 'Guide']);
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual([
      'https://example.org/guide.md', 'https://example.org/yearly/guide.md',
    ]);
  } finally { wrapper.unmount(); }
});