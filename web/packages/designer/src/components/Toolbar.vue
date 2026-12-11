<script setup lang="ts">
import { MAX_TEMPLATE_BYTES, type SizePreset } from '@labelkit/core';
import { computed, ref } from 'vue';
import { canGroupIntoStack } from '../canvas/menu';
import { downloadBlob, pickFile, safeFileName } from '../editor/browser';
import { MAX_ZOOM, MIN_ZOOM } from '../editor/editor';
import { useEditor } from './context';
import NumField from './controls/NumField.vue';
import Popover from './controls/Popover.vue';
import Icon from './Icon.vue';

const ed = useEditor();
const newOpen = ref(false);
const alignOpen = ref(false);
const custom = ref({ width: 60, height: 40 });
const ro = computed(() => ed.readonly);
const canCreate = computed(() => ed.options.features?.allowCreate !== false);
const zoomPct = computed(() => Math.round(ed.view.zoom * 100));

function confirmDiscard(): boolean {
  return !ed.dirty.value || window.confirm('当前模板有未保存的修改，确定要继续吗？');
}

function newFrom(p: SizePreset | { width: number; height: number }) {
  if (!confirmDiscard()) return;
  newOpen.value = false;
  ed.newTemplate(p);
}

async function doImport() {
  const f = await pickFile('.json,.label.json,application/json');
  if (!f) return;
  if (f.size > MAX_TEMPLATE_BYTES) {
    ed.toast('模板文件超过 16 MB 上限', 'error');
    return;
  }
  if (!confirmDiscard()) return;
  await ed.importJson(await f.text());
}

async function exportJson() {
  try {
    await ed.whenOutputFonts();
  } catch (e) {
    ed.toast(e instanceof Error ? e.message : String(e), 'error');
    return;
  }
  const t = ed.exportTemplate();
  downloadBlob(new Blob([JSON.stringify(t, null, 2)], { type: 'application/json' }), `${safeFileName(t.meta?.name ?? 'label')}.label.json`);
  ed.events.emit('export', { kind: 'template', template: t });
}

async function exportBundle() {
  try {
    await ed.whenOutputFonts();
  } catch (e) {
    ed.toast(e instanceof Error ? e.message : String(e), 'error');
    return;
  }
  const bytes = ed.exportTestBundle();
  const name = safeFileName(ed.template.value.meta?.name ?? 'label');
  downloadBlob(new Blob([bytes as BlobPart], { type: 'application/zip' }), `${name}.test-bundle.zip`);
}

function zoomInput(v: number | undefined) {
  if (v) ed.zoomAt(v / 100);
}

const showSave = computed(() => ed.options.features?.save !== false);
const sel = computed(() => ed.selection.value.length);
const canGroup = computed(() => canGroupIntoStack(ed));
const showTouchToggle = computed(() => ed.options.layout !== 'touch' && ed.options.layout !== 'desktop');
const touchTitle = computed(() =>
  ed.ui.coarse
    ? '触屏模式：开。大按钮、圆形手柄和浮动工具栏。点击关闭'
    : '触屏模式：关。桌面布局和方形手柄；手指仍用更大的点选范围。点击开启',
);

function toggleTouch() {
  const next = !ed.ui.coarse;
  ed.ui.touchOverride = next;
  ed.ui.coarse = next;
  if (!next) ed.ui.touch = false;
}
</script>

