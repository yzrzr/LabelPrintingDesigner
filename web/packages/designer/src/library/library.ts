import {
  checkVariableContract,
  importTemplate,
  printerFit,
  readLibraryPack,
  referencedVariables,
  renderLabel,
  sampleDataFromVariables,
  templateFromPreset,
  validateCatalog,
  type CatalogEntry,
  type LabelTemplate,
  type PrinterFit,
  type RenderOutput,
  type TemplateCatalog,
  type TemplateRef,
} from '@labelkit/core';
import { reactive, shallowRef } from 'vue';
import { bitmapToCanvas } from '../editor/browser';
import type { Editor } from '../editor/editor';
import type { TemplateLibraryOptions, UserTemplateInfo } from '../types';
import { BUILTIN_CATALOG, BUILTIN_LIBRARY_ID } from './builtin';

export type CatalogSource = 'builtin' | 'host' | 'imported';

export interface LoadedCatalog {
  catalog: TemplateCatalog;
  source: CatalogSource;
}

export interface LibraryItem {
  key: string;
  catalog: TemplateCatalog;
  entry: CatalogEntry;
  source: CatalogSource;
}

export interface ContractCheck {
  /** False when the host defines no variables (nothing to check against). */
  checked: boolean;
  required: string[];
  missing: string[];
}

