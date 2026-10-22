import type { LabelTemplate, TemplateCatalog } from '@labelkit/core';
import type { CatalogStore, UserTemplateInfo, UserTemplateStore } from '../types';

const DB_VERSION = 1;
const TEMPLATES = 'templates';
const CATALOGS = 'catalogs';
const KV = 'kv';

interface StoredTemplate extends UserTemplateInfo {
  template: LabelTemplate;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务中止'));
  });
}

export function templateInfo(t: LabelTemplate, id = t.meta?.id ?? ''): UserTemplateInfo {
  return {
    id,
    name: t.meta?.name || id,
    updatedAt: t.meta?.updatedAt ?? new Date().toISOString(),
    size: { width: t.page.width, height: t.page.height },
    ...(t.meta?.origin ? { origin: t.meta.origin } : {}),
  };
}

/**
 * "我的模板", imported library packs and a small key/value area in one IndexedDB database
 * (TL-12 standalone mode). Values are structured clones, so templates round-trip exactly.
 */
export class IndexedDbStore implements UserTemplateStore, CatalogStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(readonly name = 'labelkit-designer') {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(this.name, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains(TEMPLATES)) db.createObjectStore(TEMPLATES, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(CATALOGS)) db.createObjectStore(CATALOGS, { keyPath: 'libraryId' });
        if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
      };
      r.onsuccess = () => {
        r.result.onversionchange = () => r.result.close();
        resolve(r.result);
      };
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用'));
    });
    return this.db;
  }

  private async run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
    const db = await this.open();
    const tx = db.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    const [v] = await Promise.all([r ? req(r) : Promise.resolve(undefined), done(tx)]);
    return v as T | undefined;
  }

  async list(): Promise<UserTemplateInfo[]> {
    const all = (await this.run<StoredTemplate[]>(TEMPLATES, 'readonly', (s) => s.getAll())) ?? [];
    return all.map(({ template: _t, ...info }) => info).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }

  async get(id: string): Promise<LabelTemplate | null> {
    const v = await this.run<StoredTemplate | undefined>(TEMPLATES, 'readonly', (s) => s.get(id));
    return v?.template ?? null;
  }

  async save(t: LabelTemplate): Promise<UserTemplateInfo> {
    const id = t.meta?.id;
    if (!id) throw new Error('模板缺少 meta.id');
    const info = templateInfo(t, id);
    await this.run(TEMPLATES, 'readwrite', (s) => s.put({ ...info, template: t } satisfies StoredTemplate));
    return info;
  }

  async remove(id: string): Promise<void> {
    await this.run(TEMPLATES, 'readwrite', (s) => s.delete(id));
  }

  async listCatalogs(): Promise<TemplateCatalog[]> {
    return (await this.run<TemplateCatalog[]>(CATALOGS, 'readonly', (s) => s.getAll())) ?? [];
  }

  async saveCatalog(c: TemplateCatalog): Promise<void> {
    await this.run(CATALOGS, 'readwrite', (s) => s.put(c));
  }

  async removeCatalog(libraryId: string): Promise<void> {
    await this.run(CATALOGS, 'readwrite', (s) => s.delete(libraryId));
  }

  async getItem<T>(key: string): Promise<T | undefined> {
    return this.run<T>(KV, 'readonly', (s) => s.get(key));
  }

  async setItem(key: string, value: unknown): Promise<void> {
    await this.run(KV, 'readwrite', (s) => s.put(value, key));
  }

  async removeItem(key: string): Promise<void> {
    await this.run(KV, 'readwrite', (s) => s.delete(key));
  }
}

export function createIndexedDbStore(name?: string): IndexedDbStore {
  return new IndexedDbStore(name);
}
