<script setup lang="ts">
defineProps<{ modelValue: boolean | undefined; label: string; disabled?: boolean; testid?: string }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>();
</script>

<template>
  <label class="ld-check" :class="{ 'is-disabled': disabled }">
    <input type="checkbox" :checked="!!modelValue" :disabled="disabled" :data-testid="testid" @change="emit('update:modelValue', ($event.target as HTMLInputElement).checked)" />
    <span class="ld-check-box" aria-hidden="true"></span>
    <span>{{ label }}</span>
  </label>
</template>
