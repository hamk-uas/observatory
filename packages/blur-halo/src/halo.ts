import { collectHaloFragments, HALO_ATTRIBUTE, HALO_SOURCE_ATTRIBUTE, isTextInput, union, type Box, type HaloFragment } from './fragments';
import { haloMaskKey, renderHaloMask, SVG_NS } from './mask';

/** Shape of the feathered mask a layer is painted through. */
export interface HaloMaskOptions {
  /** How far the mask grows beyond each shape before feathering, in px. */
  spread?: number;
  /** Gaussian blur standard deviation that feathers the mask edge, in px. */
  feather?: number;
  /** Alpha gain applied after feathering; above 1 keeps the core opaque and thins the fringe. */
  gain?: number;
}

export interface BlurLayerOptions extends HaloMaskOptions {
  /** Backdrop blur radius behind the shapes, in px. */
  radius?: number;
}

export interface ShadeLayerOptions extends HaloMaskOptions {
  /** Tint painted through the mask; the dark halo that lifts light ink off busy imagery. */
  color?: string;
}

export interface BlurHaloOptions {
  /** Backdrop blur layer; `false` disables it. */
  blur?: BlurLayerOptions | false;
  /** Tint layer painted above the blur; `false` disables it. */
  shade?: ShadeLayerOptions | false;
  /** Room reserved around the outermost shape for the feathered edges, in px; derived from the masks by default. */
  bleed?: number;
}

export interface ResolvedBlurHaloOptions {
  blur: Required<BlurLayerOptions> | false;
  shade: Required<ShadeLayerOptions> | false;
  bleed: number;
}

export const defaultBlurHaloOptions: { blur: Required<BlurLayerOptions>; shade: Required<ShadeLayerOptions> } = {
  blur: { radius: 5, spread: 3, feather: 5, gain: 2 },
  shade: { color: 'rgb(0 0 0 / 30%)', spread: 1.5, feather: 2, gain: 1 },
};

export function resolveBlurHaloOptions(options: BlurHaloOptions = {}): ResolvedBlurHaloOptions {
  const merge = <T extends object>(defaults: Required<T>, given: T | false | undefined): Required<T> | false => {
    if (given === false) return false;
    const resolved = { ...defaults };
    for (const [key, value] of Object.entries(given ?? {})) {
      if (value !== undefined) (resolved as Record<string, unknown>)[key] = value;
    }
    return resolved;
  };
  const blur = merge(defaultBlurHaloOptions.blur, options.blur);
  const shade = merge(defaultBlurHaloOptions.shade, options.shade);
  const reach = (mask: Required<HaloMaskOptions> | false) => mask ? mask.spread + 3 * mask.feather : 0;
  return { blur, shade, bleed: options.bleed ?? Math.ceil(Math.max(reach(blur), reach(shade))) };
}

/** One masked backdrop layer and the SVG filter/mask that shape it. */
export interface HaloLayer {
  element: HTMLElement;
  filter: SVGFilterElement;
  group: SVGGElement;
  maskId: string;
}

/** The DOM a halo consists of: the masked layers and the SVG holding their masks. */
export interface HaloLayers {
  svg: SVGSVGElement;
  blur?: HaloLayer;
  shade?: HaloLayer;
  layers: HaloLayer[];
}

let sequence = 0;

