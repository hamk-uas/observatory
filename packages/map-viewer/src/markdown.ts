import MarkdownIt from 'markdown-it';

export interface MarkdownSource { text: string; baseHref?: string }

export function uniqueDescriptions(sources: readonly MarkdownSource[]): MarkdownSource[] {
  const seen = new Set<string>();
  return sources.flatMap(source => {
    const text = source.text.trim();
    if (!text) return [];
    const key = renderMarkdown(text, source.baseHref);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...source, text }];
  });
}

export function resolveHref(href: string, baseHref: unknown, image: boolean): string | undefined {
  try {
    const url = new URL(href, typeof baseHref === 'string' ? baseHref : undefined);
    return (image ? ['http:', 'https:'] : ['http:', 'https:', 'mailto:']).includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function createMarkdown() {
  const markdown = new MarkdownIt('commonmark', { html: false });
  markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const href = resolveHref(String(token.attrGet('href') ?? ''), env?.baseHref, false);
    token.attrs = (token.attrs ?? []).filter(([name]) => name !== 'href');
    if (href) {
      token.attrSet('href', href);
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    }
    return renderer.renderToken(tokens, index, options);
  };
  const renderImage = markdown.renderer.rules.image!;
  markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const src = resolveHref(String(token.attrGet('src') ?? ''), env?.baseHref, true);
    if (!src) return markdown.utils.escapeHtml(token.content);
    token.attrSet('src', src);
    token.attrSet('loading', 'lazy');
    token.attrSet('referrerpolicy', 'no-referrer');
    return renderImage(tokens, index, options, env, renderer);
  };
  return markdown;
}

const markdown = createMarkdown();
// Rendering is pure; descriptions are re-rendered on many view updates, so keep recent results.
const rendered = new Map<string, string>();

export function renderMarkdown(text: string, baseHref?: string): string {
  const key = `${baseHref ?? ''}\n${text}`;
  let html = rendered.get(key);
  if (html === undefined) {
    html = markdown.render(text, { baseHref });
    if (rendered.size >= 256) rendered.delete(rendered.keys().next().value!);
  } else rendered.delete(key);
  rendered.set(key, html);
  return html;
}

export function markdownText(text: string): string {
  return markdown.parse(text, {}).flatMap(token => token.type === 'inline'
    ? [(token.children ?? []).map(child => ['softbreak', 'hardbreak'].includes(child.type) ? ' ' : child.content).join('')]
    : ['fence', 'code_block'].includes(token.type) ? [token.content] : []).join('\n');
}