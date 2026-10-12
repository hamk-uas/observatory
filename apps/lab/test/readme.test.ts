import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { headingSlug, renderReadme, repositoryLink } from '../src/readme';

it('links repository files to GitHub and keeps anchors and absolute URLs', () => {
  expect(repositoryLink('packages/map-viewer/README.md')).toBe('https://github.com/hamk-uas/observatory/blob/main/packages/map-viewer/README.md');
  expect(repositoryLink('packages/data')).toBe('https://github.com/hamk-uas/observatory/tree/main/packages/data');
  expect(repositoryLink('docs/stac-conventions.md#two-catalogs')).toBe('https://github.com/hamk-uas/observatory/blob/main/docs/stac-conventions.md#two-catalogs');
  expect(repositoryLink('#backend-notes')).toBe('#backend-notes');
  expect(repositoryLink('https://example.org/x')).toBe('https://example.org/x');
});

it('gives headings GitHub anchors so in-page links work', () => {
  const used = new Map<string, number>();
  expect(headingSlug('Serving data to web applications: guidance for data hosts', used)).toBe('serving-data-to-web-applications-guidance-for-data-hosts');
  expect(headingSlug('Backend notes', used)).toBe('backend-notes');
  expect(headingSlug('Backend notes', used)).toBe('backend-notes-1');
});

it('renders the repository README without raw HTML, with every in-page link resolving to a heading', () => {
  const html = renderReadme(readFileSync(resolve(import.meta.dirname, '../../../README.md'), 'utf8'));
  const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]));
  const anchors = [...html.matchAll(/href="#([^"]+)"/g)].map(match => match[1]);
  expect(anchors.length).toBeGreaterThan(0);
  for (const anchor of anchors) expect(ids).toContain(anchor);
  expect(html).not.toMatch(/<script|<iframe/i);
  expect(html).toContain('href="https://github.com/hamk-uas/observatory/');
});