<script setup lang="ts">
import { conditionProblem, ELEMENT_LABELS, uniqueId, type LabelElement } from '@labelkit/core';
import { computed, ref, watch } from 'vue';
import { pickFile, readImageAsset } from '../../editor/browser';
import { imageSourceBlocked, imageSourceKind } from '../../editor/image-source';
import { isStackScope } from '../../editor/scope';
import { useEditor } from '../context';
import Check from '../controls/Check.vue';
import NumField from '../controls/NumField.vue';
import Seg from '../controls/Seg.vue';
import SelectField from '../controls/SelectField.vue';
import VarPicker from '../controls/VarPicker.vue';
import Icon from '../Icon.vue';

const ed = useEditor();
const els = computed(() => ed.selectedElements.value);
const first = computed<LabelElement | undefined>(() => els.value[0]);
const ids = computed(() => els.value.map((e) => e.id));
const sameType = computed(() => (els.value.length && els.value.every((e) => e.type === first.value!.type) ? first.value!.type : null));
const ro = computed(() => ed.readonly || els.value.every((e) => e.locked));
/** List section scope only: stack children keep 分页时显示 (the stack layout honours showOn). */
const inList = computed(() => !!ed.scope.value && !isStackScope(ed.scope.value));
const inStack = computed(() => isStackScope(ed.scope.value));
const contentRef = ref<HTMLTextAreaElement | null>(null);
const visibleIfRef = ref<HTMLInputElement | null>(null);
/** What is typed in the condition box before it is committed on change; drives the live syntax hint. */
const visibleIfDraft = ref<string | null>(null);
watch(ids, () => (visibleIfDraft.value = null));
const visibleIfProblem = computed(() => conditionProblem(visibleIfDraft.value ?? g<string>('visibleIf')));

/** Read a nested value from the first selected element. */
function g<T = unknown>(...path: (string | number)[]): T | undefined {
  let o: unknown = first.value;
  for (const k of path) o = (o as Record<string | number, unknown> | undefined)?.[k];
  return o as T | undefined;
}

function s(path: (string | number)[], v: unknown, label?: string) {
  ed.setProp(ids.value, path, v, label);
}

const fontOptions = computed(() => {
  void ed.renderVersion.value;
  const fams = ed.fonts.descriptors().map((d) => ({ value: d.family, label: d.displayName ?? d.family }));
  const cur = g<string>('props', 'font', 'family');
  if (cur && !fams.some((f) => f.value === cur)) {
    const used = ed.fonts.fallbackChain(cur).find((f) => ed.fonts.hasFamily(f));
    fams.push({ value: cur, label: `${cur}（未注册${used ? '，回退到 ' + used : ''}）` });
  }
  return fams;
});

const fontInfo = computed(() => {
  void ed.renderVersion.value;
  const fam = g<string>('props', 'font', 'family');
  const d = ed.fonts.descriptors().find((x) => x.family === fam);
  if (!d) return fam ? { warn: true, text: '该字体未注册，打印时回退到默认字体' } : null;
  return { warn: false, text: d.license ? `授权：${d.license}` : '未提供授权说明，商用前请确认授权' };
});

function insertAtCaret(text: string, path: (string | number)[] = ['props', 'content']) {
  const ta = contentRef.value;
  const cur = String(g(...path) ?? '');
  if (ta && path.join('.') === 'props.content' && document.activeElement !== null) {
    const a = ta.selectionStart ?? cur.length;
    const b = ta.selectionEnd ?? cur.length;
    s(path, cur.slice(0, a) + text + cur.slice(b), '插入变量');
  } else s(path, cur + text, '插入变量');
  ed.history.seal();
}

function setVisibleIf(v: string) {
  visibleIfDraft.value = null;
  s(['visibleIf'], v.trim() ? v.trim() : undefined, '条件显示');
}

/** Variable picker for the condition: insert the bare path at the caret instead of replacing the condition. */
function insertVisibleIfPath(path: string) {
  const input = visibleIfRef.value;
  const cur = visibleIfDraft.value ?? g<string>('visibleIf') ?? '';
  const a = input?.selectionStart ?? cur.length;
  const b = input?.selectionEnd ?? cur.length;
  setVisibleIf(cur.slice(0, a) + path + cur.slice(b));
  ed.history.seal();
}

