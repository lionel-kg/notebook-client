'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { BulkImport } from './BulkImport';
import { DesktopEditor } from './DesktopEditor';
import { ExportStage } from './ExportStage';
import { canShareFile, downloadBlob, pagesToPdf, pageToPng, slugify } from './exportAlbum';
import { MobileEditor } from './MobileEditor';
import { PageSorter } from './PageSorter';
import { PhotoLightbox } from './PhotoLightbox';
import { Slideshow } from './Slideshow';
import { useAlbumEditor } from './useAlbumEditor';
import { VersionHistory } from './VersionHistory';
import { useAlbumRealtime } from './useAlbumRealtime';
import type { Page } from './types';

/** Le livre ouvert en double page demande de la place ; sinon on passe en mode page par page. */
function useWideLayout() {
  const [wide, setWide] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1100px) and (min-height: 620px)');
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return wide;
}

interface Props {
  albumId: string;
  title: string;
  subtitle: string;
  deskColor: string;
  initialPages: Page[];
  /** Dernier état connu du serveur, si différent (modifications hors ligne retrouvées sur l'appareil) */
  serverPages?: Page[];
  /** Album chargé depuis la copie de l'appareil (hors ligne) : rafraîchi dès le retour du réseau */
  stale?: boolean;
  onBack: (flush: () => Promise<void>) => void;
  /** L'album a été supprimé pendant qu'on le regardait */
  onDeleted: (by: string) => void;
  /** La personne connectée peut modifier l'album (sinon : aperçu uniquement) */
  canEdit: boolean;
  /** Ouvrir directement en mode modification (ex. album tout juste créé) */
  startInEdit?: boolean;
  /** Auteur affiché quand l'album appartient à quelqu'un d'autre */
  owner?: string;
  backLabel?: string;
  /** Lien « Se connecter pour modifier » proposé aux visiteurs */
  loginHref?: string;
}

/** Fenêtres ouvertes par-dessus l'album */
type Panel =
  | { kind: 'slideshow'; start: number }
  | { kind: 'sorter'; current: number }
  | { kind: 'history' }
  | { kind: 'bulk'; files: File[] | null; page: number };

/** Au-delà, les photos choisies d'un coup sont proposées en import en masse */
const BULK_FROM = 5;

