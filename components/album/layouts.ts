import { PAGE_W } from './types';
import type { Item, Page } from './types';

/** Photo prête à être posée sur une page (déjà envoyée, ou gardée sur l'appareil hors ligne). */
export interface PlacedPhoto {
  photoId: string;
  width: number;
  height: number;
}

type Slot = { x: number; y: number; w: number; h: number };

/**
 * Mises en page de l'import en masse, selon le nombre de photos sur la page (repère 460 × 600).
 * Le bas de la page reste libre pour le numéro.
 */
const SLOTS: Record<1 | 2 | 3 | 4, Slot[]> = {
  1: [{ x: 34, y: 50, w: 392, h: 480 }],
  2: [
    { x: 24, y: 26, w: 330, h: 262 },
    { x: 106, y: 302, w: 330, h: 262 },
  ],
  3: [
    { x: 40, y: 22, w: 380, h: 286 },
    { x: 14, y: 322, w: 216, h: 246 },
    { x: 230, y: 322, w: 216, h: 246 },
  ],
  4: [
    { x: 14, y: 22, w: 216, h: 270 },
    { x: 230, y: 22, w: 216, h: 270 },
    { x: 14, y: 300, w: 216, h: 270 },
    { x: 230, y: 300, w: 216, h: 270 },
  ],
};

/** Cadre blanc autour de la photo (comme pour un ajout normal) */
const PAD = 20;

/** Dispose 1 à 4 photos sur une page, avec un léger désordre façon album papier. */
export function layoutPhotos(photos: PlacedPhoto[], uid: () => string): Item[] {
  const n = Math.max(1, Math.min(4, photos.length)) as 1 | 2 | 3 | 4;
  return photos.slice(0, 4).map((ph, i) => {
    const s = SLOTS[n][i];
    const k = Math.min((s.w - PAD) / ph.width, (s.h - PAD) / ph.height);
    const w = Math.round(ph.width * k) + PAD;
    const h = Math.round(ph.height * k) + PAD;
    const tilt = (i % 2 === 0 ? -1 : 1) * (1.5 + Math.random() * 2.5);
    return {
      id: uid(),
      type: 'photo',
      photoId: ph.photoId,
      x: Math.round(Math.max(4, Math.min(PAGE_W - w - 4, s.x + (s.w - w) / 2))),
      y: Math.round(s.y + (s.h - h) / 2),
      w,
      h,
      r: Math.round(tilt),
      frame: true,
    };
  });
}

/** Page intérieure sans rien dessus */
export const isEmptyPage = (p: Page) => p.items.length === 0 && p.strokes.length === 0;

export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Nombre maximum de pages d'un album (limite du serveur) */
export const MAX_PAGES = 200;
