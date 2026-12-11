<script setup lang="ts">
import type { Issue } from '@labelkit/core';
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { resolveCoarseLayout, type Editor } from '../editor/editor';
import { isStackScope } from '../editor/scope';
import CanvasView from './CanvasView.vue';
import { EDITOR_KEY, FLOAT_LAYER_KEY } from './context';
import FontDialog from './FontDialog.vue';
import Icon from './Icon.vue';
import LibraryDialog from './LibraryDialog.vue';
import DataPanel from './panels/DataPanel.vue';
import InsertPanel from './panels/InsertPanel.vue';
import LayersPanel from './panels/LayersPanel.vue';
import PagePanel from './panels/PagePanel.vue';
import PropertiesPanel from './panels/PropertiesPanel.vue';
import VariablesPanel from './panels/VariablesPanel.vue';
import Popover from './controls/Popover.vue';
import PreviewDialog from './PreviewDialog.vue';
import Toolbar from './Toolbar.vue';

const props = defineProps<{ editor: Editor }>();
const ed = props.editor;
provide(EDITOR_KEY, ed);

const root = ref<HTMLDivElement | null>(null);
const floatLayer = ref<HTMLElement | null>(null);
provide(FLOAT_LAYER_KEY, floatLayer);
const canvasView = ref<InstanceType<typeof CanvasView> | null>(null);
const issues = ref<Issue[]>([]);
const issuesOpen = ref(false);
const leftCollapsed = ref(false);
const rightCollapsed = ref(false);
const coarseMq = typeof matchMedia !== 'undefined' ? matchMedia('(any-pointer: coarse)') : null;
const autoCoarse = ref(!!coarseMq?.matches);
const coarse = computed(() => resolveCoarseLayout(ed.options.layout, autoCoarse.value, ed.ui.touchOverride));
watch(coarse, (c) => (ed.ui.coarse = c), { immediate: true });
const tooSmall = ref(false);

const panels = computed(() => ed.options.features?.panels ?? {});
const leftTabs = computed(() =>
  [
    { id: 'insert', label: '插入', icon: 'shapes', show: !ed.readonly },
    { id: 'layers', label: '图层', icon: 'layers', show: panels.value.layers !== false },
    { id: 'variables', label: '变量', icon: 'variable', show: panels.value.variables !== false },
    { id: 'data', label: '数据', icon: 'data', show: panels.value.data !== false },
  ].filter((t) => t.show),
);
watch(
  leftTabs,
  (tabs) => {
    if (!tabs.some((t) => t.id === ed.ui.leftTab) && tabs.length) ed.ui.leftTab = tabs[0].id as typeof ed.ui.leftTab;
  },
  { immediate: true },
);

const errorCount = computed(() => issues.value.filter((i) => i.level === 'error').length);
const warnCount = computed(() => issues.value.length - errorCount.value);

let issueTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [ed.template.value, ed.renderWarnings.value, ed.ui.printerId, ed.effectiveVariables.value],
  () => {
    if (issueTimer) clearTimeout(issueTimer);
    issueTimer = setTimeout(() => (issues.value = ed.validate()), 400);
  },
  { immediate: true },
);

function selectIssue(i: Issue) {
  const id = i.elementId;
  if (!id) return;
  ed.focusElement(id);
  issuesOpen.value = false;
}

// --- Keyboard (ED-08, ED-03, ED-01) ----------------------------------------

let pasteHandled = false;

