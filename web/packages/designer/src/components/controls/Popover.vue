<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { FLOAT_LAYER_KEY } from '../context';

const props = defineProps<{ open: boolean; align?: 'left' | 'right'; up?: boolean; portal?: boolean; testid?: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const el = ref<HTMLElement | null>(null);
const marker = ref<HTMLElement | null>(null);
const floatLayer = inject(FLOAT_LAYER_KEY, null);
const portalTarget = computed(() => (props.portal ? (floatLayer?.value ?? null) : null));
const floatStyle = ref<{ top: string; left: string; right: string; bottom: string; maxHeight: string; visibility: 'visible' }>();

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

function place() {
  const pop = el.value;
  const layer = floatLayer?.value ?? null;
  const anchor = marker.value?.parentElement;
  if (!pop || !layer || !anchor) return;
  const layerRect = layer.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  if (layerRect.width < 1 || layerRect.height < 1) return;

  const gap = 6;
  const margin = 8;
  const below = layerRect.bottom - anchorRect.bottom - gap - margin;
  const above = anchorRect.top - layerRect.top - gap - margin;
  const cap = Math.floor(window.innerHeight * 0.7);
  const maxH = Math.max(80, Math.min(cap, Math.floor(props.up ? above : below)));

  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  // Stay with the button, but keep the panel inside .ld-root. That root is
  // overflow:hidden, so a toolbar scroll that follows the button off-screen
  // would clip the panel the same way the toolbar used to.
  let left = props.align === 'right' ? anchorRect.right - layerRect.left - width : anchorRect.left - layerRect.left;
  const maxLeft = layerRect.width - width - margin;
  left = maxLeft < margin ? margin : Math.min(Math.max(left, margin), maxLeft);
  const top = props.up ? anchorRect.top - layerRect.top - height - gap : anchorRect.bottom - layerRect.top + gap;

  const next = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    right: 'auto',
    bottom: 'auto',
    maxHeight: `${maxH}px`,
    visibility: 'visible' as const,
  };
  const prev = floatStyle.value;
  if (
    prev &&
    prev.top === next.top &&
    prev.left === next.left &&
    prev.right === next.right &&
    prev.bottom === next.bottom &&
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
      :class="[align === 'right' ? 'is-right' : 'is-left', up ? 'is-up' : '', portalTarget ? 'is-floating' : '']"
      :style="portalTarget ? floatStyle : undefined"
      :tabindex="portalTarget ? -1 : undefined"
      :data-testid="testid"
      @keydown.esc="emit('close')"
    >
      <slot />
    </div>
  </Teleport>
</template>
