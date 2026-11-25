<script setup lang="ts">
import { renderLabel, type RenderOutput } from '@labelkit/core';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { bitmapToCanvas, canvasToPng, downloadBlob, safeFileName } from '../editor/browser';
import { useEditor } from './context';
import Icon from './Icon.vue';

const ed = useEditor();
const out = shallowRef<RenderOutput | null>(null);
const error = ref('');
const loading = ref(false);
const index = ref(0);
const scaleMode = ref<'fit' | '1' | '2'>('fit');
const host = ref<HTMLDivElement | null>(null);
const view = ref<HTMLCanvasElement | null>(null);

let seq = 0;
let renderTimer: ReturnType<typeof setTimeout> | null = null;

async function render(): Promise<boolean> {
  const mine = ++seq;
  loading.value = true;
  error.value = '';
  try {
    await ed.whenOutputFonts();
    if (mine !== seq) return false;
    const result = await renderLabel(ed.template.value, ed.testData.value, { fonts: ed.fonts, images: ed.images, now: ed.now() });
    if (mine !== seq) return false;
    out.value = result;
    if (index.value >= result.pages.length) index.value = 0;
    return true;
  } catch (e) {
    if (mine !== seq) return false;
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    if (mine === seq) {
      loading.value = false;
      await nextTick();
      paint();
    }
  }
}

function scheduleRender() {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => void render(), 200);
}

const page = computed(() => out.value?.pages[index.value]);
const total = computed(() => out.value?.pages.length ?? 0);
const sheets = computed(() => out.value?.pages.reduce((n, p) => n + p.copies, 0) ?? 0);

function paint() {
  const o = out.value;
  const p = page.value;
  const c = view.value;
  if (!o || !p || !c || !host.value) return;
  const src = bitmapToCanvas(p.bitmap, o.widthDots, o.heightDots);
  const dpr = window.devicePixelRatio || 1;
  const avail = { w: host.value.clientWidth - 48, h: host.value.clientHeight - 48 };
  // Physical size at 96 CSS px/inch, or fit to the dialog.
  const physical = (o.widthDots / o.dpi) * 96;
  let cssW = scaleMode.value === 'fit' ? Math.min(avail.w, (avail.h * o.widthDots) / o.heightDots) : physical * Number(scaleMode.value);
  cssW = Math.max(40, cssW);
  const cssH = (cssW * o.heightDots) / o.widthDots;
  // Backing store is whole device pixels; CSS size is derived from it so Retina
  // and fractional Windows scaling do not resample the bitmap a second time.
  const destW = Math.max(1, Math.round(cssW * dpr));
  const destH = Math.max(1, Math.round(cssH * dpr));
  c.width = destW;
  c.height = destH;
  c.style.width = `${destW / dpr}px`;
  c.style.height = `${destH / dpr}px`;
  const ctx = c.getContext('2d')!;
  // Nearest-neighbor display scale. The source stays 1-bit; smoothing turns edges gray.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, destW, destH);
}

watch([index, scaleMode], paint);
watch(
  () => [ed.template.value, ed.testData.value, ed.renderVersion.value],
  () => scheduleRender(),
);
onMounted(() => void render());
onBeforeUnmount(() => {
  seq++;
  if (renderTimer) clearTimeout(renderTimer);
});

async function exportPng() {
  if (!(await render())) return;
  const o = out.value;
  const p = o?.pages[index.value];
  if (!o || !p) return;
  const blob = await canvasToPng(bitmapToCanvas(p.bitmap, o.widthDots, o.heightDots));
  downloadBlob(blob, `${safeFileName(ed.template.value.meta?.name ?? 'label')}-${p.index}.png`);
  ed.events.emit('export', { kind: 'png', template: ed.template.value });
}

async function exportBundle() {
  if (!(await render())) return;
  const o = out.value;
  if (!o) return;
  const extra: Record<string, Uint8Array> = {};
  for (const p of o.pages.slice(0, 20)) {
    const blob = await canvasToPng(bitmapToCanvas(p.bitmap, o.widthDots, o.heightDots));
    extra[`preview/page-${p.index}.png`] = new Uint8Array(await blob.arrayBuffer());
  }
  const bytes = ed.exportTestBundle(extra);
  downloadBlob(new Blob([bytes as BlobPart], { type: 'application/zip' }), `${safeFileName(ed.template.value.meta?.name ?? 'label')}.test-bundle.zip`);
}

function close() {
  if (ed.mode.value !== 'preview') ed.ui.previewOpen = false;
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') close();
  else if (e.key === 'ArrowRight' || e.key === 'PageDown') index.value = Math.min(total.value - 1, index.value + 1);
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') index.value = Math.max(0, index.value - 1);
  e.stopPropagation();
}
</script>