function createLayer(svg: SVGSVGElement, id: string, kind: 'blur' | 'shade', mask: Required<HaloMaskOptions>): HaloLayer {
  const element = document.createElement('div');
  element.className = `blur-halo blur-halo-${kind}`;
  element.setAttribute(HALO_ATTRIBUTE, 'layer');
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, { position: 'absolute', zIndex: '-1', pointerEvents: 'none', width: '0px', height: '0px' });

  const filter = document.createElementNS(SVG_NS, 'filter');
  filter.id = `${id}-filter`;
  filter.setAttribute('filterUnits', 'userSpaceOnUse');
  filter.setAttribute('x', '0');
  filter.setAttribute('y', '0');
  filter.setAttribute('width', '0');
  filter.setAttribute('height', '0');
  const dilate = document.createElementNS(SVG_NS, 'feMorphology');
  dilate.setAttribute('operator', 'dilate');
  dilate.setAttribute('radius', String(mask.spread));
  const blur = document.createElementNS(SVG_NS, 'feGaussianBlur');
  blur.setAttribute('stdDeviation', String(mask.feather));
  const transfer = document.createElementNS(SVG_NS, 'feComponentTransfer');
  const alpha = document.createElementNS(SVG_NS, 'feFuncA');
  alpha.setAttribute('type', 'linear');
  alpha.setAttribute('slope', String(mask.gain));
  transfer.append(alpha);
  filter.append(dilate, blur, transfer);

  const maskElement = document.createElementNS(SVG_NS, 'mask');
  maskElement.id = id;
  maskElement.setAttribute('maskUnits', 'objectBoundingBox');
  maskElement.setAttribute('maskContentUnits', 'userSpaceOnUse');
  maskElement.setAttribute('x', '0');
  maskElement.setAttribute('y', '0');
  maskElement.setAttribute('width', '1');
  maskElement.setAttribute('height', '1');
  maskElement.style.setProperty('mask-type', 'alpha');
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('fill', '#fff');
  group.setAttribute('filter', `url(#${filter.id})`);
  maskElement.append(group);
  svg.append(filter, maskElement);

  return { element, filter, group, maskId: id };
}

/**
 * Builds the halo layers. Each mask uses `objectBoundingBox` units with `userSpaceOnUse` content
 * (the only combination that renders when an HTML element references an inline SVG mask) and
 * `mask-type: alpha`, so `<foreignObject>` clones of the live DOM cannot be used as mask content.
 * The shade layer follows the blur layer so the tint is not itself blurred by the backdrop filter.
 */
export function createHaloLayers(options: ResolvedBlurHaloOptions, id = `blur-halo-${++sequence}`): HaloLayers {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'blur-halo-mask');
  svg.setAttribute(HALO_ATTRIBUTE, 'layer');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';

  const result: HaloLayers = { svg, layers: [] };
  if (options.blur) {
    const layer = createLayer(svg, `${id}-blur`, 'blur', options.blur);
    layer.element.style.backdropFilter = `blur(${options.blur.radius}px)`;
    layer.element.style.setProperty('-webkit-backdrop-filter', `blur(${options.blur.radius}px)`);
    result.blur = layer;
    result.layers.push(layer);
  }
  if (options.shade) {
    const layer = createLayer(svg, `${id}-shade`, 'shade', options.shade);
    layer.element.style.background = options.shade.color;
    result.shade = layer;
    result.layers.push(layer);
  }
  return result;
}

export interface HaloMeasurement { fragments: HaloFragment[]; box: Box }

/** Collects the rendered shapes below `source` and their viewport bounds grown by `bleed`. */
export function measureHalo(source: Element, bleed: number): HaloMeasurement | null {
  const fragments: HaloFragment[] = [];
  collectHaloFragments(source, undefined, fragments);
  if (fragments.length === 0) return null;
  const bounds = fragments.map(fragment => fragment.box).reduce(union);
  return { fragments, box: { left: bounds.left - bleed, top: bounds.top - bleed, right: bounds.right + bleed, bottom: bounds.bottom + bleed } };
}

export function clearHalo(layers: HaloLayers) {
  rendered.delete(layers);
  for (const layer of layers.layers) {
    layer.element.style.width = '0px';
    layer.element.style.height = '0px';
    layer.element.style.removeProperty('mask');
    layer.group.replaceChildren();
  }
}

const rendered = new WeakMap<HaloLayers, { key: string; left: string; top: string }>();

/**
 * Reads everything one halo update needs and returns the writes as `commit`, so several halos can measure
 * before any of them writes (avoiding a forced layout per halo). `null` when the layers have no offset parent.
 */
