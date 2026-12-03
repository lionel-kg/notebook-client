'use client';

import { memo } from 'react';
import { PageView } from './PageView';
import { PAGE_H, PAGE_W } from './types';
import type { Page } from './types';

interface Props {
  page: Page;
  /** Largeur affichée, en pixels */
  width: number;
  /** Numéro affiché en bas de page (pages intérieures) */
  pageNum?: string;
  /** Identifiant unique dans l'écran (data-page) — négatif pour ne pas être pris pour une vraie page */
  index: number;
}

/** Page en miniature, non modifiable (réorganisation, historique, diaporama). */
export const PageThumb = memo(function PageThumb({ page, width, pageNum, index }: Props) {
  const s = width / PAGE_W;
  return (
    <div className="thumb" style={{ width, height: Math.round(PAGE_H * s) }}>
      <PageView
        page={page}
        index={index}
        interactive={false}
        tool="move"
        selId={null}
        live={null}
        showEmptyHint={false}
        pageNum={pageNum}
        touch={false}
        style={{ transform: `scale(${s})`, transformOrigin: '0 0', boxShadow: 'none', pointerEvents: 'none' }}
      />
    </div>
  );
});
