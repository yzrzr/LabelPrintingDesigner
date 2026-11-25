<script setup lang="ts">
import { computed, ref } from 'vue';
import { useEditor } from '../context';
import { flattenVariables, suggestedExpression, SYSTEM_VARIABLES } from '../../editor/variables';
import Icon from '../Icon.vue';
import Popover from './Popover.vue';

/** Variable picker. `mode: 'expr'` emits `{{path}}`; `mode: 'path'` emits the bare path. */
const props = withDefaults(defineProps<{ mode?: 'expr' | 'path'; listsOnly?: boolean; title?: string }>(), { mode: 'expr' });
const emit = defineEmits<{ (e: 'pick', v: string): void }>();
const ed = useEditor();
const open = ref(false);
const q = ref('');

const items = computed(() => {
  const inRow = ed.container.value.list && ed.container.value.section === 'row';
  const inList = !!ed.container.value.list;
  let vars = flattenVariables(ed.effectiveVariables.value);
  if (props.listsOnly) vars = vars.filter((v) => v.type === 'list');
  else vars = vars.filter((v) => v.type !== 'object' && v.type !== 'list' && (!v.inList || inRow));
  const out = vars.map((v) => ({ key: v.path, label: v.label, path: props.listsOnly ? v.path : ed.bindingPath(v.path), type: v.type, depth: v.depth }));
  if (!props.listsOnly)
    for (const s of SYSTEM_VARIABLES) if (!s.listOnly || inList) out.push({ key: s.path, label: s.label, path: s.path, type: 'string', depth: 0 });
  const k = q.value.trim().toLowerCase();
  return k ? out.filter((o) => o.path.toLowerCase().includes(k) || o.label.toLowerCase().includes(k)) : out;
});

function pick(path: string, type: string) {
  emit('pick', props.mode === 'path' ? path : suggestedExpression(path, type as never));
  open.value = false;
}
</script>

<template>
  <span class="ld-varpicker">
    <button type="button" class="ld-btn ld-btn-sm" :title="title ?? '插入变量'" @click="open = !open"><Icon name="variable" :size="15" /><span>变量</span></button>
    <Popover :open="open" align="right" portal testid="pop-vars" @close="open = false">
      <input v-model="q" class="ld-input ld-varpicker-search" placeholder="搜索变量" />
      <div class="ld-varpicker-list">
        <button v-for="it in items" :key="it.key" type="button" class="ld-menu-item" :style="{ paddingLeft: 10 + it.depth * 12 + 'px' }" :title="`${it.label} ${it.path}`" @click="pick(it.path, it.type)">
          <span>{{ it.label }}</span>
          <code class="ld-muted">{{ it.path }}</code>
        </button>
        <div v-if="!items.length" class="ld-empty">没有可用变量</div>
      </div>
    </Popover>
  </span>
</template>
