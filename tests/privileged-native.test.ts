import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

const exec = promisify(execFile);
const project = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(project, 'native/plugin-operations.m');
const uid = process.getuid?.() ?? 0;
const nativeTests =
  process.platform === 'darwin' && uid >= 500 && uid !== 4294967294;
const rootParts = {
  AU: ['Audio', 'Plug-Ins', 'Components'],
  VST2: ['Audio', 'Plug-Ins', 'VST'],
  VST3: ['Audio', 'Plug-Ins', 'VST3'],
  CLAP: ['Audio', 'Plug-Ins', 'CLAP'],
  AAX: ['Application Support', 'Avid', 'Audio', 'Plug-Ins'],
};
const extensions = {
  AU: '.component',
  VST2: '.vst',
  VST3: '.vst3',
  CLAP: '.clap',
  AAX: '.aaxplugin',
};
type Format = keyof typeof rootParts;
type Identity = { dev: number; ino: number };
interface Request {
  version: number;
  action: string;
  uid: number;
  format: string;
  scope: string;
  bundleName: string;
  entryId: string;
  identity: Identity;
  rootIdentity: Identity;
  entryIdentity: Identity;
}
interface Reply {
  ok: boolean;
  action?: string;
  code?: string;
  message?: string;
  results?: BatchResult[];
}
interface BatchResult {
  entryId: string;
  action: 'move' | 'delete';
  ok: boolean;
  code?: string;
  message?: string;
}
interface BatchDescriptor {
  version: number;
  action: string;
  uid: number;
  batchId: string;
  manifestIdentity: Identity;
  manifestBytes: number;
  requestCount: number;
  manifestDigest: string;
  operation: string;
  expiresAt: number;
}

async function identity(file: string): Promise<Identity> {
  const stat = await fs.lstat(file);
  return { dev: stat.dev, ino: stat.ino };
}