export function AlbumEditor({ albumId, title, subtitle, deskColor, initialPages, serverPages, stale = false, onBack, onDeleted, canEdit, startInEdit = false, owner, backLabel, loginHref }: Props) {
  const wide = useWideLayout();
  const editor = useAlbumEditor(albumId, initialPages, wide === false, serverPages ?? initialPages);

  // Aperçu par défaut ; le mode modification est réservé aux personnes connectées.
  const [mode, setMode] = useState<'preview' | 'edit'>(startInEdit && canEdit ? 'edit' : 'preview');
  const editing = canEdit && mode === 'edit';
  const toggleMode = () => {
    editor.setSel(null);
    setViewing(null);
    setMode((m) => (m === 'edit' ? 'preview' : 'edit'));
  };

  // Photo affichée en plein écran (aperçu), parmi toutes les photos de l'album dans l'ordre des pages
  const [viewing, setViewing] = useState<string | null>(null);
  const photos = useMemo(() => editor.pages.flatMap((p) => p.items.flatMap((it) => (it.type === 'photo' ? [it.photoId] : []))), [editor.pages]);
  const viewIndex = viewing ? photos.indexOf(viewing) : -1;

  // Changements des autres personnes en temps réel
  const live = useAlbumRealtime(
    albumId,
    editor.clientId,
    {
      onPages: (pages) => editor.applyRemote(pages),
      onDeleted,
      onResync: () => {
        // Toujours la version du serveur (jamais la copie hors ligne de l'appareil)
        api
          .publicAlbum(albumId, { fresh: true })
          .then((r) => editor.applyRemote(r.pages))
          .catch(() => undefined);
      },
    },
    { resyncOnConnect: stale },
  );

  /* ---------- Fenêtres : diaporama, réorganisation, historique, import en masse ---------- */
  const [panel, setPanelState] = useState<Panel | null>(null);
  const setPanel = (p: Panel | null) => {
    editor.setSel(null);
    setPanelState(p);
  };
  // Demande aux vues ordinateur / téléphone d'afficher une page
  const [jump, setJump] = useState<{ page: number; seq: number } | null>(null);
  const jumpTo = (page: number) => setJump((j) => ({ page, seq: (j?.seq ?? 0) + 1 }));
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  /** « Ajouter des photos » : beaucoup de photos d'un coup → proposition de les répartir sur des pages */
  const addPhotos = (page: number, files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length >= BULK_FROM) setPanel({ kind: 'bulk', files: images, page });
    else void editor.addPhotos(page, images);
  };

  /* ---------- Export : album en PDF, page en image ---------- */
  type Job = { kind: 'pdf' | 'png'; indices: number[]; done: number };
  const [job, setJob] = useState<Job | null>(null);
  const jobRef = useRef(job);
  jobRef.current = job;
  // Sur téléphone, le fichier prêt est proposé au partage (le geste de l'utilisateur est requis).
  const [readyFile, setReadyFile] = useState<File | null>(null);
  const pageName = (i: number) => (i === 0 ? 'couverture' : i === editor.pages.length - 1 ? 'dos' : `page-${i}`);

  const startExport = (kind: Job['kind'], indices: number[]) => {
    if (jobRef.current) return;
    setReadyFile(null);
    setJob({ kind, indices, done: 0 });
  };
  const onStageReady = async (nodes: HTMLElement[]) => {
    const j = jobRef.current;
    if (!j) return;
    try {
      const name = j.kind === 'pdf' ? `${slugify(title)}.pdf` : `${slugify(title)}-${pageName(j.indices[0])}.png`;
      const blob = j.kind === 'pdf' ? await pagesToPdf(nodes, title, (done) => setJob((cur) => cur && { ...cur, done })) : await pageToPng(nodes[0]);
      const file = new File([blob], name, { type: blob.type });
      if (window.matchMedia('(pointer: coarse)').matches && canShareFile(file)) setReadyFile(file);
      else downloadBlob(blob, name);
    } catch {
      editor.showError("L'export a échoué, réessaie");
    } finally {
      setJob(null);
    }
  };

  if (wide === null) return null;

  const props = {
    editor,
    title,
    subtitle,
    deskColor,
    readOnly: !editing,
    owner,
    backLabel,
    loginHref: canEdit ? undefined : loginHref,
    viewers: live.viewers,
    lastEditor: live.lastEditor,
    onToggleMode: canEdit ? toggleMode : undefined,
    onPhotoClick: setViewing,
    exporting: !!job,
    onExportPdf: () => startExport('pdf', editor.pages.map((_, i) => i)),
    onExportPage: (i: number) => startExport('png', [i]),
    onBack: () => onBack(editor.flush),
    onSlideshow: (start: number) => setPanel({ kind: 'slideshow', start }),
    onReorder: editing ? (current: number) => setPanel({ kind: 'sorter', current }) : undefined,
    onHistory: editing ? () => setPanel({ kind: 'history' }) : undefined,
    onBulkImport: editing ? (page: number) => setPanel({ kind: 'bulk', files: null, page }) : undefined,
    onAddPhotos: addPhotos,
    jumpTo: jump,
  };
  return (
    <>
      {wide ? <DesktopEditor {...props} /> : <MobileEditor {...props} />}
      {panel?.kind === 'slideshow' && (
        <Slideshow
          pages={editor.pages}
          start={panel.start}
          onClose={() => setPanel(null)}
        />
      )}
      {panel?.kind === 'sorter' && (
        <PageSorter
          pages={editor.pages}
          current={panel.current}
          touch={!wide}
          onApply={(ids) => {
            editor.reorderPages(ids);
            setNotice('Nouvel ordre des pages enregistré');
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel?.kind === 'history' && (
        <VersionHistory
          albumId={albumId}
          touch={!wide}
          flush={editor.flush}
          onRestored={(pages, when) => {
            editor.applyRemote(pages);
            jumpTo(0);
            setNotice(`Album revenu à la version ${when}`);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel?.kind === 'bulk' && (
        <BulkImport
          editor={editor}
          files={panel.files}
          page={panel.page}
          onDone={(first) => {
            if (first >= 0) jumpTo(first);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {notice && (
        <div className="toast notice" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Fermer">
            ×
          </button>
        </div>
      )}
      {!editing && viewIndex !== -1 && (
        <PhotoLightbox photos={photos} index={viewIndex} onIndex={(i) => setViewing(photos[i])} onClose={() => setViewing(null)} />
      )}
      {job && (
        <>
          <ExportStage pages={editor.pages} indices={job.indices} total={editor.pages.length} onReady={onStageReady} />
          <div className="export-overlay" role="status">
            <span className="spin" aria-hidden="true" />
            {job.kind === 'pdf' ? `Création du PDF… ${job.done} / ${job.indices.length}` : "Création de l'image…"}
          </div>
        </>
      )}
      {readyFile && (
        <div className="toast export-ready" role="dialog" aria-label="Export prêt">
          <div className="er-head">
            <span>{readyFile.type === 'application/pdf' ? 'Ton PDF est prêt' : 'Ton image est prête'}</span>
            <button type="button" className="er-close" onClick={() => setReadyFile(null)} aria-label="Fermer">
              ×
            </button>
          </div>
          <div className="er-actions">
            <button
              type="button"
              className="chip primary"
              onClick={() => {
                navigator.share({ files: [readyFile], title }).catch(() => undefined);
                setReadyFile(null);
              }}
            >
              Partager
            </button>
            <button
              type="button"
              className="chip"
              onClick={() => {
                downloadBlob(readyFile, readyFile.name);
                setReadyFile(null);
              }}
            >
              Enregistrer
            </button>
          </div>
        </div>
      )}
      {editor.error && (
        <div className="toast" role="alert">
          <span>{editor.error}</span>
          <button type="button" onClick={editor.clearError} aria-label="Fermer">
            ×
          </button>
        </div>
      )}
    </>
  );
}
