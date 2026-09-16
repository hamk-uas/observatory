/** Viewport-relative rectangle, as returned by `getBoundingClientRect`. */
export interface Box { left: number; top: number; right: number; bottom: number }

/** A rendered piece of the source element that the mask mirrors. */
export type HaloFragment = { box: Box; clip?: Box } & (
  | { kind: 'text'; text: string; style: CSSStyleDeclaration }
  | { kind: 'circle' }
  | { kind: 'rect'; radius: number; clipPath?: string }
  | { kind: 'svg'; node: SVGSVGElement }
);

/**
 * Elements carrying this attribute (with any value) are left out of the mask and their mutations
 * are ignored. The halo's own layers use it; set `data-blur-halo="ignore"` to exclude a subtree.
 */
export const HALO_ATTRIBUTE = 'data-blur-halo';

export const toBox = (rect: DOMRect): Box => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
export const union = (first: Box, second: Box): Box => ({
  left: Math.min(first.left, second.left), top: Math.min(first.top, second.top),
  right: Math.max(first.right, second.right), bottom: Math.max(first.bottom, second.bottom),
});
/** Only used for overflow clips, which are always nested within their ancestor clip. */
const intersect = (first: Box, second: Box): Box => ({
  left: Math.max(first.left, second.left), top: Math.max(first.top, second.top),
  right: Math.min(first.right, second.right), bottom: Math.min(first.bottom, second.bottom),
});
const hasColor = (color: string) => color !== '' && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)';
const paints = (style: CSSStyleDeclaration) =>
  hasColor(style.backgroundColor) || (style.backgroundImage !== '' && style.backgroundImage !== 'none')
  || parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderBottomWidth) > 0;
const clips = (overflow: string) => ['auto', 'scroll', 'hidden', 'clip'].includes(overflow);
/** Basic shapes resolve against the shape's own box, so the value carries over to the mask rect unchanged. */
const shapeClip = (style: CSSStyleDeclaration) => style.clipPath && style.clipPath !== 'none' ? style.clipPath : undefined;

function collectText(node: Text, clip: Box | undefined, out: HaloFragment[]) {
  const parent = node.parentElement;
  if (!parent || !node.data.trim()) return;
  const range = document.createRange();
  if (typeof range.getBoundingClientRect !== 'function') return;
  const style = getComputedStyle(parent);
  let current: { box: Box; text: string } | undefined;
  for (let index = 0; index < node.data.length; index++) {
    range.setStart(node, index);
    range.setEnd(node, index + 1);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (current && Math.abs(rect.top - current.box.top) < 1) {
      current.text += node.data[index];
      current.box = union(current.box, toBox(rect));
    } else {
      if (current) out.push({ kind: 'text', ...current, style, clip });
      current = { box: toBox(rect), text: node.data[index]! };
    }
  }
  if (current) out.push({ kind: 'text', ...current, style, clip });
}

/**
 * Walks the rendered DOM below `node`: text runs become `text` fragments per line, radio and
 * checkbox inputs `circle`s, elements with a background or horizontal border `rect`s (including
 * absolutely positioned `::before`/`::after`), and inline SVGs are kept for cloning.
 */
export function collectHaloFragments(node: Node, clip: Box | undefined, out: HaloFragment[]) {
  if (node.nodeType === Node.TEXT_NODE) {
    collectText(node as Text, clip, out);
    return;
  }
  if (!(node instanceof Element) || node.hasAttribute(HALO_ATTRIBUTE)) return;
  const style = getComputedStyle(node);
  if (style.display === 'contents') {
    for (const child of Array.from(node.childNodes)) collectHaloFragments(child, clip, out);
    return;
  }
  if (node.getClientRects().length === 0) return;
  const box = toBox(node.getBoundingClientRect());
  if (node instanceof SVGSVGElement) {
    out.push({ kind: 'svg', node, box, clip });
    return;
  }
  if (node instanceof HTMLInputElement && (node.type === 'radio' || node.type === 'checkbox')) {
    out.push({ kind: 'circle', box, clip });
    return;
  }
  if (style.visibility === 'hidden') return;
  if (paints(style)) out.push({ kind: 'rect', box, radius: parseFloat(style.borderTopLeftRadius) || 0, clipPath: shapeClip(style), clip });
  for (const pseudo of ['::before', '::after']) {
    const pseudoStyle = getComputedStyle(node, pseudo);
    if (pseudoStyle.content === 'none' || pseudoStyle.position !== 'absolute' || !paints(pseudoStyle)) continue;
    // Absolutely positioned pseudo-elements resolve against the element's padding box.
    const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(pseudoStyle.left);
    const top = box.top + parseFloat(style.borderTopWidth) + parseFloat(pseudoStyle.top);
    const width = parseFloat(pseudoStyle.width) + parseFloat(pseudoStyle.borderLeftWidth) + parseFloat(pseudoStyle.borderRightWidth);
    const height = parseFloat(pseudoStyle.height) + parseFloat(pseudoStyle.borderTopWidth) + parseFloat(pseudoStyle.borderBottomWidth);
    if ([left, top, width, height].some(Number.isNaN) || !width || !height) continue;
    out.push({ kind: 'rect', box: { left, top, right: left + width, bottom: top + height }, radius: parseFloat(pseudoStyle.borderTopLeftRadius) || 0, clipPath: shapeClip(pseudoStyle), clip });
  }
  const childClip = clips(style.overflowX) || clips(style.overflowY) ? (clip ? intersect(clip, box) : box) : clip;
  for (const child of Array.from(node.childNodes)) collectHaloFragments(child, childClip, out);
}
