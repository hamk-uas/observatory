import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

const MIN_TREE_WIDTH = 240;
const MAX_TREE_WIDTH = 560;
const MIN_DETAILS_WIDTH = 420;
const SPLITTER_WIDTH = 12;
const KEYBOARD_RESIZE_STEP = 24;

/**
 * Width of the STAC Browser's tree column, resized by dragging or the keyboard (arrows, Home, End) on the splitter.
 * The tree keeps 240–560 px and leaves the details at least 420 px of the shell.
 */
export function useResizableTree(shell: Ref<HTMLElement | null>) {
  const treeWidth = ref(320);
  const isResizingTree = ref(false);
  let resizeStartX = 0;
  let resizeStartWidth = treeWidth.value;

  function getMaxTreeWidth() {
    const shellWidth = shell.value?.clientWidth ?? window.innerWidth;
    const available = shellWidth - MIN_DETAILS_WIDTH - SPLITTER_WIDTH;
    return Math.max(MIN_TREE_WIDTH, Math.min(MAX_TREE_WIDTH, available));
  }

  function clampTreeWidth(width: number) {
    return Math.min(Math.max(width, MIN_TREE_WIDTH), getMaxTreeWidth());
  }

  function stopTreeResize() {
    if (!isResizingTree.value) return;
    isResizingTree.value = false;
    document.body.style.removeProperty('user-select');
    document.body.style.removeProperty('cursor');
    window.removeEventListener('pointermove', onTreeResizePointerMove);
    window.removeEventListener('pointerup', stopTreeResize);
  }

  function onTreeResizePointerMove(event: PointerEvent) {
    if (!isResizingTree.value) return;
    treeWidth.value = clampTreeWidth(resizeStartWidth + (event.clientX - resizeStartX));
  }

  function onTreeResizePointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    isResizingTree.value = true;
    resizeStartX = event.clientX;
    resizeStartWidth = treeWidth.value;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', onTreeResizePointerMove);
    window.addEventListener('pointerup', stopTreeResize);
  }

  function onTreeResizeKeydown(event: KeyboardEvent) {
    const next = event.key === 'ArrowLeft' ? clampTreeWidth(treeWidth.value - KEYBOARD_RESIZE_STEP)
      : event.key === 'ArrowRight' ? clampTreeWidth(treeWidth.value + KEYBOARD_RESIZE_STEP)
        : event.key === 'Home' ? MIN_TREE_WIDTH : event.key === 'End' ? getMaxTreeWidth() : undefined;
    if (next === undefined) return;
    event.preventDefault();
    treeWidth.value = next;
  }

  function onWindowResize() {
    treeWidth.value = clampTreeWidth(treeWidth.value);
  }

  onMounted(() => {
    window.addEventListener('resize', onWindowResize);
    onWindowResize();
  });
  onBeforeUnmount(() => {
    stopTreeResize();
    window.removeEventListener('resize', onWindowResize);
  });

  return { treeWidth, isResizingTree, minTreeWidth: MIN_TREE_WIDTH, getMaxTreeWidth, onTreeResizePointerDown, onTreeResizeKeydown };
}