function prepareHalo(source: Element, layers: HaloLayers, bleed: number): { commit?: () => void } | null {
  // Positioned relative to the offsetParent, so layers are never display:none.
  const surface = layers.layers[0]?.element.offsetParent?.getBoundingClientRect();
  if (!surface) return null;
  const measured = measureHalo(source, bleed);
  if (!measured) return { commit: () => clearHalo(layers) };
  const { box, fragments } = measured;
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  const key = `${width},${height}\n${haloMaskKey(fragments, box)}`;
  const left = `${box.left - surface.left}px`;
  const top = `${box.top - surface.top}px`;
  const previous = rendered.get(layers);
  // Moving unchanged shapes, such as a dragged marker, only moves the layers.
  if (previous?.key === key) {
    if (previous.left === left && previous.top === top) return {};
    return { commit: () => {
      for (const layer of layers.layers) Object.assign(layer.element.style, { left, top });
      rendered.set(layers, { key, left, top });
    } };
  }
  return { commit: () => {
    for (const layer of layers.layers) {
      Object.assign(layer.element.style, { mask: `url(#${layer.maskId})`, left, top, width: `${width}px`, height: `${height}px` });
      layer.filter.setAttribute('width', String(width));
      layer.filter.setAttribute('height', String(height));
      renderHaloMask(fragments, box, layer.group, layer.maskId);
    }
    rendered.set(layers, { key, left, top });
  } };
}

/** Positions the halo layers over the shapes inside `source` and rebuilds their masks when the shapes changed. */
export function renderHalo(source: Element, layers: HaloLayers, bleed: number): boolean {
  const prepared = prepareHalo(source, layers, bleed);
  prepared?.commit?.();
  return !!prepared;
}

// Halo refreshes queued in the same task are measured together, then written together.
const queuedHalos = new Set<() => (() => void) | undefined>();
function scheduleHalo(prepare: () => (() => void) | undefined) {
  if (!queuedHalos.size) queueMicrotask(() => {
    const prepares = [...queuedHalos];
    queuedHalos.clear();
    for (const commit of prepares.map(next => next())) commit?.();
  });
  queuedHalos.add(prepare);
}

// Nested halos may watch the same input; one instance-level `value` accessor serves all of their listeners.
const inputListeners = new WeakMap<HTMLInputElement, Set<() => void>>();
function watchInputValue(input: HTMLInputElement, listener: () => void) {
  let listeners = inputListeners.get(input);
  if (!listeners) {
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    const current = listeners = new Set();
    inputListeners.set(input, current);
    Object.defineProperty(input, 'value', {
      configurable: true,
      enumerable: native.enumerable,
      get() { return native.get!.call(this); },
      set(value) {
        const before = native.get!.call(this);
        native.set!.call(this, value);
        if (native.get!.call(this) !== before) current.forEach(notify => notify());
      },
    });
  }
  listeners.add(listener);
}
function unwatchInputValue(input: HTMLInputElement, listener: () => void) {
  const listeners = inputListeners.get(input);
  if (!listeners?.delete(listener) || listeners.size) return;
  inputListeners.delete(input);
  // Removing the instance accessor restores the prototype's.
  delete (input as { value?: string }).value;
}

/** Wrappers holding only a nested halo move it without changing this halo's shapes. */
function delegated(element: Element) {
  let nested = false;
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()) continue;
    if (!(child instanceof Element)) return false;
    if (child.hasAttribute(HALO_SOURCE_ATTRIBUTE)) nested = true;
    else if (!child.hasAttribute(HALO_ATTRIBUTE)) return false;
  }
  return nested;
}

