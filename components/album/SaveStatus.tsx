import type { SaveState } from './useAlbumEditor';

const LABELS: Record<SaveState, string> = {
  saved: 'Enregistré',
  pending: 'Modifications…',
  saving: 'Enregistrement…',
  error: 'Non enregistré',
  offline: 'Hors ligne · gardé sur l’appareil',
};

interface Props {
  state: SaveState;
  uploading: number;
  /** Photos ajoutées hors ligne, pas encore envoyées */
  waiting?: number;
  className?: string;
}

export function SaveStatus({ state, uploading, waiting = 0, className }: Props) {
  const text =
    uploading > 0
      ? `Envoi de ${uploading} photo${uploading > 1 ? 's' : ''}…`
      : state === 'offline' && waiting > 0
        ? `Hors ligne · ${waiting} photo${waiting > 1 ? 's' : ''} en attente`
        : LABELS[state];
  return (
    <div
      className={className}
      role="status"
      aria-live="polite"
      data-state={uploading > 0 ? 'saving' : state}
      title={state === 'offline' ? 'Pas de connexion : tes modifications sont gardées sur cet appareil et seront envoyées dès le retour du réseau.' : undefined}
    >
      <span className="dot" aria-hidden="true" />
      {text}
    </div>
  );
}
