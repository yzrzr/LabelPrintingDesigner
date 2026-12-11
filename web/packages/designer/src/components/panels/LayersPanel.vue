<script setup lang="ts">
import { ELEMENT_LABELS, type LabelElement } from '@labelkit/core';
import { computed } from 'vue';
import { findList, isStackScope } from '../../editor/scope';
import { useEditor } from '../context';
import Icon from '../Icon.vue';

const ed = useEditor();
const ICONS: Record<string, string> = { text: 'text', image: 'image', barcode: 'barcode', qrcode: 'qrcode', line: 'line', rect: 'rect', list: 'list', stack: 'list' };

const stack = computed(() => (isStackScope(ed.scope.value) ? ed.container.value.stack : undefined));
const rows = computed(() => [...ed.container.value.elements].reverse());
const list = computed(() => (ed.scope.value && !isStackScope(ed.scope.value) ? findList(ed.template.value, ed.scope.value.listId) : undefined));

function title(el: LabelElement): string {
  if (el.name) return el.name;
  const base = ELEMENT_LABELS[el.type];
  if (el.type === 'text' || el.type === 'barcode' || el.type === 'qrcode') return `${base} ${el.props.content.slice(0, 24)}`;
  if (el.type === 'list') return `${base} ${el.props.source}`;
  if (el.type === 'stack') return `${base} ${el.id}`;
  return `${base} ${el.id}`;
}

function onClick(e: MouseEvent, el: LabelElement) {
  if (e.shiftKey || e.ctrlKey || e.metaKey || ed.ui.multiSelect) ed.toggleSelection(el.id);
  else ed.setSelection([el.id]);
}

const selected = computed(() => new Set(ed.selection.value));
</script>

<template>
  <div class="ld-panel-body">
    <div v-if="list" class="ld-breadcrumb">
      <button type="button" class="ld-btn ld-btn-sm" @click="ed.exitList()"><Icon name="back" :size="15" />标签</button>
      <span>›</span>
      <strong>{{ list.name ?? '列表 ' + list.props.source }}</strong>
    </div>
    <div v-if="list" class="ld-seg ld-seg-full">
      <button v-for="s in ['header', 'row', 'footer'] as const" :key="s" type="button" class="ld-seg-btn" :class="{ 'is-active': ed.container.value.section === s }" @click="ed.enterList(list.id, s)">
        {{ { header: '表头', row: '行模板', footer: '表尾' }[s] }}{{ s !== 'row' && !list.props[s] ? ' +' : '' }}
      </button>
    </div>
    <div v-if="stack" class="ld-breadcrumb">
      <button type="button" class="ld-btn ld-btn-sm" data-testid="layers-exit-stack" @click="ed.exitScope()"><Icon name="back" :size="15" />标签</button>
      <span>›</span>
      <strong>{{ stack.name ?? '纵向排列 ' + stack.id }}</strong>
    </div>
    <ul class="ld-layers" role="listbox" aria-label="图层">
      <li
        v-for="el in rows"
        :key="el.id"
        class="ld-layer"
        :class="{ 'is-selected': selected.has(el.id), 'is-hidden': el.hidden }"
        role="option"
        :aria-selected="selected.has(el.id)"
        :data-testid="'layer-' + el.id"
        @click="onClick($event, el)"
        @dblclick="el.type === 'list' && !ed.scope.value ? ed.enterList(el.id) : el.type === 'stack' && !ed.scope.value ? ed.enterStack(el.id) : el.type === 'text' ? ed.startTextEdit(el.id) : undefined"
      >
        <Icon :name="ICONS[el.type]" :size="16" />
        <span class="ld-layer-name">{{ title(el) }}</span>
        <span v-if="el.printable === false" class="ld-badge">不打印</span>
        <button type="button" class="ld-btn ld-icon-btn ld-btn-ghost" :title="el.hidden ? '显示' : '隐藏'" :disabled="ed.readonly" @click.stop="ed.toggleFlag([el.id], 'hidden')"><Icon :name="el.hidden ? 'eyeOff' : 'eye'" :size="16" /></button>
        <button type="button" class="ld-btn ld-icon-btn ld-btn-ghost" :title="el.locked ? '解锁' : '锁定'" :disabled="ed.readonly" @click.stop="ed.toggleFlag([el.id], 'locked')"><Icon :name="el.locked ? 'lock' : 'unlock'" :size="16" /></button>
      </li>
      <li v-if="!rows.length" class="ld-empty">{{ list || stack ? '此区域还没有元素，从「插入」或「变量」添加' : '还没有元素' }}</li>
    </ul>
    <div v-if="ed.selection.value.length && !ed.readonly" class="ld-row ld-layer-actions">
      <button type="button" class="ld-btn" title="置于顶层" @click="ed.reorder(ed.selection.value, 'front')">置顶</button>
      <button type="button" class="ld-btn ld-icon-btn" title="上移一层" @click="ed.reorder(ed.selection.value, 'forward')"><Icon name="up" /></button>
      <button type="button" class="ld-btn ld-icon-btn" title="下移一层" @click="ed.reorder(ed.selection.value, 'backward')"><Icon name="down" /></button>
      <button type="button" class="ld-btn" title="置于底层" @click="ed.reorder(ed.selection.value, 'back')">置底</button>
    </div>
  </div>
</template>
