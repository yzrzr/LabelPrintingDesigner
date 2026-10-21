<script setup lang="ts">
import { sampleDataFromVariables } from '@labelkit/core';
import { computed, ref, watch } from 'vue';
import type { DataSource } from '../../editor/editor';
import { useEditor } from '../context';

const ed = useEditor();
const draft = ref(ed.manualData.value);
const error = computed(() => ed.manualDataError.value);
const hasHost = computed(() => ed.hostData.value !== undefined);

const sources = computed<Array<{ v: DataSource; l: string; disabled?: boolean }>>(() => [
  { v: 'sample', l: '变量示例值' },
  { v: 'host', l: '宿主测试数据', disabled: !hasHost.value },
  { v: 'manual', l: '手动 JSON' },
]);

const preview = computed(() => JSON.stringify(ed.testData.value, null, 2));
const records = computed(() => (Array.isArray(ed.testData.value) ? ed.testData.value.length : 1));

function fillFrom(kind: 'sample' | 'current') {
  draft.value = kind === 'sample' ? JSON.stringify(sampleDataFromVariables(ed.effectiveVariables.value), null, 2) : preview.value;
}

function apply() {
  if (ed.setManualData(draft.value)) ed.toast('测试数据已应用');
}

function pickSource(s: DataSource) {
  if (s !== 'manual') return ed.setDataSource(s);
  if (!draft.value.trim()) fillFrom('current');
  if (!ed.setManualData(draft.value)) ed.setDataSource('manual');
}

watch(
  () => ed.manualData.value,
  (v) => {
    if (v && v !== draft.value) draft.value = v;
  },
);
</script>

<template>
  <div class="ld-panel-body" data-testid="data-panel">
    <div class="ld-subtitle">测试数据来源</div>
    <div class="ld-seg ld-seg-full">
      <button
        v-for="s in sources"
        :key="s.v"
        type="button"
        class="ld-seg-btn"
        :class="{ 'is-active': ed.dataSource.value === s.v }"
        :disabled="s.disabled"
        :data-testid="'data-src-' + s.v"
        @click="pickSource(s.v)"
      >
        {{ s.l }}
      </button>
    </div>
    <p class="ld-hint">画布与预览都用这里的数据渲染。对象 = 一条记录，数组 = 多条记录（预览中可翻页）。当前 {{ records }} 条记录。</p>
    <template v-if="ed.dataSource.value === 'manual'">
      <textarea v-model="draft" class="ld-input ld-code" spellcheck="false" rows="16" data-testid="data-json"></textarea>
      <div v-if="error" class="ld-error">JSON 有误：{{ error }}</div>
      <div class="ld-row">
        <button type="button" class="ld-btn ld-primary" data-testid="data-apply" @click="apply">应用</button>
        <button type="button" class="ld-btn" @click="fillFrom('sample')">用示例值填充</button>
      </div>
    </template>
    <pre v-else class="ld-code ld-code-view">{{ preview }}</pre>
  </div>
</template>
