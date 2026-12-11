<script setup lang="ts">
import type { ElementType } from '@labelkit/core';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RenderCache } from '../canvas/cache';
import { CanvasController } from '../canvas/controller';
import { drawRuler, drawScene } from '../canvas/draw';
import { buildContextMenu } from '../canvas/menu';
import { boundsOf, unionRects } from '../editor/geometry';
import { shouldAcceptExternalDrop } from '../editor/image-source';
import { isStackScope } from '../editor/scope';
import { useEditor } from './context';
import Icon from './Icon.vue';

const RULER = 22;
const ed = useEditor();
const fontHold = computed(() => ed.fontState.status === 'ready' && ed.usesLoadingFont());
const viewport = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const rulerX = ref<HTMLCanvasElement | null>(null);
const rulerY = ref<HTMLCanvasElement | null>(null);
const textarea = ref<HTMLTextAreaElement | null>(null);
const cursor = ref('default');
const busy = ref(false);
const cache = new RenderCache(ed);
const kbInset = ref(0);
let dpr = 1;
let raf = 0;
let warnTimer: ReturnType<typeof setTimeout> | null = null;

const ctl = new CanvasController(ed, {
  requestDraw,
  setCursor: (c) => (cursor.value = c),
  toLocal: (cx, cy) => {
    const r = viewport.value!.getBoundingClientRect();
    return { x: cx - r.left, y: cy - r.top };
  },
});
defineExpose({ controller: ctl });

function requestDraw() {
  if (raf) return;
  raf = requestAnimationFrame(draw);
}

function draw() {
  raf = 0;
  const c = canvas.value;
  if (!c || !ed.view.width) return;
  const ctx = c.getContext('2d')!;
  drawScene(ctx, ed, cache, ctl.overlay, dpr);
  busy.value = ctl.gesture.kind !== 'none' && ctl.gesture.kind !== 'pending';
  const sel = ed.selectedElements.value;
  const selRect = sel.length ? unionRects(sel.map((e) => boundsOf(e, ed.container.value.origin))) : null;
  if (rulerX.value) drawRuler(rulerX.value.getContext('2d')!, ed, 'x', ed.view.width, RULER, dpr, ed.ui.unit, selRect);
  if (rulerY.value) drawRuler(rulerY.value.getContext('2d')!, ed, 'y', ed.view.height, RULER, dpr, ed.ui.unit, selRect);
  if (!ctl.overlay.dragging) {
    if (warnTimer) clearTimeout(warnTimer);
    warnTimer = setTimeout(() => ed.reportRenderWarnings(cache.warnings()), 250);
  }
}

let ro: ResizeObserver | null = null;
let firstSize = true;
function resize() {
  const v = viewport.value;
  if (!v) return;
  dpr = window.devicePixelRatio || 1;
  const w = v.clientWidth;
  const h = v.clientHeight;
  ed.view.width = w;
  ed.view.height = h;
  for (const [cv, cw, ch] of [
    [canvas.value, w, h],
    [rulerX.value, w, RULER],
    [rulerY.value, RULER, h],
  ] as const) {
    if (!cv) continue;
    cv.width = Math.round(cw * dpr);
    cv.height = Math.round(ch * dpr);
    cv.style.width = cw + 'px';
    cv.style.height = ch + 'px';
  }
  if (firstSize && w > 0) {
    firstSize = false;
    ed.fit();
  }
  requestDraw();
}

watch(
  () => [
    ed.template.value,
    ed.selection.value,
    ed.scope.value,
    ed.view.zoom,
    ed.view.panX,
    ed.view.panY,
    ed.renderVersion.value,
    ed.ui.showGrid,
    ed.ui.gridSize,
    ed.ui.touch,
    ed.ui.coarse,
    ed.ui.touchOverride,
    ed.ui.unit,
    ed.editingId.value,
    ed.fontState.status,
    ed.mode.value,
  ],
  requestDraw,
);

watch(
  () => ed.template.value.printProfile?.dpi,
  () => cache.clear(),
);

// --- Keyboard-free editing helpers -----------------------------------------

const editingEl = computed(() => {
  const id = ed.editingId.value;
  const el = id ? ed.container.value.elements.find((e) => e.id === id) : undefined;
  return el && el.type === 'text' ? el : null;
});

const editorStyle = computed(() => {
  const el = editingEl.value;
  if (!el) return {};
  void ed.view.zoom;
  void ed.view.panX;
  void ed.view.panY;
  const b = boundsOf(el, ed.container.value.origin);
  const p = ed.pageToScreen(b.x, b.y);
  const s = ed.scale;
  const fontPx = (el.props.font.size * 25.4) / 72 * s;
  return {
    left: p.x + 'px',
    top: p.y + 'px',
    width: Math.max(80, b.w * s) + 'px',
    minHeight: Math.max(28, b.h * s) + 'px',
    fontSize: Math.max(12, fontPx) + 'px',
    fontWeight: String(el.props.font.weight ?? 400),
    textAlign: (el.props.align === 'justify' ? 'left' : el.props.align ?? 'left') as 'left',
  };
});

