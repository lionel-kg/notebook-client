'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { IconImport, IconPhoto } from './Icons';
import { isEmptyPage, MAX_PAGES, type PlacedPhoto } from './layouts';
import { Modal } from './Modal';
import type { AlbumEditor } from './useAlbumEditor';

interface Props {
  editor: AlbumEditor;
  /** Photos déjà choisies (depuis « Ajouter des photos »), sinon on les choisit ici */
  files: File[] | null;
  /** Page affichée : pour « tout mettre sur cette page » */
  page: number;
  onClose: () => void;
  /** Import terminé : page à afficher */
  onDone: (firstPage: number) => void;
}

const PER_PAGE = [1, 2, 3, 4] as const;
/** Photos envoyées en même temps */
const PARALLEL = 3;

/** Petit schéma de la mise en page (1 à 4 photos) */
function LayoutIcon({ n }: { n: number }) {
  const boxes: Record<number, [number, number, number, number][]> = {
    1: [[5, 5, 22, 30]],
    2: [
      [4, 4, 18, 14],
      [10, 22, 18, 14],
    ],
    3: [
      [5, 4, 22, 15],
      [3, 22, 12, 14],
      [17, 22, 12, 14],
    ],
    4: [
      [3, 4, 12, 15],
      [17, 4, 12, 15],
      [3, 21, 12, 15],
      [17, 21, 12, 15],
    ],
  };
  return (
    <svg width="32" height="40" viewBox="0 0 32 40" aria-hidden="true">
      <rect x="0.5" y="0.5" width="31" height="39" rx="3" fill="#fbf8f2" stroke="currentColor" strokeOpacity=".35" />
      {boxes[n].map(([x, y, w, h], i) => (
        <rect key={i} x={x} y={y} width={w} height={h} rx="1.5" fill="currentColor" fillOpacity=".55" />
      ))}
    </svg>
  );
}

/**
 * Import en masse : on choisit beaucoup de photos d'un coup, elles sont envoyées
 * puis réparties automatiquement sur des pages (1 à 4 par page, avec une mise en page prête).
 * Hors ligne, les photos sont gardées sur l'appareil et partiront au retour du réseau.
 */
