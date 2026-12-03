'use client';

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { IconChevronLeft, IconChevronRight, IconGrip } from './Icons';
import { Modal } from './Modal';
import { PageThumb } from './PageThumb';
import type { Page } from './types';

interface Props {
  pages: Page[];
  /** Page affichée dans l'album (mise en évidence) */
  current: number;
  touch: boolean;
  onApply: (innerIds: string[]) => void;
  onClose: () => void;
}

type Press = {
  id: string;
  pointerId: number;
  type: string;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  started: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

/**
 * Réorganiser les pages : on glisse une miniature à sa nouvelle place
 * (souris : on attrape et on déplace ; doigt : appui long puis glisser).
 * Les flèches sous chaque page font la même chose, une place à la fois.
 * La couverture et le dos restent à leur place.
 */
export function PageSorter({ pages, current, touch, onApply, onClose }: Props) {
  const n = pages.length;
  const inner = useMemo(() => pages.slice(1, -1), [pages]);
  const byId = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);
  const [order, setOrder] = useState<string[]>(() => inner.map((p) => p.id));
  // Pages supprimées ou ajoutées par quelqu'un d'autre pendant qu'on réorganise
  const ids = useMemo(() => {
    const kept = order.filter((id) => byId.has(id) && inner.some((p) => p.id === id));
    return [...kept, ...inner.filter((p) => !kept.includes(p.id)).map((p) => p.id)];
  }, [order, inner, byId]);
  const changed = ids.some((id, i) => id !== inner[i]?.id);

  const thumbW = touch ? 92 : 118;
  const gridRef = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; dx: number; dy: number } | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  const move = (id: string, to: number) => {
    const list = idsRef.current.filter((x) => x !== id);
    const at = Math.max(0, Math.min(list.length, to));
    list.splice(at, 0, id);
    if (list.some((x, i) => x !== idsRef.current[i])) setOrder(list);
  };

  /** Nouvelle place de la page glissée, d'après la miniature sous le pointeur */
  const dropIndex = (id: string, x: number, y: number) => {
    const cells = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-sort-id]') ?? []);
    const others = cells.filter((c) => c.dataset.sortId !== id);
    let best: { i: number; d: number; after: boolean } | null = null;
    others.forEach((c, i) => {
      const r = c.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const d = Math.hypot((x - cx) / r.width, (y - cy) / r.height);
      if (!best || d < best.d) best = { i, d, after: x > cx };
    });
    if (!best) return null;
    const b = best as { i: number; d: number; after: boolean };
    return b.after ? b.i + 1 : b.i;
  };

  /** Le glisser commence (souris déplacée, ou appui long au doigt) */
  const begin = (p: Press, x: number, y: number) => {
    p.started = true;
    setDrag({ id: p.id, x, y, dx: p.dx, dy: p.dy });
    navigator.vibrate?.(12);
  };

  const end = () => {
    const p = press.current;
    if (p?.timer) clearTimeout(p.timer);
    press.current = null;
    setDrag(null);
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const p = press.current;
      if (!p || e.pointerId !== p.pointerId) return;
      if (!p.started) {
        const dist = Math.hypot(e.clientX - p.x0, e.clientY - p.y0);
        if (p.type === 'mouse' && dist > 5) begin(p, e.clientX, e.clientY);
        else if (p.type !== 'mouse' && dist > 10) end(); // le doigt défile la liste : pas de glisser
        return;
      }
      setDrag((d) => d && { ...d, x: e.clientX, y: e.clientY });
      const to = dropIndex(p.id, e.clientX, e.clientY);
      if (to !== null) move(p.id, to);
    };
    const onUp = (e: PointerEvent) => {
      if (press.current && e.pointerId === press.current.pointerId) end();
    };
    // Pendant un glisser au doigt, la page ne doit pas défiler.
    const onTouchMove = (e: TouchEvent) => {
      if (press.current?.started) e.preventDefault();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('touchmove', onTouchMove);
      if (press.current?.timer) clearTimeout(press.current.timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onCellDown = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button > 0 || (e.target as HTMLElement).closest('button')) return;
    const r = e.currentTarget.getBoundingClientRect();
    const p: Press = {
      id,
      pointerId: e.pointerId,
      type: e.pointerType,
      x0: e.clientX,
      y0: e.clientY,
      dx: e.clientX - r.left,
      dy: e.clientY - r.top,
      started: false,
    };
    press.current = p;
    if (e.pointerType === 'mouse') e.preventDefault();
    else {
      // Appui long au doigt pour attraper la page
      p.timer = setTimeout(() => {
        if (press.current === p) begin(p, p.x0, p.y0);
      }, 280);
    }
  };

  const dragged = drag ? byId.get(drag.id) : null;

  return (
    <Modal
      title="Réorganiser les pages"
      onClose={onClose}
      width={980}
      className="sorter"
      footer={
        <>
          <span className="muted">{touch ? 'Appui long sur une page, puis glisse-la à sa place.' : 'Glisse une page à sa nouvelle place.'}</span>
          <div className="row">
            <button type="button" className="chip" onClick={onClose}>
              Annuler
            </button>
            <button
              type="button"
              className="chip primary"
              disabled={!changed}
              onClick={() => {
                onApply(ids);
                onClose();
              }}
            >
              Enregistrer l&apos;ordre
            </button>
          </div>
        </>
      }
    >
      <div ref={gridRef} className={`sort-grid${drag ? ' dragging' : ''}`} style={{ ['--tw' as string]: `${thumbW}px` }}>
        <div className="sort-cell fixed">
          <PageThumb page={pages[0]} width={thumbW} index={-2000} />
          <span className="sort-label">Couverture</span>
        </div>
        {ids.map((id, i) => {
          const page = byId.get(id);
          if (!page) return null;
          const wasAt = pages.indexOf(page);
          return (
            <div
              key={id}
              data-sort-id={id}
              className={`sort-cell${drag?.id === id ? ' placeholder' : ''}${wasAt === current ? ' current' : ''}`}
              onPointerDown={(e) => onCellDown(e, id)}
              onContextMenu={(e) => e.preventDefault()}
            >
              <PageThumb page={page} width={thumbW} index={-2001 - i} pageNum={String(i + 1)} />
              <span className="sort-grip" aria-hidden="true">
                <IconGrip size={16} />
              </span>
              <span className="sort-label">
                <button type="button" onClick={() => move(id, i - 1)} disabled={i === 0} aria-label={`Avancer la page ${i + 1}`}>
                  <IconChevronLeft size={16} />
                </button>
                Page {i + 1}
                <button type="button" onClick={() => move(id, i + 1)} disabled={i === ids.length - 1} aria-label={`Reculer la page ${i + 1}`}>
                  <IconChevronRight size={16} />
                </button>
              </span>
            </div>
          );
        })}
        <div className="sort-cell fixed">
          <PageThumb page={pages[n - 1]} width={thumbW} index={-1999} />
          <span className="sort-label">Dos</span>
        </div>
      </div>
      {drag && dragged && (
        <div className="sort-ghost" style={{ left: drag.x - drag.dx, top: drag.y - drag.dy }} aria-hidden="true">
          <PageThumb page={dragged} width={thumbW} index={-3000} />
        </div>
      )}
    </Modal>
  );
}
