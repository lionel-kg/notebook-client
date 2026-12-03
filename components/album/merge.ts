import type { Page } from './types';

/**
 * Fusion à trois voies, utilisée quand une modification arrive d'une autre personne
 * alors qu'on a soi-même des changements pas encore enregistrés (ou faits hors ligne).
 *
 * - base   : dernier état connu du serveur (point de départ de nos changements locaux)
 * - local  : notre état actuel
 * - remote : le nouvel état reçu du serveur
 *
 * Les éléments que l'on n'a pas touchés (même objet que dans `base`) prennent la version distante ;
 * ceux que l'on a modifiés gardent la nôtre. Les ajouts des deux côtés sont conservés.
 * L'ordre (des pages, ou des éléments d'une page : premier plan / arrière-plan) suit le côté
 * qui l'a changé : si seul notre côté a réordonné, on garde notre ordre.
 */
export function mergePages(base: Page[], local: Page[], remote: Page[]): Page[] {
  if (local === base) return remote;
  return mergeList(base, local, remote, (b, l, r) => ({
    ...l,
    bg: l.bg !== b.bg ? l.bg : r.bg,
    items: mergeList(b.items, l.items, r.items),
    strokes: mergeList(b.strokes, l.strokes, r.strokes),
  }));
}

/** Les éléments communs aux deux listes y sont-ils dans le même ordre ? */
function sameOrder<T extends { id: string }>(a: T[], b: T[]) {
  const inB = new Set(b.map((x) => x.id));
  const inA = new Set(a.map((x) => x.id));
  const sa = a.filter((x) => inB.has(x.id));
  const sb = b.filter((x) => inA.has(x.id));
  return sa.every((x, i) => x.id === sb[i].id);
}

function mergeList<T extends { id: string }>(
  base: T[],
  local: T[],
  remote: T[],
  mergeBoth?: (b: T, l: T, r: T) => T,
): T[] {
  if (local === base) return remote;
  const baseMap = new Map(base.map((x) => [x.id, x]));
  const localMap = new Map(local.map((x) => [x.id, x]));
  const remoteMap = new Map(remote.map((x) => [x.id, x]));

  /** Version à garder d'un élément présent des deux côtés */
  const pick = (l: T, r: T) => {
    const b = baseMap.get(l.id);
    if (l === b) return r; // pas touché chez nous → version distante
    return b && mergeBoth ? mergeBoth(b, l, r) : l; // modifié chez nous → notre version
  };

  // On suit l'ordre distant, sauf si nous seuls avons changé l'ordre.
  const followLocal = !sameOrder(base, local) && sameOrder(base, remote);
  const [primary, other, otherMap] = followLocal ? [local, remote, localMap] : [remote, local, remoteMap];

  const out: T[] = [];
  for (const x of primary) {
    const l = localMap.get(x.id);
    const r = remoteMap.get(x.id);
    const b = baseMap.get(x.id);
    if (l !== undefined && r !== undefined) out.push(pick(l, r));
    else if (followLocal) {
      // présent chez nous seulement
      if (b !== undefined && l === b) continue; // supprimé par quelqu'un d'autre, pas touché chez nous
      out.push(x);
    } else {
      // présent sur le serveur seulement
      if (b === undefined) out.push(x); // ajouté par quelqu'un d'autre
      // sinon : supprimé chez nous → on le retire
    }
  }

  // Éléments présents seulement de l'autre côté, replacés après leur voisin précédent.
  other.forEach((x, i) => {
    if (otherMap.has(x.id)) return;
    const b = baseMap.get(x.id);
    if (followLocal) {
      // ajouté sur le serveur ? (sinon : supprimé chez nous)
      if (b !== undefined) return;
    } else {
      // ajouté (ou modifié) chez nous ? (sinon : supprimé par quelqu'un d'autre et pas touché chez nous)
      if (b !== undefined && x === b) return;
    }
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((y) => y.id === other[j].id);
      if (k !== -1) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, x);
  });

  return out;
}

/* ------------------------------------------------------------------ */
/* Brouillon relu depuis l'appareil                                    */
/* ------------------------------------------------------------------ */

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ka = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const kb = Object.keys(bo).filter((k) => bo[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => deepEqual(ao[k], bo[k]));
}

function relinkList<T extends { id: string }>(base: T[], local: T[], inner?: (b: T, l: T) => T): T[] {
  const map = new Map(base.map((x) => [x.id, x]));
  const out = local.map((l) => {
    const b = map.get(l.id);
    if (!b) return l;
    if (deepEqual(b, l)) return b;
    return inner ? inner(b, l) : l;
  });
  return out.length === base.length && out.every((x, i) => x === base[i]) ? base : out;
}

/**
 * Un brouillon relu depuis l'appareil n'a plus les mêmes objets que son état de départ :
 * la fusion ne saurait plus ce qui a été modifié. On réutilise les objets de `base`
 * partout où le contenu est identique.
 */
export function relinkPages(base: Page[], local: Page[]): Page[] {
  return relinkList(base, local, (b, l) => {
    const items = relinkList(b.items, l.items);
    const strokes = relinkList(b.strokes, l.strokes);
    return { ...l, items, strokes };
  });
}

/** Deux états d'album ont-ils le même contenu ? */
export const samePages = (a: Page[], b: Page[]) => a === b || deepEqual(a, b);
