import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Diagnostic by default; --enforce fails on findings in these selected controls.
// No explicit scan requests, valid mutation IDs, hardware requests or bundle edits.
// The application itself may automatically refresh its inventory read-only.
const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'out', 'security-audit');
const enforce = process.argv.includes('--enforce');
const arguments_ = process.argv
  .slice(2)
  .filter((value) => value !== '--enforce');
const executable = path.resolve(
  arguments_[0] ??
    path.join(
      root,
      `out/AudioPlugins Manager-darwin-${process.arch}/AudioPlugins Manager.app/Contents/MacOS/AudioPlugins Manager`,
    ),
);
await fs.access(executable);
await fs.mkdir(output, { recursive: true });
const fixture = path.join(output, 'untrusted-local-page.html');
const canary = path.join(output, 'outside-app-canary.txt');
await fs.writeFile(canary, 'OWASP_READ_ONLY_FIXTURE_CANARY');
await fs.writeFile(
  fixture,
  '<!doctype html><meta charset="utf-8"><title>OWASP local fixture</title><p id="owasp-local-fixture">Harmless navigation fixture. No scripts or plugin operations.</p>',
);

const child = spawn(
  executable,
  ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);
let socket;
let nextId = 0;
let sessionId;
const pending = new Map();
const listeners = new Set();
const results = [];

function observe(id, secure, evidence, severity = 'medium') {
  const result = {
    id,
    status: secure ? 'pass' : 'finding',
    ...(secure ? {} : { severity }),
    evidence,
  };
  results.push(result);
  console.log(`${result.status.toUpperCase()}: ${id} — ${evidence}`);
}

function command(method, params = {}, targetSession) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 20000);
    pending.set(id, { resolve, reject, timer });
    socket.send(
      JSON.stringify({
        id,
        method,
        params,
        ...(targetSession ? { sessionId: targetSession } : {}),
      }),
    );
  });
}

function waitEvent(predicate, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const listener = (message) => {
      if (!predicate(message)) return;
      clearTimeout(timer);
      listeners.delete(listener);
      resolve(message);
    };
    const timer = setTimeout(() => {
      listeners.delete(listener);
      resolve(null);
    }, timeoutMs);
    listeners.add(listener);
  });
}

