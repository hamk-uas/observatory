import { expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { mount } from '@vue/test-utils';
import CatalogNodeLink from '../src/components/CatalogNodeLink.vue';
import { catalogNavigationKey } from '../src/viewer/catalog-navigation';

const click = (init: MouseEventInit = {}) => new MouseEvent('click', { button: 0, cancelable: true, bubbles: true, ...init });

it('opens catalog nodes through the host navigation on plain clicks and follows the link otherwise', () => {
  const navigate = vi.fn();
  const wrapper = mount(CatalogNodeLink, { props: { href: '/catalog/?node=a.b', path: ['a', 'b'] }, slots: { default: 'View in STAC catalog' },
    global: { provide: { [catalogNavigationKey as symbol]: navigate } } });
  const plain = click();
  wrapper.element.dispatchEvent(plain);
  expect(plain.defaultPrevented).toBe(true);
  expect(navigate).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
    const event = click(modifier);
    wrapper.element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(wrapper.attributes()).toMatchObject({ href: '/catalog/?node=a.b', target: '_blank' });
  const standalone = mount(CatalogNodeLink, { props: { href: '/catalog/?node=a.b', path: ['a', 'b'] } });
  const event = click();
  standalone.element.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});

// Guard: a plain new-tab link to the catalog opens a tab outside the viewer's workspace (no opener), whose "Reopen viewer"
// then cannot switch back. Catalog links must use CatalogNodeLink, or handle the click themselves (open-catalog).
it('renders every catalog link in the viewer through CatalogNodeLink or a click handler', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.vue') ? [path] : [];
  });
  const offenders = files(join(__dirname, '../src')).filter(file => !file.endsWith('CatalogNodeLink.vue')).flatMap(file =>
    [...readFileSync(file, 'utf8').matchAll(/<a\b[^>]*>/g)].map(match => match[0])
      .filter(tag => /catalog/i.test(tag) && !/@click/.test(tag)).map(tag => `${file}: ${tag}`));
  expect(offenders).toEqual([]);
});