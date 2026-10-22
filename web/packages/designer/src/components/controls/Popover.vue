<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps<{ open: boolean; align?: 'left' | 'right'; up?: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const el = ref<HTMLElement | null>(null);

function onDown(e: PointerEvent) {
  const anchor = el.value?.parentElement;
  if (anchor && e.composedPath().includes(anchor)) return;
  emit('close');
}

watch(
  () => props.open,
  (o) => {
    if (o) setTimeout(() => window.addEventListener('pointerdown', onDown, true));
    else window.removeEventListener('pointerdown', onDown, true);
  },
  { immediate: true },
);
onBeforeUnmount(() => window.removeEventListener('pointerdown', onDown, true));
</script>

<template>
  <div v-if="open" ref="el" class="ld-popover" :class="[align === 'right' ? 'is-right' : 'is-left', up ? 'is-up' : '']" @keydown.esc="emit('close')">
    <slot />
  </div>
</template>