async function uploadImage() {
  const f = await pickFile('image/png,image/jpeg,image/webp,image/gif');
  if (!f) return;
  try {
    if (ed.options.assets?.uploadImage) {
      ed.setImageSrc(ids.value, await ed.options.assets.uploadImage(f), '更换图片', 'upload');
    } else {
      const asset = await readImageAsset(f);
      const key = uniqueId(f.name.replace(/\.[^.]+$/, '') || 'image', new Set(Object.keys(ed.template.value.assets ?? {})));
      ed.beginTransaction('更换图片');
      ed.edit((d) => {
        d.assets ??= {};
        d.assets[key] = { type: 'image', mime: asset.mime, name: asset.name, data: asset.data, width: asset.width, height: asset.height };
      });
      ed.setImageSrc(ids.value, `asset:${key}`, '更换图片', 'upload');
      ed.commitTransaction();
    }
  } catch (e) {
    ed.toast(`图片上传失败：${e instanceof Error ? e.message : String(e)}`, 'error');
  }
}

const allowImageUrl = computed(() => ed.allowsImageUrl());
const allowImageVariable = computed(() => ed.allowsImageVariable());
const imageKind = computed(() => imageSourceKind(g<string>('props', 'src') ?? ''));
/** Current source is one the host turned off. Shown read-only; upload can still replace it. */
const imageSourceReadonly = computed(() => imageSourceBlocked(g<string>('props', 'src') ?? '', ed.options.features?.imageSources) !== null);
const showImageSrcField = computed(() => allowImageUrl.value || allowImageVariable.value);
const imageSrcPlaceholder = computed(() => (allowImageVariable.value ? '图片 URL 或 {{变量}}' : '图片 URL'));

function onImageSrcInput(e: Event) {
  const input = e.target as HTMLInputElement;
  if (!ed.setImageSrc(ids.value, input.value, '图片来源')) input.value = imageSourceReadonly.value ? '' : imageSrcLabel.value;
}

const imageSrcLabel = computed(() => {
  const src = g<string>('props', 'src') ?? '';
  if (src.startsWith('asset:')) return `内嵌图片 ${src.slice(6)}`;
  if (src.startsWith('data:')) return '内嵌 data URL';
  return src;
});

const listVars = computed(() => ed.effectiveVariables.value.filter((v) => v.type === 'list').map((v) => ({ value: v.key, label: `${v.label ?? v.key}（${v.key}）` })));

function toggleSection(sec: 'header' | 'footer', on: boolean) {
  const id = first.value!.id;
  ed.editElements([id], (el) => {
    if (el.type !== 'list') return;
    if (on) el.props[sec] = { height: el.props.rowHeight, elements: [] };
    else delete el.props[sec];
  }, { label: on ? '添加区域' : '删除区域' });
}

function setLineEnd(k: 'x2' | 'y2', v: number) {
  ed.editElements(
    ids.value,
    (el) => {
      if (el.type !== 'line') return;
      el.props[k] = v;
      if (k === 'x2') el.width = Math.abs(v);
      else el.height = Math.abs(v);
    },
    { label: '线条', key: `${ids.value.join(',')}:line-${k}` },
  );
}

function toggleObj(path: (string | number)[], on: boolean, value: unknown, label: string) {
  s(path, on ? value : undefined, label);
  ed.history.seal();
}

const symbologies = [
  { value: 'code128', label: 'Code 128' },
  { value: 'code39', label: 'Code 39' },
  { value: 'ean13', label: 'EAN-13' },
  { value: 'ean8', label: 'EAN-8' },
  { value: 'upca', label: 'UPC-A' },
] as const;

const dpi = computed(() => ed.template.value.printProfile?.dpi ?? 203);
const moduleDots = computed(() => Math.max(1, Math.round(((g<number>('props', 'moduleWidth') ?? 0.25) * dpi.value) / 25.4)));
</script>

