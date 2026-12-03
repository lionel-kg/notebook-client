'use client';

import type { Item, Page } from '@/components/album/types';

/**
 * Mode hors ligne : ce qui doit survivre à une coupure réseau (et à la fermeture de l'onglet)
 * est gardé sur l'appareil, dans IndexedDB.
 *
 * - drafts : modifications d'un album pas encore enregistrées sur le serveur,
 *   avec l'état du serveur dont elles partent (pour les fusionner au retour du réseau) ;
 * - photos : photos ajoutées sans connexion, envoyées dès que le réseau revient.
 *   En attendant, elles ont un identifiant provisoire « local-… » et s'affichent depuis l'appareil.
 *
 * Les pages et les photos déjà vues sont, elles, gardées en cache par le service worker (public/sw.js).
 */

const DB_NAME = 'notre-album';
const DB_VERSION = 1;

export interface Draft {
  albumId: string;
  /** État du serveur au moment des modifications */
  base: Page[];
  /** État local (avec les modifications) */
  pages: Page[];
  at: number;
}

export interface PendingPhoto {
  id: string;
  albumId: string;
  blob: Blob;
  width: number;
  height: number;
  at: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB indisponible'));
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'albumId' });
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' }).createIndex('albumId', 'albumId');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => {
      dbPromise = null;
      throw e;
    });
  }
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

/* ------------------------------ Brouillons ------------------------------ */

export const drafts = {
  get: (albumId: string) => run<Draft | undefined>('drafts', 'readonly', (s) => s.get(albumId)).catch(() => undefined),
  put: (draft: Draft) => run('drafts', 'readwrite', (s) => s.put(draft)).then(() => undefined),
  del: (albumId: string) =>
    run('drafts', 'readwrite', (s) => s.delete(albumId))
      .then(() => undefined)
      .catch(() => undefined),
};

/* ------------------------------ Photos en attente ------------------------------ */

const LOCAL_PREFIX = 'local-';
export const isLocalPhotoId = (id: string) => id.startsWith(LOCAL_PREFIX);
export const newLocalPhotoId = () => LOCAL_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const isLocalItem = (it: Item) => it.type === 'photo' && isLocalPhotoId(it.photoId);

/** Photos de l'appareil affichées en attendant leur envoi (identifiant provisoire → adresse locale). */
const localUrls = new Map<string, string>();
/** Photos envoyées depuis : identifiant provisoire → identifiant définitif (copier-coller, annulation…) */
const aliases = new Map<string, string>();

export const localPhotoUrl = (id: string) => localUrls.get(id);
export const resolvePhotoId = (id: string) => aliases.get(id) ?? id;

export function showLocalPhoto(id: string, blob: Blob) {
  if (!localUrls.has(id)) localUrls.set(id, URL.createObjectURL(blob));
}

export const pendingPhotos = {
  put: (p: PendingPhoto) => run('photos', 'readwrite', (s) => s.put(p)).then(() => undefined),
  list: (albumId: string) =>
    run<PendingPhoto[]>('photos', 'readonly', (s) => s.index('albumId').getAll(albumId)).catch(() => [] as PendingPhoto[]),
  /** La photo est en ligne : on retient son identifiant définitif et on la retire de l'appareil. */
  done: (id: string, realId: string) => {
    aliases.set(id, realId);
    return run('photos', 'readwrite', (s) => s.delete(id))
      .then(() => undefined)
      .catch(() => undefined);
  },
};

/** Remplace les identifiants provisoires des photos envoyées. Garde les mêmes objets quand rien ne change. */
export function remapPhotos(pages: Page[], map: Map<string, string>): Page[] {
  let changed = false;
  const out = pages.map((pg) => {
    if (!pg.items.some((it) => it.type === 'photo' && map.has(it.photoId))) return pg;
    changed = true;
    return {
      ...pg,
      items: pg.items.map((it) => (it.type === 'photo' && map.has(it.photoId) ? { ...it, photoId: map.get(it.photoId)! } : it)),
    };
  });
  return changed ? out : pages;
}

/** Les pages sans les photos pas encore envoyées (le serveur ne les connaît pas encore). */
export function withoutLocalPhotos(pages: Page[]): Page[] {
  let changed = false;
  const out = pages.map((pg) => {
    if (!pg.items.some(isLocalItem)) return pg;
    changed = true;
    return { ...pg, items: pg.items.filter((it) => !isLocalItem(it)) };
  });
  return changed ? out : pages;
}

export const hasLocalPhotos = (pages: Page[]) => pages.some((pg) => pg.items.some(isLocalItem));

/* ------------------------------ Divers ------------------------------ */

/** Erreur réseau (pas de connexion, serveur injoignable) — à distinguer d'un refus du serveur. */
export class OfflineError extends Error {
  constructor() {
    super('Pas de connexion');
    this.name = 'OfflineError';
  }
}
export const isOfflineError = (e: unknown) => e instanceof OfflineError;

/** Nom du cache des réponses de l'API dans le service worker (voir public/sw.js). */
const API_CACHE = 'api-v1';

/** À la déconnexion : les réponses gardées pour le hors-ligne dépendent du compte. */
export async function clearAccountCache() {
  try {
    await caches.delete(API_CACHE);
  } catch {
    // pas de Cache Storage (navigation privée…)
  }
}
