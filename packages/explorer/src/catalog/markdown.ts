import { createMarkdown } from '@observatory/map-viewer/markdown';

const markdown = createMarkdown();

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

export function renderMarkdown(text: string, baseHref?: string, inline = false): string {
  return inline ? markdown.renderInline(text, { baseHref }) : markdown.render(text, { baseHref });
}

export { markdownText } from '@observatory/map-viewer/markdown';