async function evaluate(expression) {
  const result = await command(
    'Runtime.evaluate',
    {
      expression,
      returnByValue: true,
      awaitPromise: true,
      allowUnsafeEvalBlockedByCSP: false,
    },
    sessionId,
  );
  if (result.exceptionDetails)
    throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

try {
  const address = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            'Packaged app startup timed out. Quit any other running copy first.',
          ),
        ),
      20000,
    );
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(
        new Error(
          `App exited during startup (${code}/${signal}). Quit other copies. ${stderr.slice(-1000)}`,
        ),
      );
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-65536);
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (pending.has(message.id)) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error)
        request.reject(new Error(JSON.stringify(message.error)));
      else request.resolve(message.result);
    }
    for (const listener of listeners) listener(message);
  });
  const created = waitEvent(
    (message) =>
      message.method === 'Target.targetCreated' &&
      message.params.targetInfo.type === 'page',
  );
  await command('Target.setDiscoverTargets', { discover: true });
  const { targetInfos } = await command('Target.getTargets');
  const page =
    targetInfos.find((target) => target.type === 'page') ??
    (await created)?.params.targetInfo;
  assert(page, 'The packaged app must create a window');
  ({ sessionId } = await command('Target.attachToTarget', {
    targetId: page.targetId,
    flatten: true,
  }));
  await command('Page.enable', {}, sessionId);
  await evaluate(
    `new Promise((resolve,reject)=>{const ready=()=>document.querySelector('#app .content')&&document.querySelector('#startup')?.hidden;if(ready())return resolve(true);const observer=new MutationObserver(()=>{if(ready()){clearTimeout(timer);observer.disconnect();resolve(true);}});const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Interface did not initialize'));},15000);observer.observe(document,{subtree:true,childList:true,attributes:true});})`,
  );

  const initial = await evaluate(
    `({url:location.href,title:document.title,node:[typeof require,typeof process,typeof Buffer],api:Object.keys(window.pluginManager??{}).sort(),frozen:Object.isFrozen(window.pluginManager),rawIPC:['invoke','send','on','ipcRenderer'].some(key=>key in window.pluginManager)})`,
  );
  assert.equal(initial.title, 'AudioPlugins Manager');
  const expectedApi = [
    'emptyTrash',
    'listTrash',
    'loadInventorySession',
    'moveManyToTrash',
    'moveToTrash',
    'restoreFromTrash',
    'scanInventory',
  ];
  observe(
    'A02-renderer-node-isolation',
    initial.node.every((value) => value === 'undefined'),
    `Renderer global types [require, process, Buffer]: ${JSON.stringify(initial.node)}.`,
  );
  observe(
    'A01-preload-capability-boundary',
    JSON.stringify(initial.api) === JSON.stringify(expectedApi) &&
      initial.frozen &&
      !initial.rawIPC,
    `Bridge keys=${JSON.stringify(initial.api)}, frozen=${initial.frozen}, rawIPC=${initial.rawIPC}.`,
  );

  const csp = await evaluate(
    `(async()=>{let finish;const violation=new Promise(resolve=>{finish=resolve;});const listener=event=>{if(event.violatedDirective.startsWith('script-src'))finish(event.violatedDirective);};document.addEventListener('securitypolicyviolation',listener);const script=document.createElement('script');script.textContent='globalThis.__owaspInlineMarker = true';const timer=setTimeout(()=>finish(null),3000);try{document.head.append(script);const directive=globalThis.__owaspInlineMarker?null:await violation;return {executed:globalThis.__owaspInlineMarker===true,directive};}finally{clearTimeout(timer);script.remove();document.removeEventListener('securitypolicyviolation',listener);delete globalThis.__owaspInlineMarker;}})()`,
  );
  observe(
    'A05-inline-script-policy',
    !csp.executed && Boolean(csp.directive),
    `Harmless inline script blocked by ${csp.directive ?? 'no observed CSP directive'}.`,
  );
  const popupDenied = await evaluate(`window.open('about:blank') === null`);
  observe(
    'A02-popup-denial',
    popupDenied,
    'A benign about:blank popup request is denied.',
  );

  const canaryRead = await evaluate(
    `(async()=>{try{return await (await fetch(${JSON.stringify(pathToFileURL(canary).href)})).text()==='OWASP_READ_ONLY_FIXTURE_CANARY';}catch{return false;}})()`,
  );
  observe(
    'A02-local-file-resource-boundary',
    !canaryRead,
    `Read-only fetch of our harmless canary outside ASAR succeeded=${canaryRead}. No personal file was read.`,
  );

  const permissions = await evaluate(
    `Promise.all(['camera','microphone','geolocation','notifications'].map(async name=>{try{return [name,(await navigator.permissions.query({name})).state];}catch{return [name,'unsupported'];}})).then(Object.fromEntries)`,
  );
  const permissionsDenied = Object.values(permissions).every(
    (state) => state === 'denied',
  );
  observe(
    'A02-browser-permission-policy',
    permissionsDenied,
    `Query only, no hardware accessed: ${JSON.stringify(permissions)}. OS-level consent and actual device access were not tested.`,
    'low',
  );

  const fixtureUrl = pathToFileURL(fixture).href;
  const navigation = waitEvent(
    (message) =>
      message.method === 'Page.frameNavigated' &&
      !message.params.frame.parentId &&
      message.params.frame.url === fixtureUrl,
    3000,
  );
  // frameNavigated signals the document commit, not that its HTML is parsed.
  const fixtureLoaded = waitEvent(
    (message) =>
      message.method === 'Page.domContentEventFired' &&
      message.sessionId === sessionId,
    3000,
  );
  await evaluate(`location.assign(${JSON.stringify(fixtureUrl)}); true`).catch(
    (error) => {
      if (!/context.*destroyed|Cannot find context/i.test(error.message))
        throw error;
    },
  );
  const navigated = await navigation;
  if (navigated) {
    assert(await fixtureLoaded, 'The fixture must finish parsing');
    const otherDocument = await evaluate(
      `({fixture:!!document.querySelector('#owasp-local-fixture'),bridge:typeof window.pluginManager?.moveToTrash==='function'})`,
    );
    assert(otherDocument.fixture, 'Navigation must reach the harmless fixture');
    // Unknown ID is rejected before confirmation/service I/O. No valid plugin ID
    // or filesystem path is ever passed to any mutation capability in this audit.
    const refusal = otherDocument.bridge
      ? await evaluate(
          `window.pluginManager.moveToTrash('__owasp_unregistered_canary__').then(()=> 'UNEXPECTED_SUCCESS',error=>error.message)`,
        )
      : 'Bridge unavailable';
    assert.notEqual(refusal, 'UNEXPECTED_SUCCESS');
    observe(
      'A01-local-document-ipc-authorization',
      !otherDocument.bridge || /Unauthorized IPC sender/.test(refusal),
      `A different local HTML document loaded. Bridge exposed=${otherDocument.bridge}; invalid-ID probe rejected with: ${refusal}. No confirmation or move occurred.`,
    );
  } else {
    const unchanged = await evaluate(
      `location.href === ${JSON.stringify(initial.url)} && !!document.querySelector('#app .content')`,
    );
    observe(
      'A01-local-document-ipc-authorization',
      unchanged,
      `No fixture navigation event; the original interface remains intact=${unchanged}.`,
    );
  }

  const findings = results.filter((result) => result.status === 'finding');
  const report = {
    completedAt: new Date().toISOString(),
    status: findings.length ? 'findings' : 'no-findings-in-tested-controls',
    platform: process.platform,
    arch: process.arch,
    rendererUrl: initial.url,
    enforced: enforce,
    executable: path.relative(root, executable),
    permissionQueries: permissions,
    findings: findings.length,
    results,
    limitations: [
      'Not an OWASP certification or full ASVS assessment.',
      'No cryptanalysis, signature/integrity bypass testing, external targets, explicit scan requests, valid mutation IDs or device capture. The app may automatically refresh inventory read-only.',
      'The diagnostic requires a separately built app; source changes require rebuilding it.',
      enforce
        ? 'Enforced mode fails on findings in these selected controls only; not a full security verdict.'
        : 'Exit zero means diagnostic completed, not a clean security verdict. Read status/findings in this report.',
    ],
  };
  await fs.writeFile(
    path.join(output, 'runtime-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  console.log(
    `Audit completed: ${results.length} controls observed, ${findings.length} findings. See out/security-audit/runtime-report.json. No clean-security exit-code claim.`,
  );
  if (enforce && findings.length) process.exitCode = 1;
} finally {
  for (const request of pending.values()) clearTimeout(request.timer);
  socket?.close();
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await exited;
  }
}
