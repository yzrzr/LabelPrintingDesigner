<script setup lang="ts">
import { mmToUnit, unitToMm } from '@labelkit/core';
import { computed, ref, watch } from 'vue';
import { useEditor } from '../context';
import Icon from '../Icon.vue';

/**
 * Number input with stepper buttons (TC-21). `kind: 'len'` values are mm and shown in the
 * current display unit; other kinds are shown as-is.
 */
const props = withDefaults(
  defineProps<{
    modelValue: number | undefined;
    label?: string;
    kind?: 'len' | 'raw';
    step?: number;
    min?: number;
    max?: number;
    decimals?: number;
    suffix?: string;
    placeholder?: string;
    disabled?: boolean;
    testid?: string;
  }>(),
  { kind: 'raw', step: 1, decimals: 2 },
);
const emit = defineEmits<{ (e: 'update:modelValue', v: number | undefined): void; (e: 'commit'): void }>();
const ed = useEditor();

const dpi = computed(() => ed.template.value.printProfile?.dpi ?? 203);
const unit = computed(() => (props.kind === 'len' ? ed.ui.unit : null));
const unitStep = computed(() => {
  if (props.kind !== 'len') return props.step;
  return unit.value === 'inch' ? 0.01 : unit.value === 'dot' ? 1 : props.step;
});
const unitDecimals = computed(() => (props.kind !== 'len' ? props.decimals : unit.value === 'inch' ? 3 : unit.value === 'dot' ? 0 : 2));
const suffixText = computed(() => props.suffix ?? (props.kind === 'len' ? { mm: 'mm', inch: 'in', dot: 'dot' }[ed.ui.unit] : ''));

function toDisplay(v: number | undefined): string {
  if (v === undefined || Number.isNaN(v)) return '';
  const d = props.kind === 'len' ? mmToUnit(v, ed.ui.unit, dpi.value) : v;
  const p = Math.pow(10, unitDecimals.value);
  return String(Math.round(d * p) / p);
}

function fromDisplay(s: string): number | undefined {
  const t = s.trim();
  if (!t) return undefined;
  const n = Number(t);
  if (!Number.isFinite(n)) return NaN;
  return props.kind === 'len' ? unitToMm(n, ed.ui.unit, dpi.value) : n;
}

const text = ref(toDisplay(props.modelValue));
const focused = ref(false);
watch(
  () => [props.modelValue, ed.ui.unit, dpi.value],
  () => {
    if (!focused.value) text.value = toDisplay(props.modelValue);
  },
);

function clampV(v: number): number {
  let x = v;
  if (props.min !== undefined) x = Math.max(props.min, x);
  if (props.max !== undefined) x = Math.min(props.max, x);
  return Math.round(x * 10000) / 10000;
}

function commit() {
  const v = fromDisplay(text.value);
  if (v === undefined) emit('update:modelValue', undefined);
  else if (Number.isNaN(v)) text.value = toDisplay(props.modelValue);
  else emit('update:modelValue', clampV(v));
  emit('commit');
}

function stepBy(dir: number) {
  if (props.disabled) return;
  const cur = props.kind === 'len' ? mmToUnit(props.modelValue ?? 0, ed.ui.unit, dpi.value) : (props.modelValue ?? 0);
  const p = Math.pow(10, unitDecimals.value);
  const next = Math.round((cur + dir * unitStep.value) * p) / p;
  const v = props.kind === 'len' ? unitToMm(next, ed.ui.unit, dpi.value) : next;
  emit('update:modelValue', clampV(v));
  text.value = toDisplay(clampV(v));
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    commit();
    (e.target as HTMLInputElement).select();
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    stepBy(e.key === 'ArrowUp' ? (e.shiftKey ? 10 : 1) : e.shiftKey ? -10 : -1);
  } else if (e.key === 'Escape') {
    text.value = toDisplay(props.modelValue);
    (e.target as HTMLInputElement).blur();
  }
}
</script>

<template>
  <label class="ld-field ld-num" :class="{ 'is-disabled': disabled }">
    <span v-if="label" class="ld-field-label">{{ label }}</span>
    <span class="ld-num-box">
      <button type="button" class="ld-num-btn" tabindex="-1" :disabled="disabled" aria-label="减少" @click="stepBy(-1)"><Icon name="minus" :size="14" /></button>
      <input
        v-model="text"
        class="ld-input"
        inputmode="decimal"
        :placeholder="placeholder"
        :disabled="disabled"
        :data-testid="testid"
        @focus="
          focused = true;
          ($event.target as HTMLInputElement).select();
        "
        @blur="
          focused = false;
          commit();
        "
        @keydown="onKey"
      />
      <span v-if="suffixText" class="ld-num-suffix">{{ suffixText }}</span>
      <button type="button" class="ld-num-btn" tabindex="-1" :disabled="disabled" aria-label="增加" @click="stepBy(1)"><Icon name="plus" :size="14" /></button>
    </span>
  </label>
</template>
