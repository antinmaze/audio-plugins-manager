import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MacOSPrivilegedOperations } from '../src/main/trash/privileged-operations';
import { ADMINISTRATOR_SCRIPT } from '../src/main/trash/privileged-operations';

const request = {
  version: 1 as const,
  action: 'move' as const,
  uid: 501,
  format: 'VST3' as const,
  scope: 'System' as const,
  bundleName: "Écho '$(touch no)'.vst3",
  entryId: '00000000-0000-4000-8000-000000000001',
  identity: { dev: 1, ino: 2 },
  rootIdentity: { dev: 1, ino: 3 },
  entryIdentity: { dev: 1, ino: 4 },
};
// Test-only inert bytes: no native worker or authentication is executed here.
const bytes = Buffer.from('inert fixture bytes').toString('base64');

describe('one-shot administrator operation adapter', () => {
  it('authorizes a whole protected batch with one OS call and preserves individual results', async () => {
    const directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'admin-batch-adapter-')),
    );
    const second = {
      ...request,
      bundleName: 'Second.vst3',
      entryId: '00000000-0000-4000-8000-000000000002',
    };
    const results = [
      { entryId: request.entryId, action: 'move', ok: true },
      {
        entryId: second.entryId,
        action: 'move',
        ok: false,
        code: 'ESTALE',
        message: 'Refused',
      },
    ];
    const execute = vi.fn(
      async (_file: string, args: string[], _options: unknown) => {
        const manifests = await fs.readdir(
          path.join(directory, 'AdministrativeRequests'),
        );
        expect(manifests).toHaveLength(1);
        const file = path.join(
          directory,
          'AdministrativeRequests',
          manifests[0],
        );
        expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
        expect(JSON.parse(await fs.readFile(file, 'utf8')).requests).toEqual([
          request,
          second,
        ]);
        expect(args[2]).not.toContain(request.bundleName);
        const encoded = args[2].match(
          /"\$work\/worker" '([A-Za-z0-9+/=]+)'/,
        )![1];
        expect(
          JSON.parse(Buffer.from(encoded, 'base64').toString()),
        ).toMatchObject({
          action: 'batch',
          operation: 'move',
          manifestDigest: createHash('sha256')
            .update(await fs.readFile(file))
            .digest('hex'),
          requestCount: 2,
        });
        expect(_options).toMatchObject({ timeout: 0 });
        return {
          stdout: JSON.stringify({ ok: true, action: 'batch', results }),
          stderr: '',
        };
      },
    );
    try {
      expect(
        await new MacOSPrivilegedOperations(
          bytes,
          execute,
          directory,
        ).performBatch([request, second]),
      ).toEqual(results);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(
        await fs.readdir(path.join(directory, 'AdministrativeRequests')),
      ).toEqual([]);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses duplicate, mixed or invalid batch requests before authorization', async () => {
    const execute = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const adapter = new MacOSPrivilegedOperations(bytes, execute);
    for (const items of [
      [],
      [request, request],
      [
        request,
        {
          ...request,
          action: 'delete' as const,
          entryId: '00000000-0000-4000-8000-000000000002',
        },
      ],
      [{ ...request, uid: 0 }],
    ]) {
      await expect(adapter.performBatch(items)).rejects.toThrow();
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('accepts deletion of distinct stored entries from the same original installation path', async () => {
    const directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'admin-batch-reinstall-')),
    );
    const requests = [
      { ...request, action: 'delete' as const },
      {
        ...request,
        action: 'delete' as const,
        entryId: '00000000-0000-4000-8000-000000000002',
      },
    ];
    const results = requests.map((item) => ({
      entryId: item.entryId,
      action: item.action,
      ok: true,
    }));
    const execute = vi.fn(async () => ({
      stdout: JSON.stringify({ ok: true, action: 'batch', results }),
      stderr: '',
    }));
    try {
      expect(
        await new MacOSPrivilegedOperations(
          bytes,
          execute,
          directory,
        ).performBatch(requests),
      ).toEqual(results);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('cleans the manifest after a single cancelled authorization and never retries', async () => {
    const directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'admin-batch-cancel-')),
    );
    const execute = vi.fn(async () => {
      throw Object.assign(new Error('Cancelled'), {
        stderr: 'execution error: User canceled. (-128)',
      });
    });
    try {
      await expect(
        new MacOSPrivilegedOperations(bytes, execute, directory).performBatch([
          request,
        ]),
      ).rejects.toMatchObject({ code: 'AUTH_CANCELLED' });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(
        await fs.readdir(path.join(directory, 'AdministrativeRequests')),
      ).toEqual([]);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('marks lost batch transport as uncertain without starting another OS request', async () => {
    const directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'admin-batch-lost-')),
    );
    const execute = vi.fn(async () => {
      throw Object.assign(new Error('Lost OS transport'), { killed: true });
    });
    try {
      const before = Date.now();
      await expect(
        new MacOSPrivilegedOperations(bytes, execute, directory).performBatch([
          request,
        ]),
      ).rejects.toMatchObject({
        code: 'AUTH_TIMEOUT',
        administratorUncertainUntil: expect.any(Number),
      });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(Date.now() - before).toBeLessThan(600000);
      expect(
        await fs.readdir(path.join(directory, 'AdministrativeRequests')),
      ).toEqual([]);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it.each(['wrong-id', 'missing-result', 'invalid-result'])(
    'rejects %s batch acknowledgement and cleans private requests',
    async (mode) => {
      const directory = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), 'admin-batch-response-')),
      );
      const result = {
        entryId: mode === 'wrong-id' ? 'other' : request.entryId,
        action: 'move',
        ok: mode === 'invalid-result' ? 1 : true,
      };
      const execute = vi.fn(async () => ({
        stdout: JSON.stringify({
          ok: true,
          action: 'batch',
          results: mode === 'missing-result' ? [] : [result],
        }),
        stderr: '',
      }));
      try {
        await expect(
          new MacOSPrivilegedOperations(bytes, execute, directory).performBatch(
            [request],
          ),
        ).rejects.toMatchObject({ code: 'AUTH_FAILED' });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(
          await fs.readdir(path.join(directory, 'AdministrativeRequests')),
        ).toEqual([]);
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    },
  );
  it.runIf(process.platform === 'darwin')(
    'compiles the AppleScript with the system compiler without executing authentication',
    async () => {
      const temporary = await fs.mkdtemp(
        path.join(os.tmpdir(), 'administrator-script-syntax-'),
      );
      try {
        await promisify(execFile)('/usr/bin/osacompile', [
          '-o',
          path.join(temporary, 'validated.scpt'),
          '-e',
          ADMINISTRATOR_SCRIPT,
        ]);
        expect(
          (await fs.stat(path.join(temporary, 'validated.scpt'))).size,
        ).toBeGreaterThan(0);
      } finally {
        await fs.rm(temporary, { recursive: true, force: true });
      }
    },
  );
  it('passes only fixed AppleScript and an encoded bounded request to the OS executor', async () => {
    const execute = vi.fn(
      async (
        _file: string,
        _args: string[],
        _options: {
          timeout: number;
          maxBuffer: number;
          env: NodeJS.ProcessEnv;
        },
      ) => ({
        stdout: '{"ok":true,"action":"move"}\n',
        stderr: '',
      }),
    );
    await new MacOSPrivilegedOperations(bytes, execute).perform(request);
    expect(execute).toHaveBeenCalledTimes(1);
    const [executable, args, options] = execute.mock.calls[0];
    expect(executable).toBe('/usr/bin/osascript');
    expect(args[0]).toBe('-e');
    expect(args[1]).toContain('with administrator privileges');
    expect(args[1]).not.toMatch(/password|user name/);
    expect(args[2]).toContain(
      '/usr/bin/mktemp -d /private/tmp/audioplugins-admin.',
    );
    expect(args[2]).toContain('umask 077');
    expect(args[2]).toContain('/usr/bin/base64 -D');
    expect(args[2]).toContain('/usr/bin/env -i');
    expect(args[2]).not.toContain(request.bundleName);
    expect(args[2]).not.toContain('rm -rf');
    expect(options.timeout).toBe(0);
    // Parse only. No shell statement, worker, or authorization is executed.
    await promisify(execFile)('/bin/sh', ['-n', '-c', args[2]]);
  });

  it('reports OS cancellation separately and never retries authentication', async () => {
    const execute = vi.fn(async () => {
      throw Object.assign(new Error('osascript failed'), {
        stderr: 'execution error: User canceled. (-128)',
        code: 1,
      });
    });
    await expect(
      new MacOSPrivilegedOperations(bytes, execute).perform(request),
    ).rejects.toMatchObject({ code: 'AUTH_CANCELLED' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('preserves bounded native error codes even when osascript exits nonzero', async () => {
    const execute = vi.fn(async () => {
      throw Object.assign(new Error('osascript failed'), {
        stderr:
          'execution error: {"ok":false,"code":"EEXIST","message":"Refused"} (1)',
        code: 1,
      });
    });
    await expect(
      new MacOSPrivilegedOperations(bytes, execute).perform(request),
    ).rejects.toMatchObject({ code: 'EEXIST', administratorAttempted: true });
  });

  it('handles a structured native refusal transported with a successful AppleScript exit', async () => {
    const execute = vi.fn(async () => ({
      stdout: '{"message":"Refused","code":"EEXIST","ok":false}\n',
      stderr: '',
    }));
    await expect(
      new MacOSPrivilegedOperations(bytes, execute).perform(request),
    ).rejects.toMatchObject({ code: 'EEXIST', administratorAttempted: true });
  });

  it.each([
    '',
    'garbage',
    '{"ok":true,"action":"delete"}',
    '{"ok":false,"code":"BAD arbitrary"}',
  ])('does not accept an invalid worker acknowledgement %#', async (stdout) => {
    const execute = vi.fn(async () => ({ stdout, stderr: '' }));
    await expect(
      new MacOSPrivilegedOperations(bytes, execute).perform(request),
    ).rejects.toThrow();
  });

  it.each([
    { ...request, uid: 0 },
    { ...request, action: 'shell' },
    { ...request, bundleName: '../outside.vst3' },
    { ...request, entryId: '../../other' },
    { ...request, identity: { dev: 1, ino: NaN } },
    { ...request, path: '/outside' },
    { ...request, scope: 'Custom' },
    { ...request, format: 'Unknown' },
    { ...request, bundleName: 'Other.component' },
  ])(
    'refuses malformed request %# before showing authentication',
    async (value) => {
      const execute = vi.fn(async () => ({ stdout: '', stderr: '' }));
      await expect(
        new MacOSPrivilegedOperations(bytes, execute).perform(
          value as typeof request,
        ),
      ).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
    },
  );
});
