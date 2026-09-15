import { onBeforeUnmount, onMounted, ref, useId, watch, type Ref } from 'vue';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Room for the dilated, feathered mask edge beyond the outermost shape. */
const BLEED = 16;

interface Box { left: number; top: number; right: number; bottom: number }

type Fragment = { box: Box; clip?: Box } & (
  | { kind: 'text'; text: string; style: CSSStyleDeclaration }
  | { kind: 'circle' }
  | { kind: 'rect'; radius: number }
  | { kind: 'svg'; node: SVGSVGElement }
);

const toBox = (rect: DOMRect): Box => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
const union = (first: Box, second: Box): Box => ({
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

function collectText(node: Text, clip: Box | undefined, out: Fragment[]) {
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

export function collectHaloFragments(node: Node, clip: Box | undefined, out: Fragment[]) {
  if (node.nodeType === Node.TEXT_NODE) {
    collectText(node as Text, clip, out);
    return;
  }
  if (!(node instanceof Element) || node.hasAttribute('data-blur-halo') || node.getClientRects().length === 0) return;
  const box = toBox(node.getBoundingClientRect());
  if (node instanceof SVGSVGElement) {
    out.push({ kind: 'svg', node, box, clip });
    return;
  }
  if (node instanceof HTMLInputElement && (node.type === 'radio' || node.type === 'checkbox')) {
    out.push({ kind: 'circle', box, clip });
    return;
  }
  const style = getComputedStyle(node);
  if (style.visibility === 'hidden') return;
  if (paints(style)) out.push({ kind: 'rect', box, radius: parseFloat(style.borderTopLeftRadius) || 0, clip });
  for (const pseudo of ['::before', '::after']) {
    const pseudoStyle = getComputedStyle(node, pseudo);
    if (pseudoStyle.content === 'none' || pseudoStyle.position !== 'absolute' || !paints(pseudoStyle)) continue;
    // Absolutely positioned pseudo-elements resolve against the element's padding box.
    const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(pseudoStyle.left);
    const top = box.top + parseFloat(style.borderTopWidth) + parseFloat(pseudoStyle.top);
    const width = parseFloat(pseudoStyle.width) + parseFloat(pseudoStyle.borderLeftWidth) + parseFloat(pseudoStyle.borderRightWidth);
    const height = parseFloat(pseudoStyle.height) + parseFloat(pseudoStyle.borderTopWidth) + parseFloat(pseudoStyle.borderBottomWidth);
    if ([left, top, width, height].some(Number.isNaN) || !width || !height) continue;
    out.push({ kind: 'rect', box: { left, top, right: left + width, bottom: top + height }, radius: parseFloat(pseudoStyle.borderTopLeftRadius) || 0, clip });
  }
  const childClip = clips(style.overflowX) || clips(style.overflowY) ? (clip ? intersect(clip, box) : box) : clip;
  for (const child of Array.from(node.childNodes)) collectHaloFragments(child, childClip, out);
}

function createShape(fragment: Fragment, origin: Box): SVGElement {
  const x = fragment.box.left - origin.left;
  const y = fragment.box.top - origin.top;
  const width = fragment.box.right - fragment.box.left;
  const height = fragment.box.bottom - fragment.box.top;
  switch (fragment.kind) {
    case 'text': {
      const text = document.createElementNS(SVG_NS, 'text');
      const { fontStyle, fontWeight, fontSize, fontFamily, letterSpacing, fontVariantNumeric } = fragment.style;
      text.setAttribute('x', String(x));
      text.setAttribute('y', String(y));
      text.setAttribute('dominant-baseline', 'text-before-edge');
      text.setAttribute('style', `font: ${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}; letter-spacing: ${letterSpacing}; font-variant-numeric: ${fontVariantNumeric}; white-space: pre`);
      text.textContent = fragment.text;
      return text;
    }
    case 'circle': {
      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', String(x + width / 2));
      circle.setAttribute('cy', String(y + height / 2));
      circle.setAttribute('r', String(Math.min(width, height) / 2));
      return circle;
    }
    case 'rect': {
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', String(x));
      rect.setAttribute('y', String(y));
      rect.setAttribute('width', String(width));
      rect.setAttribute('height', String(height));
      rect.setAttribute('rx', String(fragment.radius));
      return rect;
    }
    case 'svg': {
      const clone = fragment.node.cloneNode(true) as SVGSVGElement;
      for (const attribute of ['class', 'style', 'aria-hidden']) clone.removeAttribute(attribute);
      clone.setAttribute('x', String(x));
      clone.setAttribute('y', String(y));
      clone.setAttribute('width', String(width));
      clone.setAttribute('height', String(height));
      const transform = getComputedStyle(fragment.node).transform;
      if (transform === 'none') return clone;
      const wrapper = document.createElementNS(SVG_NS, 'g');
      const cx = x + width / 2;
      const cy = y + height / 2;
      wrapper.setAttribute('transform', `translate(${cx} ${cy}) ${transform} translate(${-cx} ${-cy})`);
      wrapper.append(clone);
      return wrapper;
    }
  }
}

export function renderHaloMask(fragments: Fragment[], origin: Box, group: SVGGElement, idPrefix: string) {
  group.replaceChildren();
  const clipGroups = new Map<string, SVGGElement>();
  for (const fragment of fragments) {
    let parent: SVGElement = group;
    if (fragment.clip) {
      const key = `${fragment.clip.left},${fragment.clip.top},${fragment.clip.right},${fragment.clip.bottom}`;
      let clipped = clipGroups.get(key);
      if (!clipped) {
        const id = `${idPrefix}-clip-${clipGroups.size}`;
        const clipPath = document.createElementNS(SVG_NS, 'clipPath');
        clipPath.id = id;
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(fragment.clip.left - origin.left));
        rect.setAttribute('y', String(fragment.clip.top - origin.top));
        rect.setAttribute('width', String(fragment.clip.right - fragment.clip.left));
        rect.setAttribute('height', String(fragment.clip.bottom - fragment.clip.top));
        clipPath.append(rect);
        clipped = document.createElementNS(SVG_NS, 'g');
        clipped.setAttribute('clip-path', `url(#${id})`);
        group.append(clipPath, clipped);
        clipGroups.set(key, clipped);
      }
      parent = clipped;
    }
    parent.append(createShape(fragment, origin));
  }
}

/**
 * Mirrors the rendered text and shapes inside `source` into an SVG mask so the backdrop-blur
 * `halo` layer only blurs the map directly behind letters, dots, lines and icons.
 * The halo and mask carry `data-blur-halo` so they are ignored when nested inside `source`.
 */
export function useBlurHalo(source: Ref<HTMLElement | null>, halo: Ref<HTMLElement | null>) {
  const maskId = `halo-${useId()}`;
  const filterId = `${maskId}-filter`;
  const group = ref<SVGGElement | null>(null);
  // Never display:none — the layer's offsetParent is needed to place it.
  const haloStyle = ref<Record<string, string>>({ width: '0px', height: '0px' });
  const haloBox = ref({ width: 0, height: 0 });
  let frame: number | undefined;
  let mutations: MutationObserver | undefined;
  let sizes: ResizeObserver | undefined;
  let observed: HTMLElement | undefined;

  function render() {
    const root = source.value;
    const target = group.value;
    const surfaceBox = halo.value?.offsetParent?.getBoundingClientRect();
    if (!root || !target || !surfaceBox) return;
    const fragments: Fragment[] = [];
    collectHaloFragments(root, undefined, fragments);
    if (fragments.length === 0) {
      haloStyle.value = { width: '0px', height: '0px' };
      target.replaceChildren();
      return;
    }
    const bounds = fragments.map(fragment => fragment.box).reduce(union);
    const box = { left: bounds.left - BLEED, top: bounds.top - BLEED, right: bounds.right + BLEED, bottom: bounds.bottom + BLEED };
    haloBox.value = { width: box.right - box.left, height: box.bottom - box.top };
    haloStyle.value = {
      mask: `url(#${maskId})`,
      left: `${box.left - surfaceBox.left}px`,
      top: `${box.top - surfaceBox.top}px`,
      width: `${haloBox.value.width}px`,
      height: `${haloBox.value.height}px`,
    };
    renderHaloMask(fragments, box, target, maskId);
  }

  function refresh() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      render();
    });
  }

  function disconnect() {
    mutations?.disconnect();
    sizes?.disconnect();
    if (observed) {
      for (const type of ['scroll', 'input', 'change']) observed.removeEventListener(type, refresh, true);
    }
    observed = undefined;
  }

  watch([source, halo, group], ([root, layer, target]) => {
    disconnect();
    if (!root || !layer || !target) return;
    observed = root;
    mutations = new MutationObserver(records => {
      if (records.some(record => !(record.target instanceof Element ? record.target : record.target.parentElement)?.closest('[data-blur-halo]'))) refresh();
    });
    mutations.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    sizes = new ResizeObserver(refresh);
    sizes.observe(root);
    if (layer.offsetParent) sizes.observe(layer.offsetParent);
    for (const type of ['scroll', 'input', 'change']) root.addEventListener(type, refresh, { capture: true, passive: true });
    refresh();
  }, { flush: 'post' });

  onMounted(() => {
    window.addEventListener('resize', refresh);
    document.fonts?.ready.then(refresh);
  });
  onBeforeUnmount(() => {
    disconnect();
    window.removeEventListener('resize', refresh);
    if (frame !== undefined) cancelAnimationFrame(frame);
  });

  return { maskId, filterId, group, haloStyle, haloBox, refresh };
}
