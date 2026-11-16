import { imageBaseUrl } from './image-url.ts';

const FILENAME = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp|gif)$/;

/**
 * Resolve only exact upload URLs for a canonical configured base.
 * A match is not proof of provenance, ownership, or permission to delete.
 */
export function managedImageKey(value: string, configuredBase: string | undefined, allowLocal = false): string | null {
  const base = imageBaseUrl(configuredBase, allowLocal);
  if (!base || configuredBase !== base.href || base.pathname.includes('%')) return null;

  if (!value.startsWith(base.href)) return null;
  const filename = value.slice(base.href.length);
  if (!FILENAME.test(filename)) return null;

  const local = allowLocal && base.protocol === 'http:' && base.pathname === '/api/images/';
  return local ? filename : `${base.pathname.slice(1)}${filename}`;
}
