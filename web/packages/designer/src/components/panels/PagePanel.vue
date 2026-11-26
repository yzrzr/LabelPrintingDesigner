<script setup lang="ts">
import { mmToDots } from '@labelkit/core';
import { computed } from 'vue';
import { useEditor } from '../context';
import Check from '../controls/Check.vue';
import NumField from '../controls/NumField.vue';
import Seg from '../controls/Seg.vue';
import SelectField from '../controls/SelectField.vue';
import VarPicker from '../controls/VarPicker.vue';
import Icon from '../Icon.vue';

const ed = useEditor();
const t = computed(() => ed.template.value);
const ro = computed(() => ed.readonly);
const showDataBinding = computed(() => ed.options.features?.dataBinding !== false);
const dpi = computed(() => t.value.printProfile?.dpi ?? 203);

const presetId = computed(() => ed.sizePresets.value.find((p) => p.width === t.value.page.width && p.height === t.value.page.height)?.id ?? 'custom');
const presetOptions = computed(() => [...ed.filteredPresets.value.map((p) => ({ value: p.id, label: p.name })), { value: 'custom', label: '自定义' }]);
const dots = computed(() => ({ w: mmToDots(t.value.page.width, dpi.value), h: mmToDots(t.value.page.height, dpi.value) }));
const overWidth = computed(() => {
  const max = ed.printer.value?.maxPrintWidthDots;
  return max !== undefined && dots.value.w > max ? max : null;
});

function edit(fn: (d: typeof t.value) => void, label: string, key?: string) {
  ed.edit(fn, { label, key: key ?? label });
}

function setName(name: string) {
  edit((d) => {
    d.meta ??= {};
    d.meta.name = name;
  }, '重命名模板');
}

function setDirection(v: number) {
  edit((d) => {
    d.page.printDirection = v as 0 | 180;
  }, '打印方向');
}

function pickPreset(id: string) {
  const p = ed.sizePresets.value.find((x) => x.id === id);
  if (p) {
    ed.setPageSize(p.width, p.height);
    ed.history.seal();
  }
}

function margin(side: 'top' | 'right' | 'bottom' | 'left', v: number | undefined) {
  edit((d) => {
    d.page.margin ??= {};
    d.page.margin[side] = v ?? 0;
  }, '页边距', `margin-${side}`);
}

function profile(k: 'density' | 'speed' | 'copies' | 'threshold' | 'dpi', v: number | undefined) {
  edit((d) => {
    d.printProfile ??= {};
    if (v === undefined) delete d.printProfile[k];
    else (d.printProfile as Record<string, unknown>)[k] = v;
  }, '打印参数', `profile-${k}`);
}

function media(k: 'type' | 'gap' | 'offset', v: unknown) {
  edit((d) => {
    d.page.media ??= {};
    (d.page.media as Record<string, unknown>)[k] = v;
  }, '介质', `media-${k}`);
}

function binding(k: 'mode' | 'source' | 'itemAlias' | 'copies', v: string | undefined) {
  edit((d) => {
    d.dataBinding ??= {};
    if (v === undefined || v === '') delete d.dataBinding[k];
    else (d.dataBinding as Record<string, unknown>)[k] = v;
  }, '数据绑定', `binding-${k}`);
}

const listVars = computed(() => ed.effectiveVariables.value.filter((v) => v.type === 'list').map((v) => ({ value: v.key, label: `${v.label ?? v.key}（${v.key}）` })));
</script>