<template>
  <div class="ld-panel-body ld-props" data-testid="props-panel">
    <div class="ld-props-head">
      <strong>{{ els.length > 1 ? `已选 ${els.length} 个元素` : first ? ELEMENT_LABELS[first.type] : '' }}</strong>
      <code v-if="els.length === 1" class="ld-muted">{{ first!.id }}</code>
      <span v-if="first?.locked" class="ld-badge"><Icon name="lock" :size="12" /> 已锁定</span>
    </div>
    <p v-if="els.length > 1" class="ld-hint">批量修改：下列值取第一个元素，修改会应用到{{ sameType ? '全部所选元素' : '所有所选元素的共同属性' }}。</p>

    <section class="ld-section">
      <label v-if="els.length === 1" class="ld-field">
        <span class="ld-field-label">名称</span>
        <input class="ld-input" :value="first!.name ?? ''" placeholder="（可选）" :disabled="ro" @change="s(['name'], ($event.target as HTMLInputElement).value || undefined, '重命名')" />
      </label>
      <div class="ld-grid2">
        <NumField :model-value="g('x')" label="X" kind="len" :step="0.1" :disabled="ro" testid="prop-x" @update:model-value="s(['x'], $event ?? 0, '移动')" />
        <NumField :model-value="g('y')" label="Y" kind="len" :step="0.1" :disabled="ro" testid="prop-y" @update:model-value="s(['y'], $event ?? 0, '移动')" />
        <template v-if="first?.type !== 'line'">
          <NumField :model-value="g('width')" label="宽" kind="len" :step="0.1" :min="0.1" :disabled="ro" testid="prop-w" @update:model-value="s(['width'], $event ?? 1, '调整大小')" />
          <NumField :model-value="g('height')" label="高" kind="len" :step="0.1" :min="0.1" :disabled="ro" testid="prop-h" @update:model-value="s(['height'], $event ?? 1, '调整大小')" />
        </template>
      </div>
      <Seg
        v-if="first && first.type !== 'line' && first.type !== 'list' && first.type !== 'stack'"
        label="旋转"
        :model-value="g<number>('rotation') ?? 0"
        :options="[{ value: 0, label: '0°' }, { value: 90, label: '90°' }, { value: 180, label: '180°' }, { value: 270, label: '270°' }]"
        :disabled="ro"
        @update:model-value="s(['rotation'], $event || undefined, '旋转')"
      />
      <div class="ld-checks">
        <Check :model-value="g('locked')" label="锁定" :disabled="ed.readonly" @update:model-value="s(['locked'], $event || undefined, '锁定')" />
        <Check :model-value="g('printable') !== false" label="打印" :disabled="ro" @update:model-value="s(['printable'], $event ? undefined : false, '打印设置')" />
      </div>
    </section>

    <!-- Text -->
    <section v-if="sameType === 'text'" class="ld-section">
      <div class="ld-section-title">文字</div>
      <div class="ld-field">
        <span class="ld-field-label ld-row-between">内容 <VarPicker @pick="insertAtCaret($event)" /></span>
        <textarea ref="contentRef" class="ld-input ld-textarea" rows="3" :value="g<string>('props', 'content')" :disabled="ro" data-testid="prop-content" @input="s(['props', 'content'], ($event.target as HTMLTextAreaElement).value, '编辑文字')"></textarea>
      </div>
      <SelectField label="字体" :model-value="g<string>('props', 'font', 'family')" :options="fontOptions" :disabled="ro" @update:model-value="s(['props', 'font', 'family'], $event, '字体')" />
      <p v-if="fontInfo" class="ld-hint" :class="{ 'ld-error': fontInfo.warn }" data-testid="prop-font-info">{{ fontInfo.text }}</p>
      <div class="ld-grid2">
        <NumField :model-value="g('props', 'font', 'size')" label="字号" suffix="pt" :step="0.5" :min="1" :max="300" :disabled="ro" testid="prop-font-size" @update:model-value="s(['props', 'font', 'size'], $event ?? 9, '字号')" />
        <Seg label="字重" :model-value="g<number>('props', 'font', 'weight') ?? 400" :options="[{ value: 400, label: '常规' }, { value: 700, label: '粗体' }]" :disabled="ro" @update:model-value="s(['props', 'font', 'weight'], $event === 400 ? undefined : $event, '字重')" />
      </div>
      <div class="ld-checks">
        <Check :model-value="g('props', 'font', 'italic')" label="斜体" :disabled="ro" @update:model-value="s(['props', 'font', 'italic'], $event || undefined, '斜体')" />
        <Check :model-value="g('props', 'underline')" label="下划线" :disabled="ro" @update:model-value="s(['props', 'underline'], $event || undefined, '下划线')" />
        <Check :model-value="g('props', 'strikethrough')" label="删除线" :disabled="ro" @update:model-value="s(['props', 'strikethrough'], $event || undefined, '删除线')" />
        <Check :model-value="g('props', 'reverse')" label="反白" :disabled="ro" @update:model-value="s(['props', 'reverse'], $event || undefined, '反白')" />
      </div>
      <Seg
        label="水平对齐"
        :model-value="g<string>('props', 'align') ?? 'left'"
        :options="[{ value: 'left', label: '左' }, { value: 'center', label: '中' }, { value: 'right', label: '右' }, { value: 'justify', label: '两端' }]"
        :disabled="ro"
        @update:model-value="s(['props', 'align'], $event, '对齐')"
      />
      <Seg
        label="垂直对齐"
        :model-value="g<string>('props', 'vAlign') ?? 'top'"
        :options="[{ value: 'top', label: '上' }, { value: 'middle', label: '中' }, { value: 'bottom', label: '下' }]"
        :disabled="ro"
        @update:model-value="s(['props', 'vAlign'], $event, '对齐')"
      />
      <SelectField
        label="溢出处理"
        :model-value="g<string>('props', 'overflow') ?? 'wrap'"
        :options="[{ value: 'wrap', label: '自动换行（超出裁掉）' }, { value: 'ellipsis', label: '省略号' }, { value: 'shrink', label: '自动缩小字号' }, { value: 'clip', label: '单行裁剪' }]"
        :disabled="ro"
        @update:model-value="s(['props', 'overflow'], $event, '溢出处理')"
      />
      <p v-if="inStack" class="ld-hint" data-testid="prop-stack-text-hint">自动换行 / 自动缩小字号：在纵向排列中会随内容向下长高</p>
      <div class="ld-grid2">
        <NumField v-if="g('props', 'overflow') === 'shrink'" :model-value="g('props', 'minFontSize')" label="最小字号" suffix="pt" placeholder="6" :step="0.5" :min="1" :max="300" :disabled="ro" @update:model-value="s(['props', 'minFontSize'], $event, '最小字号')" />
        <NumField :model-value="g('props', 'maxLines')" label="最多行数" placeholder="不限" :step="1" :min="1" :max="100" :decimals="0" :disabled="ro" @update:model-value="s(['props', 'maxLines'], $event, '最多行数')" />
        <NumField :model-value="g('props', 'lineHeight')" label="行高倍数" placeholder="1.2" :step="0.05" :min="0.5" :max="5" :disabled="ro" @update:model-value="s(['props', 'lineHeight'], $event, '行高')" />
        <NumField :model-value="g('props', 'letterSpacing')" label="字间距" kind="len" placeholder="0" :step="0.05" :min="-10" :max="50" :disabled="ro" @update:model-value="s(['props', 'letterSpacing'], $event || undefined, '字间距')" />
        <NumField :model-value="g('props', 'padding')" label="内边距" kind="len" placeholder="0" :step="0.1" :min="0" :disabled="ro" @update:model-value="s(['props', 'padding'], $event || undefined, '内边距')" />
      </div>
    </section>

    <!-- Barcode -->
    <section v-if="sameType === 'barcode'" class="ld-section">
      <div class="ld-section-title">条码</div>
      <SelectField label="码制" :model-value="g<string>('props', 'symbology')" :options="[...symbologies]" :disabled="ro" @update:model-value="s(['props', 'symbology'], $event, '码制')" />
      <div class="ld-field">
        <span class="ld-field-label ld-row-between">内容 <VarPicker @pick="s(['props', 'content'], $event, '绑定变量')" /></span>
        <input class="ld-input" :value="g<string>('props', 'content')" :disabled="ro" data-testid="prop-barcode-content" @input="s(['props', 'content'], ($event.target as HTMLInputElement).value, '条码内容')" />
      </div>
      <div class="ld-grid2">
        <NumField :model-value="g('props', 'moduleWidth')" label="模块宽" kind="len" placeholder="0.25" :step="0.0625" :min="0.05" :max="5" :disabled="ro" @update:model-value="s(['props', 'moduleWidth'], $event, '模块宽')" />
        <div class="ld-field"><span class="ld-field-label">打印点数</span><span class="ld-static">{{ moduleDots }} dot / 窄条</span></div>
        <NumField v-if="g('props', 'symbology') === 'code39'" :model-value="g('props', 'ratio')" label="宽窄比" placeholder="2.5" :step="0.1" :min="2" :max="3" :disabled="ro" @update:model-value="s(['props', 'ratio'], $event, '宽窄比')" />
        <NumField :model-value="g('props', 'barHeight')" label="条高" kind="len" placeholder="自动" :step="0.5" :min="0" :disabled="ro" @update:model-value="s(['props', 'barHeight'], $event, '条高')" />
      </div>
      <Seg
        label="水平对齐"
        :model-value="g<string>('props', 'align') ?? 'left'"
        :options="[{ value: 'left', label: '左' }, { value: 'center', label: '中' }, { value: 'right', label: '右' }]"
        :disabled="ro"
        @update:model-value="s(['props', 'align'], $event, '对齐')"
      />
      <div class="ld-checks">
        <Check v-if="g('props', 'symbology') === 'code39'" :model-value="g('props', 'checksum')" label="校验位" :disabled="ro" @update:model-value="s(['props', 'checksum'], $event || undefined, '校验位')" />
        <Check :model-value="g('props', 'quietZone')" label="静区" :disabled="ro" @update:model-value="s(['props', 'quietZone'], $event || undefined, '静区')" />
        <Check :model-value="g('props', 'humanReadable', 'show') !== false" label="显示文字" :disabled="ro" @update:model-value="s(['props', 'humanReadable', 'show'], $event, '显示文字')" />
      </div>
      <div v-if="g('props', 'humanReadable', 'show') !== false" class="ld-grid2">
        <Seg label="文字位置" :model-value="g<string>('props', 'humanReadable', 'position') ?? 'bottom'" :options="[{ value: 'bottom', label: '下' }, { value: 'top', label: '上' }]" :disabled="ro" @update:model-value="s(['props', 'humanReadable', 'position'], $event, '文字位置')" />
        <NumField :model-value="g('props', 'humanReadable', 'font', 'size')" label="文字字号" suffix="pt" placeholder="8" :step="0.5" :min="4" :disabled="ro" @update:model-value="s(['props', 'humanReadable', 'font'], $event ? { family: g('props', 'humanReadable', 'font', 'family') ?? ed.fonts.defaultFamily, size: $event } : undefined, '文字字号')" />
        <NumField :model-value="g('props', 'humanReadable', 'gap')" label="文字间距" kind="len" placeholder="0.5" :step="0.1" :min="0" :disabled="ro" @update:model-value="s(['props', 'humanReadable', 'gap'], $event, '文字间距')" />
      </div>
    </section>

    <!-- QR -->
    <section v-if="sameType === 'qrcode'" class="ld-section">
      <div class="ld-section-title">二维码</div>
      <div class="ld-field">
        <span class="ld-field-label ld-row-between">内容 <VarPicker @pick="s(['props', 'content'], $event, '绑定变量')" /></span>
        <textarea class="ld-input ld-textarea" rows="2" :value="g<string>('props', 'content')" :disabled="ro" @input="s(['props', 'content'], ($event.target as HTMLTextAreaElement).value, '二维码内容')"></textarea>
      </div>
      <Seg label="纠错等级" :model-value="g<string>('props', 'ecLevel') ?? 'M'" :options="['L', 'M', 'Q', 'H'].map((v) => ({ value: v, label: v }))" :disabled="ro" @update:model-value="s(['props', 'ecLevel'], $event, '纠错等级')" />
      <div class="ld-grid2">
        <NumField :model-value="g('props', 'version') || undefined" label="版本" placeholder="自动" :step="1" :min="0" :max="40" :decimals="0" :disabled="ro" @update:model-value="s(['props', 'version'], $event || undefined, '版本')" />
        <NumField :model-value="g('props', 'moduleSize')" label="模块尺寸" kind="len" placeholder="自动" :step="0.05" :min="0" :max="10" :disabled="ro" @update:model-value="s(['props', 'moduleSize'], $event || undefined, '模块尺寸')" />
        <NumField :model-value="g('props', 'quietZone')" label="静区（模块）" placeholder="0" :step="1" :min="0" :max="10" :decimals="0" :disabled="ro" @update:model-value="s(['props', 'quietZone'], $event || undefined, '静区')" />
        <SelectField label="编码" :model-value="g<string>('props', 'encoding') ?? 'utf8'" :options="[{ value: 'utf8', label: 'UTF-8' }, { value: 'gbk', label: 'GBK（1.0 按 UTF-8）' }]" :disabled="ro" @update:model-value="s(['props', 'encoding'], $event === 'utf8' ? undefined : $event, '编码')" />
      </div>
    </section>

    <!-- Line -->
    <section v-if="sameType === 'line'" class="ld-section">
      <div class="ld-section-title">线条</div>
      <div class="ld-grid2">
        <NumField :model-value="g('props', 'x2')" label="终点 ΔX" kind="len" :step="0.1" :disabled="ro" @update:model-value="setLineEnd('x2', $event ?? 0)" />
        <NumField :model-value="g('props', 'y2')" label="终点 ΔY" kind="len" :step="0.1" :disabled="ro" @update:model-value="setLineEnd('y2', $event ?? 0)" />
        <NumField :model-value="g('props', 'thickness')" label="线宽" kind="len" placeholder="0.25" :step="0.125" :min="0.05" :max="50" :disabled="ro" @update:model-value="s(['props', 'thickness'], $event, '线宽')" />
      </div>
      <Seg label="样式" :model-value="g<string>('props', 'style') ?? 'solid'" :options="[{ value: 'solid', label: '实线' }, { value: 'dashed', label: '虚线' }, { value: 'dotted', label: '点线' }]" :disabled="ro" @update:model-value="s(['props', 'style'], $event, '线条样式')" />
    </section>

    <!-- Rect -->
    <section v-if="sameType === 'rect'" class="ld-section">
      <div class="ld-section-title">矩形</div>
      <div class="ld-grid2">
        <NumField :model-value="g('props', 'borderWidth')" label="边框" kind="len" placeholder="0.25" :step="0.125" :min="0" :max="50" :disabled="ro" @update:model-value="s(['props', 'borderWidth'], $event, '边框')" />
        <NumField :model-value="g('props', 'radius')" label="圆角" kind="len" placeholder="0" :step="0.25" :min="0" :disabled="ro" @update:model-value="s(['props', 'radius'], $event || undefined, '圆角')" />
      </div>
      <Seg label="填充" :model-value="g<string>('props', 'fill') ?? 'none'" :options="[{ value: 'none', label: '无' }, { value: 'black', label: '黑' }, { value: 'white', label: '白（擦除）' }]" :disabled="ro" @update:model-value="s(['props', 'fill'], $event, '填充')" />
    </section>

    <!-- Image -->
    <section v-if="sameType === 'image'" class="ld-section" data-testid="section-image">
      <div class="ld-section-title">图片</div>
      <div v-if="imageSourceReadonly" class="ld-field" data-testid="image-src-readonly">
        <span class="ld-field-label">当前来源</span>
        <span class="ld-static ld-src-readonly">{{ imageSrcLabel }}</span>
      </div>
      <div v-if="showImageSrcField" class="ld-field" data-testid="image-src-field">
        <span class="ld-field-label ld-row-between">来源 <VarPicker v-if="allowImageVariable" data-testid="image-var" @pick="ed.setImageSrc(ids, $event, '绑定变量')" /></span>
        <input v-if="allowImageUrl" class="ld-input" data-testid="image-src" :value="imageSourceReadonly ? '' : imageSrcLabel" :placeholder="imageSrcPlaceholder" :disabled="ro" @change="onImageSrcInput" />
        <span v-else-if="imageKind === 'variable'" class="ld-static ld-src-readonly" data-testid="image-src-current">{{ imageSrcLabel }}</span>
      </div>
      <button type="button" class="ld-btn ld-block" :disabled="ro" data-testid="image-upload" @click="uploadImage"><Icon name="import" />上传图片</button>
      <Seg label="缩放" :model-value="g<string>('props', 'fit') ?? 'contain'" :options="[{ value: 'contain', label: '适应' }, { value: 'cover', label: '填满' }, { value: 'fill', label: '拉伸' }, { value: 'none', label: '原始' }]" :disabled="ro" @update:model-value="s(['props', 'fit'], $event, '缩放')" />
      <SelectField label="二值化" :model-value="g<string>('props', 'dither') ?? 'floyd-steinberg'" :options="[{ value: 'floyd-steinberg', label: '误差扩散（照片）' }, { value: 'ordered', label: '有序抖动' }, { value: 'none', label: '阈值（Logo/线稿）' }]" :disabled="ro" @update:model-value="s(['props', 'dither'], $event, '二值化')" />
      <div class="ld-grid2">
        <NumField :model-value="g('props', 'threshold')" label="阈值" placeholder="128" :step="8" :min="0" :max="255" :decimals="0" :disabled="ro" @update:model-value="s(['props', 'threshold'], $event, '阈值')" />
        <Check :model-value="g('props', 'invert')" label="反色" :disabled="ro" @update:model-value="s(['props', 'invert'], $event || undefined, '反色')" />
      </div>
    </section>

    <!-- Stack -->
    <section v-if="sameType === 'stack' && els.length === 1" class="ld-section">
      <div class="ld-section-title">纵向排列</div>
      <button type="button" class="ld-btn ld-primary ld-block" data-testid="edit-stack" :disabled="ed.readonly" @click="ed.enterStack(first!.id)"><Icon name="list" />编辑纵向排列</button>
      <p class="ld-hint" data-testid="prop-stack-hint">下边缘为底线，内容超出时按各元素的溢出方式处理</p>
    </section>

    <!-- List -->
    <section v-if="sameType === 'list' && els.length === 1" class="ld-section">
      <div class="ld-section-title">列表（循环区域）</div>
      <button type="button" class="ld-btn ld-primary ld-block" data-testid="edit-list" :disabled="ed.readonly" @click="ed.enterList(first!.id, 'row')"><Icon name="list" />编辑行模板</button>
      <SelectField v-if="listVars.length" label="数据源" :model-value="g<string>('props', 'source')" :options="listVars" :disabled="ro" @update:model-value="s(['props', 'source'], $event, '数据源')" />
      <label v-else class="ld-field">
        <span class="ld-field-label">数据源路径</span>
        <input class="ld-input" :value="g<string>('props', 'source')" :disabled="ro" @change="s(['props', 'source'], ($event.target as HTMLInputElement).value || 'items', '数据源')" />
      </label>
      <div class="ld-grid2">
        <label class="ld-field">
          <span class="ld-field-label">行变量名</span>
          <input class="ld-input" :value="g<string>('props', 'itemAlias') ?? 'item'" :disabled="ro" @change="s(['props', 'itemAlias'], ($event.target as HTMLInputElement).value || 'item', '行变量名')" />
        </label>
        <NumField :model-value="g('props', 'rowHeight')" label="行高" kind="len" :step="0.5" :min="0.5" :disabled="ro" @update:model-value="s(['props', 'rowHeight'], $event ?? 4, '行高')" />
      </div>
      <Seg label="超出行数" :model-value="g<string>('props', 'overflow') ?? 'truncate'" :options="[{ value: 'truncate', label: '截断' }, { value: 'paginate', label: '分页' }]" :disabled="ro" @update:model-value="s(['props', 'overflow'], $event, '超出处理')" />
      <div class="ld-checks">
        <Check :model-value="!!g('props', 'header')" label="表头" :disabled="ro" @update:model-value="toggleSection('header', $event)" />
        <Check :model-value="!!g('props', 'footer')" label="表尾" :disabled="ro" @update:model-value="toggleSection('footer', $event)" />
        <Check :model-value="!!g('props', 'rowSeparator')" label="行分隔线" :disabled="ro" @update:model-value="toggleObj(['props', 'rowSeparator'], $event, { thickness: 0.125, style: 'dashed' }, '行分隔线')" />
      </div>
      <div class="ld-grid2">
        <NumField v-if="g('props', 'header')" :model-value="g('props', 'header', 'height')" label="表头高" kind="len" :step="0.5" :min="0" :disabled="ro" @update:model-value="s(['props', 'header', 'height'], $event ?? 0, '表头高')" />
        <NumField v-if="g('props', 'footer')" :model-value="g('props', 'footer', 'height')" label="表尾高" kind="len" :step="0.5" :min="0" :disabled="ro" @update:model-value="s(['props', 'footer', 'height'], $event ?? 0, '表尾高')" />
      </div>
      <template v-if="(g('props', 'overflow') ?? 'truncate') === 'truncate'">
        <Check
          :model-value="!!g('props', 'truncateIndicator')"
          label="截断时最后一行显示提示"
          :disabled="ro"
          @update:model-value="toggleObj(['props', 'truncateIndicator'], $event, { content: '… 共 {{$count}} 项', font: { family: ed.fonts.defaultFamily, size: 8 } }, '截断提示')"
        />
        <div v-if="g('props', 'truncateIndicator')" class="ld-field">
          <span class="ld-field-label ld-row-between">提示内容 <VarPicker @pick="s(['props', 'truncateIndicator', 'content'], String(g('props', 'truncateIndicator', 'content') ?? '') + $event, '截断提示')" /></span>
          <input class="ld-input" :value="g<string>('props', 'truncateIndicator', 'content')" :disabled="ro" @input="s(['props', 'truncateIndicator', 'content'], ($event.target as HTMLInputElement).value, '截断提示')" />
        </div>
      </template>
    </section>

    <section v-if="first" class="ld-section">
      <div class="ld-section-title">显示条件</div>
      <div class="ld-field">
        <span class="ld-field-label ld-row-between">条件成立时显示 <VarPicker mode="path" @pick="insertVisibleIfPath($event)" /></span>
        <input
          ref="visibleIfRef"
          class="ld-input"
          :value="g<string>('visibleIf') ?? ''"
          placeholder="例如 order.isUrgent 或 order.status != 'cancelled'"
          :disabled="ro"
          data-testid="prop-visible-if"
          @input="visibleIfDraft = ($event.target as HTMLInputElement).value"
          @change="setVisibleIf(($event.target as HTMLInputElement).value)"
        />
      </div>
      <p v-if="visibleIfProblem" class="ld-hint ld-error" data-testid="visible-if-problem">{{ visibleIfProblem }}。打印时按显示处理。</p>
      <p v-else class="ld-hint">可以比较和组合：<code>order.status != 'cancelled' &amp;&amp; order.qty &gt; 0</code>。支持 == != &gt; &gt;= &lt; &lt;=、&amp;&amp;（并且）、||（或者）、!（取反）和括号，文字加引号。</p>
      <Seg
        v-if="!inList"
        label="分页时显示"
        :model-value="g<string>('showOn') ?? 'all'"
        :options="[{ value: 'all', label: '每页' }, { value: 'firstPage', label: '首页' }, { value: 'lastPage', label: '末页' }]"
        :disabled="ro"
        @update:model-value="s(['showOn'], $event === 'all' ? undefined : $event, '分页显示')"
      />
    </section>

    <div v-if="!ed.readonly" class="ld-row ld-props-actions">
      <button type="button" class="ld-btn" @click="ed.duplicate()"><Icon name="duplicate" />复制一份</button>
      <button type="button" class="ld-btn ld-danger" data-testid="btn-delete" @click="ed.deleteSelection()"><Icon name="trash" />删除</button>
    </div>
  </div>
</template>