function newTemplateId(): string {
  return `tpl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Template library state for one designer: catalogs (TL-01…07) and "我的模板" (TL-12). */
export class TemplateLibrary {
  options: TemplateLibraryOptions;
  readonly catalogs = shallowRef<LoadedCatalog[]>([]);
  readonly state = reactive({
    loading: false,
    loaded: false,
    errors: [] as string[],
    user: [] as UserTemplateInfo[],
    userLoading: false,
    userError: '',
  });
  /** Rendered or static thumbnail per item key ('' while pending, 'error' on failure). */
  readonly thumbs = reactive<Record<string, string>>({});

  private templates = new Map<string, Promise<LabelTemplate>>();
  private thumbQueue: Promise<unknown> = Promise.resolve();

  constructor(private editor: Editor) {
    this.options = editor.options.templateLibrary ?? {};
  }

  get enabled(): boolean {
    const o = this.options;
    return this.editor.options.features?.panels?.library !== false && (o.showBuiltin !== false || !!o.catalogs?.length || !!o.loadCatalogs || !!o.userTemplates || !!o.catalogStore);
  }

  setOptions(o: TemplateLibraryOptions) {
    this.options = o;
    this.templates.clear();
    for (const k of Object.keys(this.thumbs)) delete this.thumbs[k];
    this.state.loaded = false;
    this.state.user = [];
    if (this.editor.ui.libraryOpen) void this.refresh();
  }

  async refresh(): Promise<void> {
    this.templates.clear();
    for (const k of Object.keys(this.thumbs)) delete this.thumbs[k];
    const o = this.options;
    const list: LoadedCatalog[] = [];
    const errors: string[] = [];
    const add = (c: TemplateCatalog, source: CatalogSource) => {
      const errs = validateCatalog(c);
      if (errs.length) errors.push(`模板库「${(c as Partial<TemplateCatalog>)?.name ?? '?'}」无效：${errs.slice(0, 3).map((e) => `${e.path} ${e.message}`).join('；')}`);
      else if (list.some((x) => x.catalog.libraryId === c.libraryId)) errors.push(`模板库 ID 重复：${c.libraryId}`);
      else list.push({ catalog: c, source });
    };
    if (o.showBuiltin !== false) list.push({ catalog: BUILTIN_CATALOG, source: 'builtin' });
    for (const c of o.catalogs ?? []) add(c, 'host');
    this.state.loading = true;
    try {
      if (o.loadCatalogs) for (const c of await o.loadCatalogs()) add(c, 'host');
    } catch (e) {
      errors.push(`模板库加载失败：${errText(e)}`);
    }
    try {
      if (o.catalogStore) for (const c of await o.catalogStore.listCatalogs()) add(c, 'imported');
    } catch (e) {
      errors.push(`本地模板库读取失败：${errText(e)}`);
    }
    this.catalogs.value = list;
    this.state.errors = errors;
    this.state.loading = false;
    this.state.loaded = true;
    await this.refreshUser();
  }

  items(): LibraryItem[] {
    return this.catalogs.value.flatMap(({ catalog, source }) => catalog.templates.map((entry) => ({ key: `${catalog.libraryId}/${entry.id}${entry.version ? `@${entry.version}` : ''}`, catalog, entry, source })));
  }

  fit(item: LibraryItem): PrinterFit {
    return printerFit(item.entry, this.editor.printer.value);
  }

  /** TL-06 against the host's variable definitions. */
  contract(required: string[] | undefined): ContractCheck {
    const vars = this.editor.variables.value;
    if (!vars.length) return { checked: false, required: required ?? [], missing: [] };
    const r = checkVariableContract(required, vars);
    return { checked: true, ...r };
  }

  templateContract(t: LabelTemplate): ContractCheck {
    return this.contract(t.meta?.requiredVariables?.length ? t.meta.requiredVariables : referencedVariables(t));
  }

  /** Lazy, cached and schema-checked template content of a library entry. */
  loadTemplate(item: LibraryItem): Promise<LabelTemplate> {
    let p = this.templates.get(item.key);
    if (!p) {
      p = (async () => {
        const { catalog, entry } = item;
        let raw: unknown = entry.template;
        if (!raw) {
          const base = catalog.baseUrl ?? (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/');
          const url = entry.templateUrl ? new URL(entry.templateUrl, base).href : undefined;
          const ref: TemplateRef = { libraryId: catalog.libraryId, templateId: entry.id, ...(entry.version ? { version: entry.version } : {}), ...(entry.templateUrl ? { templateUrl: entry.templateUrl } : {}), ...(url ? { url } : {}) };
          if (this.options.loadTemplate) raw = await this.options.loadTemplate(ref);
          else {
            if (!url) throw new Error('模板没有 templateUrl');
            const res = await fetch(url);
            if (!res.ok) throw new Error(`模板加载失败：HTTP ${res.status}`);
            raw = await res.json();
          }
        }
        return importTemplate(raw).template;
      })();
      p.catch(() => this.templates.delete(item.key));
      this.templates.set(item.key, p);
    }
    return p;
  }

  async render(item: LibraryItem, data?: unknown, maxLabels = 1): Promise<{ template: LabelTemplate; out: RenderOutput }> {
    const ed = this.editor;
    const template = await this.loadTemplate(item);
    const d = data === undefined ? sampleDataFromVariables(template.variableSchema ?? []) : data;
    await this.editor.whenOutputFonts(template, d);
    const out = await renderLabel(template, d, { fonts: ed.fonts, images: ed.images, now: ed.now(), maxLabels });
    return { template, out };
  }

  /** TL-03: static thumbnail if the library has one, otherwise render with sample data (cached). */
  requestThumbnail(item: LibraryItem) {
    if (item.key in this.thumbs) return;
    if (item.entry.thumbnail) {
      const base = item.catalog.baseUrl ?? document.baseURI;
      this.thumbs[item.key] = /^data:/.test(item.entry.thumbnail) ? item.entry.thumbnail : new URL(item.entry.thumbnail, base).href;
      return;
    }
    if (this.editor.fontState.status !== 'ready') return;
    this.thumbs[item.key] = '';
    this.thumbQueue = this.thumbQueue.then(async () => {
      try {
        const { out } = await this.render(item);
        const p = out.pages[0];
        this.thumbs[item.key] = p ? bitmapToCanvas(p.bitmap, out.widthDots, out.heightDots).toDataURL('image/png') : 'error';
      } catch {
        this.thumbs[item.key] = 'error';
      }
    });
  }

  /** TL-05: copy a library template into the editor as a new, unsaved user template. */
  async createFrom(item: LibraryItem, name?: string): Promise<LabelTemplate | null> {
    const ed = this.editor;
    if (ed.readonly || ed.options.features?.allowCreate === false) return null;
    let src: LabelTemplate;
    try {
      src = await this.loadTemplate(item);
    } catch (e) {
      ed.showDialog('无法新建', `模板「${item.entry.name}」加载失败：${errText(e)}`);
      return null;
    }
    const t = templateFromPreset(src, item.catalog, item.entry, { id: newTemplateId(), name: name ?? item.entry.name, now: ed.now() });
    const c = this.templateContract(t);
    ed.setTemplate(t, { markSaved: false });
    ed.ui.libraryOpen = false;
    const origin = t.meta!.origin!;
    ed.events.emit('templateCreateFromPreset', { template: t, preset: null, source: { ...origin, missingVariables: c.missing } });
    const fit = this.fit(item);
    const notes = fit.ok ? [] : fit.reasons.map((r) => `打印机：${r}`);
    if (c.missing.length || notes.length)
      ed.showDialog('从模板新建', c.missing.length ? `已新建「${t.meta!.name}」。模板需要以下变量，当前系统没有定义（打印时这些位置为空，请联系实施人员补充或修改绑定）：` : `已新建「${t.meta!.name}」。`, [...c.missing, ...notes]);
    else ed.toast(`已从「${item.entry.name}」新建，保存后生效`);
    return t;
  }

  // ---------------------------------------------------------------------------
  // "我的模板"

  get store() {
    return this.options.userTemplates;
  }

  async refreshUser(): Promise<void> {
    const s = this.store;
    if (!s) return;
    this.state.userLoading = true;
    try {
      this.state.user = await s.list();
      this.state.userError = '';
    } catch (e) {
      this.state.userError = errText(e);
    } finally {
      this.state.userLoading = false;
    }
  }

  private async getUser(id: string): Promise<LabelTemplate> {
    const t = await this.store!.get(id);
    if (!t) throw new Error('模板不存在或已被删除');
    return importTemplate(t).template;
  }

  async openUser(id: string): Promise<boolean> {
    const ed = this.editor;
    try {
      const t = await this.getUser(id);
      ed.setTemplate(t);
      ed.ui.libraryOpen = false;
      this.reportContract(t, '打开模板');
      return true;
    } catch (e) {
      ed.showDialog('打开失败', errText(e));
      return false;
    }
  }

  /** Show the TL-06 result for a template that was just opened or imported. */
  reportContract(t: LabelTemplate, title: string): string[] {
    const c = this.templateContract(t);
    if (c.missing.length) this.editor.showDialog(title, `模板「${t.meta?.name ?? ''}」用到以下变量，当前系统没有定义（打印时这些位置为空）：`, c.missing);
    return c.missing;
  }

  private async userAction(fn: () => Promise<unknown>, ok?: string): Promise<boolean> {
    try {
      await fn();
      if (ok) this.editor.toast(ok);
      await this.refreshUser();
      return true;
    } catch (e) {
      this.editor.toast(errText(e), 'error');
      return false;
    }
  }

  saveAs(name: string): Promise<boolean> {
    const ed = this.editor;
    return this.userAction(async () => {
      const t = ed.exportTemplate();
      const now = t.meta?.updatedAt;
      t.meta = { ...t.meta, id: newTemplateId(), name, createdAt: now };
      await this.store!.save(t);
      ed.setTemplate(t);
    }, `已另存为「${name}」`);
  }

  rename(id: string, name: string): Promise<boolean> {
    const ed = this.editor;
    return this.userAction(async () => {
      const t = await this.getUser(id);
      t.meta = { ...t.meta, name, updatedAt: new Date(ed.now()).toISOString().replace(/\.\d{3}Z$/, 'Z') };
      await this.store!.save(t);
      if (ed.template.value.meta?.id === id) {
        if (ed.dirty.value) ed.edit((d) => void ((d.meta ??= {}).name = name), { label: '重命名' });
        else ed.setTemplate({ ...ed.template.value, meta: { ...ed.template.value.meta, name } });
      }
    }, '已重命名');
  }

  copy(id: string): Promise<boolean> {
    return this.userAction(async () => {
      const t = await this.getUser(id);
      const now = new Date(this.editor.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
      t.meta = { ...t.meta, id: newTemplateId(), name: `${t.meta?.name ?? id} 副本`, createdAt: now, updatedAt: now };
      await this.store!.save(t);
    }, '已复制');
  }

  remove(id: string): Promise<boolean> {
    return this.userAction(() => this.store!.remove(id), '已删除');
  }

  async saveShared(): Promise<boolean> {
    const fn = this.options.saveShared;
    if (!fn) return false;
    return this.userAction(() => fn(this.editor.exportTemplate()), '已保存为共享模板');
  }

  // ---------------------------------------------------------------------------
  // Library packs (TL-12 import)

  async importPack(file: Blob): Promise<boolean> {
    const ed = this.editor;
    const cs = this.options.catalogStore;
    if (!cs) return false;
    try {
      const c = readLibraryPack(new Uint8Array(await file.arrayBuffer()), (raw) => importTemplate(raw).template);
      const clash = this.catalogs.value.find((x) => x.catalog.libraryId === c.libraryId && x.source !== 'imported');
      if (c.libraryId === BUILTIN_LIBRARY_ID || clash) throw new Error(`模板库 ID「${c.libraryId}」与现有模板库冲突`);
      await cs.saveCatalog(c);
      await this.refresh();
      ed.toast(`已导入模板库「${c.name}」（${c.templates.length} 个模板）`);
      return true;
    } catch (e) {
      const details = (e as { errors?: Array<{ path: string; message: string }> }).errors?.slice(0, 20).map((x) => `${x.path || '/'}：${x.message}`);
      ed.showDialog('导入模板库失败', errText(e), details);
      return false;
    }
  }

  async removeCatalog(libraryId: string): Promise<void> {
    await this.options.catalogStore?.removeCatalog(libraryId);
    for (const k of [...this.templates.keys()]) if (k.startsWith(libraryId + '/')) this.templates.delete(k);
    for (const k of Object.keys(this.thumbs)) if (k.startsWith(libraryId + '/')) delete this.thumbs[k];
    await this.refresh();
  }
}
