<script setup lang="ts">
import { ELEMENT_LABELS, type ElementType } from '@labelkit/core';
import { computed } from 'vue';
import { useEditor } from '../context';
import Icon from '../Icon.vue';

const ed = useEditor();
// 纵向排列通过“组成”创建，不在插入面板里提供。
type PanelType = Exclude<ElementType, 'stack'>;
const ICONS: Record<PanelType, string> = { text: 'text', image: 'image', barcode: 'barcode', qrcode: 'qrcode', line: 'line', rect: 'rect', list: 'list' };
const HINTS: Record<PanelType, string> = {
  text: '固定文字或 {{变量}}',
  image: 'Logo、图标，自动二值化',
  barcode: 'Code128 / EAN / Code39',
  qrcode: '网址、追溯码',
  line: '分隔线、虚线',
  rect: '边框、色块',
  list: '订单明细等循环区域',
};
const types = computed<PanelType[]>(() => {
  const all: PanelType[] = ['text', 'barcode', 'qrcode', 'image', 'line', 'rect', 'list'];
  const allowed = ed.options.features?.elements;
  return all.filter((t) => (!allowed || allowed.includes(t)) && !(t === 'list' && ed.scope.value));
});

function onDragStart(e: DragEvent, type: ElementType) {
  e.dataTransfer?.setData('application/x-labelkit', JSON.stringify({ kind: 'element', type }));
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
}
</script>

<template>
  <div class="ld-panel-body">
    <p class="ld-hint">点击添加到画布中央，或用鼠标拖到指定位置。</p>
    <div class="ld-insert-grid">
      <button
        v-for="t in types"
        :key="t"
        type="button"
        class="ld-insert-btn"
        :data-testid="'add-' + t"
        :disabled="ed.readonly"
        draggable="true"
        @dragstart="onDragStart($event, t)"
        @click="ed.addElement(t)"
      >
        <Icon :name="ICONS[t]" :size="24" />
        <span class="ld-insert-name">{{ ELEMENT_LABELS[t] }}</span>
        <span class="ld-insert-hint">{{ HINTS[t] }}</span>
      </button>
    </div>
  </div>
</template>
