'use client';

import { useEffect } from 'react';

/**
 * Installe le service worker (public/sw.js) qui garde l'application et les albums ouverts
 * disponibles hors ligne. Seulement en production : en développement, il gênerait le rechargement à chaud.
 */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => undefined);
  }, []);
  return null;
}
