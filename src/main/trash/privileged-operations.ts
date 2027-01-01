import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';

export interface FilesystemIdentity {
  dev: number;
  ino: number;
}
export interface PrivilegedOperationRequest {
  version: 1;
  action: 'move' | 'restore' | 'delete';
  uid: number;
  format: string;
  scope: string;
  bundleName: string;
  entryId: string;
  identity: FilesystemIdentity;
  rootIdentity: FilesystemIdentity;
  entryIdentity: FilesystemIdentity;
}
export interface PrivilegedOperations {
  perform(request: PrivilegedOperationRequest): Promise<void>;
  performBatch?(
    requests: PrivilegedOperationRequest[],
  ): Promise<PrivilegedOperationResult[]>;
}
export interface PrivilegedOperationResult {
  entryId: string;
  action: PrivilegedOperationRequest['action'];
  ok: boolean;
  code?: string;
  message?: string;
}
type Executor = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; env: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>;
const executeFile = promisify(execFile);
const execute: Executor = (file, args, options) =>
  executeFile(file, args, options);

export const ADMINISTRATOR_SCRIPT = `on run argv
  do shell script (item 1 of argv) with administrator privileges with prompt "AudioPlugins Manager needs permission for the plugin operation you confirmed."
end run`;

const extensions: Record<string, string[]> = {
  AU: ['.component'],
  VST2: ['.vst', '.vstbundle'],
  VST3: ['.vst3'],
  CLAP: ['.clap'],
  AAX: ['.aaxplugin'],
};
function validRequest(request: PrivilegedOperationRequest): boolean {
  if (
    !request ||
    typeof request !== 'object' ||
    Object.keys(request).sort().join(',') !==
      'action,bundleName,entryId,entryIdentity,format,identity,rootIdentity,scope,uid,version'
  )
    return false;
  const identity = (value: FilesystemIdentity) =>
    value &&
    typeof value === 'object' &&
    Object.keys(value).sort().join(',') === 'dev,ino' &&
    Number.isSafeInteger(value.dev) &&
    value.dev >= 0 &&
    Number.isSafeInteger(value.ino) &&
    value.ino > 0;
  return (
    request.version === 1 &&
    ['move', 'restore', 'delete'].includes(request.action) &&
    Number.isSafeInteger(request.uid) &&
    request.uid >= 500 &&
    request.uid < 4294967294 &&
    ['System', 'User'].includes(request.scope) &&
    Object.hasOwn(extensions, request.format) &&
    typeof request.bundleName === 'string' &&
    Buffer.byteLength(request.bundleName) <= 255 &&
    !/[/\\\0]/.test(request.bundleName) &&
    !request.bundleName.includes('..') &&
    extensions[request.format].some(
      (suffix) =>
        request.bundleName.length > suffix.length &&
        request.bundleName.toLowerCase().endsWith(suffix),
    ) &&
    typeof request.entryId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      request.entryId,
    ) &&
    identity(request.identity) &&
    identity(request.rootIdentity) &&
    identity(request.entryIdentity)
  );
}

function failure(
  code: string,
  message: string,
): Error & { code: string; administratorAttempted: true } {
  return Object.assign(new Error(message), {
    code,
    administratorAttempted: true as const,
  });
}

function nativeFailure(output: string): Error | null {
  const json =
    /\{"ok":false,[^\n]*?\}/.exec(output)?.[0] ??
    /\{[^\n]*"ok"\s*:\s*false[^\n]*\}/.exec(output)?.[0];
  if (!json) return null;
  try {
    const result = JSON.parse(json);
    if (
      typeof result.code !== 'string' ||
      !/^[A-Z][A-Z0-9_]{0,40}$/.test(result.code)
    )
      return null;
    return failure(
      result.code,
      `The administrator-authorized operation was refused (${result.code}). No unrestricted filesystem command was run.`,
    );
  } catch {
    return null;
  }
}

export class MacOSPrivilegedOperations implements PrivilegedOperations {
  constructor(
    private readonly embeddedWorker: string,
    private readonly run: Executor = execute,
    private readonly profile = path.join(
      os.homedir(),
      'Library/Application Support/Audio Plugin Manager',
    ),
  ) {}

  async perform(request: PrivilegedOperationRequest): Promise<void> {
    if (!validRequest(request))
      throw new Error('Invalid bounded administrator operation.');
    await this.invoke(
      { ...request, expiresAt: Date.now() + 600000 },
      request.action,
    );
  }

