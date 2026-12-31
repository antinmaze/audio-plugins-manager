import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRendererHandler } from '../src/main/security/renderer-protocol';

describe('confined renderer protocol', () => {
  let directory: string;
  let root: string;
  let handle: ReturnType<typeof createRendererHandler>;
  const request = (url: string, method = 'GET') => ({ url, method });

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'renderer-protocol-'));
    root = path.join(directory, 'renderer');
    await fs.mkdir(path.join(root, 'assets'), { recursive: true });
    await fs.writeFile(path.join(root, 'index.html'), '<p>local interface</p>');
    await fs.writeFile(
      path.join(root, 'assets', 'main.js'),
      'export const fixture = true;',
    );
    await fs.writeFile(path.join(root, 'assets', 'logo.svg'), '<svg/>');
    await fs.writeFile(path.join(directory, 'canary.txt'), 'outside');
    handle = createRendererHandler(root);
  });
  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('serves the index and emitted script/artwork with explicit MIME and restrictive headers', async () => {
    const index = await handle(request('audioplugins://app/index.html'));
    expect(index.status).toBe(200);
    expect(await index.text()).toContain('local interface');
    expect(index.headers.get('Content-Type')).toContain('text/html');
    expect(index.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(index.headers.get('Content-Security-Policy')).toContain(
      "frame-src 'none'",
    );
    expect(index.headers.get('Content-Security-Policy')).toContain(
      "base-uri 'none'",
    );
    const script = await handle(request('audioplugins://app/assets/main.js'));
    expect(script.status).toBe(200);
    expect(script.headers.get('Content-Type')).toContain('javascript');
    expect(
      (await handle(request('audioplugins://app/assets/logo.svg'))).status,
    ).toBe(200);
  });

  it.each([
    'file:///etc/hosts',
    'https://app/index.html',
    'audioplugins://other/index.html',
    'audioplugins://user@app/index.html',
    'audioplugins://app:123/index.html',
    'audioplugins://app/other.html',
    'audioplugins://app/package.json',
    'audioplugins://app/assets/main.js.map',
    'audioplugins://app/assets/../../canary.txt',
    'audioplugins://app/assets/%2e%2e/%2e%2e/canary.txt',
    'audioplugins://app/assets/%2f..%2fcanary.txt',
    'audioplugins://app/assets/..%5ccanary.txt',
    'audioplugins://app/assets/%252e%252e/canary.txt',
    'audioplugins://app/assets/%00.js',
    'audioplugins://app/assets/%xx.js',
    'audioplugins://app/assets/unknown.js',
  ])('refuses unserved or unsafe URL %s', async (url) => {
    const response = await handle(request(url));
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await response.text()).not.toContain('outside');
  });

  it.each(['POST', 'PUT', 'DELETE', 'OPTIONS'])(
    'refuses method %s',
    async (method) => {
      expect(
        (await handle(request('audioplugins://app/index.html', method))).status,
      ).toBe(405);
    },
  );

  it('supports HEAD without exposing a body', async () => {
    const response = await handle(
      request('audioplugins://app/index.html', 'HEAD'),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it.each(['file', 'parent'])('refuses a symlinked %s', async (kind) => {
    if (kind === 'file') {
      await fs.symlink(
        path.join(directory, 'canary.txt'),
        path.join(root, 'assets', 'canary.js'),
      );
    } else {
      await fs.rename(
        path.join(root, 'assets'),
        path.join(directory, 'moved-assets'),
      );
      await fs.symlink(
        path.join(directory, 'moved-assets'),
        path.join(root, 'assets'),
      );
    }
    const response = await handle(
      request(
        `audioplugins://app/assets/${kind === 'file' ? 'canary.js' : 'main.js'}`,
      ),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});
