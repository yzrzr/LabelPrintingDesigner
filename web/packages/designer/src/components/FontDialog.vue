<script setup lang="ts">
import { computed } from 'vue';
import type { FontFaceState, FontProblem } from '../editor/editor';
import { useEditor } from './context';
import Icon from './Icon.vue';

const ed = useEditor();

const STATUS: Record<FontFaceState['status'], { label: string; cls: string; icon: string }> = {
  loading: { label: '加载中', cls: '', icon: 'more' },
  ok: { label: '指纹一致', cls: 'is-ok', icon: 'check' },
  mismatch: { label: '指纹与清单不一致', cls: 'is-warn', icon: 'warn' },
  failed: { label: '加载失败', cls: 'is-error', icon: 'warn' },
};

const families = computed(() => {
  void ed.renderVersion.value;
  const usage = ed.fontReport.value.usage;
  const faces = ed.fontFaces.value;
  return ed.fonts.descriptors().map((d) => ({
    d,
    isDefault: d.family === ed.fonts.defaultFamily,
    faces: faces.filter((f) => f.family === d.family).sort((a, b) => a.weight - b.weight),
    chain: ed.fonts.fallbackChain(d.family),
    uses: usage.get(d.family)?.length ?? 0,
  }));
});

const problems = computed(() => ed.fontReport.value.problems);
const counts = computed(() => {
  const f = ed.fontFaces.value;
  return { faces: f.length, ok: f.filter((x) => x.status === 'ok').length, bad: f.filter((x) => x.status === 'failed' || x.status === 'mismatch').length };
});

function weightLabel(w: number, style: string) {
  const n = w <= 300 ? '细体' : w < 500 ? '常规' : w < 600 ? '中等' : w < 800 ? '粗体' : '特粗';
  return `${n} ${w}${style === 'italic' ? ' 斜体' : ''}`;
}

function mb(n?: number) {
  return n ? `${(n / 1048576).toFixed(1)} MB` : '';
}

function kindLabel(p: FontProblem) {
  return p.kind === 'missing' ? '缺失（已回退）' : p.kind === 'fingerprint' ? '指纹不一致' : '加载失败';
}

/** Select the affected top-level elements; with none, enter the stack of the first affected child and select its affected children. */
function selectElements(ids: string[]) {
  const top = new Set(ed.template.value.elements.map((e) => e.id));
  const sel = ids.filter((id) => top.has(id));
  if (sel.length) {
    if (ed.scope.value) ed.exitScope();
    ed.setSelection(sel);
  } else if (ids.some((id) => ed.focusElement(id))) {
    const here = new Set(ed.container.value.elements.map((e) => e.id));
    ed.setSelection(ids.filter((id) => here.has(id)));
  } else if (ed.scope.value) ed.exitScope();
  ed.ui.fontsOpen = false;
}

function close() {
  ed.ui.fontsOpen = false;
}
</script>

<template>
  <div class="ld-modal-backdrop" data-testid="fonts" @keydown.esc.stop="close" @click.self="close">
    <div class="ld-modal ld-fonts" role="dialog" aria-label="字体管理" tabindex="-1">
      <header class="ld-modal-head">
        <strong>字体管理</strong>
        <span class="ld-muted" data-testid="fonts-summary">
          {{ families.length }} 个字体 · {{ counts.faces }} 个字重文件
          <template v-if="ed.fontFaces.value.some((f) => f.status === 'loading')"> · {{ ed.fontState.status === 'loading' ? '正在加载…' : '其余字重加载中…' }}</template>
          <template v-else-if="counts.bad"> · {{ counts.bad }} 个文件有问题</template>
          <template v-else-if="counts.faces"> · 全部校验通过</template>
        </span>
        <span class="ld-tb-spacer"></span>
        <span class="ld-muted">默认/回退字体：{{ ed.fonts.defaultFamily }}</span>
        <button type="button" class="ld-btn ld-icon-btn" title="关闭（Esc）" data-testid="fonts-close" @click="close"><Icon name="close" /></button>
      </header>
      <div class="ld-fonts-body">
        <section v-if="problems.length" class="ld-fonts-problems" data-testid="fonts-problems">
          <div class="ld-subtitle">当前模板的字体问题（{{ problems.length }}）</div>
          <ul class="ld-issues">
            <li v-for="(p, i) in problems" :key="i" :class="{ 'is-error': p.kind !== 'fingerprint' }" :data-testid="'font-problem-' + p.kind" @click="selectElements(p.elementIds)">
              <Icon name="warn" :size="14" />
              <span>
                <strong>{{ kindLabel(p) }}</strong>：{{ p.message }}
                <span v-if="p.elementIds.length" class="ld-muted">（影响元素：{{ p.elementIds.join('、') }}，点击选中）</span>
              </span>
            </li>
          </ul>
        </section>
        <p v-if="ed.fontState.status === 'error'" class="ld-error">{{ ed.fontState.message }}</p>
        <table class="ld-lib-table ld-fonts-table" data-testid="fonts-table">
          <thead>
            <tr>
              <th>字体</th>
              <th>字重文件与指纹</th>
              <th>回退</th>
              <th>授权</th>
              <th>本模板使用</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="f in families" :key="f.d.family" :data-testid="'font-row-' + f.d.family">
              <td>
                <strong>{{ f.d.displayName ?? f.d.family }}</strong>
                <div class="ld-muted">{{ f.d.family }}</div>
                <span v-if="f.d.builtin" class="ld-badge">内置</span>
                <span v-if="f.isDefault" class="ld-badge t-list">默认</span>
              </td>
              <td>
                <div v-for="face in f.faces" :key="face.weight + face.style" class="ld-font-face" :class="STATUS[face.status].cls" :data-testid="`font-face-${f.d.family}-${face.weight}`">
                  <span class="ld-font-face-name">{{ weightLabel(face.weight, face.style) }}</span>
                  <span class="ld-font-status"><Icon :name="STATUS[face.status].icon" :size="13" />{{ STATUS[face.status].label }}</span>
                  <code :title="`清单：${face.expectedSha256 ?? '未声明'}\n实际：${face.actualSha256 ?? '未计算'}`">{{ (face.actualSha256 ?? face.expectedSha256 ?? '—').slice(0, 16) }}…</code>
                  <span class="ld-muted">{{ mb(face.bytes) }}</span>
                  <div v-if="face.error" class="ld-error">{{ face.error }}</div>
                  <div v-else-if="face.status === 'mismatch'" class="ld-muted">清单 {{ face.expectedSha256?.slice(0, 16) }}…，仍使用此文件并告警（与 Go 端一致）</div>
                </div>
              </td>
              <td class="ld-muted">{{ f.chain.join(' → ') || '—' }}</td>
              <td class="ld-fonts-license">{{ f.d.license ?? '未提供授权说明' }}</td>
              <td>{{ f.uses ? `${f.uses} 个元素` : '—' }}</td>
            </tr>
            <tr v-if="!families.length">
              <td colspan="5" class="ld-empty">没有已注册的字体</td>
            </tr>
          </tbody>
        </table>
        <p class="ld-hint">
          字体由系统统一注册（与打印端共用同一份字体清单，按 sha256 指纹校验）。只支持静态 TTF/OTF；WOFF/WOFF2 与可变字体不可用。 模板缺字体时按「回退」列回退到默认字体并在画布上标出；字体文件与模板记录的指纹不一致时，换行和字宽可能与设计时不同。
          商业字体（如微软雅黑、方正系列）即便内部使用，复制到服务器或其他电脑也可能超出授权范围，注册前请确认授权。
        </p>
      </div>
    </div>
  </div>
</template>
