<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch, type CSSProperties } from 'vue';
import { FLOAT_LAYER_KEY } from '../context';

const props = defineProps<{ open: boolean; align?: 'left' | 'right'; up?: boolean; portal?: boolean; testid?: string }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const el = ref<HTMLElement | null>(null);
const marker = ref<HTMLElement | null>(null);
const floatLayer = inject(FLOAT_LAYER_KEY, null);
const portalTarget = computed(() => (props.portal ? (floatLayer?.value ?? null) : null));
const floatStyle = ref<CSSProperties>();

function anchorEl(): HTMLElement | null {
  if (props.portal) return marker.value?.parentElement ?? null;
  return el.value?.parentElement ?? null;
}

function onDown(e: PointerEvent) {
  const path = e.composedPath();
  if (el.value && path.includes(el.value)) return;
  const anchor = anchorEl();
  if (anchor && path.includes(anchor)) return;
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
  // Follow the anchor exactly so a sideways toolbar scroll does not detach the panel.
  const left = props.align === 'right' ? anchorRect.right - layerRect.left - width : anchorRect.left - layerRect.left;
  const top = props.up ? anchorRect.top - layerRect.top - height - gap : anchorRect.bottom - layerRect.top + gap;

  const next: CSSProperties = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    right: 'auto',
    bottom: 'auto',
    maxHeight: `${maxH}px`,
    visibility: 'visible',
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

watch(
  () => props.open,
  (o) => {
    if (outsideTimer) {
      clearTimeout(outsideTimer);
      outsideTimer = null;
    }
    if (o) {
      // Defer so the opening pointerdown does not immediately close the popover.
      outsideTimer = setTimeout(() => {
        outsideTimer = null;
        window.addEventListener('pointerdown', onDown, true);
      });
      if (props.portal) startTracking();
    } else {
      window.removeEventListener('pointerdown', onDown, true);
      stopTracking();
      floatStyle.value = undefined;
    }
  },
  { flush: 'post', immediate: true },
);
onBeforeUnmount(() => {
  if (outsideTimer) clearTimeout(outsideTimer);
  window.removeEventListener('pointerdown', onDown, true);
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
      :data-testid="testid"
      @keydown.esc="emit('close')"
    >
      <slot />
    </div>
  </Teleport>
</template>
