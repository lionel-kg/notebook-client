'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError, type PublicAlbum } from '@/lib/api';
import { drafts, isOfflineError, pendingPhotos, showLocalPhoto } from '@/lib/offline';
import { AlbumEditor } from '@/components/album/AlbumEditor';
import { mergePages, relinkPages, samePages } from '@/components/album/merge';
import type { Page } from '@/components/album/types';

interface Loaded {
  album: PublicAlbum;
  /** Contenu à afficher (avec les modifications faites hors ligne sur cet appareil) */
  pages: Page[];
  /** Dernier état connu du serveur */
  serverPages: Page[];
  canEdit: boolean;
  isOwner: boolean;
  /** Chargé depuis la copie de l'appareil (hors ligne) : à rafraîchir dès le retour du réseau */
  stale: boolean;
}

/** Charge l'album, puis y applique les modifications restées sur l'appareil (faites hors ligne). */
async function loadAlbum(id: string): Promise<Loaded> {
  const meta: { fromCache?: boolean } = {};
  const res = await api.publicAlbum(id, { meta });
  let pages = res.pages;
  if (res.canEdit) {
    const [draft, photos] = await Promise.all([drafts.get(id), pendingPhotos.list(id)]);
    photos.forEach((p) => showLocalPhoto(p.id, p.blob));
    if (draft) {
      pages = mergePages(draft.base, relinkPages(draft.base, draft.pages), res.pages);
      if (samePages(pages, res.pages)) {
        pages = res.pages; // déjà enregistré entre-temps
        void drafts.del(id);
      }
    }
  }
  return { album: res.album, pages, serverPages: res.pages, canEdit: res.canEdit, isOwner: res.isOwner, stale: !!meta.fromCache };
}

/** Album public : tout le monde le feuillette ; toute personne connectée peut le modifier. */
export default function AlbumPage() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  // ?edit=1 : ouvrir directement en modification (album tout juste créé, retour après connexion)
  const [startInEdit] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('edit'));

  useEffect(() => {
    if (!id) return;
    loadAlbum(id)
      .then(setData)
      .catch((e) =>
        setError(
          isOfflineError(e)
            ? "Pas de connexion, et cet album n'a pas encore été ouvert sur cet appareil."
            : e instanceof ApiError
              ? e.message
              : 'Chargement impossible',
        ),
      );
  }, [id]);

  if (error) {
    return (
      <main className="shelf">
        <p className="form-error on-dark" role="alert">
          {error}
        </p>
        <Link href="/" className="btn">
          Retour à la galerie
        </Link>
      </main>
    );
  }

  if (!data) return <div className="desk-fill" />;

  const { album, pages, serverPages, canEdit, isOwner, stale } = data;
  return (
    <AlbumEditor
      albumId={album.id}
      title={album.title}
      subtitle={album.subtitle}
      deskColor={album.deskColor}
      initialPages={pages}
      serverPages={serverPages}
      stale={stale}
      canEdit={canEdit}
      startInEdit={startInEdit}
      owner={isOwner ? undefined : album.owner}
      backLabel={isOwner ? 'Albums' : 'Galerie'}
      loginHref={`/login?next=${encodeURIComponent(`/albums/${album.id}?edit=1`)}`}
      onBack={async (flush) => {
        if (canEdit) await flush();
        router.push(isOwner ? '/albums' : '/');
      }}
      onDeleted={(by) => {
        window.alert(`Cet album vient d'être supprimé par ${by}.`);
        router.push('/');
      }}
    />
  );
}