export function BulkImport({ editor, files: initialFiles, page, onClose, onDone }: Props) {
  const [files, setFiles] = useState<File[]>(() => (initialFiles ?? []).filter((f) => f.type.startsWith('image/')));
  const [perPage, setPerPage] = useState<number>(2);
  const [fillEmpty, setFillEmpty] = useState(true);
  const [progress, setProgress] = useState<{ done: number; failed: number } | null>(null);
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false);
  const stop = () => {
    stopRef.current = true;
    setStopping(true);
  };

  const pages = editor.pages;
  const emptyCount = useMemo(() => pages.slice(1, -1).filter(isEmptyPage).length, [pages]);
  const neededPages = Math.ceil(files.length / perPage);
  const filled = fillEmpty ? Math.min(emptyCount, neededPages) : 0;
  const added = neededPages - filled;
  const tooMany = pages.length + added > MAX_PAGES;

  // Aperçu des premières photos choisies
  const previews = useMemo(() => files.slice(0, 15).map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const running = progress !== null;

  const start = async () => {
    if (running || !files.length || tooMany) return;
    stopRef.current = false;
    setProgress({ done: 0, failed: 0 });
    const results: (PlacedPhoto | null)[] = new Array(files.length).fill(null);
    let next = 0;
    let failed = 0;
    const worker = async () => {
      while (!stopRef.current && next < files.length) {
        const i = next++;
        try {
          results[i] = await editor.preparePhoto(files[i]);
        } catch {
          failed++;
        }
        setProgress((p) => p && { done: p.done + 1, failed });
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, files.length) }, worker));
    const placed = results.filter((r): r is PlacedPhoto => r !== null);
    if (failed) editor.showError(`${failed} photo${failed > 1 ? 's' : ''} n'${failed > 1 ? 'ont' : 'a'} pas pu être importée${failed > 1 ? 's' : ''}`);
    if (!placed.length) {
      onClose();
      return;
    }
    const first = editor.addPhotoPages(placed, perPage, fillEmpty);
    onDone(first);
    onClose();
  };

  const onPick = (list: FileList | null) => setFiles(Array.from(list ?? []).filter((f) => f.type.startsWith('image/')));

  if (running) {
    const pct = Math.round((progress.done / Math.max(1, files.length)) * 100);
    return (
      <Modal title="Import des photos" onClose={stop} width={520} className="bulk">
        <div className="bulk-progress" role="status" aria-live="polite">
          <div className="bulk-count">
            {progress.done} / {files.length} photos
            {!navigator.onLine && <span className="muted"> · hors ligne : gardées sur l&apos;appareil</span>}
          </div>
          <div className="bar" aria-hidden="true">
            <span style={{ width: `${pct}%` }} />
          </div>
          <button type="button" className="chip" onClick={stop} disabled={stopping}>
            {stopping ? 'Arrêt après les photos en cours…' : 'Arrêter (garder les photos déjà importées)'}
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="Import en masse"
      onClose={onClose}
      width={620}
      className="bulk"
      footer={
        files.length > 0 ? (
          <>
            {initialFiles ? (
              <button
                type="button"
                className="chip"
                onClick={() => {
                  void editor.addPhotos(page, files);
                  onClose();
                }}
              >
                Tout sur la page affichée
              </button>
            ) : (
              <span />
            )}
            <button type="button" className="chip primary" onClick={start} disabled={tooMany}>
              <IconImport size={18} />
              Importer {files.length} photo{files.length > 1 ? 's' : ''}
            </button>
          </>
        ) : undefined
      }
    >
      {files.length === 0 ? (
        <div className="bulk-empty">
          <p className="muted">Choisis autant de photos que tu veux : elles seront réparties automatiquement sur des pages, avec une jolie mise en page.</p>
          <label className="big">
            <IconPhoto size={22} />
            Choisir des photos
            <input type="file" accept="image/*" multiple className="vh" onChange={(e) => onPick(e.target.files)} />
          </label>
        </div>
      ) : (
        <div className="bulk-setup">
          <div className="bulk-thumbs">
            {previews.map((u, i) => (
              <div key={u} className="bulk-tile">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" />
                {i === 14 && files.length > 15 && <span className="bulk-more">+{files.length - 14}</span>}
              </div>
            ))}
          </div>

          <fieldset className="bulk-per">
            <legend className="h">Photos par page</legend>
            <div className="bulk-per-row">
              {PER_PAGE.map((k) => (
                <button key={k} type="button" aria-pressed={perPage === k} onClick={() => setPerPage(k)}>
                  <LayoutIcon n={k} />
                  {k}
                </button>
              ))}
            </div>
          </fieldset>

          {emptyCount > 0 && (
            <label className="bulk-check">
              <input type="checkbox" checked={fillEmpty} onChange={(e) => setFillEmpty(e.target.checked)} />
              Remplir d&apos;abord les pages vides ({emptyCount})
            </label>
          )}

          <p className={tooMany ? 'form-error' : 'muted'}>
            {tooMany
              ? `Un album est limité à ${MAX_PAGES} pages : choisis plus de photos par page ou moins de photos.`
              : `${neededPages} page${neededPages > 1 ? 's' : ''} : ${[
                  filled ? `${filled} page${filled > 1 ? 's' : ''} vide${filled > 1 ? 's' : ''} remplie${filled > 1 ? 's' : ''}` : '',
                  added ? `${added} nouvelle${added > 1 ? 's' : ''} page${added > 1 ? 's' : ''} ajoutée${added > 1 ? 's' : ''} avant le dos` : '',
                ]
                  .filter(Boolean)
                  .join(', ')}. Tu pourras tout déplacer ensuite.`}
          </p>
          <label className="chip bulk-change">
            Changer la sélection
            <input type="file" accept="image/*" multiple className="vh" onChange={(e) => onPick(e.target.files)} />
          </label>
        </div>
      )}
    </Modal>
  );
}
