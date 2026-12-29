// Server-owned allowlist; URLs are never fetched by the catalog service.
export const IMAGE_HOSTS = ['cdn2-retail-images.kiotviet.vn', 'cdn1-retail-images.kiotviet.vn', 'cdn-images.kiotviet.vn'] as const;

/** Misa exports may link to the vendor's own image hosts. Validate locally only:
 * catalog imports must never resolve or fetch a user-supplied URL. */
export function misaImageUrl(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    const hostname = url.hostname.toLowerCase();
    const trustedHost = hostname === 'misa.vn' || hostname.endsWith('.misa.vn');
    const trustedMisaCdn = hostname === 'eshopappg3.misacdn.net';
    if (url.protocol !== 'https:' || (!trustedHost && !trustedMisaCdn) ||
        url.username || url.password || url.port || url.hash) return null;
    if (trustedMisaCdn) {
      const query = [...url.searchParams.entries()];
      const values = new Map<string, string>();
      for (const [key, entry] of query) {
        if (!['type', 'dbId', 'name'].includes(key) || values.has(key)) return null;
        values.set(key, entry);
      }
      if (values.size !== 3 || values.get('type') !== '3' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(values.get('dbId') ?? '') ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/i.test(values.get('name') ?? '')) return null;
    } else if (url.search) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function imageBaseUrl(value: string | undefined, allowLocal = false): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const local = allowLocal && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!(url.protocol === 'https:' || local) || url.username || url.password || url.search || url.hash) return null;
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url;
  } catch {
    return null;
  }
}

export function publicImageUrl(value: string | null, base?: string, allowLocal = false): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    const configured = imageBaseUrl(base, allowLocal);
    const trustedConfigured = configured && url.origin === configured.origin && url.pathname.startsWith(configured.pathname);
    const trustedImport = url.protocol === 'https:' && !url.port && IMAGE_HOSTS.some(host => host === url.hostname);
    const trustedMisa = misaImageUrl(value) !== null;
    if (!trustedConfigured && !trustedImport && !trustedMisa) return null;
    return url.href;
  } catch {
    return null;
  }
}
