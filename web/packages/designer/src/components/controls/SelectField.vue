<script setup lang="ts" generic="T extends string | number">
defineProps<{
  modelValue: T | undefined;
  options: Array<{ value: T; label: string }>;
  label?: string;
  disabled?: boolean;
  placeholder?: string;
  testid?: string;
}>();
const emit = defineEmits<{ (e: 'update:modelValue', v: T): void }>();

function onChange(e: Event, options: Array<{ value: T; label: string }>) {
  const idx = (e.target as HTMLSelectElement).selectedIndex - 1;
  if (idx >= 0) emit('update:modelValue', options[idx].value);
}
</script>

<template>
  <label class="ld-field">
    <span v-if="label" class="ld-field-label">{{ label }}</span>
    <select class="ld-input ld-select" :disabled="disabled" :data-testid="testid" @change="onChange($event, options)">
      <option value="" disabled :selected="!options.some((o) => o.value === modelValue)">{{ placeholder ?? '请选择' }}</option>
      <option v-for="o in options" :key="String(o.value)" :selected="o.value === modelValue">{{ o.label }}</option>
    </select>
  </label>
</template>
