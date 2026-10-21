<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ name: string; size?: number }>();

// 24×24 stroke icons (drawn for this project).
const PATHS: Record<string, string> = {
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'm15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  barcode: 'M4 5v14M7 5v14M10 5v14M13 5v14M15 5v14M18 5v14M20 5v14',
  qrcode: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2',
  line: 'M4 20 20 4',
  rect: 'M4 6h16v12H4z',
  list: 'M4 5h16v4H4zM4 11h16M4 15h16M4 19h16',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M8 11h6M11 8v6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4M8 11h6',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  grid: 'M4 4h16v16H4zM4 9.3h16M4 14.6h16M9.3 4v16M14.6 4v16',
  magnet: 'M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4zM6 8h4M14 8h4',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M3 3l18 18M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.9M6.6 6.6C3.8 8.3 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  unlock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 7.5-2',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  duplicate: 'M8 8h12v12H8zM4 16V4h12M14 11v6M11 14h6',
  alignLeft: 'M4 3v18M8 7h12v4H8zM8 14h7v4H8z',
  alignHCenter: 'M12 3v18M6 7h12v4H6zM8.5 14h7v4h-7z',
  alignRight: 'M20 3v18M4 7h12v4H4zM9 14h7v4H9z',
  alignTop: 'M3 4h18M7 8h4v12H7zM14 8h4v7h-4z',
  alignVCenter: 'M3 12h18M7 6h4v12H7zM14 8.5h4v7h-4z',
  alignBottom: 'M3 20h18M7 4h4v12H7zM14 9h4v7h-4z',
  distH: 'M4 4v16M20 4v16M9 8h6v8H9z',
  distV: 'M4 4h16M4 20h16M8 9h8v6H8z',
  preview: 'M3 5h18v12H3zM8 21h8M12 17v4M8 10l3 2-3 2z',
  import: 'M12 3v12M7 10l5 5 5-5M4 17v3h16v-3',
  export: 'M12 15V3M7 8l5-5 5 5M4 17v3h16v-3',
  package: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
  save: 'M5 4h11l4 4v12H5zM8 4v5h7V4M8 20v-6h8v6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  rotate: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  close: 'M6 6l12 12M18 6 6 18',
  file: 'M6 3h9l4 4v14H6zM14 3v5h5',
  variable: 'M8 4c-3 0-3 2-3 4s-1 4-2 4c1 0 2 2 2 4s0 4 3 4M16 4c3 0 3 2 3 4s1 4 2 4c-1 0-2 2-2 4s0 4-3 4',
  data: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  shapes: 'M4 4h7v7H4zM17.5 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM4 20l3.5-6 3.5 6zM14 14h7v7h-7z',
  warn: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  check: 'M5 12l5 5 9-10',
  back: 'M19 12H5M11 6l-6 6 6 6',
  page: 'M5 3h14v18H5zM8 7h8M8 11h8M8 15h5',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V12M14 11.5V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L3 14a1.5 1.5 0 0 1 2.5-1.7L8 15',
  select: 'M5 3l14 8-6 2-2 6z',
  multi: 'M4 4h10v10H4zM10 10h10v10H10z',
  library: 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l3.5-1 2.5 15.5-3.5 1z',
  font: 'M4 20 10 4h1l6 16M6.5 14h8M17 20h4',
};

const d = computed(() => PATHS[props.name] ?? PATHS.more);
</script>

<template>
  <svg class="ld-icon" :width="size ?? 18" :height="size ?? 18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="d" />
  </svg>
</template>
