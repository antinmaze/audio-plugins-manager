import path from 'node:path';
import { readBundleResource } from '../inventory/bundle-resources';
import { RENDERER_SCHEME } from './renderer-policy';

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
export const RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function createRendererHandler(root: string) {
  return async (request: {
    url: string;
    method: string;
  }): Promise<Response> => {
    const headers = {
      'Content-Security-Policy': RENDERER_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
    const refuse = (status: number) => new Response(null, { status, headers });
    if (!['GET', 'HEAD'].includes(request.method)) return refuse(405);
    try {
      const url = new URL(request.url);
      if (
        url.protocol !== `${RENDERER_SCHEME}:` ||
        url.host !== 'app' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        return refuse(403);
      const pathname = decodeURIComponent(url.pathname);
      // Only the entry document and emitted asset files are served. No arbitrary
      // HTML, source maps, application data, source files or network forwarding.
      if (
        pathname !== '/index.html' &&
        !/^\/assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:js|css|svg|png|jpe?g|webp|woff2?)$/.test(
          pathname,
        )
      )
        return refuse(404);
      const parts = pathname.slice(1).split('/');
      if (parts.some((part) => part === '.' || part === '..'))
        return refuse(403);
      const type = mime[path.extname(pathname)];
      if (!type) return refuse(404);
      // Bounded regular-file reads check every parent and O_NOFOLLOW on the leaf.
      const bytes = await readBundleResource(root, parts, 16 * 1024 * 1024);
      if (!bytes) return refuse(404);
      return new Response(
        request.method === 'HEAD' ? null : new Uint8Array(bytes),
        {
          status: 200,
          headers: { ...headers, 'Content-Type': type },
        },
      );
    } catch {
      return refuse(404);
    }
  };
}
