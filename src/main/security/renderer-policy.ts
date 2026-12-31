export const RENDERER_SCHEME = 'audioplugins';
export const RENDERER_DOCUMENT = `${RENDERER_SCHEME}://app/index.html`;

interface RendererOwner {
  mainFrame: unknown;
  isDestroyed(): boolean;
}
interface RendererEvent {
  sender: RendererOwner;
  senderFrame: { url: string; origin: string } | null;
}

const trusted = new WeakMap<object, string>();

export function rendererDocumentUrl(
  isPackaged: boolean,
  developmentUrl?: string,
): string {
  if (!isPackaged && developmentUrl) {
    const url = new URL(developmentUrl);
    if (
      url.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username ||
      url.password
    )
      throw new Error('Development interface must use a loopback HTTP URL.');
    return url.href;
  }
  return RENDERER_DOCUMENT;
}

// Registration is main-process-only; no renderer-controlled URL enters this map.
export function trustRenderer(owner: RendererOwner, documentUrl: string): void {
  trusted.set(owner, documentUrl);
}

export function isTrustedRenderer(event: RendererEvent): boolean {
  try {
    const expected = trusted.get(event.sender);
    const frame = event.senderFrame;
    if (
      !expected ||
      !frame ||
      event.sender.isDestroyed() ||
      frame !== event.sender.mainFrame ||
      frame.url !== expected
    )
      return false;
    const url = new URL(expected);
    return frame.origin === `${url.protocol}//${url.host}`;
  } catch {
    return false;
  }
}