function isTyping(e: Event): boolean {
  const t = e.composedPath()[0] as HTMLElement | undefined;
  if (!t || !t.tagName) return false;
  return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

function onKeyDown(e: KeyboardEvent) {
  if (ed.options.features?.shortcuts === false) return;
  if (isTyping(e)) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  const ro = ed.readonly;
  const ctl = canvasView.value?.controller;
  if (e.code === 'Space' && !mod) {
    if (ctl) ctl.spaceDown = true;
    e.preventDefault();
    return;
  }
  if (mod && k === 'z' && !e.shiftKey) {
    e.preventDefault();
    ed.undo();
  } else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) {
    e.preventDefault();
    ed.redo();
  } else if (mod && k === 'c') {
    ed.copy();
  } else if (mod && k === 'x') {
    if (!ro) ed.cut();
  } else if (mod && k === 'v') {
    pasteHandled = false;
    setTimeout(() => {
      if (!pasteHandled && !ro) ed.paste();
    }, 60);
  } else if (mod && k === 'd') {
    e.preventDefault();
    if (!ro) ed.duplicate();
  } else if (mod && k === 'a') {
    e.preventDefault();
    ed.selectAll();
  } else if (mod && k === 's') {
    e.preventDefault();
    void ed.save();
  } else if (mod && (k === '=' || k === '+')) {
    e.preventDefault();
    ed.zoomStep(1);
  } else if (mod && k === '-') {
    e.preventDefault();
    ed.zoomStep(-1);
  } else if (mod && k === '0') {
    e.preventDefault();
    ed.fit();
  } else if (mod && k === '1') {
    e.preventDefault();
    ed.actualSize();
  } else if (k === 'delete' || k === 'backspace') {
    e.preventDefault();
    if (!ro) ed.deleteSelection();
  } else if (k === 'escape') {
    if (ed.ui.menu) ed.ui.menu = null;
    else if (ed.ui.notice) ed.dismissNotice();
    else if (ed.selection.value.length) ed.setSelection([]);
    else if (ed.scope.value) ed.exitScope();
  } else if (k === 'enter') {
    const sel = ed.selectedElements.value;
    if (sel.length === 1 && sel[0].type === 'text') {
      e.preventDefault();
      ed.startTextEdit(sel[0].id);
    } else if (sel.length === 1 && sel[0].type === 'list') {
      e.preventDefault();
      ed.enterList(sel[0].id);
    } else if (sel.length === 1 && sel[0].type === 'stack') {
      e.preventDefault();
      ed.enterStack(sel[0].id);
    }
  } else if (k.startsWith('arrow') && !ro) {
    e.preventDefault();
    const dx = k === 'arrowleft' ? -1 : k === 'arrowright' ? 1 : 0;
    const dy = k === 'arrowup' ? -1 : k === 'arrowdown' ? 1 : 0;
    ed.nudge(dx, dy, e.shiftKey);
  }
}

function onPaste(e: ClipboardEvent) {
  if (isTyping(e) || ed.readonly) return;
  pasteHandled = true;
  const text = e.clipboardData?.getData('text/plain');
  e.preventDefault();
  ed.paste(text || undefined);
}

function focusRoot() {
  root.value?.focus({ preventScroll: true });
}

function runMenu(item: { run?: () => void; disabled?: boolean }) {
  if (item.disabled) return;
  ed.ui.menu = null;
  item.run?.();
  focusRoot();
}

const menuStyle = computed(() => {
  const m = ed.ui.menu;
  if (!m) return {};
  const el = root.value?.querySelector('.ld-viewport') as HTMLElement | null;
  const rr = root.value?.getBoundingClientRect();
  const vr = el?.getBoundingClientRect();
  const off = rr && vr ? { x: vr.left - rr.left, y: vr.top - rr.top } : { x: 0, y: 0 };
  const W = root.value?.clientWidth ?? 1000;
  const H = root.value?.clientHeight ?? 800;
  const h = m.items.length * (coarse.value ? 44 : 32) + 12;
  const menuW = Math.max(80, Math.min(220, W - 16));
  const menuH = Math.min(h, Math.max(80, H - 16));
  return {
    left: Math.max(8, Math.min(W - menuW - 8, m.x + off.x)) + 'px',
    top: Math.max(8, Math.min(H - menuH - 8, m.y + off.y)) + 'px',
    maxWidth: menuW + 'px',
    maxHeight: menuH + 'px',
  };
});

let toastTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => ed.ui.toast?.at,
  () => {
    if (toastTimer) clearTimeout(toastTimer);
    if (ed.ui.toast) toastTimer = setTimeout(() => (ed.ui.toast = null), ed.ui.toast.kind === 'error' ? 6000 : 3000);
  },
);

function onMenuDown(e: PointerEvent) {
  if (!ed.ui.menu) return;
  const m = root.value?.querySelector('.ld-context-menu');
  if (m && e.composedPath().includes(m)) return;
  ed.ui.menu = null;
}

let ro: ResizeObserver | null = null;
const onMq = () => (autoCoarse.value = !!coarseMq?.matches);
onMounted(() => {
  coarseMq?.addEventListener('change', onMq);
  window.addEventListener('pointerdown', onMenuDown, true);
  ro = new ResizeObserver(() => {
    const r = root.value;
    if (r) tooSmall.value = r.clientWidth < 1180 || r.clientHeight < 560;
  });
  if (root.value) ro.observe(root.value);
  // Async so callers can subscribe right after create()/mount() returns.
  queueMicrotask(() => ed.events.emit('ready', { template: ed.template.value }));
});
onBeforeUnmount(() => {
  coarseMq?.removeEventListener('change', onMq);
  window.removeEventListener('pointerdown', onMenuDown, true);
  ro?.disconnect();
  if (issueTimer) clearTimeout(issueTimer);
  if (toastTimer) clearTimeout(toastTimer);
});

