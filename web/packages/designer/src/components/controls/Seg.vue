<script setup lang="ts" generic="T extends string | number | boolean | undefined">
import Icon from '../Icon.vue';

defineProps<{
  modelValue: T;
  options: Array<{ value: T; label?: string; icon?: string; title?: string }>;
  label?: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ (e: 'update:modelValue', v: T): void }>();
</script>

<template>
  <div class="ld-field">
    <span v-if="label" class="ld-field-label">{{ label }}</span>
    <div class="ld-seg" role="radiogroup">
      <button
        v-for="o in options"
        :key="String(o.value)"
        type="button"
        role="radio"
        class="ld-seg-btn"
        :class="{ 'is-active': o.value === modelValue }"
        :aria-checked="o.value === modelValue"
        :title="o.title ?? o.label"
        :disabled="disabled"
        @click="emit('update:modelValue', o.value)"
      >
        <Icon v-if="o.icon" :name="o.icon" :size="16" />
        <span v-if="o.label">{{ o.label }}</span>
      </button>
    </div>
  </div>
</template>
