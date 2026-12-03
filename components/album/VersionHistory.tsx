'use client';

import { useEffect, useState } from 'react';
import { ApiError, versionsApi, type VersionSummary } from '@/lib/api';
import { isOfflineError } from '@/lib/offline';
import { IconChevronLeft, IconChevronRight, IconHistory } from './Icons';
import { Modal } from './Modal';
import { PageThumb } from './PageThumb';
import type { Page } from './types';

interface Props {
  albumId: string;
  touch: boolean;
  /** Enregistre les modifications en cours avant de lire ou de restaurer l'historique */
  flush: () => Promise<void>;
  /** La version a été restaurée sur le serveur : nouvel état de l'album */
  onRestored: (pages: Page[], label: string) => void;
  onClose: () => void;
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** « aujourd'hui à 14:32 », « hier à 09:10 », « 3 déc. 2026 à 18:05 » */
export function formatWhen(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (sameDay(d, now)) return `aujourd’hui à ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return `hier à ${time}`;
  const date = d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  return `${date} à ${time}`;
}

/** « la version d’aujourd’hui à 14:32 », « d’hier à… », « du 3 déc. à… » */
export function versionOf(iso: string) {
  const w = formatWhen(iso);
  return w.startsWith('aujourd') || w.startsWith('hier') ? `d’${w}` : `du ${w}`;
}

function describe(v: VersionSummary) {
  if (v.kind === 'initial') return 'Point de départ';
  if (v.kind === 'restore') return v.restoredFrom ? `Retour à la version ${versionOf(v.restoredFrom)}` : 'Retour à une ancienne version';
  return 'Modifications';
}

const pageName = (i: number, n: number) => (i === 0 ? 'Couverture' : i === n - 1 ? 'Dos' : `Page ${i}`);

/**
 * Historique des versions : une version par séance de modifications.
 * On choisit une version pour la feuilleter, puis on peut y revenir.
 * L'état actuel reste dans l'historique : une restauration s'annule en restaurant à nouveau.
 */
export function VersionHistory({ albumId, touch, flush, onRestored, onClose }: Props) {
  const [versions, setVersions] = useState<VersionSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<VersionSummary | null>(null);
  const [preview, setPreview] = useState<{ id: string; pages: Page[] } | null>(null);
  const [pi, setPi] = useState(0);
  const [busy, setBusy] = useState(false);

  const fail = (e: unknown) =>
    setError(
      isOfflineError(e)
        ? "L'historique n'est pas disponible hors ligne. Reviens quand tu auras du réseau."
        : e instanceof ApiError
          ? e.message
          : 'Chargement impossible',
    );

  useEffect(() => {
    let alive = true;
    // Les modifications en cours d'abord : la version la plus récente doit être l'état actuel.
    flush()
      .catch(() => undefined)
      .then(() => versionsApi.list(albumId))
      .then((r) => {
        if (!alive) return;
        setVersions(r.versions);
        if (!touch && r.versions[1]) setSelected(r.versions[1]);
      })
      .catch((e) => alive && fail(e));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [albumId]);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    setPreview(null);
    setPi(0);
    versionsApi
      .get(albumId, selected.id)
      .then((r) => alive && setPreview({ id: r.version.id, pages: r.version.pages }))
      .catch((e) => alive && fail(e));
    return () => {
      alive = false;
    };
  }, [albumId, selected]);

  const isCurrent = (v: VersionSummary) => versions?.[0]?.id === v.id;

  const restore = async () => {
    if (!selected || busy) return;
    const when = versionOf(selected.at);
    if (!window.confirm(`Revenir à la version ${when} ? L'état actuel reste dans l'historique : tu pourras y revenir.`)) return;
    setBusy(true);
    try {
      await flush();
      const { pages } = await versionsApi.restore(albumId, selected.id);
      onRestored(pages, when);
      onClose();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };

  const list = (
    <ol className="ver-list">
      {versions?.map((v) => (
        <li key={v.id}>
          <button type="button" aria-pressed={selected?.id === v.id} onClick={() => setSelected(v)}>
            <span className="ver-when">
              {formatWhen(v.at)}
              {isCurrent(v) && <span className="ver-now">actuelle</span>}
            </span>
            <span className="ver-what">
              {describe(v)} · par {v.author}
            </span>
            <span className="ver-meta">
              {v.pageCount} pages · {v.photoCount} photo{v.photoCount > 1 ? 's' : ''}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );

  const thumbW = touch ? Math.min(300, (typeof window !== 'undefined' ? window.innerWidth : 360) - 80) : 330;
  const pages = preview && selected && preview.id === selected.id ? preview.pages : null;
  const viewer = selected && (
    <div className="ver-preview">
      {!pages ? (
        <div className="ver-loading" style={{ width: thumbW, height: Math.round((thumbW * 600) / 460) }}>
          <span className="spin" aria-hidden="true" />
        </div>
      ) : (
        <>
          <div className="ver-page">
            <button type="button" className="ic soft" onClick={() => setPi((i) => Math.max(0, i - 1))} disabled={pi === 0} aria-label="Page précédente">
              <IconChevronLeft size={22} />
            </button>
            <PageThumb page={pages[Math.min(pi, pages.length - 1)]} width={thumbW} index={-4000} />
            <button
              type="button"
              className="ic soft"
              onClick={() => setPi((i) => Math.min(pages.length - 1, i + 1))}
              disabled={pi >= pages.length - 1}
              aria-label="Page suivante"
            >
              <IconChevronRight size={22} />
            </button>
          </div>
          <div className="ver-pname">
            {pageName(Math.min(pi, pages.length - 1), pages.length)} · {Math.min(pi, pages.length - 1) + 1} / {pages.length}
          </div>
        </>
      )}
      {isCurrent(selected) ? (
        <div className="muted">C&apos;est l&apos;état actuel de l&apos;album.</div>
      ) : (
        <button type="button" className="big" onClick={restore} disabled={busy || !pages}>
          <IconHistory size={20} />
          {busy ? 'Restauration…' : 'Revenir à cette version'}
        </button>
      )}
    </div>
  );

  // Téléphone : la liste, puis la version choisie en plein écran (bouton retour)
  const showViewerOnly = touch && !!selected;
  return (
    <Modal
      title={showViewerOnly ? `Version ${versionOf(selected!.at)}` : 'Historique des versions'}
      onClose={onClose}
      width={900}
      className="history"
      headStart={
        showViewerOnly ? (
          <button type="button" className="ic" onClick={() => setSelected(null)} aria-label="Retour à la liste des versions">
            <IconChevronLeft size={22} />
          </button>
        ) : undefined
      }
    >
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {!versions && !error && (
        <div className="ver-loading-list">
          <span className="spin" aria-hidden="true" /> Chargement de l&apos;historique…
        </div>
      )}
      {versions && versions.length === 0 && <div className="muted">Pas encore d&apos;historique : il commence à la prochaine modification.</div>}
      {versions && versions.length > 0 && (
        <div className={touch ? 'ver-one' : 'ver-two'}>
          {!showViewerOnly && (
            <div className="ver-col">
              <div className="muted">Une version par séance de modifications. Choisis-en une pour la feuilleter.</div>
              {list}
            </div>
          )}
          {viewer}
          {!touch && !selected && <div className="muted">Choisis une version dans la liste.</div>}
        </div>
      )}
    </Modal>
  );
}