/** Calls `refresh` whenever `source` changes shape or content; returns a disconnect function. */
export function observeHalo(source: Element, surface: Element | null, refresh: () => void): () => void {
  const owned = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement;
    const boundary = element?.closest(`[${HALO_ATTRIBUTE}], [${HALO_SOURCE_ATTRIBUTE}]`);
    return (!boundary || boundary === source) && !(element && element !== source && delegated(element));
  };
  // Scripts set input values as properties, which no observer or event reports; the value setter is watched instead.
  let inputs: HTMLInputElement[] = [];
  const watchInputs = () => {
    const next = Array.from(source.querySelectorAll('input')).filter(isTextInput);
    for (const input of inputs) if (!next.includes(input)) unwatchInputValue(input, refresh);
    for (const input of next) if (!inputs.includes(input)) watchInputValue(input, refresh);
    inputs = next;
  };
  const mutations = new MutationObserver(records => {
    if (records.some(record => record.type === 'childList')) watchInputs();
    if (records.some(record => record.attributeName === HALO_SOURCE_ATTRIBUTE || owned(record.target))) refresh();
  });
  mutations.observe(source, { subtree: true, childList: true, characterData: true, attributes: true });
  watchInputs();
  const ancestors = new MutationObserver(() => {
    observeAncestors();
    refresh();
  });
  function observeAncestors() {
    ancestors.disconnect();
    for (let ancestor = source.parentElement; ancestor; ancestor = ancestor.parentElement) {
      ancestors.observe(ancestor, { childList: true, attributes: true, attributeFilter: ['class', 'style'] });
    }
  }
  observeAncestors();
  const sizes = new ResizeObserver(refresh);
  sizes.observe(source);
  if (surface) sizes.observe(surface);
  const events = ['scroll', 'input', 'change', 'transitionend', 'animationend'];
  for (const type of events) source.addEventListener(type, refresh, { capture: true, passive: true });
  return () => {
    for (const input of inputs) unwatchInputValue(input, refresh);
    inputs = [];
    mutations.disconnect();
    ancestors.disconnect();
    sizes.disconnect();
    for (const type of events) source.removeEventListener(type, refresh, true);
  };
}

export interface BlurHalo {
  readonly layers: HaloLayers;
  /** Coalesces re-measurement into a microtask before the next paint. */
  refresh(): void;
  /** Follows another element, or none. */
  setSource(source: Element | null): void;
  /** Stops observing and removes the layers. */
  destroy(): void;
}

export interface MountBlurHaloOptions extends BlurHaloOptions {
  /**
   * Element that receives the layers (prepended); defaults to `source`. The layers sit at
   * `z-index: -1`, so the host must be inside a stacking context that paints above the backdrop.
   */
  host?: Element | null;
}

/**
 * Blurs and shades the backdrop only behind the letters, dots, lines and icons rendered inside
 * `source`, following it as it changes. Framework-agnostic; see `./vue` for the Vue adapter.
 */
export function mountBlurHalo(source: Element | null, options: MountBlurHaloOptions = {}): BlurHalo {
  const host = options.host ?? source;
  if (!host) throw new Error('mountBlurHalo requires a source or host element');
  const resolved = resolveBlurHaloOptions(options);
  const layers = createHaloLayers(resolved);
  host.prepend(layers.svg, ...layers.layers.map(layer => layer.element));

  let current: Element | null = null;
  let disconnect: (() => void) | undefined;
  let destroyed = false;

  const prepare = () => current && !destroyed ? prepareHalo(current, layers, resolved.bleed)?.commit : undefined;
  const refresh = () => {
    if (!destroyed) scheduleHalo(prepare);
  };

  const setSource = (next: Element | null) => {
    disconnect?.();
    disconnect = undefined;
    current?.removeAttribute(HALO_SOURCE_ATTRIBUTE);
    current = next;
    if (!next) {
      clearHalo(layers);
      return;
    }
    next.setAttribute(HALO_SOURCE_ATTRIBUTE, '');
    disconnect = observeHalo(next, layers.layers[0]?.element.offsetParent ?? null, refresh);
    refresh();
  };

  window.addEventListener('resize', refresh);
  document.fonts?.ready.then(refresh);
  setSource(source);

  return {
    layers,
    refresh,
    setSource,
    destroy() {
      destroyed = true;
      setSource(null);
      window.removeEventListener('resize', refresh);
      layers.svg.remove();
      for (const layer of layers.layers) layer.element.remove();
    },
  };
}
