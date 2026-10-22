<script setup lang="ts">
import { flattenCategories, sizeKey, type LabelTemplate } from '@labelkit/core';
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { bitmapToCanvas, pickFile } from '../editor/browser';
import type { LibraryItem } from '../library/library';
import { useEditor } from './context';
import Icon from './Icon.vue';

const ed = useEditor();
const lib = ed.library;
const tab = computed({ get: () => ed.ui.libraryTab, set: (v) => (ed.ui.libraryTab = v) });
const query = ref('');
const category = ref<{ libraryId: string; id?: string } | null>(null);
const sizeFilter = ref('');
const tagFilter = ref('');
const hideUnfit = ref(lib.options.unfitPrinter === 'hide');
const selectedKey = ref('');
const previewData = ref<'sample' | 'current'>('sample');
const preview = shallowRef<{ url: string; pages: number; warnings: number; template: LabelTemplate } | null>(null);
const previewError = ref('');
const previewLoading = ref(false);
const canCreate = computed(() => !ed.readonly && ed.options.features?.allowCreate !== false);
const showMine = computed(() => !!lib.store);

onMounted(() => {
  if (!lib.state.loaded) void lib.refresh();
  else void lib.refreshUser();
});

const items = computed(() => {
  void lib.catalogs.value;
  return lib.items();
});

function inCategory(it: LibraryItem): boolean {
  const c = category.value;
  if (!c) return true;
  if (it.catalog.libraryId !== c.libraryId) return false;
  if (!c.id) return true;
  const flat = flattenCategories(it.catalog.categories ?? []);
  const scope = new Set(flat.filter((x) => x.id === c.id || x.path.includes(c.id!)).map((x) => x.id));
  return !!it.entry.categoryId && scope.has(it.entry.categoryId);
}

