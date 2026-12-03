'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { photoUrl } from '@/lib/api';
import { IconChevronLeft, IconChevronRight, IconClose, IconPause, IconPlay } from './Icons';
import { PageThumb } from './PageThumb';
import { PAGE_H, PAGE_W } from './types';
import type { Page } from './types';

interface Props {
  pages: Page[];
  /** Page de départ */
  start: number;
  onClose: () => void;
}

type Mode = 'pages' | 'photos';
const SPEEDS = [3, 5, 8] as const;
/** Les commandes se cachent après ce délai sans bouger (pendant la lecture) */
const HIDE_MS = 2600;

/** Taille de l'écran (pour adapter la page) */
function useViewport() {
  const [vp, setVp] = useState({ w: 1024, h: 768 });
  useEffect(() => {
    const update = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return vp;
}

/**
 * Diaporama plein écran : les pages (ou seulement les photos) défilent toutes seules,
 * en fondu avec un léger zoom. Flèches / glisser pour naviguer, espace pour pause, Échap pour quitter.
 * L'écran reste allumé pendant la lecture (téléphone, tablette, télé).
 */
export function Slideshow({ pages, start, onClose }: Props) {
  const photos = pages.flatMap((p) => p.items.flatMap((it) => (it.type === 'photo' ? [it.photoId] : [])));
  const [mode, setMode] = useState<Mode>('pages');
  const count = mode === 'pages' ? pages.length : photos.length;
  const [index, setIndex] = useState(() => Math.max(0, Math.min(pages.length - 1, start)));
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(5);
  const [controls, setControls] = useState(true);
  const [full, setFull] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const vp = useViewport();

  const i = Math.min(index, Math.max(0, count - 1));
  const go = useCallback((dir: 1 | -1) => setIndex((x) => (count ? (Math.min(x, count - 1) + dir + count) % count : 0)), [count]);

  // Lecture automatique (l'album recommence au début à la fin)
  useEffect(() => {
    if (!playing || count < 2) return;
    const t = setTimeout(() => go(1), speed * 1000);
    return () => clearTimeout(t);
  }, [playing, speed, i, count, go]);

  // Commandes visibles quand on bouge ; cachées pendant la lecture
  const poke = useCallback(() => {
    setControls(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControls(false), HIDE_MS);
  }, []);
  useEffect(() => {
    if (playing) poke();
    else {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      setControls(true);
    }
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [playing, poke]);

  useEffect(() => {
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === ' ' || e.key === 'k') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else return;
      poke();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose, poke]);

  // L'écran reste allumé pendant la lecture
  useEffect(() => {
    if (!playing) return;
    let lock: { release: () => Promise<void> } | null = null;
    let alive = true;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    nav.wakeLock
      ?.request('screen')
      .then((l) => (alive ? (lock = l) : void l.release()))
      .catch(() => undefined);
    return () => {
      alive = false;
      void lock?.release().catch(() => undefined);
    };
  }, [playing]);

  // Plein écran (pas disponible sur iPhone : le diaporama occupe déjà tout l'écran)
  const canFull = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  useEffect(() => {
    const update = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', update);
    return () => {
      document.removeEventListener('fullscreenchange', update);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen().catch(() => undefined);
  };

  // Glisser au doigt pour passer à la suivante / précédente ; toucher pour montrer les commandes
  const swipe = useRef<{ x: number; y: number } | null>(null);

  // Taille de la page : la plus grande qui tient à l'écran
  const pageW = Math.floor(Math.min(vp.w * 0.94, ((vp.h - 24) * 0.94 * PAGE_W) / PAGE_H));

  const changeMode = (m: Mode) => {
    if (m === mode) return;
    // On garde à peu près l'endroit où l'on était dans l'album
    if (m === 'photos') {
      const before = pages.slice(0, i).reduce((n, p) => n + p.items.filter((it) => it.type === 'photo').length, 0);
      setIndex(Math.min(before, Math.max(0, photos.length - 1)));
    } else {
      let seen = 0;
      const pg = pages.findIndex((p) => (seen += p.items.filter((it) => it.type === 'photo').length) > i);
      setIndex(pg === -1 ? 0 : pg);
    }
    setMode(m);
  };

  const label =
    mode === 'pages' ? (i === 0 ? 'Couverture' : i === pages.length - 1 ? 'Dos' : `Page ${i}`) : `Photo ${i + 1} / ${photos.length}`;

  const slide = (k: number, hidden = false) => {
    if (mode === 'pages') {
      const page = pages[k];
      if (!page) return null;
      const inner = k !== 0 && k !== pages.length - 1;
      return (
        <div key={`p-${page.id}`} className={`show-slide${hidden ? ' preload' : ''}`} style={{ ['--dur' as string]: `${speed + 1}s` }}>
          <div className="show-page" style={{ width: pageW }}>
            <PageThumb page={page} width={pageW} index={-5000 - k} pageNum={inner ? String(k) : undefined} />
          </div>
        </div>
      );
    }
    const id = photos[k];
    if (!id) return null;
    return (
      <div key={`f-${k}-${id}`} className={`show-slide${hidden ? ' preload' : ''}`} style={{ ['--dur' as string]: `${speed + 1}s` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photoUrl(id)} alt={`Photo ${k + 1}`} className="show-photo" draggable={false} />
      </div>
    );
  };

  return createPortal(
    <div
      ref={rootRef}
      className={`show${controls ? '' : ' idle'}${playing ? ' playing' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="Diaporama"
      tabIndex={-1}
      onPointerMove={(e) => e.pointerType === 'mouse' && poke()}
      onPointerDown={(e) => {
        swipe.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const s = swipe.current;
        swipe.current = null;
        if (!s || (e.target as HTMLElement).closest('button, select')) return;
        const dx = e.clientX - s.x;
        const dy = e.clientY - s.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
        else if (e.pointerType !== 'mouse') {
          if (controls && playing) setControls(false);
          else poke();
        }
      }}
    >
      {count === 0 ? (
        <div className="show-empty">Pas encore de photo dans cet album.</div>
      ) : (
        <>
          {slide(i)}
          {/* Image suivante chargée à l'avance, invisible */}
          {count > 1 && slide((i + 1) % count, true)}
        </>
      )}

      <div className="show-top">
        <span className="show-label">{label}</span>
        <button type="button" className="lb-btn" onClick={onClose} aria-label="Quitter le diaporama">
          <IconClose size={22} />
        </button>
      </div>

      <div className="show-bar" role="toolbar" aria-label="Commandes du diaporama">
        <div className="show-modes" role="group" aria-label="Contenu">
          <button type="button" aria-pressed={mode === 'pages'} onClick={() => changeMode('pages')}>
            Pages
          </button>
          <button type="button" aria-pressed={mode === 'photos'} onClick={() => changeMode('photos')} disabled={!photos.length}>
            Photos
          </button>
        </div>
        <div className="show-play">
          <button type="button" className="lb-btn" onClick={() => go(-1)} disabled={count < 2} aria-label="Précédente">
            <IconChevronLeft size={22} />
          </button>
          <button type="button" className="lb-btn big-play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause' : 'Lecture'}>
            {playing ? <IconPause size={24} /> : <IconPlay size={24} />}
          </button>
          <button type="button" className="lb-btn" onClick={() => go(1)} disabled={count < 2} aria-label="Suivante">
            <IconChevronRight size={22} />
          </button>
        </div>
        <div className="show-opts">
          <label className="show-speed">
            <span className="vh">Durée de chaque image</span>
            <select value={speed} onChange={(e) => setSpeed(Number(e.target.value) as (typeof SPEEDS)[number])}>
              {SPEEDS.map((s) => (
                <option key={s} value={s}>
                  {s} s
                </option>
              ))}
            </select>
          </label>
          {canFull && (
            <button type="button" className="show-full" onClick={toggleFull} aria-pressed={full}>
              {full ? 'Quitter le plein écran' : 'Plein écran'}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
