import type { LabelTemplate, VariableField } from '@labelkit/core';
import { defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch, type PropType } from 'vue';
import { LabelDesigner } from './api';
import type { DesignerEventName, DesignerMode, DesignerOptions } from './types';

const EVENTS: DesignerEventName[] = ['ready', 'change', 'dirtyChange', 'save', 'selectionChange', 'elementAdd', 'elementRemove', 'import', 'export', 'fontMissing', 'validate', 'error'];

/**
 * Vue 3 component wrapper. `v-model:template` receives the exported template on save.
 * The designer runs in its own shadow root, so host styles never leak in.
 */
export const LabelDesignerView = defineComponent({
  name: 'LabelDesignerView',
  props: {
    options: { type: Object as PropType<DesignerOptions>, default: () => ({}) },
    template: { type: Object as PropType<LabelTemplate>, default: undefined },
    variables: { type: Array as PropType<VariableField[]>, default: undefined },
    sampleData: { type: null as unknown as PropType<unknown>, default: undefined },
    mode: { type: String as PropType<DesignerMode>, default: undefined },
  },
  emits: [...EVENTS, 'update:template'],
  setup(props, { emit, expose }) {
    const el = ref<HTMLDivElement | null>(null);
    const designer = shallowRef<LabelDesigner | null>(null);
    let lastEmitted: LabelTemplate | undefined;
    onMounted(() => {
      const d = LabelDesigner.create(el.value!, {
        ...props.options,
        ...(props.template ? { template: props.template } : {}),
        ...(props.variables ? { variables: props.variables } : {}),
        ...(props.sampleData !== undefined ? { sampleData: props.sampleData } : {}),
        ...(props.mode ? { mode: props.mode } : {}),
      });
      for (const name of EVENTS) d.on(name, (p) => emit(name, p));
      d.on('save', ({ template }) => {
        lastEmitted = template;
        emit('update:template', template);
      });
      designer.value = d;
    });
    watch(
      () => props.template,
      (t) => {
        if (t && t !== lastEmitted) designer.value?.setTemplate(t);
      },
    );
    watch(
      () => props.variables,
      (v) => v && designer.value?.setVariables(v),
    );
    watch(
      () => props.sampleData,
      (v) => designer.value?.setSampleData(v),
    );
    watch(
      () => props.mode,
      (m) => m && designer.value?.setMode(m),
    );
    onBeforeUnmount(() => designer.value?.destroy());
    expose({ designer });
    return () => h('div', { ref: el, class: 'label-designer-view', style: 'width:100%;height:100%' });
  },
});