  async performBatch(
    requests: PrivilegedOperationRequest[],
  ): Promise<PrivilegedOperationResult[]> {
    if (
      !Array.isArray(requests) ||
      !requests.length ||
      requests.length > 1000 ||
      requests.some(
        (request) =>
          !validRequest(request) ||
          !['move', 'delete'].includes(request.action) ||
          request.uid !== requests[0].uid ||
          request.action !== requests[0].action,
      )
    )
      throw new Error('Invalid bounded administrator batch.');
    const entries = new Set(
      requests.map((request) => request.entryId.toLowerCase()),
    );
    const sources = new Set(
      requests.map((request) =>
        JSON.stringify([
          request.format,
          request.scope,
          request.bundleName.normalize('NFC').toLowerCase(),
        ]),
      ),
    );
    if (
      entries.size !== requests.length ||
      (requests[0].action === 'move' && sources.size !== requests.length)
    )
      throw new Error('Duplicate administrator batch item.');
    const bytes = Buffer.from(JSON.stringify({ version: 1, requests }));
    if (bytes.length > 2 * 1024 * 1024)
      throw new Error('Administrator batch manifest is too large.');
    const privateDirectory = async (file: string) => {
      const stat = await fs.lstat(file);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (stat.mode & 0o7777) !== 0o700 ||
        (process.getuid && stat.uid !== process.getuid())
      )
        throw new Error('Unsafe administrator request directory.');
    };
    await privateDirectory(this.profile);
    const profile = await fs.realpath(this.profile);
    const directory = path.join(profile, 'AdministrativeRequests');
    await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    await privateDirectory(directory);
    const batchId = randomUUID();
    const file = path.join(directory, `${batchId}.json`);
    const handle = await fs.open(file, 'wx', 0o600);
    const original = await handle.stat();
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      const result = await this.invoke(
        {
          version: 1,
          action: 'batch',
          uid: requests[0].uid,
          batchId,
          manifestIdentity: { dev: original.dev, ino: original.ino },
          manifestBytes: bytes.length,
          manifestDigest: createHash('sha256').update(bytes).digest('hex'),
          operation: requests[0].action,
          expiresAt: Date.now() + 600000,
          requestCount: requests.length,
        },
        'batch',
      );
      if (
        !Array.isArray(result.results) ||
        result.results.length !== requests.length
      )
        throw failure(
          'AUTH_FAILED',
          'Incomplete administrator batch acknowledgement. Check internal Trash before retrying.',
        );
      const results: PrivilegedOperationResult[] = [];
      for (const [index, item] of result.results.entries()) {
        if (
          !item ||
          typeof item !== 'object' ||
          item.entryId !== requests[index].entryId ||
          item.action !== requests[index].action ||
          typeof item.ok !== 'boolean' ||
          Object.keys(item).sort().join(',') !==
            (item.ok
              ? 'action,entryId,ok'
              : 'action,code,entryId,message,ok') ||
          (!item.ok &&
            (typeof item.code !== 'string' ||
              !/^[A-Z][A-Z0-9_]{0,63}$/.test(item.code) ||
              typeof item.message !== 'string' ||
              item.message.length > 256))
        )
          throw failure(
            'AUTH_FAILED',
            'Invalid administrator batch acknowledgement. Check internal Trash before retrying.',
          );
        results.push(item);
      }
      return results;
    } finally {
      await handle.close().catch(() => undefined);
      // Delete only our request leaf, never a replacement or recursive directory.
      await privateDirectory(directory)
        .then(async () => {
          const stat = await fs.lstat(file);
          if (stat.dev === original.dev && stat.ino === original.ino)
            await fs.unlink(file);
        })
        .catch(() => undefined);
    }
  }

  private async invoke(
    request: object,
    action: string,
  ): Promise<{ results?: PrivilegedOperationResult[] }> {
    if (
      !this.embeddedWorker ||
      this.embeddedWorker.length > 180 * 1024 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(this.embeddedWorker)
    )
      throw new Error(
        'The bundled native operation worker is unavailable. Rebuild the desktop application.',
      );
    const encoded = Buffer.from(JSON.stringify(request)).toString('base64');
    if (encoded.length > 22000)
      throw new Error('Administrator operation request is too large.');
    // Both interpolated values are base64-only, never raw metadata or paths.
    // The executable is materialized by the authenticated ROOT process, not
    // launched from an attacker-writable application/temp path after approval.
    const command = [
      'set -eu',
      'umask 077',
      'work=$(/usr/bin/mktemp -d /private/tmp/audioplugins-admin.XXXXXXXX)',
      'trap \'/bin/rm -f "$work/worker"; /bin/rmdir "$work"\' EXIT',
      `/usr/bin/printf '%s' '${this.embeddedWorker}' | /usr/bin/base64 -D > "$work/worker"`,
      '/bin/chmod 700 "$work/worker"',
      // Transport a structured native refusal on stdout too. AppleScript may
      // discard stdout when a shell exits nonzero; JSON, not shell status,
      // determines whether this narrowly scoped operation succeeded.
      `if /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin "$work/worker" '${encoded}'; then :; else :; fi`,
    ].join('\n');
    try {
      const { stdout } = await this.run(
        '/usr/bin/osascript',
        ['-e', ADMINISTRATOR_SCRIPT, command],
        {
          // The native batch owns execution deadlines and kills/reaps a stalled
          // child before returning. Killing only osascript can orphan root work.
          timeout: 0,
          maxBuffer: action === 'batch' ? 1024 * 1024 : 32768,
          // Avoid inherited shell initializers, injected Node settings or search paths.
          env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' },
        },
      );
      const result = JSON.parse(stdout.trim());
      if (result?.ok === false) {
        const reported = nativeFailure(stdout);
        if (reported) throw reported;
      }
      if (result?.ok !== true || result.action !== action)
        throw new Error('Invalid native operation acknowledgement.');
      return result;
    } catch (error) {
      if (
        (error as { administratorAttempted?: boolean }).administratorAttempted
      )
        throw error;
      const details = error as {
        stderr?: string;
        stdout?: string;
        killed?: boolean;
      };
      const output = `${details.stdout ?? ''}\n${details.stderr ?? ''}`;
      if (/\(-128\)/.test(output))
        throw failure(
          'AUTH_CANCELLED',
          'Administrator authorization cancelled. No additional authorization requests will be made for this operation.',
        );
      const reported = nativeFailure(output);
      if (reported) throw reported;
      if (details.killed)
        throw Object.assign(
          failure(
            'AUTH_TIMEOUT',
            'Administrator operation timed out. Check internal Trash before retrying; no automatic retry was made.',
          ),
          { administratorUncertainUntil: Date.now() + 600000 },
        );
      throw Object.assign(
        failure(
          'AUTH_FAILED',
          'macOS could not complete the administrator-authorized operation. Check internal Trash before retrying.',
        ),
        { administratorUncertainUntil: Date.now() + 600000 },
      );
    }
  }
}
