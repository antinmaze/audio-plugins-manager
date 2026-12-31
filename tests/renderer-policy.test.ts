import { describe, expect, it, vi } from 'vitest';
import {
  rendererDocumentUrl,
  trustRenderer,
  isTrustedRenderer,
} from '../src/main/security/renderer-policy';

const documentUrl = 'audioplugins://app/index.html';

function fixture(url = documentUrl, origin = 'audioplugins://app') {
  const frame = { url, origin };
  const sender = { mainFrame: frame, isDestroyed: vi.fn(() => false) };
  return { sender, senderFrame: frame };
}

describe('owned renderer document authorization', () => {
  it('refuses an unregistered WebContents even at the exact trusted document', () => {
    expect(isTrustedRenderer(fixture())).toBe(false);
  });

  it('accepts only the explicitly registered owner and its intended document', () => {
    const event = fixture();
    trustRenderer(event.sender, documentUrl);
    expect(isTrustedRenderer(event)).toBe(true);
    expect(isTrustedRenderer(fixture())).toBe(false);
  });

  it.each([
    'file:///tmp/other.html',
    'http://localhost:5173/',
    'http://localhost:3000/',
    'audioplugins://app/other.html',
    'audioplugins://app/index.html?unexpected=1',
    'audioplugins://app.attacker.invalid/index.html',
    'audioplugins://user@app/index.html',
    'about:blank',
    'data:text/html,fixture',
    '',
  ])('refuses another document %s on a registered owner', (url) => {
    const event = fixture();
    trustRenderer(event.sender, documentUrl);
    event.senderFrame.url = url;
    expect(isTrustedRenderer(event)).toBe(false);
  });

  it('rejects a subframe, changed origin, destroyed sender and detached frame', () => {
    const event = fixture();
    trustRenderer(event.sender, documentUrl);
    expect(
      isTrustedRenderer({ ...event, senderFrame: { ...event.senderFrame } }),
    ).toBe(false);
    expect(isTrustedRenderer({ ...event, senderFrame: null })).toBe(false);
    event.senderFrame.origin = 'null';
    expect(isTrustedRenderer(event)).toBe(false);
    event.senderFrame.origin = 'audioplugins://app';
    event.sender.isDestroyed.mockReturnValue(true);
    expect(isTrustedRenderer(event)).toBe(false);
  });

  it('uses the actual Vite URL only outside packaged builds', () => {
    expect(rendererDocumentUrl(true, 'http://localhost:5173/')).toBe(
      documentUrl,
    );
    expect(rendererDocumentUrl(false, 'http://localhost:6123/')).toBe(
      'http://localhost:6123/',
    );
    expect(rendererDocumentUrl(false, undefined)).toBe(documentUrl);
    const event = fixture('http://localhost:6123/', 'http://localhost:6123');
    trustRenderer(event.sender, 'http://localhost:6123/');
    expect(isTrustedRenderer(event)).toBe(true);
    event.senderFrame.url = 'http://localhost:6123/other.html';
    expect(isTrustedRenderer(event)).toBe(false);
  });

  it.each([
    'https://external.invalid/',
    'http://localhost.attacker.invalid/',
    'file:///tmp/other.html',
    'http://user:password@localhost:5173/',
  ])('rejects unsafe development configuration %s', (url) => {
    expect(() => rendererDocumentUrl(false, url)).toThrow('loopback HTTP URL');
    expect(rendererDocumentUrl(true, url)).toBe(documentUrl);
  });
});
