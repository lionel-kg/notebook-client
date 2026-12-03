import type { Page } from '@/components/album/types';
import { localPhotoUrl, OfflineError } from './offline';

export interface User {
  id: string;
  username: string;
}

export interface AlbumSummary {
  id: string;
  title: string;
  subtitle: string;
  deskColor: string;
  createdAt: string;
  updatedAt: string;
  pageCount: number;
  photoCount: number;
}

export interface Album {
  id: string;
  title: string;
  subtitle: string;
  deskColor: string;
  updatedAt: string;
}

export interface PublicAlbumSummary {
  id: string;
  title: string;
  subtitle: string;
  deskColor: string;
  updatedAt: string;
  owner: string;
  pageCount: number;
  photoCount: number;
}

export interface PublicAlbum extends Album {
  owner: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

interface RequestOpts extends RequestInit {
  /** Exiger la réponse du serveur : pas de copie gardée pour le hors-ligne (voir public/sw.js) */
  fresh?: boolean;
  /** Rempli après la requête : la réponse vient de la copie gardée sur l'appareil (hors ligne) */
  meta?: { fromCache?: boolean };
}

async function request<T>(path: string, { fresh, meta, ...init }: RequestOpts = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  if (fresh) headers.set('X-Fresh', '1');
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...init, headers, credentials: 'same-origin' });
  } catch {
    throw new OfflineError(); // pas de réseau
  }
  // Hors ligne et rien de gardé sur l'appareil (réponse du service worker)
  if (res.headers.get('X-Offline') === '1') throw new OfflineError();
  if (meta) meta.fromCache = res.headers.get('X-From-Cache') === '1';
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Erreur réseau');
  return data as T;
}

export const api = {
  me: () => request<{ user: User }>('/auth/me'),
  login: (username: string, password: string) =>
    request<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  register: (username: string, password: string) =>
    request<{ user: User }>('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),

  publicAlbums: () => request<{ albums: PublicAlbumSummary[] }>('/public/albums'),
  /** `fresh` : jamais la copie hors ligne (rattrapage après une coupure) ; `meta.fromCache` dit d'où vient la réponse. */
  publicAlbum: (id: string, opts: { fresh?: boolean; meta?: { fromCache?: boolean } } = {}) =>
    request<{ album: PublicAlbum; pages: Page[]; canEdit: boolean; isOwner: boolean }>(`/public/albums/${encodeURIComponent(id)}`, opts),

  listAlbums: () => request<{ albums: AlbumSummary[] }>('/albums'),
  createAlbum: (title: string, subtitle: string) =>
    request<{ album: Album }>('/albums', { method: 'POST', body: JSON.stringify({ title, subtitle }) }),
  getAlbum: (id: string) => request<{ album: Album; pages: Page[] }>(`/albums/${id}`),
  updateAlbum: (id: string, data: Partial<Pick<Album, 'title' | 'subtitle' | 'deskColor'>>) =>
    request<{ album: Album }>(`/albums/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteAlbum: (id: string) => request<void>(`/albums/${id}`, { method: 'DELETE' }),
  /** `clientId` identifie l'onglet : il ne se renvoie pas à lui-même sa propre modification en temps réel. */
  savePages: (id: string, pages: Page[], clientId?: string) =>
    request<{ ok: true; savedAt: string }>(`/albums/${id}/pages`, {
      method: 'PUT',
      body: JSON.stringify({ pages }),
      headers: clientId ? { 'X-Client-Id': clientId } : undefined,
    }),
  uploadPhoto: (albumId: string, blob: Blob, width: number, height: number) => {
    const fd = new FormData();
    fd.append('width', String(width));
    fd.append('height', String(height));
    fd.append('photo', blob, 'photo.jpg');
    return request<{ photo: { id: string; width: number; height: number } }>(`/albums/${albumId}/photos`, {
      method: 'POST',
      body: fd,
    });
  },
};

/** Une photo ajoutée hors ligne s'affiche depuis l'appareil en attendant d'être envoyée. */
export const photoUrl = (photoId: string) => localPhotoUrl(photoId) ?? `/api/photos/${photoId}`;
export const stickerUrl = (stickerId: string) => `/api/stickers/${stickerId}/image`;

export interface CustomSticker {
  id: string;
  width: number;
  height: number;
}

export const stickersApi = {
  list: () => request<{ stickers: CustomSticker[] }>('/stickers'),
  create: (blob: Blob, width: number, height: number) => {
    const fd = new FormData();
    fd.append('width', String(width));
    fd.append('height', String(height));
    fd.append('image', blob, blob.type === 'image/png' ? 'sticker.png' : 'sticker.webp');
    return request<{ sticker: CustomSticker }>('/stickers', { method: 'POST', body: fd });
  },
  remove: (id: string) => request<void>(`/stickers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

/* ------------------------------ Historique des versions ------------------------------ */

export interface VersionSummary {
  id: string;
  author: string;
  kind: 'initial' | 'edit' | 'restore';
  restoredFrom: string | null;
  pageCount: number;
  photoCount: number;
  at: string;
}

export const versionsApi = {
  list: (albumId: string) => request<{ versions: VersionSummary[] }>(`/albums/${albumId}/versions`, { fresh: true }),
  get: (albumId: string, versionId: string) =>
    request<{ version: { id: string; author: string; at: string; pages: Page[] } }>(`/albums/${albumId}/versions/${versionId}`, { fresh: true }),
  restore: (albumId: string, versionId: string) =>
    request<{ pages: Page[] }>(`/albums/${albumId}/versions/${versionId}/restore`, { method: 'POST' }),
};