function matches(it: LibraryItem): boolean {
  const e = it.entry;
  if (sizeFilter.value && sizeKey(e.size) !== sizeFilter.value) return false;
  if (tagFilter.value && !e.tags?.includes(tagFilter.value)) return false;
  if (hideUnfit.value && !lib.fit(it).ok) return false;
  const q = query.value.trim().toLowerCase();
  if (q) {
    const hay = [e.name, e.id, e.description ?? '', it.catalog.name, ...(e.tags ?? []), `${e.size.width}×${e.size.height}`].join(' ').toLowerCase();
    if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

const filtered = computed(() => items.value.filter((it) => inCategory(it) && matches(it)));
const sizes = computed(() => [...new Set(items.value.map((it) => sizeKey(it.entry.size)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
const tags = computed(() => [...new Set(items.value.flatMap((it) => it.entry.tags ?? []))]);
const tree = computed(() =>
  lib.catalogs.value.map(({ catalog, source }) => ({
    catalog,
    source,
    count: items.value.filter((it) => it.catalog === catalog && matches(it)).length,
    cats: flattenCategories(catalog.categories ?? []).map((c) => ({
      ...c,
      count: items.value.filter((it) => it.catalog === catalog && matches(it) && (it.entry.categoryId === c.id || flattenCategories(catalog.categories ?? []).some((x) => x.id === it.entry.categoryId && x.path.includes(c.id)))).length,
    })),
  })),
);
const selected = computed(() => filtered.value.find((it) => it.key === selectedKey.value) ?? filtered.value[0] ?? null);
const gridEl = ref<HTMLElement | null>(null);
let thumbObserver: IntersectionObserver | undefined;

function bindThumbs() {
  thumbObserver?.disconnect();
  const root = gridEl.value;
  if (!root) return;
  const cards = [...root.querySelectorAll<HTMLElement>('.ld-lib-card')];
  if (typeof IntersectionObserver === 'undefined') {
    for (const it of filtered.value) lib.requestThumbnail(it);
    return;
  }
  thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const el = en.target as HTMLElement;
        const it = filtered.value.find((x) => x.catalog.libraryId === el.dataset.libraryId && x.entry.id === el.dataset.entryId);
        if (!it) continue;
        lib.requestThumbnail(it);
        if (it.key in lib.thumbs) thumbObserver?.unobserve(el);
      }
    },
    { root: root.parentElement },
  );
  for (const el of cards) thumbObserver.observe(el);
}

watch([filtered, () => ed.fontState.status, gridEl], () => void nextTick(bindThumbs), { immediate: true });
onUnmounted(() => thumbObserver?.disconnect());

async function renderPreview() {
  const it = selected.value;
  preview.value = null;
  previewError.value = '';
  if (!it || ed.fontState.status !== 'ready') return;
  previewLoading.value = true;
  const key = it.key;
  try {
    const { template, out } = await lib.render(it, previewData.value === 'current' ? ed.testData.value : undefined, 20);
    if (selected.value?.key !== key) return;
    const p = out.pages[0];
    preview.value = { url: p ? bitmapToCanvas(p.bitmap, out.widthDots, out.heightDots).toDataURL('image/png') : '', pages: out.pages.length, warnings: out.warnings.length + out.errors.length, template };
  } catch (e) {
    previewError.value = e instanceof Error ? e.message : String(e);
  } finally {
    previewLoading.value = false;
  }
}
watch([() => selected.value?.key, previewData, () => ed.fontState.status], () => void renderPreview(), { immediate: true });

const contract = computed(() => (selected.value ? lib.contract(selected.value.entry.requiredVariables ?? preview.value?.template.meta?.requiredVariables) : null));
const fit = computed(() => (selected.value ? lib.fit(selected.value) : null));
const missingSet = computed(() => new Set(contract.value?.missing ?? []));

function cardContract(it: LibraryItem) {
  return lib.contract(it.entry.requiredVariables);
}

function sourceLabel(s: string) {
  return s === 'builtin' ? '内置' : s === 'imported' ? '已导入' : '系统';
}

function confirmDiscard(): boolean {
  return !ed.dirty.value || window.confirm('当前模板有未保存的修改，确定要继续吗？');
}

async function create() {
  const it = selected.value;
  if (!it || !confirmDiscard()) return;
  await lib.createFrom(it);
}

async function importPack() {
  const f = await pickFile('.zip,.json,application/zip,application/json');
  if (f) await lib.importPack(f);
}

function close() {
  ed.ui.libraryOpen = false;
}

// --- 我的模板 -----------------------------------------------------------------

const renaming = ref('');
const renameText = ref('');
const deleting = ref('');
const saveAsOpen = ref(false);
const saveAsName = ref('');
const saveAsInput = ref<HTMLInputElement | null>(null);
const currentId = computed(() => ed.template.value.meta?.id);
const perms = computed(() => ({
  rename: lib.options.allowRename !== false && !ed.readonly,
  copy: lib.options.allowCopy !== false && !ed.readonly,
  remove: lib.options.allowDelete !== false && !ed.readonly,
  saveAs: lib.options.allowSaveAs !== false && !ed.readonly,
}));

function originLabel(o?: { libraryId: string; templateId: string; version?: string }) {
  if (!o) return '';
  const c = lib.catalogs.value.find((x) => x.catalog.libraryId === o.libraryId)?.catalog;
  const e = c?.templates.find((t) => t.id === o.templateId);
  return `${c?.name ?? o.libraryId} / ${e?.name ?? o.templateId}${o.version ? ' v' + o.version : ''}`;
}

function fmtTime(s?: string) {
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString('zh-CN', { hour12: false });
}

function startRename(id: string, name: string) {
  renaming.value = id;
  renameText.value = name;
}

const vFocus = {
  mounted: (el: HTMLInputElement) => {
    el.focus();
    el.select();
  },
};

async function commitRename() {
  const id = renaming.value;
  const name = renameText.value.trim();
  renaming.value = '';
  if (id && name) await lib.rename(id, name);
}

async function open(id: string) {
  if (id !== currentId.value && !confirmDiscard()) return;
  await lib.openUser(id);
}

async function remove(id: string) {
  deleting.value = '';
  await lib.remove(id);
}

function startSaveAs() {
  saveAsOpen.value = true;
  saveAsName.value = `${ed.template.value.meta?.name ?? '标签'} 副本`;
  void nextTick(() => saveAsInput.value?.select());
}

async function commitSaveAs() {
  const name = saveAsName.value.trim();
  if (!name) return;
  saveAsOpen.value = false;
  await lib.saveAs(name);
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && !renaming.value && !saveAsOpen.value) close();
  e.stopPropagation();
}
</script>

<template>
  <div class="ld-modal-backdrop" data-testid="library" @keydown="onKey" @click.self="close">
    <div class="ld-modal ld-library" role="dialog" aria-label="模板库" tabindex="-1">
      <header class="ld-modal-head">
        <strong>模板库</strong>
        <div class="ld-seg">
          <button type="button" class="ld-seg-btn" :class="{ 'is-active': tab === 'library' }" data-testid="lib-tab-library" @click="tab = 'library'">预设模板</button>
          <button v-if="showMine" type="button" class="ld-seg-btn" :class="{ 'is-active': tab === 'mine' }" data-testid="lib-tab-mine" @click="tab = 'mine'">我的模板（{{ lib.state.user.length }}）</button>
        </div>
        <span class="ld-tb-spacer"></span>
        <span v-if="ed.printer.value" class="ld-muted">当前打印机：{{ ed.printer.value.name }}</span>
        <button type="button" class="ld-btn ld-icon-btn" title="关闭（Esc）" data-testid="lib-close" @click="close"><Icon name="close" /></button>
      </header>

      <div v-if="tab === 'library'" class="ld-lib-body">
        <aside class="ld-lib-side">
          <input v-model="query" class="ld-input" type="search" placeholder="搜索名称、标签、尺寸…" data-testid="lib-search" />
          <button type="button" class="ld-lib-cat" :class="{ 'is-active': !category }" data-testid="lib-cat-all" @click="category = null">
            <span>全部模板</span><span class="ld-muted">{{ items.filter(matches).length }}</span>
          </button>
          <template v-for="g in tree" :key="g.catalog.libraryId">
            <div class="ld-lib-group">
              <button type="button" class="ld-lib-cat is-lib" :class="{ 'is-active': category?.libraryId === g.catalog.libraryId && !category?.id }" :data-testid="'lib-catalog-' + g.catalog.libraryId" @click="category = { libraryId: g.catalog.libraryId }">
                <span>{{ g.catalog.name }}</span>
                <span class="ld-badge">{{ sourceLabel(g.source) }}</span>
                <span class="ld-muted">{{ g.count }}</span>
              </button>
              <button v-if="g.source === 'imported'" type="button" class="ld-btn ld-btn-sm ld-btn-ghost" title="移除导入的模板库" @click="lib.removeCatalog(g.catalog.libraryId)"><Icon name="trash" :size="14" /></button>
            </div>
            <button
              v-for="c in g.cats"
              :key="c.id"
              type="button"
              class="ld-lib-cat"
              :class="{ 'is-active': category?.libraryId === g.catalog.libraryId && category?.id === c.id }"
              :style="{ paddingLeft: 18 + c.depth * 14 + 'px' }"
              :data-testid="'lib-cat-' + c.id"
              @click="category = { libraryId: g.catalog.libraryId, id: c.id }"
            >
              <span>{{ c.name }}</span><span class="ld-muted">{{ c.count }}</span>
            </button>
          </template>
          <div class="ld-subtitle">筛选</div>
          <label class="ld-field">
            <span class="ld-field-label">尺寸</span>
            <select v-model="sizeFilter" class="ld-input ld-select" data-testid="lib-size">
              <option value="">全部尺寸</option>
              <option v-for="s in sizes" :key="s" :value="s">{{ s.replace('x', ' × ') }} mm</option>
            </select>
          </label>
          <label class="ld-field">
            <span class="ld-field-label">标签</span>
            <select v-model="tagFilter" class="ld-input ld-select" data-testid="lib-tag">
              <option value="">全部标签</option>
              <option v-for="t in tags" :key="t" :value="t">{{ t }}</option>
            </select>
          </label>
          <label class="ld-check"><input v-model="hideUnfit" type="checkbox" data-testid="lib-hide-unfit" /><span class="ld-check-box"></span><span>隐藏不适配当前打印机的模板</span></label>
          <span class="ld-tb-spacer"></span>
          <button v-if="lib.options.catalogStore" type="button" class="ld-btn ld-block" data-testid="lib-import-pack" title="catalog.json + 模板 + 缩略图（zip），或含内联模板的 catalog.json" @click="importPack"><Icon name="import" />导入模板库包</button>
        </aside>

        <section class="ld-lib-grid-wrap">
          <ul v-if="lib.state.errors.length" class="ld-issues ld-lib-errors">
            <li v-for="(e, i) in lib.state.errors" :key="i" class="is-error"><Icon name="warn" :size="14" />{{ e }}</li>
          </ul>
          <p v-if="lib.state.loading" class="ld-empty">正在加载模板库…</p>
          <p v-else-if="!filtered.length" class="ld-empty" data-testid="lib-empty">没有符合条件的模板</p>
          <div ref="gridEl" class="ld-lib-grid" data-testid="lib-grid">
            <button
              v-for="it in filtered"
              :key="it.key"
              type="button"
              class="ld-lib-card"
              :class="{ 'is-active': selected?.key === it.key, 'is-unfit': !lib.fit(it).ok }"
              :data-testid="'lib-card-' + it.entry.id"
              :data-library-id="it.catalog.libraryId"
              :data-entry-id="it.entry.id"
              @click="selectedKey = it.key"
              @dblclick="canCreate && create()"
            >
              <span class="ld-lib-thumb">
                <img v-if="lib.thumbs[it.key] && lib.thumbs[it.key] !== 'error'" :src="lib.thumbs[it.key]" :alt="it.entry.name" :style="{ aspectRatio: `${it.entry.size.width} / ${it.entry.size.height}` }" data-testid="lib-thumb" />
                <span v-else class="ld-lib-thumb-ph" :style="{ aspectRatio: `${it.entry.size.width} / ${it.entry.size.height}` }">{{ lib.thumbs[it.key] === 'error' ? '缩略图失败' : '…' }}</span>
              </span>
              <span class="ld-lib-name">{{ it.entry.name }}</span>
              <span class="ld-lib-meta">
                <span>{{ it.entry.size.width }}×{{ it.entry.size.height }} mm</span>
                <span v-if="it.entry.version" class="ld-badge">v{{ it.entry.version }}</span>
                <span v-if="!lib.fit(it).ok" class="ld-badge is-warn" :title="lib.fit(it).reasons.join('\n')">不适配打印机</span>
                <span v-if="cardContract(it).missing.length" class="ld-badge is-warn" :title="cardContract(it).missing.join('\n')">缺 {{ cardContract(it).missing.length }} 个变量</span>
              </span>
            </button>
          </div>
        </section>

        <aside class="ld-lib-detail" data-testid="lib-detail">
          <template v-if="selected">
            <div class="ld-lib-preview">
              <img v-if="preview?.url" :src="preview.url" :alt="selected.entry.name" data-testid="lib-preview-img" />
              <span v-else-if="previewError" class="ld-error">预览失败：{{ previewError }}</span>
              <span v-else class="ld-muted">{{ ed.fontState.status === 'ready' ? (previewLoading ? '正在渲染…' : '') : '等待字体加载…' }}</span>
            </div>
            <div class="ld-seg ld-seg-full">
              <button type="button" class="ld-seg-btn" :class="{ 'is-active': previewData === 'sample' }" @click="previewData = 'sample'">示例数据</button>
              <button type="button" class="ld-seg-btn" :class="{ 'is-active': previewData === 'current' }" data-testid="lib-preview-current" @click="previewData = 'current'">当前测试数据</button>
            </div>
            <h3 class="ld-lib-title" data-testid="lib-detail-name">{{ selected.entry.name }}</h3>
            <p v-if="selected.entry.description || preview?.template.meta?.description" class="ld-hint">{{ selected.entry.description ?? preview?.template.meta?.description }}</p>
            <dl class="ld-kv">
              <dt>尺寸</dt>
              <dd>{{ selected.entry.size.width }} × {{ selected.entry.size.height }} mm{{ selected.entry.minPrintWidth ? `（最小打印宽度 ${selected.entry.minPrintWidth} mm）` : '' }}</dd>
              <dt>版本</dt>
              <dd>{{ selected.entry.version ?? preview?.template.meta?.version ?? '—' }}</dd>
              <dt>模板库</dt>
              <dd>{{ selected.catalog.name }}（{{ sourceLabel(selected.source) }}，只读）</dd>
              <dt>适用打印机</dt>
              <dd>{{ selected.entry.printers?.join('、') || '未标注' }}</dd>
              <template v-if="preview">
                <dt>预览</dt>
                <dd>共 {{ preview.pages }} 张{{ preview.warnings ? ` · ${preview.warnings} 条提示` : '' }}</dd>
              </template>
              <template v-if="selected.entry.changelog">
                <dt>更新说明</dt>
                <dd>{{ selected.entry.changelog }}</dd>
              </template>
            </dl>
            <div v-if="fit && !fit.ok" class="ld-lib-alert" data-testid="lib-unfit">
              <Icon name="warn" :size="14" />
              <div>
                <strong>与当前打印机不匹配</strong>
                <div v-for="r in fit.reasons" :key="r">{{ r }}</div>
              </div>
            </div>
            <div class="ld-subtitle">所需变量（{{ contract?.required.length ?? 0 }}）</div>
            <p v-if="contract && !contract.checked" class="ld-hint">系统未定义变量，新建后按模板自带的变量说明使用。</p>
            <ul class="ld-lib-vars" data-testid="lib-vars">
              <li v-for="v in contract?.required ?? []" :key="v" :class="{ 'is-missing': missingSet.has(v) }"><Icon :name="missingSet.has(v) ? 'warn' : 'check'" :size="13" />{{ v }}</li>
            </ul>
            <p v-if="contract?.missing.length" class="ld-lib-missing" data-testid="lib-missing">当前系统缺少 {{ contract.missing.length }} 个变量，新建后这些位置打印为空。</p>
            <span class="ld-tb-spacer"></span>
            <button v-if="canCreate" type="button" class="ld-btn ld-primary ld-block" data-testid="lib-create" @click="create"><Icon name="plus" />从此模板新建</button>
            <p class="ld-hint">预设模板只读；新建得到一份可编辑的副本，并记录来源（模板库、模板、版本）。</p>
          </template>
          <p v-else class="ld-empty">选择一个模板查看详情</p>
        </aside>
      </div>

      <div v-else class="ld-lib-mine" data-testid="lib-mine">
        <div class="ld-row ld-lib-mine-bar">
          <template v-if="perms.saveAs">
            <button v-if="!saveAsOpen" type="button" class="ld-btn" data-testid="lib-save-as" @click="startSaveAs"><Icon name="save" />将当前模板另存为…</button>
            <form v-else class="ld-row" @submit.prevent="commitSaveAs">
              <input ref="saveAsInput" v-model="saveAsName" class="ld-input" data-testid="lib-save-as-name" placeholder="模板名称" @keydown.esc.stop="saveAsOpen = false" />
              <button type="submit" class="ld-btn ld-primary" data-testid="lib-save-as-ok">保存</button>
              <button type="button" class="ld-btn" @click="saveAsOpen = false">取消</button>
            </form>
          </template>
          <button v-if="lib.options.saveShared && !ed.readonly" type="button" class="ld-btn" data-testid="lib-save-shared" @click="lib.saveShared()">保存为共享模板</button>
          <span class="ld-tb-spacer"></span>
          <span class="ld-muted">{{ lib.state.userLoading ? '正在读取…' : lib.state.userError ? '读取失败：' + lib.state.userError : `${lib.state.user.length} 个模板` }}</span>
        </div>
        <table class="ld-lib-table">
          <thead>
            <tr>
              <th>名称</th>
              <th>尺寸</th>
              <th>来源</th>
              <th>修改时间</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in lib.state.user" :key="u.id" :data-testid="'mine-' + u.id" :class="{ 'is-current': u.id === currentId }">
              <td>
                <form v-if="renaming === u.id" @submit.prevent="commitRename">
                  <input v-model="renameText" class="ld-input" v-focus data-testid="mine-rename-input" @keydown.esc.stop="renaming = ''" @blur="commitRename" />
                </form>
                <template v-else>
                  <strong data-testid="mine-name">{{ u.name }}</strong>
                  <span v-if="u.id === currentId" class="ld-badge t-list">当前</span>
                </template>
              </td>
              <td>{{ u.size ? `${u.size.width}×${u.size.height} mm` : '' }}</td>
              <td class="ld-muted">{{ originLabel(u.origin) || '自建' }}</td>
              <td class="ld-muted">{{ fmtTime(u.updatedAt) }}</td>
              <td class="ld-lib-actions">
                <button type="button" class="ld-btn ld-btn-sm ld-primary" data-testid="mine-open" @click="open(u.id)">打开</button>
                <button v-if="perms.rename" type="button" class="ld-btn ld-btn-sm" data-testid="mine-rename" @click="startRename(u.id, u.name)">重命名</button>
                <button v-if="perms.copy" type="button" class="ld-btn ld-btn-sm" data-testid="mine-copy" @click="lib.copy(u.id)">复制</button>
                <template v-if="perms.remove">
                  <button v-if="deleting !== u.id" type="button" class="ld-btn ld-btn-sm" data-testid="mine-delete" @click="deleting = u.id">删除</button>
                  <button v-else type="button" class="ld-btn ld-btn-sm ld-danger" data-testid="mine-delete-confirm" @click="remove(u.id)">确认删除</button>
                </template>
              </td>
            </tr>
            <tr v-if="!lib.state.user.length && !lib.state.userLoading">
              <td colspan="5" class="ld-empty">还没有保存的模板。保存（Ctrl+S）或「另存为」后显示在这里。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
