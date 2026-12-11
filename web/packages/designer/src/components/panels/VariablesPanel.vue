<script setup lang="ts">
import type { VariableField } from '@labelkit/core';
import { computed, ref } from 'vue';
import { isStackScope } from '../../editor/scope';
import { flattenVariables, SYSTEM_VARIABLES, TYPE_LABELS, type FlatVariable } from '../../editor/variables';
import { useEditor } from '../context';
import Icon from '../Icon.vue';

const ed = useEditor();
/** A list section scope (row template, header, footer). A stack adds no scope of its own: it behaves as the top level. */
const inListScope = computed(() => !!ed.scope.value && !isStackScope(ed.scope.value));
const q = ref('');
const collapsed = ref(new Set<string>());

const fromHost = computed(() => ed.variables.value.length > 0);
const inRow = computed(() => !!ed.container.value.list && ed.container.value.section === 'row');
const rowSource = computed(() => (inRow.value ? ed.container.value.list!.props.source : null));

const flat = computed(() => {
  const all = flattenVariables(ed.effectiveVariables.value);
  const k = q.value.trim().toLowerCase();
  const hiddenPrefixes = [...collapsed.value];
  const under = (path: string, p: string) => path.startsWith(p + '.') || path.startsWith(p + '[].');
  if (k) {
    // Matching groups keep their fields; matching fields keep their parent groups.
    const hits = all.filter((v) => v.path.toLowerCase().includes(k) || v.label.toLowerCase().includes(k)).map((v) => v.path);
    return all.filter((v) => hits.some((h) => h === v.path || under(v.path, h) || under(h, v.path)));
  }
  return all.filter((v) => !hiddenPrefixes.some((p) => under(v.path, p)));
});

const sample = computed(() => ed.testData.value);

function sampleOf(v: FlatVariable): string {
  if (v.type === 'object' || v.type === 'list') return '';
  const segs = v.path.split('.');
  let cur: unknown = Array.isArray(sample.value) ? sample.value[0] : sample.value;
  for (const s of segs) {
    const key = s.replace(/\[\]$/, '');
    cur = (cur as Record<string, unknown> | undefined)?.[key];
    if (s.endsWith('[]')) cur = Array.isArray(cur) ? cur[0] : undefined;
  }
  if (cur === undefined || cur === null) return '';
  return typeof cur === 'object' ? JSON.stringify(cur) : String(cur);
}

function usable(v: FlatVariable): boolean {
  if (v.type === 'object') return false;
  if (!v.inList) return true;
  return !!rowSource.value && v.path.startsWith(rowSource.value + '[].');
}

function toggle(v: FlatVariable) {
  const s = new Set(collapsed.value);
  if (s.has(v.path)) s.delete(v.path);
  else s.add(v.path);
  collapsed.value = s;
}

function activate(v: FlatVariable) {
  if (ed.readonly) return;
  if (v.type === 'object') return toggle(v);
  if (v.type === 'list') {
    if (ed.scope.value) {
      ed.toast(isStackScope(ed.scope.value) ? '纵向排列内不能放列表' : '已在列表编辑中，请先退出再插入新的列表');
      return;
    }
    ed.bindVariable(v.path, v.field);
    return;
  }
  if (!usable(v)) {
    ed.toast(`「${v.label}」是列表字段：请先双击列表进入行模板编辑，或点击列表分组插入一个列表`);
    return;
  }
  ed.bindVariable(v.path, v.field);
}

function system(path: string) {
  if (ed.readonly) return;
  ed.bindVariable(path, { key: path, type: 'string' } as VariableField);
}

function onDragStart(e: DragEvent, v: FlatVariable) {
  if (!usable(v) && v.type !== 'list') return e.preventDefault();
  e.dataTransfer?.setData('application/x-labelkit', JSON.stringify({ kind: 'variable', path: v.path }));
}

const selectedTarget = computed(() => {
  const s = ed.selectedElements.value;
  if (s.length !== 1) return null;
  const t = s[0].type;
  if (t === 'image' && !ed.allowsImageVariable()) return null;
  return t === 'text' || t === 'barcode' || t === 'qrcode' || t === 'image' ? s[0] : null;
});
</script>

<template>
  <div class="ld-panel-body" data-testid="variables-panel">
    <p class="ld-hint">
      <template v-if="selectedTarget">点击变量：绑定到选中的{{ { text: '文字', barcode: '条码', qrcode: '二维码', image: '图片' }[selectedTarget.type as 'text'] }}元素。</template>
      <template v-else>点击变量：在画布上新建绑定该变量的文字；点击列表分组：插入循环列表。</template>
      <br />
      <span class="ld-muted">{{ fromHost ? '变量由宿主系统提供' : '使用模板自带的变量定义' }}</span>
    </p>
    <input v-model="q" class="ld-input" placeholder="搜索变量名或路径" data-testid="var-search" />
    <ul class="ld-vars">
      <li
        v-for="v in flat"
        :key="v.path"
        class="ld-var"
        :class="{ 'is-group': v.type === 'object' || v.type === 'list', 'is-disabled': !usable(v) && v.type !== 'list' && v.type !== 'object' }"
        :style="{ paddingLeft: 8 + v.depth * 16 + 'px' }"
        :data-testid="'var-' + v.path"
        :draggable="!ed.readonly"
        @dragstart="onDragStart($event, v)"
        @click="activate(v)"
      >
        <button v-if="v.type === 'object' || v.type === 'list'" type="button" class="ld-btn ld-icon-btn ld-btn-ghost ld-caret" @click.stop="toggle(v)">
          <Icon :name="collapsed.has(v.path) ? 'right' : 'down'" :size="14" />
        </button>
        <span class="ld-var-main">
          <span class="ld-var-label">{{ v.label }}</span>
          <code class="ld-var-path">{{ v.path }}</code>
        </span>
        <span class="ld-var-sample" :title="sampleOf(v)">{{ sampleOf(v) }}</span>
        <span class="ld-badge" :class="'t-' + v.type">{{ TYPE_LABELS[v.type] }}</span>
        <button v-if="v.type === 'list' && !ed.scope.value && !ed.readonly" type="button" class="ld-btn ld-btn-sm" :data-testid="'insert-list-' + v.path" @click.stop="activate(v)">插入列表</button>
      </li>
      <li v-if="!flat.length" class="ld-empty">没有变量。宿主可通过 <code>variables</code> 选项注入分组变量。</li>
    </ul>
    <div class="ld-subtitle">系统变量</div>
    <div class="ld-chips">
      <button v-for="s in SYSTEM_VARIABLES.filter((x) => !x.listOnly || inListScope)" :key="s.path" type="button" class="ld-chip" :title="s.label" @click="system(s.path)">
        <code>{{ s.path }}</code> {{ s.label }}
      </button>
    </div>
  </div>
</template>
