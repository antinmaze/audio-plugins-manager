import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  readBundlePrefix,
  readBundleResource,
} from '../src/main/inventory/bundle-resources';
import { escapeHtml } from '../src/renderer/inventory-view';
import { pluginIcon } from '../src/renderer/plugin-icons';

describe('OWASP A05: untrusted metadata stays data', () => {
  it.each([
    '<script>globalThis.owaspMarker = true</script>',
    '<img src=x onerror="globalThis.owaspMarker=true">',
    '"><svg onload="globalThis.owaspMarker=true">',
    "' autofocus onfocus='globalThis.owaspMarker=true",
    '</td></tr><iframe src="https://owasp.invalid/">',
    '&lt;script&gt;fixture&lt;/script&gt;',
    '<!-- fixture -->',
    'Room & Echo "stereo" \'edition\'',
  ])('escapes HTML and attribute delimiters in %j', (value) => {
    const escaped = escapeHtml(value);
    expect(escaped).not.toMatch(/[<>"']/);
    expect(escaped).toBe(
      value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;'),
    );
  });

  it.each([
    'javascript:void(0)',
    'https://owasp.invalid/icon.png',
    'file:///outside/icon.png',
    'data:image/svg+xml,<svg onload="globalThis.owaspMarker=true"/>',
    'data:text/html,<script>fixture</script>',
    'data:image/png;base64,AAAA" onerror="fixture',
    `data:image/png;base64,${'A'.repeat(64 * 1024)}`,
  ])('does not create an image for untrusted icon source %#', (iconDataUrl) => {
    const markup = pluginIcon({ format: 'VST3', iconDataUrl });
    expect(markup).not.toContain('<img');
    expect(markup).toContain('data-icon-source="format"');
  });

  it('declares a restrictive script policy before the bootstrap script', async () => {
    const html = await fs.readFile(
      new URL('../index.html', import.meta.url),
      'utf8',
    );
    const content =
      /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(
        html,
      )?.[1];
    expect(content).toBeTruthy();
    const directives = Object.fromEntries(
      content!.split(';').map((part) => {
        const [name, ...sources] = part.trim().split(/\s+/);
        return [name, sources];
      }),
    );
    expect(directives['default-src']).toEqual(["'self'"]);
    expect(directives['script-src']).toEqual(["'self'"]);
    expect(directives['img-src']).toEqual(["'self'", 'data:']);
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(
      html.indexOf('<script'),
    );
  });
});

describe('OWASP A01/A10: bounded bundle resource access', () => {
  let directory: string;
  let bundle: string;
  let file: string;
  const contents = Buffer.from('local fixture bytes');

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'owasp-fixtures-'));
    bundle = path.join(directory, 'Fixture.vst3');
    file = path.join(bundle, 'Contents', 'Resources', 'fixture.bin');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
    await fs.writeFile(path.join(directory, 'outside-canary'), 'unchanged');
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  it.each(
    [
      [],
      ['..', 'outside-canary'],
      ['Contents', 'Resources', '..', '..', '..', 'outside-canary'],
      ['Contents', '../outside-canary'],
      ['Contents', '..\\outside-canary'],
      ['Contents', '/outside-canary'],
      ['Contents', 'Resources', ''],
      ['Contents', '.', 'Info.plist'],
      ['Contents', 'Resources', 'fixture.bin\0'],
    ].map((parts) => ({ parts })),
  )(
    'refuses invalid path components $parts for full and prefix reads',
    async ({ parts }) => {
      expect(await readBundleResource(bundle, parts, 64)).toBeNull();
      expect(await readBundlePrefix(bundle, parts, 64)).toBeNull();
      expect(
        await fs.readFile(path.join(directory, 'outside-canary'), 'utf8'),
      ).toBe('unchanged');
    },
  );

  it.each(['bundle', 'Contents', 'Resources', 'file'])(
    'refuses a symbolic link at the %s boundary',
    async (boundary) => {
      const linked =
        boundary === 'bundle'
          ? bundle
          : boundary === 'Contents'
            ? path.join(bundle, 'Contents')
            : boundary === 'Resources'
              ? path.dirname(file)
              : file;
      const original = `${linked}.original`;
      await fs.rename(linked, original);
      await fs.symlink(original, linked);
      const parts = ['Contents', 'Resources', 'fixture.bin'];
      expect(await readBundleResource(bundle, parts, 64)).toBeNull();
      expect(await readBundlePrefix(bundle, parts, 64)).toBeNull();
      expect(await fs.readFile(file)).toEqual(contents);
    },
  );

  it('rejects directories and bounded full reads but accepts a bounded prefix', async () => {
    const parts = ['Contents', 'Resources', 'fixture.bin'];
    expect(
      await readBundleResource(bundle, ['Contents', 'Resources'], 64),
    ).toBeNull();
    expect(
      await readBundleResource(bundle, parts, contents.length - 1),
    ).toBeNull();
    expect(await readBundleResource(bundle, parts, contents.length)).toEqual(
      contents,
    );
    expect(await readBundlePrefix(bundle, parts, 4)).toEqual(
      contents.subarray(0, 4),
    );
  });

  it('never allocates the full size of a large sparse resource for a prefix', async () => {
    await fs.truncate(file, 64 * 1024 * 1024);
    const parts = ['Contents', 'Resources', 'fixture.bin'];
    expect(await readBundleResource(bundle, parts, 1024)).toBeNull();
    expect(await readBundlePrefix(bundle, parts, 16)).toEqual(
      contents.subarray(0, 16),
    );
  });
});