function onEditInput(e: Event) {
  const el = editingEl.value;
  if (el) ed.setProp([el.id], ['props', 'content'], (e.target as HTMLTextAreaElement).value, '编辑文字');
}

function onEditKey(e: KeyboardEvent) {
  e.stopPropagation();
  if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
    e.preventDefault();
    ed.exitTextEdit();
  }
}

type VK = EventTarget & { overlaysContent: boolean; boundingRect: DOMRect; hide?: () => void };
const vk: VK | undefined = (navigator as Navigator & { virtualKeyboard?: VK }).virtualKeyboard;
function onGeometry() {
  if (!vk) return;
  kbInset.value = vk.boundingRect.height;
  ensureEditorVisible();
}

/** Keep the inline editor above the Windows touch keyboard (TC-10). */
function ensureEditorVisible() {
  const ta = textarea.value;
  const v = viewport.value;
  if (!ta || !v || !kbInset.value) return;
  const r = ta.getBoundingClientRect();
  const limit = window.innerHeight - kbInset.value - 12;
  if (r.bottom > limit) ed.view.panY -= r.bottom - limit;
}

watch(editingEl, async (el, old) => {
  if (el && (!old || old.id !== el.id)) {
    await nextTick();
    textarea.value?.focus();
    textarea.value?.select();
    setTimeout(ensureEditorVisible, 300);
  }
});

// --- Floating toolbar (TC-08) -------------------------------------------------

const floatPos = computed(() => {
  void ed.view.zoom;
  void ed.view.panX;
  void ed.view.panY;
  const sel = ed.selectedElements.value;
  if (!sel.length || !ed.usesTouchVisuals() || ed.readonly || ed.editingId.value || busy.value) return null;
  const u = unionRects(sel.map((e) => boundsOf(e, ed.container.value.origin)))!;
  const tl = ed.pageToScreen(u.x + u.w / 2, u.y);
  const bl = ed.pageToScreen(u.x, u.y + u.h);
  const W = 420;
  const x = Math.min(Math.max(8, tl.x - W / 2), ed.view.width - W - 8);
  const above = tl.y - 64 - 28;
  const y = above > 8 ? above : Math.min(ed.view.height - 60, bl.y + 36);
  return { left: x + 'px', top: y + 'px' };
});

function openMoreMenu(e: MouseEvent) {
  const r = viewport.value!.getBoundingClientRect();
  const items = buildContextMenu(ed, { x: 0, y: 0 });
  items.push(
    { id: 'sa', label: '', separator: true },
    { id: 'al', label: '左对齐', run: () => ed.align('left') },
    { id: 'ah', label: '水平居中', run: () => ed.align('hcenter') },
    { id: 'ar', label: '右对齐', run: () => ed.align('right') },
    { id: 'at', label: '顶对齐', run: () => ed.align('top') },
    { id: 'av', label: '垂直居中', run: () => ed.align('vcenter') },
    { id: 'ab', label: '底对齐', run: () => ed.align('bottom') },
  );
  ed.ui.menu = { x: e.clientX - r.left, y: e.clientY - r.top + 20, items };
}

// --- Drop from insert/variables panels (mouse DnD) -------------------------

function onDragOver(e: DragEvent) {
  if (e.dataTransfer && shouldAcceptExternalDrop(e.dataTransfer.types, ed.allowsImageUrl())) e.preventDefault();
}

function onDrop(e: DragEvent) {
  const raw = e.dataTransfer?.getData('application/x-labelkit');
  if (!raw) {
    if (ed.dropImageLink(e.dataTransfer?.getData('text/uri-list') ?? '', e.dataTransfer?.getData('text/plain') ?? '')) e.preventDefault();
    return;
  }
  e.preventDefault();
  const r = viewport.value!.getBoundingClientRect();
  const at = ed.screenToPage(e.clientX - r.left, e.clientY - r.top);
  const msg = JSON.parse(raw) as { kind: 'element'; type: ElementType } | { kind: 'variable'; path: string };
  if (msg.kind === 'element') ed.addElement(msg.type, at);
  else {
    const field = findField(msg.path);
    if (field) ed.bindVariable(msg.path, field, at);
  }
}

function findField(path: string) {
  const segs = path.replace(/\[\]/g, '').split('.');
  let fields = ed.effectiveVariables.value;
  let f = undefined as (typeof fields)[number] | undefined;
  for (const s of segs) {
    f = fields.find((x) => x.key === s);
    if (!f) return undefined;
    fields = f.fields ?? [];
  }
  return f;
}

function rulerDown(e: PointerEvent, axis: 'x' | 'y') {
  if (e.button !== 0) return;
  ctl.startGuideFromRuler(e, axis, e.currentTarget as Element);
}