<template>
  <header class="ld-toolbar" role="toolbar" aria-label="设计器工具栏">
    <div class="ld-tb-group">
      <span class="ld-anchor">
        <button v-if="canCreate && !ro" type="button" class="ld-btn" data-testid="btn-new" @click="newOpen = !newOpen"><Icon name="file" /><span>新建</span></button>
        <Popover :open="newOpen" portal testid="pop-new" @close="newOpen = false">
          <div class="ld-pop-title">标签尺寸{{ ed.printer.value ? `（${ed.printer.value.name} 可用）` : '' }}</div>
          <div class="ld-preset-grid">
            <button v-for="p in ed.filteredPresets.value" :key="p.id" type="button" class="ld-btn ld-preset" :data-testid="'preset-' + p.id" @click="newFrom(p)">
              <span class="ld-preset-shape" :style="{ width: p.width / 2.2 + 'px', height: p.height / 2.2 + 'px' }"></span>
              <span>{{ p.name }}</span>
            </button>
          </div>
          <div class="ld-pop-title">自定义</div>
          <div class="ld-row">
            <NumField v-model="custom.width" kind="len" :min="5" :max="500" :step="1" label="宽" />
            <NumField v-model="custom.height" kind="len" :min="5" :max="1000" :step="1" label="高" />
          </div>
          <button type="button" class="ld-btn ld-primary ld-block" data-testid="btn-new-custom" @click="newFrom({ width: custom.width, height: custom.height })">新建 {{ custom.width }}×{{ custom.height }} mm</button>
        </Popover>
      </span>
      <button v-if="ed.library.enabled" type="button" class="ld-btn" data-testid="btn-library" title="模板库：预设模板与我的模板" @click="ed.ui.libraryOpen = true"><Icon name="library" /><span class="ld-tb-label">模板库</span></button>
      <button v-if="!ro" type="button" class="ld-btn" data-testid="btn-import" title="导入模板 JSON 或测试包" @click="doImport"><Icon name="import" /><span class="ld-tb-label">导入</span></button>
      <button type="button" class="ld-btn" data-testid="btn-export" title="导出模板 JSON" @click="exportJson"><Icon name="export" /><span class="ld-tb-label">导出 JSON</span></button>
      <button type="button" class="ld-btn" data-testid="btn-bundle" title="模板 JSON + 当前测试数据，供 labelprint 命令行渲染/打印" @click="exportBundle"><Icon name="package" /><span class="ld-tb-label">测试包</span></button>
      <button v-if="showSave && !ro" type="button" class="ld-btn" :class="{ 'is-dirty': ed.dirty.value }" data-testid="btn-save" title="保存（Ctrl+S）" @click="ed.save()"><Icon name="save" /><span>保存</span></button>
    </div>
    <div v-if="!ro" class="ld-tb-group">
      <button type="button" class="ld-btn ld-icon-btn" data-testid="btn-undo" title="撤销（Ctrl+Z）" :disabled="!ed.canUndo.value" @click="ed.undo()"><Icon name="undo" /></button>
      <button type="button" class="ld-btn ld-icon-btn" data-testid="btn-redo" title="重做（Ctrl+Y）" :disabled="!ed.canRedo.value" @click="ed.redo()"><Icon name="redo" /></button>
    </div>
    <div v-if="!ro" class="ld-tb-group">
      <span class="ld-anchor">
        <button type="button" class="ld-btn" data-testid="btn-align" title="对齐与分布" :disabled="!sel" @click="alignOpen = !alignOpen"><Icon name="alignLeft" /><span class="ld-tb-label">对齐</span></button>
        <Popover :open="alignOpen" portal testid="pop-align" @close="alignOpen = false">
          <div class="ld-pop-title">对齐到</div>
          <div class="ld-seg">
            <button v-for="o in [{ v: 'auto', l: '自动' }, { v: 'page', l: '标签' }, { v: 'selection', l: '所选' }] as const" :key="o.v" type="button" class="ld-seg-btn" :class="{ 'is-active': ed.ui.alignTo === o.v }" @click="ed.ui.alignTo = o.v">{{ o.l }}</button>
          </div>
          <div class="ld-icon-grid">
            <button type="button" class="ld-btn ld-icon-btn" title="左对齐" data-testid="align-left" @click="ed.align('left')"><Icon name="alignLeft" /></button>
            <button type="button" class="ld-btn ld-icon-btn" title="水平居中" data-testid="align-hcenter" @click="ed.align('hcenter')"><Icon name="alignHCenter" /></button>
            <button type="button" class="ld-btn ld-icon-btn" title="右对齐" @click="ed.align('right')"><Icon name="alignRight" /></button>
            <button type="button" class="ld-btn ld-icon-btn" title="顶对齐" @click="ed.align('top')"><Icon name="alignTop" /></button>
            <button type="button" class="ld-btn ld-icon-btn" title="垂直居中" @click="ed.align('vcenter')"><Icon name="alignVCenter" /></button>
            <button type="button" class="ld-btn ld-icon-btn" title="底对齐" @click="ed.align('bottom')"><Icon name="alignBottom" /></button>
            <button type="button" class="ld-btn ld-icon-btn" title="水平等间距" @click="ed.distribute('x')"><Icon name="distH" /></button>
            <button type="button" class="ld-btn ld-icon-btn" title="垂直等间距" @click="ed.distribute('y')"><Icon name="distV" /></button>
          </div>
          <div class="ld-row">
            <button type="button" class="ld-btn ld-block" @click="ed.sameSize('width')">等宽</button>
            <button type="button" class="ld-btn ld-block" @click="ed.sameSize('height')">等高</button>
          </div>
        </Popover>
      </span>
      <button type="button" class="ld-btn" data-testid="btn-group-stack" title="把选中的元素组成纵向排列" :disabled="!canGroup" @click="ed.groupIntoStack(ed.selection.value)"><Icon name="list" /><span class="ld-tb-label">组成纵向排列</span></button>
      <button type="button" class="ld-btn ld-icon-btn" :class="{ 'is-active': ed.ui.showGrid }" title="显示网格" data-testid="btn-grid" @click="ed.ui.showGrid = !ed.ui.showGrid"><Icon name="grid" /></button>
      <button type="button" class="ld-btn ld-icon-btn" :class="{ 'is-active': ed.ui.snap }" title="吸附（按住 Alt 临时关闭）" data-testid="btn-snap" @click="ed.ui.snap = !ed.ui.snap"><Icon name="magnet" /></button>
      <button type="button" class="ld-btn ld-icon-btn" :class="{ 'is-active': ed.ui.multiSelect }" title="多选模式：轻点逐个加入/移出选择" data-testid="btn-multi" @click="ed.ui.multiSelect = !ed.ui.multiSelect"><Icon name="multi" /></button>
    </div>
    <div class="ld-tb-group">
      <button type="button" class="ld-btn ld-icon-btn" title="缩小" data-testid="btn-zoom-out" :disabled="ed.view.zoom <= MIN_ZOOM" @click="ed.zoomStep(-1)"><Icon name="zoomOut" /></button>
      <NumField class="ld-zoom" :model-value="zoomPct" :min="10" :max="800" suffix="%" :step="10" :decimals="0" testid="zoom-input" @update:model-value="zoomInput" />
      <button type="button" class="ld-btn ld-icon-btn" title="放大" data-testid="btn-zoom-in" :disabled="ed.view.zoom >= MAX_ZOOM" @click="ed.zoomStep(1)"><Icon name="zoomIn" /></button>
      <button type="button" class="ld-btn ld-icon-btn" title="适应窗口（Ctrl+0）" data-testid="btn-fit" @click="ed.fit()"><Icon name="fit" /></button>
      <button type="button" class="ld-btn" title="实际大小（Ctrl+1）" @click="ed.actualSize()">1:1</button>
    </div>
    <div class="ld-tb-spacer"></div>
    <div class="ld-tb-group">
      <button
        v-if="showTouchToggle"
        type="button"
        class="ld-btn"
        :class="{ 'is-active': ed.ui.coarse }"
        data-testid="btn-touch"
        :aria-pressed="ed.ui.coarse ? 'true' : 'false'"
        :title="touchTitle"
        @click="toggleTouch"
      >
        <Icon name="hand" /><span class="ld-tb-label">触屏</span>
      </button>
      <button v-if="ed.options.features?.panels?.fonts !== false" type="button" class="ld-btn" data-testid="btn-fonts" title="字体管理" @click="ed.ui.fontsOpen = true"><Icon name="font" /><span class="ld-tb-label">字体</span></button>
      <button type="button" class="ld-btn ld-primary" data-testid="btn-preview" @click="ed.ui.previewOpen = true"><Icon name="preview" /><span>预览</span></button>
    </div>
  </header>
</template>
