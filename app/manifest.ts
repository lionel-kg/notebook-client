import type { MetadataRoute } from 'next';

/** Installer l'album sur l'écran d'accueil du téléphone (fonctionne aussi hors ligne). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Notre album',
    short_name: 'Notre album',
    description: 'Album photo à créer à deux : photos, stickers, dessins et mots doux.',
    start_url: '/',
    display: 'standalone',
    background_color: '#2b3340',
    theme_color: '#2b3340',
    lang: 'fr',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
