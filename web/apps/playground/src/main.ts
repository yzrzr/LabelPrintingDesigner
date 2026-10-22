import type { LabelTemplate, VariableField } from '@labelkit/core';
import { createIndexedDbStore, LabelDesigner } from '@labelkit/designer';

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

const AUTOSAVE = 'autosave';
/** Pre-M7 localStorage keys, migrated into IndexedDB once. */
const LEGACY_AUTOSAVE = 'labelkit.playground.autosave';
const LEGACY_LIBRARY = 'labelkit.playground.templates';

const params = new URLSearchParams(location.search);
const fixtureParam = params.get('fixture');
const fresh = params.has('fresh');
const store = createIndexedDbStore(params.get('db') ?? 'labelkit-playground');

async function migrateLocalStorage() {
  try {
    const lib = JSON.parse(localStorage.getItem(LEGACY_LIBRARY) ?? 'null') as Record<string, { template: LabelTemplate }> | null;
    if (lib) for (const [id, e] of Object.entries(lib)) await store.save({ ...e.template, meta: { ...e.template.meta, id } });
    const draft = localStorage.getItem(LEGACY_AUTOSAVE);
    if (draft && !(await store.getItem(AUTOSAVE))) await store.setItem(AUTOSAVE, JSON.parse(draft));
    localStorage.removeItem(LEGACY_LIBRARY);
    localStorage.removeItem(LEGACY_AUTOSAVE);
  } catch {
    /* corrupt legacy data: ignore */
  }
}

async function main() {
  let initial: LabelTemplate | undefined;
  let initialVars = hostVariables;
  let initialData = hostData;
  const fx = fixtureParam ? fixtures.find((f) => f.name === fixtureParam) : undefined;
  if (fx) {
    initial = fx.template;
    initialVars = fx.template.variableSchema?.length ? fx.template.variableSchema : hostVariables;
    initialData = fx.data;
  } else if (!fresh) {
    await migrateLocalStorage();
    initial = (await store.getItem<LabelTemplate>(AUTOSAVE).catch(() => undefined)) ?? undefined;
  }

  const designer = LabelDesigner.create('#designer', {
    template: initial,
    variables: initialVars,
    sampleData: initialData,
    layout: (params.get('layout') as 'auto' | 'touch' | 'desktop' | null) ?? 'auto',
    fonts: { manifestUrl: '/fonts/manifest.json', baseUrl: '/' },
    // Standalone mode (TL-12): built-in samples + "我的模板" and imported library packs in IndexedDB.
    templateLibrary: { userTemplates: store, catalogStore: store },
  });

  (window as unknown as { designer: LabelDesigner }).designer = designer;

  // Draft autosave (ED-12).
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  designer.on('change', ({ template }) => {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => void store.setItem(AUTOSAVE, template).catch(() => undefined), 500);
  });

  designer.on('save', async ({ template }) => {
    await store.save(template);
    await designer.editor.library.refreshUser();
    note(`已保存到本地（IndexedDB）：${template.meta?.name ?? ''}`);
    return true;
  });

  window.addEventListener('beforeunload', (e) => {
    if (designer.isDirty()) e.preventDefault();
  });

  const fixtureSel = document.getElementById('fixtures') as HTMLSelectElement;
  fixtureSel.replaceChildren();
  const fixtureHead = document.createElement('option');
  fixtureHead.value = '';
  fixtureHead.textContent = '— 打开测试样例 —';
  fixtureSel.append(fixtureHead);
  for (const f of fixtures) {
    const opt = document.createElement('option');
    opt.value = f.name;
    opt.textContent = `${f.template.meta?.name ?? f.name}（${f.name}）`;
    fixtureSel.append(opt);
  }
  fixtureSel.addEventListener('change', () => {
    const f = fixtures.find((x) => x.name === fixtureSel.value);
    fixtureSel.value = '';
    if (!f) return;
    if (designer.isDirty() && !confirm('当前模板有未保存的修改，确定打开示例吗？')) return;
    designer.setVariables(f.template.variableSchema?.length ? f.template.variableSchema : hostVariables);
    designer.setSampleData(f.data);
    designer.setTemplate(f.template);
  });

  document.getElementById('mine')!.addEventListener('click', () => designer.openLibrary('mine'));
}

const noteEl = document.getElementById('note')!;
function note(text: string) {
  noteEl.textContent = text;
}

void main();
