import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt('commonmark', { html: false });

function highlightJSON(text: string): string {
  let offset = 0;
  let html = '';
  for (const match of text.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g)) {
    html += markdown.utils.escapeHtml(text.slice(offset, match.index));
    const kind = match[2] ? 'key' : match[1] ? 'string' : 'literal';
    html += `<span class="json-${kind}">${markdown.utils.escapeHtml(match[0])}</span>`;
    offset = match.index + match[0].length;
  }
  return html + markdown.utils.escapeHtml(text.slice(offset));
}

const renderFence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index]!;
  if (token.info.trim() !== 'diff') return renderFence(tokens, index, options, env, renderer);
  let oldLine = 0;
  let newLine = 0;
  const rows = token.content.trimEnd().split('\n').map(line => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      return `<span class="diff-hunk">${markdown.utils.escapeHtml(line)}</span>`;
    }
    const marker = line[0];
    if (!['+', '-', ' '].includes(marker ?? '')) return '';
    const kind = marker === '+' ? 'added' : marker === '-' ? 'removed' : 'context';
    const before = marker === '+' ? '' : oldLine++;
    const after = marker === '-' ? '' : newLine++;
    const label = kind === 'context' ? '' : `<span class="diff-sr">${kind === 'added' ? 'Added' : 'Removed'}: </span>`;
    return `<span class="diff-line diff-${kind}"><span class="diff-number" aria-hidden="true">${before}</span><span class="diff-number" aria-hidden="true">${after}</span><span class="diff-marker" aria-hidden="true">${marker}</span><span class="diff-content">${label}${highlightJSON(line.slice(1))}</span></span>`;
  }).join('');
  return `<pre class="change-preview" tabindex="0" role="region" aria-label="Suggested JSON changes"><code>${rows}</code></pre>`;
};

function resolveHref(href: string, baseHref: unknown, image: boolean): string | undefined {
  try {
    const url = new URL(href, typeof baseHref === 'string' ? baseHref : undefined);
    return (image ? ['http:', 'https:'] : ['http:', 'https:', 'mailto:']).includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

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

export function renderMarkdown(text: string, baseHref?: string, inline = false): string {
  return inline ? markdown.renderInline(text, { baseHref }) : markdown.render(text, { baseHref });
}

export function markdownText(text: string): string {
  return markdown.parse(text, {}).flatMap(token => token.type === 'inline'
    ? [(token.children ?? []).map(child => ['softbreak', 'hardbreak'].includes(child.type) ? ' ' : child.content).join('')]
    : ['fence', 'code_block'].includes(token.type) ? [token.content] : []).join('\n');
}