const selCount = computed(() => ed.selection.value.length);
const fontProblems = computed(() => ed.fontReport.value.problems.length + ed.fontFaces.value.filter((f) => f.status === 'mismatch').length);
const fontBusy = computed(() => ed.fontState.status === 'loading' || ed.usesLoadingFont());
const showFonts = computed(() => panels.value.fonts !== false);
const pageInfo = computed(() => `${ed.template.value.page.width} × ${ed.template.value.page.height} mm · ${ed.template.value.printProfile?.dpi ?? 203} DPI`);
</script>

<template>
  <div
    ref="root"
    class="ld-root"
    :class="{ 'ld-coarse': coarse, 'ld-touch': ed.ui.touch, 'ld-readonly': ed.readonly, 'ld-left-collapsed': leftCollapsed, 'ld-right-collapsed': rightCollapsed }"
    tabindex="-1"
    data-testid="designer"
    @keydown="onKeyDown"
    @paste="onPaste"
    @pointerdown.capture="($event.target as HTMLElement).closest?.('input,textarea,select') ? undefined : focusRoot()"
  >
    <Toolbar />
    <div class="ld-main">
      <aside class="ld-left" :aria-hidden="leftCollapsed">
        <nav class="ld-tabs" role="tablist">
          <button
            v-for="t in leftTabs"
            :key="t.id"
            type="button"
            role="tab"
            class="ld-tab"
            :class="{ 'is-active': ed.ui.leftTab === t.id }"
            :aria-selected="ed.ui.leftTab === t.id"
            :data-testid="'tab-' + t.id"
            @click="ed.ui.leftTab = t.id as typeof ed.ui.leftTab"
          >
            <Icon :name="t.icon" :size="16" />
            <span>{{ t.label }}</span>
          </button>
        </nav>
        <div class="ld-panel">
          <InsertPanel v-if="ed.ui.leftTab === 'insert'" />
          <LayersPanel v-else-if="ed.ui.leftTab === 'layers'" />
          <VariablesPanel v-else-if="ed.ui.leftTab === 'variables'" />
          <DataPanel v-else-if="ed.ui.leftTab === 'data'" />
        </div>
      </aside>
      <button type="button" class="ld-collapse ld-collapse-left" :title="leftCollapsed ? '展开左侧面板' : '收起左侧面板'" @click="leftCollapsed = !leftCollapsed">
        <Icon :name="leftCollapsed ? 'right' : 'left'" :size="14" />
      </button>
      <section class="ld-center">
        <CanvasView ref="canvasView" />
      </section>
      <button type="button" class="ld-collapse ld-collapse-right" :title="rightCollapsed ? '展开右侧面板' : '收起右侧面板'" @click="rightCollapsed = !rightCollapsed">
        <Icon :name="rightCollapsed ? 'left' : 'right'" :size="14" />
      </button>
      <aside class="ld-right" :aria-hidden="rightCollapsed">
        <nav class="ld-tabs" role="tablist">
          <button type="button" role="tab" class="ld-tab" :class="{ 'is-active': ed.ui.rightTab === 'props' }" data-testid="tab-props" @click="ed.ui.rightTab = 'props'"><span>元素属性</span></button>
          <button type="button" role="tab" class="ld-tab" :class="{ 'is-active': ed.ui.rightTab === 'page' }" data-testid="tab-page" @click="ed.ui.rightTab = 'page'"><span>标签设置</span></button>
        </nav>
        <div class="ld-panel">
          <PropertiesPanel v-if="ed.ui.rightTab === 'props' && selCount" />
          <div v-else-if="ed.ui.rightTab === 'props'" class="ld-panel-body">
            <p class="ld-empty">未选中元素。点击画布上的元素编辑属性，或切换到「标签设置」。</p>
          </div>
          <PagePanel v-else />
        </div>
      </aside>
    </div>
    <footer class="ld-status">
      <span>{{ pageInfo }}</span>
      <span v-if="ed.scope.value" class="ld-badge t-list">{{ isStackScope(ed.scope.value) ? '纵向排列编辑中' : '列表编辑中' }}</span>
      <span>{{ selCount ? `已选 ${selCount} 个` : '' }}</span>
      <span class="ld-tb-spacer"></span>
      <button
        v-if="showFonts"
        type="button"
        class="ld-btn ld-btn-sm ld-btn-ghost"
        :class="{ 'is-error': ed.fontState.status === 'error', 'is-warn': ed.fontState.status !== 'error' && fontProblems }"
        data-testid="font-status"
        title="字体管理"
        @click="ed.ui.fontsOpen = true"
      >
        <Icon name="font" :size="14" />{{ fontBusy ? '字体加载中…' : ed.fontState.status === 'error' ? ed.fontState.message : fontProblems ? `字体：${fontProblems} 个问题` : '字体正常' }}
      </button>
      <span v-else-if="ed.fontState.message" :class="{ 'ld-error': ed.fontState.status === 'error' }">{{ ed.fontState.message }}</span>
      <span class="ld-anchor">
        <button type="button" class="ld-btn ld-btn-sm" data-testid="issues" :class="{ 'is-error': errorCount, 'is-warn': !errorCount && warnCount }" @click="issuesOpen = !issuesOpen">
          <Icon :name="issues.length ? 'warn' : 'check'" :size="14" />{{ issues.length ? `${errorCount} 错误 · ${warnCount} 警告` : '校验通过' }}
        </button>
        <Popover :open="issuesOpen" align="right" up portal extra-class="ld-issues-pop" testid="pop-issues" @close="issuesOpen = false">
          <ul class="ld-issues">
            <li v-for="(i, n) in issues" :key="n" :class="{ 'is-error': i.level === 'error' }" @click="selectIssue(i)"><Icon name="warn" :size="14" />{{ i.elementId ? i.elementId + '：' : '' }}{{ i.message }}</li>
            <li v-if="!issues.length" class="is-ok"><Icon name="check" :size="14" />没有问题</li>
          </ul>
        </Popover>
      </span>
      <span :class="{ 'ld-dirty': ed.dirty.value }">{{ ed.dirty.value ? '● 未保存' : '已保存' }}</span>
      <span>{{ Math.round(ed.view.zoom * 100) }}%</span>
    </footer>

    <div v-if="ed.ui.menu" class="ld-context-menu" role="menu" :style="menuStyle" data-testid="context-menu">
      <template v-for="it in ed.ui.menu.items" :key="it.id">
        <div v-if="it.separator" class="ld-menu-sep"></div>
        <button v-else type="button" role="menuitem" class="ld-menu-item" :class="{ 'is-danger': it.danger }" :disabled="it.disabled" :data-testid="'menu-' + it.id" @click="runMenu(it)">
          <span>{{ it.label }}</span>
          <kbd v-if="it.shortcut && !coarse">{{ it.shortcut }}</kbd>
        </button>
      </template>
    </div>

    <PreviewDialog v-if="ed.ui.previewOpen || ed.mode.value === 'preview'" />
    <LibraryDialog v-if="ed.ui.libraryOpen" />
    <FontDialog v-if="ed.ui.fontsOpen" />

    <div v-if="ed.ui.dialog" class="ld-modal-backdrop" @click.self="ed.closeDialog(ed.ui.dialog.actions?.length ? 'cancel' : 'ok')">
      <div class="ld-modal ld-dialog" role="alertdialog" data-testid="dialog">
        <header class="ld-modal-head"><strong>{{ ed.ui.dialog.title }}</strong></header>
        <div class="ld-dialog-body">
          <p>{{ ed.ui.dialog.message }}</p>
          <ul v-if="ed.ui.dialog.details?.length" class="ld-issues">
            <li v-for="(d, i) in ed.ui.dialog.details" :key="i">{{ d }}</li>
          </ul>
        </div>
        <footer class="ld-modal-foot">
          <template v-if="ed.ui.dialog.actions?.length">
            <button v-for="a in ed.ui.dialog.actions" :key="a.id" type="button" class="ld-btn" :class="{ 'ld-primary': a.primary }" :data-testid="'dialog-' + a.id" @click="ed.closeDialog(a.id)">{{ a.label }}</button>
          </template>
          <button v-else type="button" class="ld-btn ld-primary" data-testid="dialog-ok" @click="ed.closeDialog()">知道了</button>
        </footer>
      </div>
    </div>

    <div class="ld-overlay-stack">
      <!-- Do not autofocus: the close button stays in the tab order, but the notice must not move focus. -->
      <div v-if="ed.ui.notice" class="ld-toast ld-notice" role="status" data-testid="notice">
        <p class="ld-notice-text">{{ ed.ui.notice.message }}</p>
        <button type="button" class="ld-btn ld-btn-sm" data-testid="notice-dismiss" aria-label="关闭预览提示" @click="ed.dismissNotice()" @keydown.enter.stop @keydown.space.stop>关闭</button>
      </div>
      <div v-if="ed.ui.toast" class="ld-toast" :class="{ 'is-error': ed.ui.toast.kind === 'error' }" role="status" data-testid="toast">{{ ed.ui.toast.message }}</div>
    </div>
    <div v-if="tooSmall" class="ld-small-note">窗口小于 1280×720，部分面板可能显示不全</div>
    <div ref="floatLayer" class="ld-float-layer"></div>
  </div>
</template>