<template>
  <div class="ld-modal-backdrop" data-testid="preview" @keydown="onKey">
    <div class="ld-modal ld-preview" role="dialog" aria-label="预览" tabindex="-1">
      <header class="ld-modal-head">
        <strong>预览</strong>
        <span class="ld-muted">设计器本地渲染 · {{ out?.dpi ?? 203 }} DPI 1-bit（与打印端同一套排版规则）</span>
        <span class="ld-tb-spacer"></span>
        <div class="ld-seg">
          <button v-for="m in [{ v: 'fit', l: '适应' }, { v: '1', l: '实际大小' }, { v: '2', l: '200%' }] as const" :key="m.v" type="button" class="ld-seg-btn" :class="{ 'is-active': scaleMode === m.v }" @click="scaleMode = m.v">{{ m.l }}</button>
        </div>
        <button v-if="ed.mode.value !== 'preview'" type="button" class="ld-btn ld-icon-btn" title="关闭（Esc）" data-testid="preview-close" @click="close"><Icon name="close" /></button>
      </header>
      <div class="ld-preview-body">
        <div ref="host" class="ld-preview-stage">
          <div v-if="loading && !out" class="ld-muted">正在渲染…</div>
          <div v-else-if="error" class="ld-error">渲染失败：{{ error }}</div>
          <canvas v-show="out" ref="view" class="ld-preview-canvas" data-testid="preview-canvas"></canvas>
        </div>
        <aside class="ld-preview-side">
          <div class="ld-pager">
            <button type="button" class="ld-btn ld-icon-btn" :disabled="index <= 0" data-testid="preview-prev" @click="index--"><Icon name="left" /></button>
            <span data-testid="preview-page">第 {{ total ? index + 1 : 0 }} / {{ total }} 张</span>
            <button type="button" class="ld-btn ld-icon-btn" :disabled="index >= total - 1" data-testid="preview-next" @click="index++"><Icon name="right" /></button>
          </div>
          <dl v-if="page" class="ld-kv">
            <dt>记录</dt>
            <dd>第 {{ page.record + 1 }} 条</dd>
            <dt>分页</dt>
            <dd>{{ page.page }} / {{ page.pages }}</dd>
            <dt>份数</dt>
            <dd>{{ page.copies }}</dd>
            <dt>合计出纸</dt>
            <dd>{{ sheets }} 张</dd>
            <dt>尺寸</dt>
            <dd>{{ out?.widthDots }} × {{ out?.heightDots }} dot</dd>
          </dl>
          <div class="ld-subtitle">数据来源</div>
          <div class="ld-seg ld-seg-full">
            <button type="button" class="ld-seg-btn" :class="{ 'is-active': ed.dataSource.value === 'sample' }" @click="ed.setDataSource('sample')">示例值</button>
            <button type="button" class="ld-seg-btn" :class="{ 'is-active': ed.dataSource.value === 'host' }" :disabled="ed.hostData.value === undefined" @click="ed.setDataSource('host')">宿主数据</button>
            <button type="button" class="ld-seg-btn" :class="{ 'is-active': ed.dataSource.value === 'manual' }" :disabled="!ed.manualData.value" @click="ed.setDataSource('manual')">手动</button>
          </div>
          <div class="ld-subtitle">提示（{{ (out?.warnings.length ?? 0) + (out?.errors.length ?? 0) }}）</div>
          <ul class="ld-issues" data-testid="preview-warnings">
            <li v-for="(e, i) in out?.errors ?? []" :key="'e' + i" class="is-error"><Icon name="warn" :size="14" />{{ e.elementId }}：{{ e.message }}</li>
            <li v-for="(w, i) in out?.warnings ?? []" :key="'w' + i"><Icon name="warn" :size="14" />{{ w.elementId ? w.elementId + '：' : '' }}{{ w.message }}</li>
            <li v-if="out && !out.warnings.length && !out.errors.length" class="is-ok"><Icon name="check" :size="14" />没有问题</li>
          </ul>
          <div class="ld-col">
            <button type="button" class="ld-btn ld-block" data-testid="preview-png" :disabled="loading || !page" @click="exportPng"><Icon name="image" />导出当前页 PNG</button>
            <button type="button" class="ld-btn ld-block" data-testid="preview-bundle" :disabled="loading || !out" @click="exportBundle"><Icon name="package" />导出测试包（含预览图）</button>
          </div>
        </aside>
      </div>
    </div>
  </div>
</template>