<template>
  <div class="ld-panel-body" data-testid="page-panel">
    <section class="ld-section">
      <div class="ld-section-title">模板</div>
      <label class="ld-field">
        <span class="ld-field-label">名称</span>
        <input class="ld-input" :value="t.meta?.name ?? ''" :disabled="ro" data-testid="tpl-name" @change="setName(($event.target as HTMLInputElement).value)" />
      </label>
    </section>
    <section class="ld-section">
      <div class="ld-section-title">标签尺寸</div>
      <SelectField label="打印机" :model-value="ed.ui.printerId" :options="ed.printers.value.map((p) => ({ value: p.id, label: p.name }))" @update:model-value="ed.ui.printerId = $event" />
      <SelectField label="预设尺寸" :model-value="presetId" :options="presetOptions" :disabled="ro" testid="page-preset" @update:model-value="pickPreset($event)" />
      <div class="ld-grid2">
        <NumField :model-value="t.page.width" label="宽" kind="len" :step="0.1" :min="5" :max="1000" :disabled="ro" testid="page-w" @update:model-value="ed.setPageSize($event ?? 60, t.page.height)" />
        <NumField :model-value="t.page.height" label="高" kind="len" :step="0.1" :min="5" :max="1000" :disabled="ro" testid="page-h" @update:model-value="ed.setPageSize(t.page.width, $event ?? 40)" />
      </div>
      <div class="ld-row ld-row-between">
        <span class="ld-muted">{{ dots.w }} × {{ dots.h }} dot @ {{ dpi }} DPI</span>
        <button type="button" class="ld-btn ld-btn-sm" :disabled="ro" title="交换宽高" @click="ed.swapOrientation()"><Icon name="rotate" :size="15" />横竖</button>
      </div>
      <div v-if="overWidth" class="ld-warn"><Icon name="warn" :size="14" /> 宽度 {{ dots.w }} dot 超出 {{ ed.printer.value?.name }} 最大打印宽度 {{ overWidth }} dot</div>
      <Seg label="显示单位" :model-value="ed.ui.unit" :options="[{ value: 'mm', label: 'mm' }, { value: 'inch', label: 'inch' }, { value: 'dot', label: 'dot' }]" @update:model-value="ed.ui.unit = $event" />
      <Seg label="DPI" :model-value="dpi" :options="[{ value: 203, label: '203' }, { value: 300, label: '300' }, { value: 600, label: '600' }]" :disabled="ro" @update:model-value="profile('dpi', $event)" />
      <Seg label="打印方向" :model-value="t.page.printDirection ?? 0" :options="[{ value: 0, label: '0°' }, { value: 180, label: '180°' }]" :disabled="ro" @update:model-value="setDirection($event)" />
    </section>
    <section class="ld-section">
      <div class="ld-section-title">页边距（安全区）</div>
      <div class="ld-grid2">
        <NumField :model-value="t.page.margin?.top ?? 0" label="上" kind="len" :step="0.5" :min="0" :disabled="ro" @update:model-value="margin('top', $event)" />
        <NumField :model-value="t.page.margin?.bottom ?? 0" label="下" kind="len" :step="0.5" :min="0" :disabled="ro" @update:model-value="margin('bottom', $event)" />
        <NumField :model-value="t.page.margin?.left ?? 0" label="左" kind="len" :step="0.5" :min="0" :disabled="ro" @update:model-value="margin('left', $event)" />
        <NumField :model-value="t.page.margin?.right ?? 0" label="右" kind="len" :step="0.5" :min="0" :disabled="ro" @update:model-value="margin('right', $event)" />
      </div>
    </section>
    <section class="ld-section">
      <div class="ld-section-title">纸张与打印参数</div>
      <Seg label="介质" :model-value="t.page.media?.type ?? 'gap'" :options="[{ value: 'gap', label: '间隙纸' }, { value: 'blackmark', label: '黑标纸' }, { value: 'continuous', label: '连续纸' }]" :disabled="ro" @update:model-value="media('type', $event)" />
      <div class="ld-grid2">
        <NumField v-if="(t.page.media?.type ?? 'gap') !== 'continuous'" :model-value="t.page.media?.gap ?? 2" :label="t.page.media?.type === 'blackmark' ? '黑标高' : '间隙'" kind="len" :step="0.5" :min="0" :disabled="ro" @update:model-value="media('gap', $event ?? 0)" />
        <NumField :model-value="t.page.media?.offset ?? 0" label="偏移" kind="len" :step="0.5" :disabled="ro" @update:model-value="media('offset', $event ?? 0)" />
        <NumField :model-value="t.printProfile?.density" label="浓度 0–15" placeholder="驱动默认" :step="1" :min="0" :max="15" :decimals="0" :disabled="ro" @update:model-value="profile('density', $event)" />
        <NumField :model-value="t.printProfile?.speed" label="速度 ips" placeholder="驱动默认" :step="1" :min="0.5" :max="18" :disabled="ro" @update:model-value="profile('speed', $event)" />
        <NumField :model-value="t.printProfile?.copies ?? 1" label="份数" :step="1" :min="1" :max="1000" :decimals="0" :disabled="ro" @update:model-value="profile('copies', $event ?? 1)" />
        <NumField :model-value="t.printProfile?.threshold ?? 128" label="图片阈值" :step="8" :min="0" :max="255" :decimals="0" :disabled="ro" @update:model-value="profile('threshold', $event ?? 128)" />
      </div>
    </section>
    <section v-if="showDataBinding" class="ld-section" data-testid="section-data-binding">
      <div class="ld-section-title">数据绑定</div>
      <Seg label="出纸方式" :model-value="t.dataBinding?.mode ?? 'single'" :options="[{ value: 'single', label: '每条记录一张' }, { value: 'perItem', label: '每个明细一张' }]" :disabled="ro" @update:model-value="binding('mode', $event)" />
      <template v-if="t.dataBinding?.mode === 'perItem'">
        <SelectField v-if="listVars.length" label="明细数据源" :model-value="t.dataBinding?.source" :options="listVars" :disabled="ro" @update:model-value="binding('source', $event)" />
        <label v-else class="ld-field"><span class="ld-field-label">明细数据源路径</span><input class="ld-input" :value="t.dataBinding?.source ?? ''" :disabled="ro" @change="binding('source', ($event.target as HTMLInputElement).value)" /></label>
        <label class="ld-field"><span class="ld-field-label">明细变量名</span><input class="ld-input" :value="t.dataBinding?.itemAlias ?? 'item'" :disabled="ro" @change="binding('itemAlias', ($event.target as HTMLInputElement).value)" /></label>
      </template>
      <div class="ld-field">
        <span class="ld-field-label ld-row-between">每条记录份数 <VarPicker @pick="binding('copies', $event)" /></span>
        <input class="ld-input" :value="t.dataBinding?.copies ?? '1'" :disabled="ro" @change="binding('copies', ($event.target as HTMLInputElement).value)" />
      </div>
    </section>
    <section class="ld-section">
      <div class="ld-section-title">编辑辅助</div>
      <div class="ld-grid2">
        <NumField v-model="ed.ui.gridSize" label="网格" kind="len" :step="0.5" :min="0.5" :max="20" />
      </div>
      <div class="ld-checks">
        <Check v-model="ed.ui.showGrid" label="显示网格" />
        <Check v-model="ed.ui.snapToGrid" label="吸附网格" />
        <Check v-model="ed.ui.snap" label="智能吸附" />
        <Check v-model="ed.ui.nudgeByDot" label="方向键按 1 点微调" />
      </div>
    </section>
  </div>
</template>
