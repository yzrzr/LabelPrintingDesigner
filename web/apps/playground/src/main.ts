import type { LabelTemplate, VariableField } from '@labelkit/core';
import { LabelDesigner } from '@labelkit/designer';

interface Fixture {
  name: string;
  template: LabelTemplate;
  data: unknown;
}

const templates = import.meta.glob<LabelTemplate>('../../../../spec/fixtures/*/template.json', { eager: true, import: 'default' });
const datas = import.meta.glob<unknown>('../../../../spec/fixtures/*/data.json', { eager: true, import: 'default' });

const fixtures: Fixture[] = Object.entries(templates)
  .map(([path, template]) => {
    const name = /fixtures\/([^/]+)\//.exec(path)![1];
    return { name, template, data: datas[path.replace('template.json', 'data.json')] ?? {} };
  })
  .sort((a, b) => (a.name.startsWith('order') ? -1 : 0) - (b.name.startsWith('order') ? -1 : 0) || a.name.localeCompare(b.name));

const order = fixtures.find((f) => f.name === 'order-60x40');
/** The playground plays the host: it injects the order variable groups and test data. */
const hostVariables: VariableField[] = order?.template.variableSchema ?? [];
const hostData = order?.data;

const AUTOSAVE = 'labelkit.playground.autosave';
const LIBRARY = 'labelkit.playground.templates';

type Library = Record<string, { name: string; template: LabelTemplate; savedAt: string }>;

function loadLibrary(): Library {
  try {
    return JSON.parse(localStorage.getItem(LIBRARY) ?? '{}') as Library;
  } catch {
    return {};
  }
}

function saveLibrary(lib: Library) {
  localStorage.setItem(LIBRARY, JSON.stringify(lib));
}

const params = new URLSearchParams(location.search);
const fixtureParam = params.get('fixture');
const fresh = params.has('fresh');

let initial: LabelTemplate | undefined;
let initialVars = hostVariables;
let initialData = hostData;
const fx = fixtureParam ? fixtures.find((f) => f.name === fixtureParam) : undefined;
if (fx) {
  initial = fx.template;
  initialVars = fx.template.variableSchema?.length ? fx.template.variableSchema : hostVariables;
  initialData = fx.data;
} else if (!fresh) {
  try {
    const raw = localStorage.getItem(AUTOSAVE);
    if (raw) initial = JSON.parse(raw) as LabelTemplate;
  } catch {
    /* corrupt draft */
  }
}

const designer = LabelDesigner.create('#designer', {
  template: initial,
  variables: initialVars,
  sampleData: initialData,
  layout: (params.get('layout') as 'auto' | 'touch' | 'desktop' | null) ?? 'auto',
  fonts: { manifestUrl: '/fonts/manifest.json', baseUrl: '/' },
});

(window as unknown as { designer: LabelDesigner }).designer = designer;

// Draft autosave (ED-12) and "my templates" (TL-12, localStorage stand-in for IndexedDB).
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
designer.on('change', ({ template }) => {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    try {
      localStorage.setItem(AUTOSAVE, JSON.stringify(template));
    } catch {
      /* quota */
    }
  }, 500);
});

designer.on('save', ({ template }) => {
  const lib = loadLibrary();
  const id = template.meta?.id ?? `tpl_${Date.now()}`;
  lib[id] = { name: template.meta?.name ?? id, template, savedAt: new Date().toISOString() };
  saveLibrary(lib);
  renderDrafts(id);
  note(`已保存到本地：${lib[id].name}`);
  return true;
});

window.addEventListener('beforeunload', (e) => {
  if (designer.isDirty()) e.preventDefault();
});

const fixtureSel = document.getElementById('fixtures') as HTMLSelectElement;
const draftSel = document.getElementById('drafts') as HTMLSelectElement;
const noteEl = document.getElementById('note')!;

function note(text: string) {
  noteEl.textContent = text;
}

fillSelect(
  fixtureSel,
  '— 打开示例 —',
  fixtures.map((f) => ({ value: f.name, label: `${f.template.meta?.name ?? f.name}（${f.name}）` })),
);
fixtureSel.addEventListener('change', () => {
  const f = fixtures.find((x) => x.name === fixtureSel.value);
  fixtureSel.value = '';
  if (!f) return;
  if (designer.isDirty() && !confirm('当前模板有未保存的修改，确定打开示例吗？')) return;
  designer.setVariables(f.template.variableSchema?.length ? f.template.variableSchema : hostVariables);
  designer.setSampleData(f.data);
  designer.setTemplate(f.template);
});

function fillSelect(sel: HTMLSelectElement, placeholder: string, options: { value: string; label: string; selected?: boolean }[]) {
  sel.replaceChildren();
  const head = document.createElement('option');
  head.value = '';
  head.textContent = placeholder;
  sel.append(head);
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    if (o.selected) opt.selected = true;
    sel.append(opt);
  }
}

function renderDrafts(selected = '') {
  const lib = loadLibrary();
  const entries = Object.entries(lib).sort((a, b) => b[1].savedAt.localeCompare(a[1].savedAt));
  const options = entries.map(([id, e]) => ({ value: id, label: e.name, selected: id === selected }));
  if (entries.length) options.push({ value: '__delete', label: '删除当前所选…', selected: false });
  fillSelect(draftSel, entries.length ? `— ${entries.length} 个本地模板 —` : '— 暂无 —', options);
}

let lastDraft = '';
draftSel.addEventListener('change', () => {
  const lib = loadLibrary();
  if (draftSel.value === '__delete') {
    if (lastDraft && lib[lastDraft] && confirm(`删除本地模板「${lib[lastDraft].name}」？`)) {
      delete lib[lastDraft];
      saveLibrary(lib);
    }
    renderDrafts();
    return;
  }
  const e = lib[draftSel.value];
  if (!e) return;
  if (designer.isDirty() && !confirm('当前模板有未保存的修改，确定切换吗？')) return renderDrafts(lastDraft);
  lastDraft = draftSel.value;
  designer.setTemplate(e.template);
});

document.getElementById('saveAs')!.addEventListener('click', () => {
  const t = designer.getTemplate();
  const name = prompt('模板名称', `${t.meta?.name ?? '标签'} 副本`);
  if (!name) return;
  const id = `tpl_${Date.now().toString(36)}`;
  t.meta = { ...t.meta, id, name };
  designer.setTemplate(t);
  void designer.editor.save();
});

renderDrafts();