function onKeyUpSpace(e: KeyboardEvent) {
  if (e.code === 'Space') {
    ctl.spaceDown = false;
    cursor.value = 'default';
  }
}

onMounted(() => {
  ro = new ResizeObserver(resize);
  if (viewport.value) ro.observe(viewport.value);
  resize();
  canvas.value?.addEventListener('wheel', (e) => ctl.onWheel(e), { passive: false });
  window.addEventListener('keyup', onKeyUpSpace);
  if (vk) {
    try {
      vk.overlaysContent = true;
      vk.addEventListener('geometrychange', onGeometry);
    } catch {
      /* unsupported */
    }
  }
});

onBeforeUnmount(() => {
  ro?.disconnect();
  if (raf) cancelAnimationFrame(raf);
  if (warnTimer) clearTimeout(warnTimer);
  window.removeEventListener('keyup', onKeyUpSpace);
  vk?.removeEventListener('geometrychange', onGeometry);
});
</script>

<template>
  <div class="ld-stage">
    <div class="ld-ruler-corner" :title="'单位：' + ed.ui.unit" @click="ed.ui.unit = ed.ui.unit === 'mm' ? 'inch' : ed.ui.unit === 'inch' ? 'dot' : 'mm'">{{ ed.ui.unit === 'inch' ? 'in' : ed.ui.unit }}</div>
    <canvas ref="rulerX" class="ld-ruler ld-ruler-x" data-testid="ruler-x" @pointerdown="rulerDown($event, 'x')" @pointermove="ctl.onPointerMove($event)" @pointerup="ctl.onPointerUp($event)" @pointercancel="ctl.onPointerCancel($event)"></canvas>
    <canvas ref="rulerY" class="ld-ruler ld-ruler-y" data-testid="ruler-y" @pointerdown="rulerDown($event, 'y')" @pointermove="ctl.onPointerMove($event)" @pointerup="ctl.onPointerUp($event)" @pointercancel="ctl.onPointerCancel($event)"></canvas>
    <div ref="viewport" class="ld-viewport" @dragover="onDragOver" @drop="onDrop">
      <canvas
        ref="canvas"
        class="ld-canvas"
        data-testid="canvas"
        :style="{ cursor }"
        @pointerdown="ctl.onPointerDown($event)"
        @pointermove="ctl.onPointerMove($event)"
        @pointerup="ctl.onPointerUp($event)"
        @pointercancel="ctl.onPointerCancel($event)"
        @pointerleave="ctl.onPointerLeave()"
        @contextmenu="ctl.onContextMenu($event)"
      ></canvas>
      <textarea
        v-if="editingEl"
        ref="textarea"
        class="ld-inline-editor"
        data-testid="inline-editor"
        :style="editorStyle"
        :value="editingEl.props.content"
        @input="onEditInput"
        @keydown="onEditKey"
        @blur="ed.exitTextEdit()"
      ></textarea>
      <div v-if="floatPos" class="ld-float-toolbar" :style="floatPos" data-testid="float-toolbar" @pointerdown.stop>
        <button type="button" class="ld-btn ld-icon-btn" title="左移" @click="ed.nudge(-1, 0, false)"><Icon name="left" /></button>
        <button type="button" class="ld-btn ld-icon-btn" title="上移" @click="ed.nudge(0, -1, false)"><Icon name="up" /></button>
        <button type="button" class="ld-btn ld-icon-btn" title="下移" @click="ed.nudge(0, 1, false)"><Icon name="down" /></button>
        <button type="button" class="ld-btn ld-icon-btn" title="右移" @click="ed.nudge(1, 0, false)"><Icon name="right" /></button>
        <span class="ld-sep"></span>
        <button type="button" class="ld-btn ld-icon-btn" title="复制一份" @click="ed.duplicate()"><Icon name="duplicate" /></button>
        <button type="button" class="ld-btn ld-icon-btn ld-danger" title="删除" @click="ed.deleteSelection()"><Icon name="trash" /></button>
        <button type="button" class="ld-btn ld-icon-btn" title="更多（对齐、图层、锁定…）" @click="openMoreMenu"><Icon name="more" /></button>
      </div>
      <div v-if="ed.fontState.status === 'loading'" class="ld-canvas-note">正在加载字体…</div>
      <div v-else-if="fontHold" class="ld-canvas-note">部分文字的字体仍在加载…</div>
      <div v-else-if="ed.fontState.status === 'error'" class="ld-canvas-note is-error">{{ ed.fontState.message }}</div>
      <div v-if="ed.scope.value" class="ld-scope-bar">
        <button type="button" class="ld-btn ld-btn-sm" data-testid="exit-list" @click="ed.exitScope()"><Icon name="back" :size="15" />{{ isStackScope(ed.scope.value) ? '完成纵向排列编辑' : '完成列表编辑' }}</button>
      </div>
    </div>
  </div>
</template>