describe.runIf(nativeTests)('privileged worker fixtures', () => {
  let compilation: string;
  let worker: string;
  let production: string;
  let transport: string;
  let childFixture: string;
  let fixture: string;
  let home: string;
  let profile: string;
  let vault: string;
  let entry: string;
  let root: string;
  let plugin: string;
  let request: Request;

  beforeAll(async () => {
    expect(existsSync(source), 'native worker implementation must exist').toBe(
      true,
    );
    compilation = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'privileged-native-build-')),
    );
    worker = path.join(compilation, 'fixture-worker');
    production = path.join(compilation, 'production-worker');
    for (const [binary, defines] of [
      [worker, ['-DAUDIOPLUGINS_TESTING']],
      [production, []],
    ] as const) {
      await exec('/usr/bin/clang', [
        '-Os',
        '-Wall',
        '-Wextra',
        '-Werror',
        '-fobjc-arc',
        '-mmacosx-version-min=13.0',
        ...defines,
        source,
        '-framework',
        'Foundation',
        '-o',
        binary,
      ]);
    }
    // Real subprocess fixtures for the transport boundary: the runner is the
    // native implementation, while a tiny child deliberately emits bad replies.
    // These executables live only in this private temporary build directory.
    transport = path.join(compilation, 'transport-fixture');
    const harness = path.join(compilation, 'transport-fixture.m');
    await fs.writeFile(
      harness,
      `
    #define AUDIOPLUGINS_TESTING
    #define main WorkerMain
    #include ${JSON.stringify(source)}
    #undef main
    int main(int argc, const char *argv[]) {
      @autoreleasepool {
        if (geteuid() == 0 || getuid() != geteuid()) return 99;
        if (argc != 4) return 98;
        NSDictionary *request = ParseRequest(argv[3]);
        int sentinel = open(argv[2], O_RDONLY | O_DIRECTORY);
        close(STDIN_FILENO);
        NSMutableDictionary *reply = [RunChild([NSString stringWithUTF8String:argv[1]], request,
          [NSString stringWithUTF8String:argv[2]], MonotonicMilliseconds() +
            (strstr(argv[1], "hung") ? 200 : 5000)) mutableCopy];
        close(sentinel);
        if ([reply[@"ok"] boolValue]) reply[@"action"] = request[@"action"];
        Output(reply);
        return [reply[@"ok"] boolValue] ? 0 : 1;
      }
    }
    `,
    );
    await exec('/usr/bin/clang', [
      '-Os',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-fobjc-arc',
      '-mmacosx-version-min=13.0',
      harness,
      '-framework',
      'Foundation',
      '-o',
      transport,
    ]);
    childFixture = path.join(compilation, 'reply-child');
    const childSource = path.join(compilation, 'reply-child.c');
    await fs.writeFile(
      childSource,
      `
    #include <fcntl.h>
    #include <signal.h>
    #include <stdio.h>
    #include <string.h>
    #include <unistd.h>
    extern char **environ;
    int main(int argc, char *argv[]) {
      if (argc != 4 || strcmp(argv[1], "--fixture-root") || !argv[2][0] || !argv[3][0]) return 99;
      const char *mode = strrchr(argv[0], '/');
      mode = mode ? mode + 1 : argv[0];
      const char *reply = "{\\"ok\\":true,\\"action\\":\\"move\\"}";
      int status = 0;
      if (!strcmp(mode, "missing-ok")) reply = "{}";
      else if (!strcmp(mode, "bad-json")) reply = "not JSON";
      else if (!strcmp(mode, "numeric-ok")) reply = "{\\"ok\\":1,\\"action\\":\\"move\\"}";
      else if (!strcmp(mode, "wrong-action")) reply = "{\\"ok\\":true,\\"action\\":\\"delete\\"}";
      else if (!strcmp(mode, "extra-key")) reply = "{\\"ok\\":true,\\"action\\":\\"move\\",\\"extra\\":1}";
      else if (!strcmp(mode, "true-exit-one")) status = 1;
      else if (!strcmp(mode, "two-json-values")) reply = "{\\"ok\\":true,\\"action\\":\\"move\\"}{}";
      else if (!strcmp(mode, "signal")) { kill(getpid(), SIGKILL); return 99; }
      else if (!strcmp(mode, "hung") || !strcmp(mode, "closed-stdout-hung")) {
        if (!strcmp(mode, "closed-stdout-hung")) close(1);
        for (;;) pause();
      }
      else if (!strcmp(mode, "overflow")) {
        char bytes[1025]; memset(bytes, ' ', sizeof(bytes));
        return write(1, bytes, sizeof(bytes)) == (ssize_t)sizeof(bytes) ? 0 : 99;
      } else if (!strcmp(mode, "clean-environment")) {
        int count = 0;
        for (char **item = environ; *item; item++, count++) {
          if (strcmp(*item, "PATH=/usr/bin:/bin:/usr/sbin:/sbin") && strcmp(*item, "LANG=C") && strcmp(*item, "LC_ALL=C")) return 98;
        }
        if (count != 3) return 98;
      } else if (!strcmp(mode, "isolated-stdio")) {
        char byte;
        if (read(0, &byte, 1) != 0) return 98;
        for (int fd = 3; fd < 1024; fd++) if (fcntl(fd, F_GETFD) != -1) return 98;
      } else if (strcmp(mode, "good")) {
        status = 1;
        if (!strcmp(mode, "refused")) reply = "{\\"ok\\":false,\\"code\\":\\"EPERM\\",\\"message\\":\\"refused\\"}";
        else if (!strcmp(mode, "bad-code")) reply = "{\\"ok\\":false,\\"code\\":\\"bad-code\\",\\"message\\":\\"refused\\"}";
        else if (!strcmp(mode, "missing-message")) reply = "{\\"ok\\":false,\\"code\\":\\"EPERM\\"}";
        else if (!strcmp(mode, "bad-message")) reply = "{\\"ok\\":false,\\"code\\":\\"EPERM\\",\\"message\\":1}";
        else if (!strcmp(mode, "failure-extra-key")) reply = "{\\"ok\\":false,\\"code\\":\\"EPERM\\",\\"message\\":\\"no\\",\\"extra\\":1}";
        else if (!strcmp(mode, "false-exit-zero")) { reply = "{\\"ok\\":false,\\"code\\":\\"EPERM\\",\\"message\\":\\"refused\\"}"; status = 0; }
        else return 99;
      }
      return write(1, reply, strlen(reply)) == (ssize_t)strlen(reply) ? status : 99;
    }
    `,
    );
    await exec('/usr/bin/clang', [
      '-Os',
      '-Wall',
      '-Wextra',
      '-Werror',
      childSource,
      '-o',
      childFixture,
    ]);
  }, 60000);

  afterAll(async () => {
    if (compilation) await fs.rm(compilation, { recursive: true, force: true });
  });

  beforeEach(async () => {
    fixture = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'privileged-native-fixture-')),
    );
    await fs.chmod(fixture, 0o700);
    home = path.join(fixture, 'home');
    profile = path.join(
      home,
      'Library',
      'Application Support',
      'Audio Plugin Manager',
    );
    vault = path.join(profile, 'PluginTrash');
    const entryId = randomUUID();
    entry = path.join(vault, entryId);
    await fs.mkdir(entry, { recursive: true, mode: 0o700 });
    for (const scope of ['System', 'User']) {
      for (const parts of Object.values(rootParts)) {
        await fs.mkdir(
          path.join(
            scope === 'System' ? path.join(fixture, 'system') : home,
            'Library',
            ...parts,
          ),
          { recursive: true },
        );
      }
    }
    root = path.join(fixture, 'system', 'Library', ...rootParts.AU);
    plugin = path.join(root, 'Fixture.component');
    await fs.mkdir(path.join(plugin, 'Contents', 'Resources'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(plugin, 'Contents', 'Resources', 'marker'),
      'fixture bytes',
    );
    request = {
      version: 1,
      action: 'move',
      uid,
      format: 'AU',
      scope: 'System',
      bundleName: path.basename(plugin),
      entryId,
      identity: await identity(plugin),
      rootIdentity: await identity(root),
      entryIdentity: await identity(entry),
    };
  });

  afterEach(async () => {
    if (fixture) await fs.rm(fixture, { recursive: true, force: true });
  });

  async function invokeArgs(
    binary: string,
    args: string[],
    batch = false,
  ): Promise<{ reply: Reply; status: number }> {
    let stdout: string;
    let stderr: string;
    let status = 0;
    try {
      ({ stdout, stderr } = await exec(binary, args, {
        timeout: batch ? 90000 : 10000,
        maxBuffer: batch ? 1024 * 1024 + 1 : 32768,
      }));
    } catch (error) {
      const failure = error as Error & {
        stdout: string;
        stderr: string;
        code: number;
      };
      ({ stdout, stderr } = failure);
      status = failure.code;
    }
    expect(stderr!).toBe('');
    if (batch)
      expect(Buffer.byteLength(stdout!)).toBeLessThanOrEqual(1024 * 1024);
    else expect(Buffer.byteLength(stdout!)).toBeLessThan(1024);
    const reply = JSON.parse(stdout!) as Reply;
    if (status === 0 && batch) {
      expect(reply).toEqual({
        ok: true,
        action: 'batch',
        results: expect.any(Array),
      });
      for (const result of reply.results!) {
        if (result.ok)
          expect(result).toEqual({
            entryId: expect.any(String),
            action: expect.stringMatching(/^(move|delete)$/),
            ok: true,
          });
        else {
          expect(result).toEqual({
            entryId: expect.any(String),
            action: expect.stringMatching(/^(move|delete)$/),
            ok: false,
            code: expect.stringMatching(/^[A-Z][A-Z0-9_]+$/),
            message: expect.any(String),
          });
          expect(result.message!.length).toBeLessThanOrEqual(256);
          expect(result.message).not.toContain(fixture);
        }
      }
    } else if (status === 0)
      expect(reply).toEqual({ ok: true, action: expect.any(String) });
    else {
      expect(status).toBe(1);
      expect(reply).toEqual({
        ok: false,
        code: expect.stringMatching(/^[A-Z][A-Z0-9_]+$/),
        message: expect.any(String),
      });
      expect(reply.message!.length).toBeLessThanOrEqual(256);
      expect(reply.message).not.toContain(fixture);
    }
    return { reply, status };
  }

  function encode(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString('base64');
  }
  function run(value: unknown = request) {
    return invokeArgs(worker, ['--fixture-root', fixture, encode(value)]);
  }
  async function rejected(value: unknown = request, code?: string) {
    const result = await run(value);
    expect(result.status).toBe(1);
    if (code) expect(result.reply.code).toBe(code);
  }
  async function move() {
    expect(await run()).toEqual({
      status: 0,
      reply: { ok: true, action: 'move' },
    });
    await expect(fs.lstat(plugin)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await identity(path.join(entry, 'payload'))).toEqual(
      request.identity,
    );
  }

  async function batchItems(): Promise<Request[]> {
    const items = [structuredClone(request)];
    for (let index = 1; index < 3; index++) {
      const entryId = randomUUID();
      const itemEntry = path.join(vault, entryId);
      const bundleName = `Batch-${index}.component`;
      const bundle = path.join(root, bundleName);
      await fs.mkdir(itemEntry, { mode: 0o700 });
      await fs.writeFile(
        path.join(itemEntry, 'record.json'),
        `untrusted record ${index}`,
        { mode: 0o600 },
      );
      await fs.mkdir(bundle);
      await fs.writeFile(path.join(bundle, 'marker'), `item ${index}`);
      items.push({
        ...request,
        entryId,
        bundleName,
        identity: await identity(bundle),
        entryIdentity: await identity(itemEntry),
      });
    }
    await fs.writeFile(path.join(entry, 'record.json'), 'untrusted record 0', {
      mode: 0o600,
    });
    return items;
  }

  async function manifest(
    requests: unknown[],
    value: unknown = { version: 1, requests },
  ) {
    const directory = path.join(profile, 'AdministrativeRequests');
    await fs.mkdir(directory, { mode: 0o700 });
    const batchId = randomUUID();
    const file = path.join(directory, `${batchId}.json`);
    await fs.writeFile(file, JSON.stringify(value), { mode: 0o600 });
    const descriptor: BatchDescriptor = {
      version: 1,
      action: 'batch',
      uid,
      batchId,
      manifestIdentity: await identity(file),
      manifestBytes: (await fs.stat(file)).size,
      requestCount: requests.length,
      manifestDigest: createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
      operation:
        (requests[0] as Request)?.action === 'delete' ? 'delete' : 'move',
      expiresAt: Date.now() + 600000,
    };
    return { descriptor, directory, file };
  }

  function runBatch(value: unknown) {
    return invokeArgs(worker, ['--fixture-root', fixture, encode(value)], true);
  }

  async function unchanged(items: Request[]) {
    for (const item of items) {
      expect(await identity(path.join(root, item.bundleName))).toEqual(
        item.identity,
      );
      await expect(
        fs.lstat(path.join(vault, item.entryId, 'payload')),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    }
  }

  async function rejectedBatch(
    value: unknown,
    items: Request[],
    code?: string,
  ) {
    const result = await runBatch(value);
    expect(result.status).toBe(1);
    if (code) expect(result.reply.code).toBe(code);
    await unchanged(items);
  }

  it.each([
    ['good', undefined],
    ['refused', 'EPERM'],
    ['missing-ok', 'EIO'],
    ['bad-json', 'EIO'],
    ['numeric-ok', 'EIO'],
    ['wrong-action', 'EIO'],
    ['extra-key', 'EIO'],
    ['true-exit-one', 'EIO'],
    ['two-json-values', 'EIO'],
    ['signal', 'EIO'],
    ['overflow', 'EFBIG'],
    ['bad-code', 'EIO'],
    ['missing-message', 'EIO'],
    ['bad-message', 'EIO'],
    ['failure-extra-key', 'EIO'],
    ['false-exit-zero', 'EIO'],
    ['clean-environment', undefined],
    ['isolated-stdio', undefined],
    ['hung', 'ETIMEDOUT'],
    ['closed-stdout-hung', 'ETIMEDOUT'],
  ])(
    'handles %s child transport replies with strict status/JSON and isolated descriptors/environment',
    async (mode, code) => {
      const child = path.join(compilation, mode!);
      await fs.copyFile(childFixture, child);
      try {
        const { reply, status } = await invokeArgs(transport, [
          child,
          fixture,
          encode(request),
        ]);
        if (code) {
          expect(status).toBe(1);
          expect(reply.code).toBe(code);
        } else
          expect({ reply, status }).toEqual({
            reply: { ok: true, action: 'move' },
            status: 0,
          });
      } finally {
        await fs.unlink(child);
      }
      await unchanged([request]);
    },
  );

  it('reports a child spawn failure without terminating the batch transport', async () => {
    const { reply, status } = await invokeArgs(transport, [
      path.join(compilation, 'absent-child'),
      fixture,
      encode(request),
    ]);
    expect(status).toBe(1);
    expect(reply.code).toBe('ENOENT');
    await unchanged([request]);
  });

  it('rejects an in-place same-size manifest rewrite before any mutation', async () => {
    const items = await batchItems();
    const { descriptor, file } = await manifest(items);
    const changed = items.map((item) => ({ ...item, action: 'delete' }));
    const bytes = JSON.stringify({ version: 1, requests: changed });
    expect(Buffer.byteLength(bytes)).toBe(
      descriptor.manifestBytes + items.length * 2,
    );
    // Change only a valid identity digit, preserving inode and exact size.
    const original = await fs.readFile(file, 'utf8');
    const modified = original.replace(/"ino":\d/, (match) =>
      match.endsWith('9') ? match.slice(0, -1) + '8' : match.slice(0, -1) + '9',
    );
    await fs.writeFile(file, modified);
    expect(await identity(file)).toEqual(descriptor.manifestIdentity);
    await rejectedBatch(descriptor, items, 'ESTALE');
  });

  it.each([Date.now() - 600000, Date.now() + 1200000])(
    'rejects expired or excessive authorization expiry %s before mutation',
    async (expiresAt) => {
      const items = await batchItems();
      const { descriptor } = await manifest(items);
      await rejectedBatch({ ...descriptor, expiresAt }, items, 'VALIDATION');
    },
  );

  it('deletes distinct stored entries for repeated installations at the same original path', async () => {
    const items = await batchItems();
    for (const item of items)
      await fs.rename(
        path.join(root, item.bundleName),
        path.join(vault, item.entryId, 'payload'),
      );
    const deletes = items.map((item) => ({
      ...item,
      action: 'delete',
      bundleName: items[0].bundleName,
    }));
    const { descriptor } = await manifest(deletes);
    const result = await runBatch(descriptor);
    expect(result.status).toBe(0);
    expect(result.reply.results?.every((item) => item.ok)).toBe(true);
    for (const item of items)
      await expect(
        fs.lstat(path.join(vault, item.entryId, 'payload')),
      ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('moves three separate entries from one batch descriptor, preserving records and request order', async () => {
    const items = await batchItems();
    const { descriptor, file } = await manifest(items);
    const bytes = await fs.readFile(file);
    expect(await runBatch(descriptor)).toEqual({
      status: 0,
      reply: {
        ok: true,
        action: 'batch',
        results: items.map((item) => ({
          entryId: item.entryId,
          action: 'move',
          ok: true,
        })),
      },
    });
    for (const [index, item] of items.entries()) {
      await expect(
        fs.lstat(path.join(root, item.bundleName)),
      ).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await identity(path.join(vault, item.entryId, 'payload'))).toEqual(
        item.identity,
      );
      expect(
        await fs.readFile(
          path.join(vault, item.entryId, 'record.json'),
          'utf8',
        ),
      ).toBe(`untrusted record ${index}`);
      expect(
        (await fs.stat(path.join(vault, item.entryId))).mode & 0o7777,
      ).toBe(0o700);
    }
    expect(await fs.readFile(file)).toEqual(bytes);
  });

  it.each(['identity', 'rootIdentity', 'entryIdentity'] as const)(
    'continues a batch past a middle %s mismatch',
    async (key) => {
      const items = await batchItems();
      const submitted = structuredClone(items);
      submitted[1][key] = {
        ...submitted[1][key],
        ino: submitted[1][key].ino + 1,
      };
      const { descriptor } = await manifest(submitted);
      const result = await runBatch(descriptor);
      expect(result.status).toBe(0);
      expect(result.reply.results).toEqual([
        { entryId: items[0].entryId, action: 'move', ok: true },
        {
          entryId: items[1].entryId,
          action: 'move',
          ok: false,
          code: 'ESTALE',
          message: expect.any(String),
        },
        { entryId: items[2].entryId, action: 'move', ok: true },
      ]);
      await unchanged([items[1]]);
      for (const item of [items[0], items[2]])
        expect(
          await identity(path.join(vault, item.entryId, 'payload')),
        ).toEqual(item.identity);
    },
  );

  it('does not overwrite occupied batch destinations and continues with later items', async () => {
    const items = await batchItems();
    const occupied = path.join(entry, 'payload');
    await fs.writeFile(occupied, 'leave alone');
    const { descriptor } = await manifest(items);
    const { reply, status } = await runBatch(descriptor);
    expect(status).toBe(0);
    expect(reply.results!.map(({ ok, code }) => ({ ok, code }))).toEqual([
      { ok: false, code: 'EEXIST' },
      { ok: true },
      { ok: true },
    ]);
    expect(await fs.readFile(occupied, 'utf8')).toBe('leave alone');
    expect(await identity(plugin)).toEqual(request.identity);
  });

  it.each(['identity', 'symlink'])(
    'deletes a batch without following symlinks or trusting journals, continuing after a middle %s failure',
    async (failure) => {
      const items = await batchItems();
      const canary = path.join(fixture, 'batch-canary');
      await fs.mkdir(canary);
      await fs.writeFile(path.join(canary, 'marker'), 'outside stays');
      for (const [index, item] of items.entries()) {
        const payload = path.join(vault, item.entryId, 'payload');
        await fs.rename(path.join(root, item.bundleName), payload);
        await fs.symlink(canary, path.join(payload, 'outside'));
        await fs.symlink('/not/a/target', path.join(payload, 'dangling'));
        await fs.symlink('.', path.join(payload, 'cycle'));
        item.action = 'delete';
        if (index === 1) {
          if (failure === 'identity')
            item.identity = { ...item.identity, ino: item.identity.ino + 1 };
          else {
            await fs.rename(payload, `${payload}.preserved`);
            await fs.symlink(canary, payload);
            item.identity = await identity(payload);
          }
        }
      }
      const { descriptor } = await manifest(items);
      const { reply, status } = await runBatch(descriptor);
      expect(status).toBe(0);
      expect(reply.results).toEqual([
        { entryId: items[0].entryId, action: 'delete', ok: true },
        {
          entryId: items[1].entryId,
          action: 'delete',
          ok: false,
          code: failure === 'identity' ? 'ESTALE' : 'ENOTDIR',
          message: expect.any(String),
        },
        { entryId: items[2].entryId, action: 'delete', ok: true },
      ]);
      for (const [index, item] of items.entries()) {
        const payload = path.join(vault, item.entryId, 'payload');
        if (index === 1)
          expect((await fs.lstat(payload)).isSymbolicLink()).toBe(
            failure === 'symlink',
          );
        else
          await expect(fs.lstat(payload)).rejects.toMatchObject({
            code: 'ENOENT',
          });
        expect(
          await fs.readFile(
            path.join(vault, item.entryId, 'record.json'),
            'utf8',
          ),
        ).toBe(`untrusted record ${index}`);
      }
      expect(await fs.readFile(path.join(canary, 'marker'), 'utf8')).toBe(
        'outside stays',
      );
    },
  );

  it('prevalidates a delete manifest completely before deleting its first payload', async () => {
    const items = await batchItems();
    for (const item of items) {
      await fs.rename(
        path.join(root, item.bundleName),
        path.join(vault, item.entryId, 'payload'),
      );
      item.action = 'delete';
    }
    const { descriptor } = await manifest([
      items[0],
      items[1],
      { ...items[2], scope: '../System' },
    ]);
    const result = await runBatch(descriptor);
    expect(result.status).toBe(1);
    expect(result.reply.code).toBe('VALIDATION');
    for (const item of items)
      expect(await identity(path.join(vault, item.entryId, 'payload'))).toEqual(
        item.identity,
      );
  });

  it('resolves every batch item independently across supported fixed formats and scopes', async () => {
    const items: Request[] = [];
    for (const scope of ['System', 'User']) {
      for (const [format, parts] of Object.entries(rootParts)) {
        const fixedRoot = path.join(
          scope === 'System' ? path.join(fixture, 'system') : home,
          'Library',
          ...parts,
        );
        const bundleName = `Same${extensions[format as Format]}`;
        const bundle = path.join(fixedRoot, bundleName);
        const entryId = randomUUID();
        const fixedEntry = path.join(vault, entryId);
        await fs.mkdir(bundle);
        await fs.mkdir(fixedEntry, { mode: 0o700 });
        items.push({
          ...request,
          format,
          scope,
          bundleName,
          entryId,
          identity: await identity(bundle),
          rootIdentity: await identity(fixedRoot),
          entryIdentity: await identity(fixedEntry),
        });
      }
    }
    const { descriptor } = await manifest(items);
    expect((await runBatch(descriptor)).reply.results).toEqual(
      items.map((item) => ({
        entryId: item.entryId,
        action: 'move',
        ok: true,
      })),
    );
    for (const item of items)
      expect(await identity(path.join(vault, item.entryId, 'payload'))).toEqual(
        item.identity,
      );
    await unchanged([request]);
  });

  it('checks private entry permissions independently and continues the rest of the batch', async () => {
    const items = await batchItems();
    await fs.chmod(path.join(vault, items[1].entryId), 0o755);
    const { descriptor } = await manifest(items);
    const { reply, status } = await runBatch(descriptor);
    expect(status).toBe(0);
    expect(reply.results!.map(({ ok, code }) => ({ ok, code }))).toEqual([
      { ok: true },
      { ok: false, code: 'EPERM' },
      { ok: true },
    ]);
    await unchanged([items[1]]);
  });

  it.each(['authorize', 'restore', 'batch', 'delete'])(
    'rejects a last-item %s action before any batch mutation',
    async (action) => {
      const items = await batchItems();
      const { descriptor } = await manifest([
        ...items.slice(0, 2),
        { ...items[2], action },
      ]);
      await rejectedBatch(descriptor, items, 'VALIDATION');
    },
  );

  it.each([
    'entryId',
    'source',
    'case-equivalent-entryId',
    'case-equivalent-source',
  ])('rejects duplicate batch %s before mutation', async (kind) => {
    const items = await batchItems();
    const last = { ...items[2] };
    if (kind === 'entryId') last.entryId = items[0].entryId;
    else if (kind === 'case-equivalent-entryId')
      last.entryId = items[0].entryId.toUpperCase();
    else
      last.bundleName =
        kind === 'source'
          ? items[0].bundleName
          : items[0].bundleName.toUpperCase();
    const { descriptor } = await manifest([items[0], items[1], last]);
    await rejectedBatch(descriptor, items, 'VALIDATION');
  });

  it.each([
    ['version', 2],
    ['version', true],
    ['uid', 0],
    ['uid', uid + 1],
    ['action', 'move'],
    ['batchId', '../escape'],
    ['batchId', `${randomUUID()}.json`],
    ['batchId', '00000000-0000-1000-8000-000000000000'],
    ['batchId', '00000000-0000-4000-7000-000000000000'],
    ['batchId', '/tmp/manifest.json'],
    ['batchId', `../${randomUUID()}`],
    ['batchId', `${randomUUID()}\0`],
    ['batchId', null],
    ['manifestBytes', 0],
    ['manifestBytes', -1],
    ['manifestBytes', true],
    ['manifestBytes', 0.5],
    ['manifestBytes', 2 * 1024 * 1024 + 1],
    ['manifestBytes', Number.MAX_SAFE_INTEGER + 1],
    ['manifestBytes', '123'],
    ['manifestIdentity', { dev: 1, ino: 0 }],
    ['manifestIdentity', { dev: true, ino: 1 }],
    ['manifestIdentity', { dev: 1, ino: 1, extra: 1 }],
    ['requestCount', 0],
    ['requestCount', 1001],
    ['requestCount', true],
    ['requestCount', 1.5],
    ['requestCount', '3'],
    ['requestCount', 2],
  ])(
    'rejects invalid batch descriptor %s=%j without mutation',
    async (key, value) => {
      const items = await batchItems();
      const { descriptor } = await manifest(items);
      await rejectedBatch(
        { ...descriptor, [key as string]: value },
        items,
        'VALIDATION',
      );
    },
  );

  it.each([
    'version',
    'action',
    'uid',
    'batchId',
    'manifestIdentity',
    'manifestBytes',
    'requestCount',
  ])('rejects a missing batch descriptor %s', async (key) => {
    const items = await batchItems();
    const { descriptor } = await manifest(items);
    const value: Record<string, unknown> = { ...descriptor };
    delete value[key];
    await rejectedBatch(value, items, 'VALIDATION');
  });

  it.each(['manifestPath', 'path', 'rootPath', 'requests', 'command'])(
    'rejects arbitrary batch descriptor field %s',
    async (key) => {
      const items = await batchItems();
      const { descriptor, file } = await manifest(items);
      await rejectedBatch({ ...descriptor, [key]: file }, items, 'VALIDATION');
    },
  );

  it.each([
    'symlink',
    'hardlink',
    'directory',
    'public-mode',
    'read-only-mode',
    'special-mode',
  ])('rejects an unsafe %s batch manifest', async (kind) => {
    const items = await batchItems();
    const { descriptor, file } = await manifest(items);
    if (kind === 'public-mode') await fs.chmod(file, 0o644);
    else if (kind === 'read-only-mode') await fs.chmod(file, 0o400);
    else if (kind === 'special-mode') await fs.chmod(file, 0o1600);
    else if (kind === 'directory') {
      await fs.unlink(file);
      await fs.mkdir(file, { mode: 0o600 });
      descriptor.manifestIdentity = await identity(file);
    } else {
      const original = `${file}.original`;
      if (kind === 'symlink') {
        await fs.rename(file, original);
        await fs.symlink(original, file);
      } else await fs.link(file, original);
    }
    await rejectedBatch(descriptor, items);
  });

  it('rejects a foreign-owned batch manifest when unprivileged ownership changes are available', async (context) => {
    const items = await batchItems();
    const { descriptor, file } = await manifest(items);
    try {
      await fs.chown(file, uid + 1, -1);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        context.skip(
          'Cannot create a foreign-owned regular file as a non-root fixture user; no elevation is attempted.',
        );
        return;
      }
      throw error;
    }
    await rejectedBatch(descriptor, items, 'EPERM');
  });

  it.each([
    'profile-mode',
    'requests-mode',
    'profile-special-mode',
    'requests-special-mode',
    'profile-symlink',
    'requests-symlink',
  ])('requires private, non-symlink batch parents (%s)', async (kind) => {
    const items = await batchItems();
    const { descriptor, directory } = await manifest(items);
    const target = kind.startsWith('profile') ? profile : directory;
    if (kind.endsWith('symlink')) {
      await fs.rename(target, `${target}.original`);
      await fs.symlink(`${target}.original`, target);
    } else await fs.chmod(target, kind.includes('special') ? 0o1700 : 0o755);
    await rejectedBatch(descriptor, items);
  });

  it.each(['dev', 'ino'] as const)(
    'rejects a batch manifest descriptor %s mismatch',
    async (key) => {
      const items = await batchItems();
      const { descriptor } = await manifest(items);
      descriptor.manifestIdentity[key] += 1;
      await rejectedBatch(descriptor, items, 'ESTALE');
    },
  );

  it.each([-1, 1])(
    'rejects an inexact manifest byte count (%s)',
    async (delta) => {
      const items = await batchItems();
      const { descriptor } = await manifest(items);
      descriptor.manifestBytes += delta;
      await rejectedBatch(descriptor, items);
    },
  );

  it('does not search other filenames or directories for a batch manifest', async () => {
    const items = await batchItems();
    const { descriptor, file } = await manifest(items);
    await fs.rename(file, path.join(profile, `${descriptor.batchId}.json`));
    await rejectedBatch(descriptor, items, 'ENOENT');
  });

  it.each([
    'malformed-json',
    'invalid-utf8',
    'null',
    'array',
    'wrong-version',
    'extra-key',
    'missing-version',
    'wrong-requests',
    'empty',
    'wrong-count',
    'oversized-count',
    'null-item',
    'nested-batch',
  ])(
    'rejects the whole %s manifest before moving its first item',
    async (kind) => {
      const items = await batchItems();
      const values: Record<string, unknown> = {
        null: null,
        array: items,
        'wrong-version': { version: 2, requests: items },
        'extra-key': { version: 1, requests: items, path: '/' },
        'missing-version': { requests: items },
        'wrong-requests': { version: 1, requests: {} },
        empty: { version: 1, requests: [] },
        'wrong-count': { version: 1, requests: items.slice(0, 2) },
        'oversized-count': {
          version: 1,
          requests: Array.from({ length: 1001 }, () => request),
        },
        'null-item': { version: 1, requests: [items[0], items[1], null] },
        'nested-batch': {
          version: 1,
          requests: [items[0], items[1], { version: 1, action: 'batch', uid }],
        },
      };
      const { descriptor, file } = await manifest(
        items,
        values[kind] ?? { version: 1, requests: items },
      );
      if (
        kind === 'malformed-json' ||
        kind === 'invalid-utf8' ||
        kind === 'null'
      ) {
        await fs.writeFile(
          file,
          kind === 'malformed-json'
            ? '{"version":1,"requests":['
            : kind === 'null'
              ? 'null'
              : Buffer.from([0xff]),
        );
        descriptor.manifestBytes = (await fs.stat(file)).size;
        descriptor.manifestDigest = createHash('sha256')
          .update(await fs.readFile(file))
          .digest('hex');
      }
      await rejectedBatch(descriptor, items, 'VALIDATION');
    },
  );

  it.each([2 * 1024 * 1024, 2 * 1024 * 1024 + 1])(
    'bounds actual manifest reads at %s bytes',
    async (bytes) => {
      const { descriptor, file } = await manifest([request]);
      const original = await fs.readFile(file, 'utf8');
      await fs.writeFile(file, original.padEnd(bytes, ' '));
      descriptor.manifestBytes = bytes;
      descriptor.manifestDigest = createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex');
      if (bytes > 2 * 1024 * 1024)
        await rejectedBatch(descriptor, [request], 'VALIDATION');
      else {
        expect((await runBatch(descriptor)).reply.results).toEqual([
          { entryId: request.entryId, action: 'move', ok: true },
        ]);
        expect(await identity(path.join(entry, 'payload'))).toEqual(
          request.identity,
        );
      }
    },
  );

  it('accepts 1000 items sequentially with exactly one ordered result per request', async () => {
    const items = Array.from({ length: 1000 }, (_, index) => ({
      ...request,
      entryId: randomUUID(),
      bundleName: `Missing-${index}.component`,
    }));
    const { descriptor } = await manifest(items);
    const { reply, status } = await runBatch(descriptor);
    expect(status).toBe(0);
    expect(reply.results).toHaveLength(1000);
    expect(reply.results).toEqual(
      items.map((item) => ({
        entryId: item.entryId,
        action: 'move',
        ok: false,
        code: 'ENOENT',
        message: expect.any(String),
      })),
    );
    await unchanged([request]);
  }, 120000);

  it('rejects an unsafe parent for the same-executable batch worker before mutation', async () => {
    const items = await batchItems();
    const { descriptor } = await manifest(items);
    await fs.chmod(compilation, 0o755);
    try {
      await rejectedBatch(descriptor, items, 'EPERM');
    } finally {
      await fs.chmod(compilation, 0o700);
    }
  });

  it('keeps production batch requests root-only and refuses the fixture flag without authentication', async () => {
    const items = await batchItems();
    const { descriptor } = await manifest(items);
    expect(
      (await invokeArgs(production, [encode(descriptor)])).reply.code,
    ).toBe('EPERM');
    expect(
      (
        await invokeArgs(production, [
          '--fixture-root',
          fixture,
          encode(descriptor),
        ])
      ).reply.code,
    ).toBe('VALIDATION');
    await unchanged(items);
  });

  it('moves and restores without changing the bundle identity, bytes, or mode', async () => {
    await fs.chmod(plugin, 0o751);
    await move();
    expect(
      await fs.readFile(
        path.join(entry, 'payload', 'Contents', 'Resources', 'marker'),
        'utf8',
      ),
    ).toBe('fixture bytes');
    expect((await fs.stat(path.join(entry, 'payload'))).mode & 0o777).toBe(
      0o751,
    );
    request.action = 'restore';
    expect((await run()).reply).toEqual({ ok: true, action: 'restore' });
    expect(await identity(plugin)).toEqual(request.identity);
    await expect(fs.lstat(path.join(entry, 'payload'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it.each(['directory', 'file', 'symlink'])(
    'never overwrites an occupied move payload (%s)',
    async (kind) => {
      const payload = path.join(entry, 'payload');
      if (kind === 'directory') await fs.mkdir(payload);
      else if (kind === 'file') await fs.writeFile(payload, 'keep');
      else await fs.symlink(plugin, payload);
      const occupied = await identity(payload);
      await rejected(request, 'EEXIST');
      expect(await identity(payload)).toEqual(occupied);
      expect(await identity(plugin)).toEqual(request.identity);
    },
  );

  it.each(['directory', 'file', 'symlink'])(
    'never overwrites an occupied restore destination (%s)',
    async (kind) => {
      await move();
      request.action = 'restore';
      if (kind === 'directory') await fs.mkdir(plugin);
      else if (kind === 'file') await fs.writeFile(plugin, 'keep');
      else await fs.symlink(path.join(entry, 'payload'), plugin);
      const occupied = await identity(plugin);
      await rejected(request, 'EEXIST');
      expect(await identity(plugin)).toEqual(occupied);
      expect(await identity(path.join(entry, 'payload'))).toEqual(
        request.identity,
      );
    },
  );

  it('deletes only the payload, unlinks nested symlinks, and preserves outside canaries and journal bytes', async () => {
    const canary = path.join(fixture, 'outside');
    await fs.mkdir(canary);
    await fs.writeFile(path.join(canary, 'canary'), 'outside stays');
    await fs.symlink(canary, path.join(plugin, 'escape'));
    await fs.symlink('/not/a/real/target', path.join(plugin, 'dangling'));
    await fs.symlink(
      '../..',
      path.join(plugin, 'Contents', 'Resources', 'cycle'),
    );
    await fs.writeFile(
      path.join(entry, 'record.json'),
      '{malformed and deliberately not trusted',
    );
    await move();
    request.action = 'delete';
    expect((await run()).reply).toEqual({ ok: true, action: 'delete' });
    await expect(fs.lstat(path.join(entry, 'payload'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await fs.readFile(path.join(canary, 'canary'), 'utf8')).toBe(
      'outside stays',
    );
    expect(await fs.readFile(path.join(entry, 'record.json'), 'utf8')).toBe(
      '{malformed and deliberately not trusted',
    );
    expect(await identity(entry)).toEqual(request.entryIdentity);
  });

  it.each(['System', 'User'])(
    'resolves every supported %s format from fixed roots',
    async (scope) => {
      for (const [format, parts] of Object.entries(rootParts)) {
        const resolvedRoot = path.join(
          scope === 'System' ? path.join(fixture, 'system') : home,
          'Library',
          ...parts,
        );
        const name = `Other${extensions[format as Format]}`;
        const bundle = path.join(resolvedRoot, name);
        await fs.mkdir(bundle);
        const current = {
          ...request,
          scope,
          format,
          bundleName: name,
          identity: await identity(bundle),
          rootIdentity: await identity(resolvedRoot),
        };
        expect((await run(current)).status).toBe(0);
        expect((await run({ ...current, action: 'restore' })).status).toBe(0);
      }
    },
  );

  it('accepts the alternate VST2 .vstbundle extension', async () => {
    const resolvedRoot = path.join(home, 'Library', ...rootParts.VST2);
    const bundleName = 'Alternate.vstbundle';
    await fs.mkdir(path.join(resolvedRoot, bundleName));
    expect(
      (
        await run({
          ...request,
          scope: 'User',
          format: 'VST2',
          bundleName,
          identity: await identity(path.join(resolvedRoot, bundleName)),
          rootIdentity: await identity(resolvedRoot),
        })
      ).status,
    ).toBe(0);
  });

  it.each([
    'root',
    'root-parent',
    'home',
    'profile',
    'vault',
    'entry',
    'source',
  ])('refuses symlinked %s paths', async (part) => {
    const victim = {
      root,
      'root-parent': path.dirname(root),
      home,
      profile,
      vault,
      entry,
      source: plugin,
    }[part]!;
    const relocated = `${victim}-real`;
    await fs.rename(victim, relocated);
    await fs.symlink(relocated, victim);
    await rejected();
    expect((await fs.lstat(victim)).isSymbolicLink()).toBe(true);
  });

  it.each(['restore', 'delete'])(
    'refuses a symlink payload for %s',
    async (action) => {
      await fs.symlink(plugin, path.join(entry, 'payload'));
      // Even an identity matching the symlink cannot authorize following it.
      await rejected({
        ...request,
        action,
        identity: await identity(path.join(entry, 'payload')),
      });
      expect(await identity(plugin)).toEqual(request.identity);
    },
  );

  it.each(['identity', 'rootIdentity', 'entryIdentity'] as const)(
    'rejects a mismatched %s before mutation',
    async (key) => {
      await rejected(
        { ...request, [key]: { ...request[key], ino: request[key].ino + 1 } },
        'ESTALE',
      );
      expect(await identity(plugin)).toEqual(request.identity);
    },
  );

  it.each(['restore', 'delete'])(
    'rejects a mismatched payload identity before %s',
    async (action) => {
      await move();
      await rejected(
        {
          ...request,
          action,
          identity: { ...request.identity, ino: request.identity.ino + 1 },
        },
        'ESTALE',
      );
      expect(await identity(path.join(entry, 'payload'))).toEqual(
        request.identity,
      );
    },
  );

  it.each(['profile', 'vault', 'entry'])(
    'requires private 0700 permissions on %s',
    async (part) => {
      await fs.chmod({ profile, vault, entry }[part]!, 0o755);
      await rejected(request, 'EPERM');
      expect(await identity(plugin)).toEqual(request.identity);
    },
  );

  it('rejects special permission bits rather than treating 01700 as private 0700', async () => {
    await fs.chmod(entry, 0o1700);
    await rejected(request, 'EPERM');
  });

  it.each(['move', 'restore', 'delete'])(
    'refuses non-directory bundles before %s',
    async (action) => {
      const target = action === 'move' ? plugin : path.join(entry, 'payload');
      if (action === 'move') await fs.rm(plugin, { recursive: true });
      await fs.writeFile(target, 'not a bundle');
      await rejected(
        { ...request, action, identity: await identity(target) },
        'ENOTDIR',
      );
      expect(await fs.readFile(target, 'utf8')).toBe('not a bundle');
    },
  );

  it('accepts a request at the decoded 16KiB boundary and rejects one byte more', async () => {
    const minimal = JSON.stringify({ version: 1, action: 'authorize', uid });
    const boundary = minimal.padEnd(16384, ' ');
    expect(
      (
        await invokeArgs(worker, [
          '--fixture-root',
          fixture,
          Buffer.from(boundary).toString('base64'),
        ])
      ).status,
    ).toBe(0);
    expect(
      (
        await invokeArgs(worker, [
          '--fixture-root',
          fixture,
          Buffer.from(`${boundary} `).toString('base64'),
        ])
      ).reply.code,
    ).toBe('VALIDATION');
  });

  it('rejects directory trees deeper than the bounded recursion limit', async () => {
    let nested = plugin;
    for (let depth = 0; depth < 130; depth++) {
      nested = path.join(nested, 'd');
      await fs.mkdir(nested);
    }
    await move();
    request.action = 'delete';
    await rejected(request, 'ELOOP');
    expect(await identity(path.join(entry, 'payload'))).toEqual(
      request.identity,
    );
    expect(await identity(entry)).toEqual(request.entryIdentity);
  });

  it('refuses an unsafe fixture base and a symlink fixture argument', async () => {
    await fs.chmod(fixture, 0o755);
    await rejected(request, 'EPERM');
    await fs.chmod(fixture, 0o700);
    const alias = path.join(compilation, `fixture-alias-${randomUUID()}`);
    await fs.symlink(fixture, alias);
    try {
      expect(
        (await invokeArgs(worker, ['--fixture-root', alias, encode(request)]))
          .status,
      ).toBe(1);
    } finally {
      await fs.unlink(alias);
    }
  });

  const invalidFields: [string, unknown][] = [
    ['version', 2],
    ['version', true],
    ['action', 'chmod'],
    ['action', 'MOVE'],
    ['action', null],
    ['uid', 0],
    ['uid', 499],
    ['uid', 4294967294],
    ['uid', 4294967295],
    ['uid', -1],
    ['uid', true],
    ['uid', '501'],
    ['uid', 501.5],
    ['uid', Number.MAX_SAFE_INTEGER + 1],
    ['format', 'VST'],
    ['format', 'AU;id'],
    ['scope', 'system'],
    ['scope', '../System'],
    ['bundleName', ''],
    ['bundleName', '.'],
    ['bundleName', '..'],
    ['bundleName', '../Fixture.component'],
    ['bundleName', 'bad\\name.component'],
    ['bundleName', 'bad/name.component'],
    ['bundleName', 'bad\0.component'],
    ['bundleName', '..component'],
    ['bundleName', '.component'],
    ['bundleName', 'wrong.vst3'],
    ['bundleName', `${'x'.repeat(256)}.component`],
    ['bundleName', `${'é'.repeat(130)}.component`],
    ['bundleName', 4],
    ['entryId', '../escape'],
    ['entryId', '00000000-0000-1000-8000-000000000000'],
    ['entryId', '00000000-0000-4000-7000-000000000000'],
    ['entryId', null],
    ['identity', { dev: true, ino: 1 }],
    ['identity', { dev: 1, ino: 1.5 }],
    ['identity', { dev: 1, ino: Number.MAX_SAFE_INTEGER + 1 }],
    ['identity', { dev: -1, ino: 1 }],
    ['identity', { dev: 1, ino: 1, path: '/' }],
    ['rootIdentity', []],
    ['entryIdentity', null],
  ];
  it.each(invalidFields)('rejects invalid %s value %j', async (key, value) => {
    await rejected({ ...request, [key]: value }, 'VALIDATION');
    expect(await identity(plugin)).toEqual(request.identity);
  });

  it.each(invalidFields)(
    'prevalidates a last batch item with invalid %s value %j before any mutation',
    async (key, value) => {
      const items = await batchItems();
      const { descriptor } = await manifest([
        items[0],
        items[1],
        { ...items[2], [key]: value },
      ]);
      await rejectedBatch(descriptor, items, 'VALIDATION');
    },
  );

  it.each([
    'identity',
    'rootIdentity',
    'entryIdentity',
    'format',
    'entryId',
    'uid',
    'scope',
    'bundleName',
    'version',
    'action',
  ])('prevalidates a missing last batch item %s', async (key) => {
    const items = await batchItems();
    const last: Record<string, unknown> = { ...items[2] };
    delete last[key];
    const { descriptor } = await manifest([items[0], items[1], last]);
    await rejectedBatch(descriptor, items, 'VALIDATION');
  });

  it('prevalidates same-UID requests and rejects unknown last-item fields', async () => {
    const items = await batchItems();
    const { descriptor, file } = await manifest([
      items[0],
      items[1],
      { ...items[2], uid: uid + 1 },
    ]);
    await rejectedBatch(descriptor, items, 'VALIDATION');
    await fs.writeFile(
      file,
      JSON.stringify({
        version: 1,
        requests: [items[0], items[1], { ...items[2], manifestPath: file }],
      }),
    );
    descriptor.manifestBytes = (await fs.stat(file)).size;
    descriptor.manifestDigest = createHash('sha256')
      .update(await fs.readFile(file))
      .digest('hex');
    await rejectedBatch(descriptor, items, 'VALIDATION');
  });

  it.each([
    'identity',
    'rootIdentity',
    'entryIdentity',
    'format',
    'entryId',
    'uid',
    'scope',
    'bundleName',
  ])('rejects missing %s', async (key) => {
    const value: Record<string, unknown> = { ...request };
    delete value[key];
    await rejected(value, 'VALIDATION');
  });

  it.each(['rootPath', 'vaultPath', 'command', 'extra'])(
    'rejects caller-controlled/unknown field %s',
    async (key) => {
      await rejected({ ...request, [key]: '/outside' }, 'VALIDATION');
    },
  );

  it('authorizes only the minimal non-mutating request', async () => {
    const authorization = { version: 1, action: 'authorize', uid };
    expect((await run(authorization)).reply).toEqual({
      ok: true,
      action: 'authorize',
    });
    await rejected({ ...request, action: 'authorize' }, 'VALIDATION');
    expect(await identity(plugin)).toEqual(request.identity);
  });

  it.each([
    '%%%',
    'e30',
    '',
    Buffer.from('{').toString('base64'),
    Buffer.from('null').toString('base64'),
    Buffer.from('[]').toString('base64'),
    Buffer.from([0xff]).toString('base64'),
    Buffer.alloc(16385, 32).toString('base64'),
  ])('rejects malformed or oversized encoded JSON (%#)', async (encoded) => {
    expect(
      (await invokeArgs(worker, ['--fixture-root', fixture, encoded])).reply
        .code,
    ).toBe('VALIDATION');
  });

  it('rejects extra CLI arguments and production fixture mode without any authentication', async () => {
    expect(
      (
        await invokeArgs(worker, [
          '--fixture-root',
          fixture,
          encode(request),
          'extra',
        ])
      ).reply.code,
    ).toBe('VALIDATION');
    expect(
      (
        await invokeArgs(production, [
          '--fixture-root',
          fixture,
          encode(request),
        ])
      ).reply.code,
    ).toBe('VALIDATION');
    expect(
      (
        await invokeArgs(production, [
          encode({ version: 1, action: 'authorize', uid }),
        ])
      ).reply.code,
    ).toBe('EPERM');
    expect((await invokeArgs(production, [])).reply.code).toBe('VALIDATION');
  });

  it('builds a bounded, cacheable production helper for embedding, including universal output', async () => {
    const buildProject = path.join(
      compilation,
      `build-project-${randomUUID()}`,
    );
    await fs.mkdir(path.join(buildProject, 'native'), { recursive: true });
    await fs.copyFile(
      source,
      path.join(buildProject, 'native/plugin-operations.m'),
    );
    await fs.writeFile(
      path.join(buildProject, 'package.json'),
      JSON.stringify({ version: 'fixture-only' }),
    );
    const { buildPrivilegedHelper } =
      await import('../scripts/build-privileged-helper.mjs');
    for (const arch of [
      process.arch as 'arm64' | 'x64',
      'universal',
    ] as const) {
      const result = await buildPrivilegedHelper({
        arch,
        projectDirectory: buildProject,
      });
      expect(
        result.path.startsWith(path.join(buildProject, 'out', 'native-helper')),
      ).toBe(true);
      const bytes = await fs.readFile(result.path);
      expect(Buffer.from(result.base64, 'base64')).toEqual(bytes);
      expect(result.base64.length).toBeLessThanOrEqual(180 * 1024);
      expect(bytes.length).toBeGreaterThan(1024);
      if (arch === 'universal') expect(bytes.readUInt32BE(0)).toBe(0xcafebabe);
      else
        expect(
          (
            await invokeArgs(result.path, [
              '--fixture-root',
              fixture,
              encode(request),
            ])
          ).reply.code,
        ).toBe('VALIDATION');
      const before = await fs.stat(result.path);
      expect(
        await buildPrivilegedHelper({ arch, projectDirectory: buildProject }),
      ).toEqual(result);
      expect((await fs.stat(result.path)).mtimeMs).toBe(before.mtimeMs);
    }
    const initial = await buildPrivilegedHelper({
      projectDirectory: buildProject,
    });
    await fs.appendFile(
      path.join(buildProject, 'native/plugin-operations.m'),
      '\n// Cache invalidation fixture.\n',
    );
    const changedSource = await buildPrivilegedHelper({
      projectDirectory: buildProject,
    });
    expect(changedSource.path).not.toBe(initial.path);
    await fs.writeFile(
      path.join(buildProject, 'package.json'),
      JSON.stringify({ version: 'fixture-only-2' }),
    );
    expect(
      (await buildPrivilegedHelper({ projectDirectory: buildProject })).path,
    ).not.toBe(changedSource.path);
    const otherArch = process.arch === 'arm64' ? 'x64' : 'arm64';
    const crossBuilt = await buildPrivilegedHelper({
      arch: otherArch,
      projectDirectory: buildProject,
    });
    expect((await fs.readFile(crossBuilt.path)).readUInt32LE(4)).toBe(
      otherArch === 'x64' ? 0x01000007 : 0x0100000c,
    );
    await expect(
      buildPrivilegedHelper({
        arch: 'invalid' as 'arm64',
        projectDirectory: buildProject,
      }),
    ).rejects.toThrow(/architecture/i);
  }, 60000);
});
