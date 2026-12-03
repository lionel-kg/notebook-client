'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { api, photoUrl, type CustomSticker } from '@/lib/api';
import {
  drafts,
  hasLocalPhotos,
  isOfflineError,
  newLocalPhotoId,
  pendingPhotos,
  remapPhotos,
  resolvePhotoId,
  showLocalPhoto,
  withoutLocalPhotos,
  type PendingPhoto,
} from '@/lib/offline';
import { clipboard } from './clipboard';
import { BG_DEFS, stickerSize } from './constants';
import { compressImage, fetchImage } from './image';
import { eraseAlong, eraserRadius } from './eraser';
import { chunk, isEmptyPage, layoutPhotos, type PlacedPhoto } from './layouts';
import { mergePages } from './merge';
import { PAGE_H, PAGE_W } from './types';
import type { BgId, DragMode, Item, Page, Point, Selection, StickerKind, Stroke } from './types';

/** offline : pas de connexion — les modifications sont gardées sur l'appareil et partiront au retour du réseau */
export type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'offline';

type Doc = { pages: Page[]; hist: Page[][] };

type Session =
  | { kind: 'item'; p: number; id: string; mode: DragMode; rect: DOMRect; start: Point; orig: Item; pushed: boolean; startDoc: Doc }
  | { kind: 'draw'; p: number; rect: DOMRect }
  | { kind: 'erase'; p: number; rect: DOMRect; touch: boolean; last: Point; startPages: Page[]; startDoc: Doc }
  | { kind: 'swipe'; x: number; y: number; lx: number; ly: number; onSwipe: (dir: 1 | -1) => void };

const HISTORY_MAX = 40;
const SAVE_DELAY = 800;

export const uid = () => 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const blankPage = (): Page => ({ id: uid(), bg: 'creme', items: [], strokes: [] });

function localFrom(rect: DOMRect, e: { clientX: number; clientY: number }): Point {
  const sc = rect.width / PAGE_W || 1;
  return { x: (e.clientX - rect.left) / sc, y: (e.clientY - rect.top) / sc };
}

/** Garde un élément au moins en partie sur la page. */
const clampX = (x: number, w: number) => Math.round(Math.max(-w / 2, Math.min(PAGE_W - w / 2, x)));
const clampY = (y: number, h: number) => Math.round(Math.max(-h / 2, Math.min(PAGE_H - h / 2, y)));

function updItem(pages: Page[], p: number, id: string, patch: Partial<Item>): Page[] {
  return pages.map((pg, i) =>
    i !== p ? pg : { ...pg, items: pg.items.map((it) => (it.id === id ? ({ ...it, ...patch } as Item) : it)) },
  );
}

/**
 * @param initialPages contenu affiché au départ
 * @param basePages dernier état connu du serveur, si différent (modifications hors ligne retrouvées sur l'appareil)
 */
