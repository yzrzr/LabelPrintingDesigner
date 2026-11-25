<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { FLOAT_LAYER_KEY } from '../context';
import { placePopover } from './popover-place';

const props = defineProps<{ open: boolean; align?: 'left' | 'right'; up?: boolean; portal?: boolean; testid?: string; extraClass?: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const el = ref<HTMLElement | null>(null);
const marker = ref<HTMLElement | null>(null);
const floatLayer = inject(FLOAT_LAYER_KEY, null);
const portalTarget = computed(() => (props.portal ? (floatLayer?.value ?? null) : null));
const floatStyle = ref<{ top: string; left: string; right: string; bottom: string; maxWidth: string; maxHeight: string; visibility: 'visible' }>();
const openedUp = ref(false);

function anchorEl(): HTMLElement | null {
  if (props.portal) return marker.value?.parentElement ?? null;
  return el.value?.parentElement ?? null;
}

function opener(): HTMLElement | null {
  return anchorEl()?.querySelector('button') ?? null;
}

function activeEl(): Element | null {
  const root = el.value?.getRootNode();
  if (root instanceof ShadowRoot) return root.activeElement;
  return document.activeElement;
}

function focusIsInside(): boolean {
  const pop = el.value;
  const active = activeEl();
  return !!pop && !!active && (active === pop || pop.contains(active));
}

let returnFocus = false;
let restoreTo: HTMLElement | null = null;

function onDown(e: PointerEvent) {
  const path = e.composedPath();
  if (el.value && path.includes(el.value)) {
    // Selecting an item moves focus to the designer root before the click closes us.
    returnFocus = true;
    return;
  }
  const anchor = anchorEl();
  if (anchor && path.includes(anchor)) return;
  emit('close');
}

function onKey(e: KeyboardEvent) {
  if (!props.open || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  returnFocus = true;
  emit('close');
}

/** Ancestors, crossing the shadow root so a scrolled host page is included. */
function chainFrom(start: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  let node: Node | null = start;
  while (node instanceof HTMLElement) {
    out.push(node);
    if (node.parentElement) node = node.parentElement;
    else {
      const root = node.getRootNode();
      node = root instanceof ShadowRoot ? root.host : null;
    }
  }
  return out;
}

let outsideTimer: ReturnType<typeof setTimeout> | null = null;
let focusTimer: ReturnType<typeof setTimeout> | null = null;
let resizeObs: ResizeObserver | null = null;
let scrollTargets: HTMLElement[] = [];
let preferredWidth = 0;
let placeTries = 0;

function place() {
  const pop = el.value;
  const layer = floatLayer?.value ?? null;
  const anchor = marker.value?.parentElement;
  if (!pop || !layer || !anchor) return;
  const layerRect = layer.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  // offsetWidth is the stylesheet width until max-width clamps it. Remember the
  // unconstrained size so a later resize can grow back up to it.
  if (!pop.style.maxWidth && pop.offsetWidth > 0) preferredWidth = pop.offsetWidth;
  if (preferredWidth < 1) {
    if (placeTries++ < 8) requestAnimationFrame(() => { if (props.open) place(); });
    return;
  }
  const placed = placePopover({
    layer: { left: layerRect.left, top: layerRect.top, right: layerRect.right, bottom: layerRect.bottom, width: layerRect.width, height: layerRect.height },
    anchor: { left: anchorRect.left, top: anchorRect.top, right: anchorRect.right, bottom: anchorRect.bottom },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    preferredWidth,
    align: props.align ?? 'left',
    preferUp: !!props.up,
  });
  if (!placed) return;
  openedUp.value = placed.up;
  const next = {
    top: placed.top,
    left: placed.left,
    right: placed.right,
    bottom: placed.bottom,
    maxWidth: placed.maxWidth,
    maxHeight: placed.maxHeight,
    visibility: 'visible' as const,
  };
  const prev = floatStyle.value;
  if (
    prev &&
    prev.top === next.top &&
    prev.left === next.left &&
    prev.right === next.right &&
    prev.bottom === next.bottom &&
    prev.maxWidth === next.maxWidth &&
    prev.maxHeight === next.maxHeight &&
    prev.visibility === next.visibility
  ) {
    return;
  }
  floatStyle.value = next;
}

function startTracking() {
  stopTracking();
  const pop = el.value;
  const anchor = anchorEl();
  if (!pop || !anchor) return;
  resizeObs = new ResizeObserver(() => place());
  resizeObs.observe(pop);
  if (floatLayer?.value) resizeObs.observe(floatLayer.value);
  scrollTargets = chainFrom(anchor);
  for (const node of scrollTargets) node.addEventListener('scroll', place, { passive: true });
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
  place();
}

function stopTracking() {
  resizeObs?.disconnect();
  resizeObs = null;
  for (const node of scrollTargets) node.removeEventListener('scroll', place);
  scrollTargets = [];
  window.removeEventListener('resize', place);
  window.removeEventListener('scroll', place, true);
  preferredWidth = 0;
  placeTries = 0;
}

function focusInside() {
  if (focusTimer) clearTimeout(focusTimer);
  // After the opening keyup, so Enter does not activate the first menu item.
  focusTimer = setTimeout(() => {
    focusTimer = null;
    if (!props.open) return;
    const pop = el.value;
    if (!pop) return;
    pop.focus({ preventScroll: true });
  });
}

// Capture whether to restore focus before the panel is removed from the DOM.
watch(
  () => props.open,
  (o) => {
    if (o || !props.portal) return;
    restoreTo = returnFocus || focusIsInside() ? opener() : null;
    returnFocus = false;
  },
  { flush: 'pre' },
);

watch(
  () => props.open,
  (o) => {
    if (outsideTimer) {
      clearTimeout(outsideTimer);
      outsideTimer = null;
    }
    if (focusTimer) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
    if (o) {
      returnFocus = false;
      // Defer so the opening pointerdown does not immediately close the popover.
      outsideTimer = setTimeout(() => {
        outsideTimer = null;
        window.addEventListener('pointerdown', onDown, true);
      });
      if (props.portal) {
        window.addEventListener('keydown', onKey, true);
        startTracking();
        focusInside();
      }
    } else {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      stopTracking();
      floatStyle.value = undefined;
      openedUp.value = false;
      const back = restoreTo;
      restoreTo = null;
      if (back?.isConnected) back.focus({ preventScroll: true });
    }
  },
  { flush: 'post', immediate: true },
);

onBeforeUnmount(() => {
  if (outsideTimer) clearTimeout(outsideTimer);
  if (focusTimer) clearTimeout(focusTimer);
  window.removeEventListener('pointerdown', onDown, true);
  window.removeEventListener('keydown', onKey, true);
  stopTracking();
});
</script>

<template>
  <span v-if="portal" ref="marker" hidden></span>
  <Teleport :to="portalTarget || 'body'" :disabled="!portalTarget">
    <div
      v-if="open"
      ref="el"
      class="ld-popover"
      :class="[align === 'right' ? 'is-right' : 'is-left', (portalTarget ? openedUp : up) ? 'is-up' : '', portalTarget ? 'is-floating' : '', extraClass]"
      :style="portalTarget ? floatStyle : undefined"
      :tabindex="portalTarget ? -1 : undefined"
      :data-testid="testid"
      @keydown.esc="emit('close')"
    >
      <slot />
    </div>
  </Teleport>
</template>