export function useAlbumEditor(albumId: string, initialPages: Page[], touch: boolean, basePages: Page[] = initialPages) {
  const [doc, setDoc] = useState<Doc>({ pages: initialPages, hist: [] });
  const [sel, setSel] = useState<Selection | null>(null);
  const [live, setLive] = useState<{ p: number; pts: Point[] } | null>(null);
  const [color, setColorState] = useState('#2b2b2b');
  const [size, setSize] = useState(7);
  const [uploading, setUploading] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [error, setError] = useState<string | null>(null);

  const docRef = useRef(doc);
  docRef.current = doc;
  const selRef = useRef(sel);
  selRef.current = sel;
  const liveRef = useRef(live);
  liveRef.current = live;
  const styleRef = useRef({ color, size });
  styleRef.current = { color, size };

  const pages = doc.pages;

  /* ----------------------------- Modifications ----------------------------- */

  const mutate = useCallback((fn: (pages: Page[]) => Page[], withHist: boolean) => {
    setDoc((d) => {
      const next = fn(d.pages);
      if (next === d.pages) return d;
      return { pages: next, hist: withHist ? [...d.hist, d.pages].slice(-HISTORY_MAX) : d.hist };
    });
  }, []);

  const undo = useCallback(() => {
    setDoc((d) => (d.hist.length ? { pages: d.hist[d.hist.length - 1], hist: d.hist.slice(0, -1) } : d));
    setSel(null);
  }, []);

  const selItem = (): Item | null => {
    if (!sel) return null;
    return pages[sel.p]?.items.find((it) => it.id === sel.id) ?? null;
  };

  const addItems = useCallback(
    (p: number, items: Item[]) => {
      if (!items.length) return;
      mutate((pgs) => pgs.map((pg, i) => (i !== p ? pg : { ...pg, items: [...pg.items, ...items] })), true);
      setSel({ p, id: items[items.length - 1].id });
    },
    [mutate],
  );

  const addSticker = (p: number, kind: StickerKind) => {
    const [w, h] = stickerSize(kind, touch);
    const spreadX = touch ? 70 : 80;
    const spreadY = touch ? 90 : 100;
    addItems(p, [
      {
        id: uid(),
        type: 'sticker',
        kind,
        x: Math.round(PAGE_W / 2 - w / 2 + (Math.random() * 2 - 1) * spreadX),
        y: Math.round(PAGE_H / 2 - h / 2 + (Math.random() * 2 - 1) * spreadY),
        w,
        h,
        r: Math.round(Math.random() * 16 - 8),
      },
    ]);
  };

  const addText = (p: number) => {
    const dark = BG_DEFS[pages[p]?.bg ?? 'creme'].dark;
    const c = color;
    const textColor = dark ? (c === '#2b2b2b' ? '#f6efe2' : c) : c === '#ffffff' ? '#2b2b2b' : c;
    addItems(p, [
      touch
        ? { id: uid(), type: 'text', text: 'Écris ici', x: 90, y: 260, w: 280, fs: 46, r: 0, color: textColor, font: 'hand' }
        : { id: uid(), type: 'text', text: 'Écris ici', x: 100, y: 260, w: 260, fs: 40, r: 0, color: textColor, font: 'hand' },
    ]);
  };

  /* ----------------------------- Photos (en ligne ou gardées sur l'appareil) ----------------------------- */

  /** Photos ajoutées sans connexion et pas encore envoyées (copie en mémoire si IndexedDB est indisponible) */
  const memPendingRef = useRef(new Map<string, PendingPhoto>());
  const [waitingPhotos, setWaitingPhotos] = useState(0);
  const countWaiting = useCallback(async () => {
    const stored = await pendingPhotos.list(albumId);
    const ids = new Set([...stored.map((p) => p.id), ...memPendingRef.current.keys()]);
    setWaitingPhotos(ids.size);
  }, [albumId]);

  /**
   * Envoie une photo et renvoie son identifiant. Sans connexion, la photo est gardée sur l'appareil
   * avec un identifiant provisoire ; elle partira au retour du réseau.
   */
  const storePhoto = useCallback(
    async (blob: Blob, width: number, height: number): Promise<string> => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        try {
          return (await api.uploadPhoto(albumId, blob, width, height)).photo.id;
        } catch (e) {
          if (!isOfflineError(e)) throw e;
        }
      }
      const pending: PendingPhoto = { id: newLocalPhotoId(), albumId, blob, width, height, at: Date.now() };
      showLocalPhoto(pending.id, blob);
      memPendingRef.current.set(pending.id, pending);
      await pendingPhotos.put(pending).catch(() => undefined);
      setWaitingPhotos((n) => n + 1);
      return pending.id;
    },
    [albumId],
  );

  /** Prépare (réduit) et envoie une photo choisie par l'utilisateur. */
  const preparePhoto = useCallback(
    async (file: File): Promise<PlacedPhoto> => {
      const img = await compressImage(file);
      if (!img) throw new Error("Impossible de lire l'image");
      const photoId = await storePhoto(img.blob, img.width, img.height);
      return { photoId, width: img.width, height: img.height };
    },
    [storePhoto],
  );

  /** `at` : point de dépôt (glisser-déposer), en coordonnées de page — sinon position au hasard. */
  const addPhotos = async (p: number, files: File[], at?: Point) => {
    files = files.filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    setUploading((u) => u + files.length);
    setError(null);
    const items: Item[] = [];
    const pad = touch ? 24 : 20;
    const box = touch && files.length === 1 ? 300 : 230;
    for (const file of files) {
      try {
        const img = await preparePhoto(file);
        const s = Math.min(box / img.width, box / img.height);
        const w = Math.round(img.width * s) + pad;
        const h = Math.round(img.height * s) + pad;
        const k = items.length * 24; // plusieurs photos déposées : légèrement décalées
        items.push({
          id: uid(),
          type: 'photo',
          photoId: img.photoId,
          x: at ? clampX(at.x - w / 2 + k, w) : Math.round(20 + Math.random() * Math.max(0, PAGE_W - w - 40)),
          y: at ? clampY(at.y - h / 2 + k, h) : Math.round(20 + Math.random() * Math.max(0, PAGE_H - h - 50)),
          w,
          h,
          r: Math.round(Math.random() * 10 - 5),
          frame: true,
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Échec de l'envoi d'une photo");
      } finally {
        setUploading((u) => u - 1);
      }
    }
    addItems(p, items);
  };

  const patchSel = (patch: Partial<Item>, withHist = true) => {
    if (!sel || selItem()?.locked) return; // élément verrouillé : rien ne bouge
    mutate((pgs) => updItem(pgs, sel.p, sel.id, patch), withHist);
  };

  const delSel = () => {
    if (!sel || selItem()?.locked) return;
    mutate((pgs) => pgs.map((pg, i) => (i !== sel.p ? pg : { ...pg, items: pg.items.filter((it) => it.id !== sel.id) })), true);
    setSel(null);
  };

  /* ----------------------------- Plans, verrou, copie ----------------------------- */

  const moveSelInStack = (toFront: boolean) => {
    if (!sel) return;
    const { p, id } = sel;
    mutate((pgs) =>
      pgs.map((pg, i) => {
        if (i !== p) return pg;
        const it = pg.items.find((x) => x.id === id);
        if (!it) return pg;
        const rest = pg.items.filter((x) => x.id !== id);
        const items = toFront ? [...rest, it] : [it, ...rest];
        return items.every((x, k) => x === pg.items[k]) ? pg : { ...pg, items };
      }),
      true,
    );
  };
  const bringToFront = () => moveSelInStack(true);
  const sendToBack = () => moveSelInStack(false);

  const toggleLock = () => {
    const it = selItem();
    if (!sel || !it) return;
    mutate((pgs) => updItem(pgs, sel.p, sel.id, { locked: !it.locked }), true);
  };

  /** Place une copie d'élément sur la page `p` (décalée si elle recouvrirait l'original). */
  const placeCopy = (p: number, src: Item) => {
    const items = docRef.current.pages[p]?.items ?? [];
    const h = src.type === 'text' ? 0 : src.h;
    let { x, y } = src;
    while (items.some((it) => Math.abs(it.x - x) < 4 && Math.abs(it.y - y) < 4)) {
      x += 20;
      y += 20;
    }
    const copy = { ...src, id: uid(), x: clampX(x, src.w), y: clampY(y, h || 40), locked: undefined } as Item;
    addItems(p, [copy]);
  };

  const duplicateSel = () => {
    const it = selItem();
    if (sel && it) placeCopy(sel.p, it);
  };

  const copySel = () => {
    const it = selItem();
    if (it) clipboard.set({ albumId, item: it });
  };

  /** Colle l'élément copié sur la page `p`. Une photo d'un autre album y est d'abord renvoyée. */
  const paste = async (p: number) => {
    const entry = clipboard.get();
    if (!entry) return;
    let src = entry.item;
    // Photo copiée avant d'avoir été envoyée : elle a peut-être son identifiant définitif depuis.
    if (src.type === 'photo') src = { ...src, photoId: resolvePhotoId(src.photoId) };
    if (src.type === 'photo' && entry.albumId !== albumId) {
      setUploading((u) => u + 1);
      try {
        const img = await fetchImage(photoUrl(src.photoId));
        if (!img) throw new Error('Photo introuvable');
        src = { ...src, photoId: await storePhoto(img.blob, img.width, img.height) };
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Impossible de coller la photo');
        return;
      } finally {
        setUploading((u) => u - 1);
      }
    }
    placeCopy(p, src);
  };

  /** Colle un sticker personnalisé au milieu de la page (≈ 120 px de côté). */
  const addCustomSticker = (p: number, st: CustomSticker) => {
    const target = touch ? 140 : 120;
    const k = target / Math.max(st.width, st.height);
    const w = Math.max(20, Math.round(st.width * k));
    const h = Math.max(20, Math.round(st.height * k));
    addItems(p, [
      {
        id: uid(),
        type: 'custom',
        stickerId: st.id,
        x: Math.round(PAGE_W / 2 - w / 2 + (Math.random() * 2 - 1) * 70),
        y: Math.round(PAGE_H / 2 - h / 2 + (Math.random() * 2 - 1) * 90),
        w,
        h,
        r: Math.round(Math.random() * 12 - 6),
      },
    ]);
  };

  const rotateSel = (deg: number) => {
    const it = selItem();
    if (it) patchSel({ r: (it.r || 0) + deg });
  };

  /** Change la couleur courante ; recolore aussi le texte sélectionné si demandé. */
  const setColor = (c: string, recolorText: boolean) => {
    setColorState(c);
    const it = selItem();
    if (recolorText && it?.type === 'text') patchSel({ color: c });
  };

  const setBg = (p: number, bg: BgId) => {
    mutate((pgs) => pgs.map((pg, i) => (i !== p ? pg : { ...pg, bg })), true);
  };

  const insertPages = (at: number, newPages: Page[]) => {
    mutate((pgs) => [...pgs.slice(0, at), ...newPages, ...pgs.slice(at)], true);
    setSel(null);
  };

  const removePages = (indices: number[]) => {
    const drop = new Set(indices);
    mutate((pgs) => pgs.filter((_, i) => !drop.has(i)), true);
    setSel(null);
  };

  /**
   * Nouvel ordre des pages intérieures (identifiants), la couverture et le dos restant à leur place.
   * Une page ajoutée entre-temps par quelqu'un d'autre garde sa place relative à la fin.
   */
  const reorderPages = (innerIds: string[]) => {
    mutate((pgs) => {
      if (pgs.length < 3) return pgs;
      const inner = pgs.slice(1, -1);
      const byId = new Map(inner.map((pg) => [pg.id, pg]));
      const ordered = innerIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
      const rest = inner.filter((pg) => !innerIds.includes(pg.id));
      const next = [pgs[0], ...ordered, ...rest, pgs[pgs.length - 1]];
      return next.every((pg, i) => pg === pgs[i]) ? pgs : next;
    }, true);
    setSel(null);
  };

  /**
   * Import en masse : répartit les photos sur des pages, `perPage` par page.
   * Les pages intérieures vides sont remplies d'abord (si demandé), puis de nouvelles pages
   * sont ajoutées avant le dos. Renvoie l'index de la première page remplie.
   */
  const addPhotoPages = (photos: PlacedPhoto[], perPage: number, fillEmpty: boolean): number => {
    if (!photos.length) return -1;
    const groups = chunk(photos, Math.max(1, Math.min(4, perPage))).map((g) => layoutPhotos(g, uid));
    const cur = docRef.current.pages;
    const empties = fillEmpty ? cur.slice(1, -1).filter(isEmptyPage).map((pg) => pg.id) : [];
    const targets = new Map<string, Item[]>();
    groups.forEach((items, i) => i < empties.length && targets.set(empties[i], items));
    const fresh = groups.slice(empties.length).map((items) => ({ ...blankPage(), items }));
    const first = empties.length ? cur.findIndex((pg) => pg.id === empties[0]) : cur.length - 1;
    mutate((pgs) => {
      const used = new Set<string>();
      const filled = pgs.map((pg) => {
        const items = targets.get(pg.id);
        if (!items || !isEmptyPage(pg)) return pg;
        used.add(pg.id);
        return { ...pg, items };
      });
      // Une page prévue a été remplie ou supprimée entre-temps : ses photos vont sur une nouvelle page.
      const moved = [...targets.entries()].filter(([id]) => !used.has(id)).map(([, items]) => ({ ...blankPage(), items }));
      return [...filled.slice(0, -1), ...fresh, ...moved, filled[filled.length - 1]];
    }, true);
    setSel(null);
    return first;
  };

  /* ----------------------------- Gestes (pointeur) ----------------------------- */

  const sessRef = useRef<Session | null>(null);
  const listenersRef = useRef<{ move: (e: PointerEvent) => void; up: () => void } | null>(null);

  /** Gomme progressive : n'efface que l'encre sous la gomme, entre la position précédente et `pt`. */
  const eraseAt = (pt: Point) => {
    const s = sessRef.current;
    if (!s || s.kind !== 'erase') return;
    const from = s.last;
    s.last = pt;
    const radius = eraserRadius(s.touch);
    const { p, startPages } = s;
    // Calcul dans l'updater : plusieurs mouvements peuvent arriver avant le prochain rendu.
    setDoc((d) => {
      const pg = d.pages[p];
      if (!pg) return d;
      const strokes = eraseAlong(pg.strokes, from, pt, radius, uid);
      if (!strokes) return d;
      const pages = d.pages.map((g, i) => (i !== p ? g : { ...g, strokes }));
      // Un seul point d'annulation par coup de gomme : l'état d'avant le geste.
      const top = d.hist[d.hist.length - 1];
      const hist = top === startPages ? d.hist : [...d.hist, startPages].slice(-HISTORY_MAX);
      return { pages, hist };
    });
  };

  const handleMove = (e: PointerEvent) => {
    const s = sessRef.current;
    if (!s) return;
    if (s.kind === 'swipe') {
      s.lx = e.clientX;
      s.ly = e.clientY;
      return;
    }
    const pt = localFrom(s.rect, e);
    if (s.kind === 'draw') {
      setLive((lv) => {
        if (!lv) return lv;
        const last = lv.pts[lv.pts.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) < 1.5) return lv;
        return { p: lv.p, pts: [...lv.pts, pt] };
      });
      return;
    }
    if (s.kind === 'erase') {
      eraseAt(pt);
      return;
    }
    const o = s.orig;
    const dx = pt.x - s.start.x;
    const dy = pt.y - s.start.y;
    if (!s.pushed && Math.hypot(dx, dy) < (touch ? 3 : 2)) return;
    let patch: Partial<Item>;
    if (s.mode === 'move') {
      patch = { x: Math.round(o.x + dx), y: Math.round(o.y + dy) };
    } else if (s.mode === 'size') {
      const oh = o.type === 'text' ? 0 : o.h;
      const base = o.w + (oh || o.w);
      const k = Math.max(0.2, Math.min(6, 1 + (dx + dy) / base));
      patch = { w: Math.round(o.w * k) };
      if (o.type !== 'text') (patch as { h: number }).h = Math.round(o.h * k);
      else (patch as { fs: number }).fs = Math.round(o.fs * k);
    } else {
      const hh = o.type === 'text' ? o.fs * 1.15 * String(o.text).split('\n').length + 8 : o.h;
      const cx = o.x + o.w / 2;
      const cy = o.y + hh / 2;
      patch = { r: Math.round((Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI + 90) };
    }
    const withHist = !s.pushed;
    s.pushed = true;
    mutate((pgs) => updItem(pgs, s.p, s.id, patch), withHist);
  };

  const detach = () => {
    const l = listenersRef.current;
    if (!l) return;
    window.removeEventListener('pointermove', l.move);
    window.removeEventListener('pointerup', l.up);
    window.removeEventListener('pointercancel', l.up);
    listenersRef.current = null;
  };

  const handleUp = () => {
    const s = sessRef.current;
    detach();
    sessRef.current = null;
    if (!s) return;
    if (s.kind === 'swipe') {
      const dx = s.lx - s.x;
      const dy = s.ly - s.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) s.onSwipe(dx < 0 ? 1 : -1);
      return;
    }
    if (s.kind !== 'draw') return;
    const lv = liveRef.current;
    if (!lv) return;
    const stroke: Stroke = { id: uid(), color: styleRef.current.color, size: styleRef.current.size, pts: lv.pts };
    mutate((pgs) => pgs.map((g, i) => (i !== lv.p ? g : { ...g, strokes: [...g.strokes, stroke] })), true);
    setLive(null);
  };

  // Les écouteurs globaux appellent toujours la dernière version des fonctions.
  const handlersRef = useRef({ handleMove, handleUp });
  handlersRef.current = { handleMove, handleUp };

  const attach = () => {
    if (listenersRef.current) return;
    const move = (e: PointerEvent) => handlersRef.current.handleMove(e);
    const up = () => handlersRef.current.handleUp();
    listenersRef.current = { move, up };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  useEffect(() => detach, []);

  /** Appui sur un élément : déplacement, redimensionnement ou rotation. */
  const itemDown = (e: ReactPointerEvent, p: number, id: string, mode: DragMode): Item | null => {
    e.stopPropagation();
    if (e.button !== undefined && e.button !== 0) return null;
    e.preventDefault();
    const pageEl = (e.currentTarget as HTMLElement).closest('[data-page]');
    if (!pageEl) return null;
    const rect = pageEl.getBoundingClientRect();
    const startDoc = docRef.current;
    const it = startDoc.pages[p]?.items.find((x) => x.id === id);
    if (!it) return null;
    setSel({ p, id });
    // Verrouillé : on le sélectionne (pour pouvoir le déverrouiller) sans le déplacer.
    if (it.locked) return it;
    sessRef.current = { kind: 'item', p, id, mode, rect, start: localFrom(rect, e), orig: { ...it }, pushed: false, startDoc };
    setSel({ p, id });
    attach();
    return it;
  };

  /** Appui sur la couche de dessin : pinceau ou gomme. */
  const inkDown = (e: ReactPointerEvent, p: number, pen: 'draw' | 'erase') => {
    e.stopPropagation();
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const pt = localFrom(rect, e);
    if (pen === 'erase') {
      sessRef.current = { kind: 'erase', p, rect, touch, last: pt, startPages: docRef.current.pages, startDoc: docRef.current };
      eraseAt(pt);
    } else {
      sessRef.current = { kind: 'draw', p, rect };
      setLive({ p, pts: [pt] });
    }
    attach();
  };

  /** Annule le geste en cours sans le garder (ex. un deuxième doigt arrive : c'est un pincement pour zoomer). */
  const cancelGesture = () => {
    const s = sessRef.current;
    detach();
    sessRef.current = null;
    if (!s) return;
    if (s.kind === 'draw') setLive(null);
    else if (s.kind === 'erase' || s.kind === 'item') setDoc(s.startDoc);
  };

  /** Glissement horizontal sur la page pour la tourner (téléphone / tablette). */
  const swipeDown = (e: ReactPointerEvent, onSwipe: (dir: 1 | -1) => void) => {
    sessRef.current = { kind: 'swipe', x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, onSwipe };
    attach();
  };

  /* ----------------------------- Enregistrement automatique ----------------------------- */

  /** Dernier état enregistré sur le serveur (point de départ des fusions) */
  const lastSavedRef = useRef(basePages);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  /** Identifiant de cet onglet, envoyé avec chaque enregistrement (voir temps réel). */
  const clientIdRef = useRef(uid());
  /** Incrémenté à chaque modification reçue d'une autre personne. */
  const remoteSeqRef = useRef(0);

  /* ---------- Brouillon gardé sur l'appareil (survit à une coupure ou à la fermeture de l'onglet) ---------- */
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writeDraft = useCallback(() => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    const pagesNow = docRef.current.pages;
    if (pagesNow === lastSavedRef.current) return;
    void drafts.put({ albumId, base: lastSavedRef.current, pages: pagesNow, at: Date.now() }).catch(() => undefined);
  }, [albumId]);

  /* ---------- Envoi des photos ajoutées hors ligne ---------- */
  const syncingRef = useRef<Promise<void> | null>(null);
  const syncPhotos = useCallback(() => {
    if (syncingRef.current) return syncingRef.current;
    const job = (async () => {
      const stored = await pendingPhotos.list(albumId);
      const all = new Map(stored.map((p) => [p.id, p]));
      memPendingRef.current.forEach((p, id) => all.has(id) || all.set(id, p));
      for (const p of [...all.values()].sort((a, b) => a.at - b.at)) {
        const { pages: cur, hist } = docRef.current;
        const used = (pgs: Page[]) => pgs.some((pg) => pg.items.some((it) => it.type === 'photo' && it.photoId === p.id));
        if (!used(cur) && !hist.some(used)) {
          // Photo retirée de l'album entre-temps : inutile de l'envoyer.
          memPendingRef.current.delete(p.id);
          await pendingPhotos.done(p.id, p.id);
          continue;
        }
        try {
          const { photo } = await api.uploadPhoto(albumId, p.blob, p.width, p.height);
          memPendingRef.current.delete(p.id);
          await pendingPhotos.done(p.id, photo.id);
          const map = new Map([[p.id, photo.id]]);
          const remap = (d: Doc): Doc => ({ pages: remapPhotos(d.pages, map), hist: d.hist.map((h) => remapPhotos(h, map)) });
          docRef.current = remap(docRef.current); // l'enregistrement qui suit voit tout de suite les bons identifiants
          setDoc(remap);
        } catch (e) {
          if (isOfflineError(e)) break; // toujours pas de réseau : on réessaiera
          // Refusée par le serveur (fichier illisible…) : on la retire de l'album.
          memPendingRef.current.delete(p.id);
          await pendingPhotos.done(p.id, p.id);
          const drop = (pgs: Page[]) => pgs.map((pg) => ({ ...pg, items: pg.items.filter((it) => !(it.type === 'photo' && it.photoId === p.id)) }));
          setDoc((d) => ({ pages: drop(d.pages), hist: d.hist.map(drop) }));
          setError("Une photo ajoutée hors ligne n'a pas pu être envoyée");
        }
      }
      await countWaiting();
    })().finally(() => {
      syncingRef.current = null;
    });
    syncingRef.current = job;
    return job;
  }, [albumId, countWaiting]);

  const save = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inFlightRef.current) await inFlightRef.current;
    // D'abord les photos ajoutées hors ligne : le serveur doit les connaître avant les pages qui les montrent.
    if (hasLocalPhotos(docRef.current.pages) && navigator.onLine) await syncPhotos();
    const snapshot = docRef.current.pages;
    if (snapshot === lastSavedRef.current) {
      setSaveState('saved');
      void drafts.del(albumId);
      return;
    }
    // Photos toujours pas envoyées : on enregistre le reste, elles suivront.
    const toSend = withoutLocalPhotos(snapshot);
    setSaveState('saving');
    const seq = remoteSeqRef.current;
    const run = api
      .savePages(albumId, toSend, clientIdRef.current)
      .then(() => {
        // Si une modification distante est arrivée pendant l'envoi, elle reste la base de fusion.
        if (remoteSeqRef.current === seq) lastSavedRef.current = toSend;
        if (docRef.current.pages !== snapshot) setSaveState('pending');
        else if (toSend !== snapshot) setSaveState('offline');
        else {
          setSaveState('saved');
          void drafts.del(albumId);
        }
      })
      .catch((e) => {
        if (isOfflineError(e)) {
          setSaveState('offline');
          writeDraft();
          return;
        }
        setSaveState('error');
        setError(e instanceof Error ? e.message : "Échec de l'enregistrement");
      })
      .finally(() => {
        inFlightRef.current = null;
      });
    inFlightRef.current = run;
    await run;
  }, [albumId, syncPhotos, writeDraft]);

  useEffect(() => {
    if (pages === lastSavedRef.current) return;
    setSaveState((s) => (s === 'offline' && !navigator.onLine ? 'offline' : 'pending'));
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void save(), SAVE_DELAY);
    // Brouillon sur l'appareil, au cas où l'envoi n'aboutirait pas
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(writeDraft, 400);
  }, [pages, save, writeDraft]);

  // Photos ajoutées lors d'une visite précédente sans connexion
  useEffect(() => {
    void countWaiting();
  }, [countWaiting]);

  // Retour du réseau : on envoie ce qui attend. Hors ligne, on réessaie aussi régulièrement
  // (le téléphone ne signale pas toujours le retour de la connexion).
  useEffect(() => {
    const retry = () => {
      if (docRef.current.pages !== lastSavedRef.current || hasLocalPhotos(docRef.current.pages)) void save();
    };
    window.addEventListener('online', retry);
    const timer = saveState === 'offline' ? setInterval(retry, 15_000) : undefined;
    return () => {
      window.removeEventListener('online', retry);
      clearInterval(timer);
    };
  }, [save, saveState]);

  // L'onglet passe en arrière-plan (téléphone verrouillé, autre appli) : brouillon écrit tout de suite.
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === 'hidden') writeDraft();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', writeDraft);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', writeDraft);
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [writeDraft]);

  /* ----------------------------- Temps réel ----------------------------- */

  /** Applique l'état envoyé par le serveur après la modification d'une autre personne. */
  const applyRemote = useCallback((remote: Page[]) => {
    remoteSeqRef.current++;
    const base = lastSavedRef.current;
    lastSavedRef.current = remote;
    // L'historique d'annulation ne correspond plus à l'album : on le vide.
    setDoc((d) => ({ pages: mergePages(base, d.pages, remote), hist: [] }));
    // Le brouillon de l'appareil part désormais de ce nouvel état.
    setTimeout(() => {
      if (docRef.current.pages === lastSavedRef.current) void drafts.del(albumId);
      else writeDraft();
    }, 0);
  }, [albumId, writeDraft]);

  // Désélectionne un élément supprimé entre-temps par quelqu'un d'autre.
  useEffect(() => {
    if (sel && !pages[sel.p]?.items.some((it) => it.id === sel.id)) setSel(null);
  }, [pages, sel]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (docRef.current.pages === lastSavedRef.current) return;
      writeDraft();
      // Hors ligne, rien n'est perdu : le brouillon est sur l'appareil et partira plus tard.
      if (!navigator.onLine || hasLocalPhotos(docRef.current.pages)) return;
      void save();
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [save, writeDraft]);

  return {
    pages,
    canUndo: doc.hist.length > 0,
    sel,
    setSel,
    selected: selItem(),
    live,
    color,
    size,
    setSize,
    setColor,
    uploading,
    /** Photos ajoutées hors ligne, en attente d'envoi */
    waitingPhotos,
    saveState,
    preparePhoto,
    addPhotoPages,
    reorderPages,
    error,
    clearError: () => setError(null),
    showError: (message: string) => setError(message),
    flush: save,
    bringToFront,
    sendToBack,
    toggleLock,
    duplicateSel,
    copySel,
    paste,
    addCustomSticker,
    clientId: clientIdRef.current,
    applyRemote,
    undo,
    addSticker,
    addText,
    addPhotos,
    patchSel,
    delSel,
    rotateSel,
    setBg,
    insertPages,
    removePages,
    itemDown,
    inkDown,
    swipeDown,
    cancelGesture,
  };
}

export type AlbumEditor = ReturnType<typeof useAlbumEditor>;
