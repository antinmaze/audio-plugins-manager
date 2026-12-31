# OWASP-oriented security assessment

> **Historical baseline (0.1.1):** the findings and counts below describe the initial assessment, not version 0.1.2. See [the 0.1.2 remediation follow-up](security-remediation.md) for applied corrections, rebuilt runtime results and remaining tar/Apple-signing prerequisites.

**Date:** December 31, 2026. **Application:** AudioPlugins Manager 0.1.1, macOS arm64.

**Baseline:** release commit `4e331b2245df2819ad14104125c29a02e2612185`, plus audit-only tests, commands and documentation on `test/owasp-electron-security`. Application runtime code and dependencies were not changed. The native diagnostic exercised the existing packaged 0.1.1 app, not a browser mock or a newly rebuilt release.

## Verdict and scope

**Selected safeguards pass, but the application must not be described as OWASP-compliant or free of vulnerabilities.** Three runtime boundary/hardening findings were reproduced, and dependency/distribution issues remain. No remote exploit, plugin-code execution, successful unauthorized file mutation or device capture was demonstrated.

This is a risk-based assessment using [OWASP Top 10:2025](https://top10.owasp.org/2025/), the scope of [ASVS 5.0.0](https://asvs.owasp.org/), and the [official Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security). It is not a full ASVS level assessment, certification, independent penetration test or exhaustive fuzzing campaign.

The production app is a local Electron application without a web backend, SQL database, login/session API or intended remote content. HTTP-only scanning with ZAP would not exercise its principal IPC and filesystem boundaries; no unrelated service or third-party host was scanned. Web authentication, SQL injection and server-side request controls were not treated as imaginary features of this app.

## Executed evidence

| Check                         | Result                                                              | Meaning                                                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial full suite            | 3,290 tests passed                                                  | Baseline before audit additions.                                                                                                                                           |
| `npm run test:security`       | **537 passed**, 18 files, zero failed                               | Selected existing safeguards and new negative-input regressions. Not a complete security verdict.                                                                          |
| `npm test`                    | **3,342 passed**, 24 files, zero failed                             | 52 added cases; no test regression.                                                                                                                                        |
| TypeScript, lint, whitespace  | Passed                                                              | `npm run typecheck`, `npm run lint`, `git diff --check`.                                                                                                                   |
| Packaged native diagnostic    | **7 observations: 4 pass, 3 findings**                              | Same findings reproduced in two consecutive completed runs.                                                                                                                |
| Full `npm audit --json`       | **27 affected dependency entries:** 21 moderate, 4 high, 2 critical | Registry severities; includes inherited/transitive entries, not 27 independent demonstrated exploits.                                                                      |
| `npm audit --omit=dev --json` | Zero findings                                                       | Does **not** assess bundled Electron, which is declared as a development dependency.                                                                                       |
| Known credential-pattern scan | No matches                                                          | Bounded scan of tracked source/scripts/workflows for selected AWS/GitHub/private-key formats; not a full history or secret-detection guarantee. Values were never printed. |

Native results:

- **Pass:** `require`, `process` and `Buffer` are absent from the real renderer.
- **Pass:** the bridge is frozen, exposes only the six named application capabilities and has no raw `invoke`, `send`, `on` or `ipcRenderer` capability.
- **Pass:** a harmless inline marker script is blocked, with an observed `script-src-elem` CSP violation.
- **Pass:** `window.open('about:blank')` is denied.
- **Finding:** the trusted renderer can fetch the diagnostic's harmless canary outside ASAR.
- **Finding:** browser permission queries report `granted` for camera, microphone, geolocation and notifications.
- **Finding:** another local HTML document can load, receive the bridge and pass the initial IPC sender check. Its deliberately unknown plugin ID is rejected downstream before confirmation or mutation.

The loopback debugger is enabled only on the diagnostic's child process and that process is terminated afterward. Navigation was driven by the controlled test; no initial XSS or delivery path to an attacker-controlled document was demonstrated. Existing plugin directories were not scanned or mutated by this diagnostic. Filesystem mutation tests use isolated temporary bundles only. Hardware permissions were queried, never requested or exercised. No cryptanalysis or signature/integrity bypass testing was performed.

## Prioritized findings

### S1 — Medium: a different local document retains privileged IPC access

**OWASP:** A01 Broken Access Control; A02 Security Misconfiguration.

The [sender allowlist](../src/main.ts#L37-L50) trusts the shared `file://` origin and unconditionally includes development localhost origins. The [navigation handler](../src/main.ts#L120-L124) permits every URL starting with `file://`, not just the packaged interface.

**Reproduced:** navigation to our script-free HTML fixture succeeds. The new document receives `pluginManager`; an unknown-ID `moveToTrash` probe returns the service's “not in the latest scan” error rather than “Unauthorized IPC sender”. This demonstrates access to the authorization boundary, not a successful move. No valid plugin ID, confirmation or deletion was used.

**Precondition:** the app must navigate to an untrusted local document, for example through a navigation-capable future feature or another renderer compromise. The current escaped metadata paths did not yield an XSS in the tested cases. IPC is not exposed as an unauthenticated network endpoint, and native confirmations remain an additional mutation barrier.

**Recommended correction:** trust the owned window **and exact intended document**, not a shared local-file origin; use the actual development URL only in development. Deny unexpected top-level/frame navigation and redirects. A restricted application protocol can provide a clearer origin and asset boundary. Add a regression that rejects the harmless fixture before reaching any service.

### S2 — Medium: the renderer can fetch files outside the packaged assets

**OWASP:** A02 Security Misconfiguration; A06 Insecure Design.

The interface is loaded with [the local file protocol](../src/main.ts#L126-L134), whose broader local-file privileges are documented in the Electron checklist. In the actual packaged renderer, `fetch()` successfully reads a marker file created by this diagnostic outside ASAR. No personal file, key, credential or plugin binary was read.

**Precondition:** script execution in the renderer is needed. This is a containment issue if renderer content becomes compromised; it is not evidence that the present UI has an injection path. The resource-reader tests protect main-process bundle reads, not all browser-protocol access.

**Recommended correction:** serve the interface through a constrained, standard application protocol whose handler only returns packaged renderer assets; deny external path resolution and unexpected requests. Re-test the outside-app canary, traversal, redirects and CSP. Do not solve this by relaxing `webSecurity` or the sandbox.

### S3 — Low: unnecessary browser permissions are implicitly granted

**OWASP:** A02 Security Misconfiguration.

The [window initialization](../src/main.ts#L100-L124) has no explicit session permission-request/check deny policy. In the packaged renderer, permission queries return `granted` for camera, microphone, geolocation and notifications, none of which the inventory UI needs.

**Limitation:** a Permissions API result does not prove camera/microphone capture would succeed or bypass macOS privacy prompts. No hardware capture, location request, notification delivery or OS-consent test was performed.

**Recommended correction:** deny unnecessary permissions using both Electron session permission-check and permission-request handlers before creating the window; keep any future exceptions narrowly scoped and explicitly justified.

### S4 — High development/build priority: dependency audit findings remain

**OWASP:** A03 Software Supply Chain Failures.

The two critical **package entries** are `oxfmt@0.41.0` and its `tinypool@2.1.0` dependency. Registry advisories describe prototype-pollution-related worker-option risks: [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3) and [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr). This review did not attempt to exploit these advisories or establish their exploitability through the repository's formatter inputs.

High-severity entries include build tooling `ws`, `tar`, `appdmg` and `image-size`. `npm explain` traced `ws` through Forge's logger and `image-size` through the DMG maker. The installed formatter and other tools should be considered when evaluating hostile repository contributions, not dismissed merely because they are development dependencies.

The inspected app ASAR has 164 entries and no packaged `node_modules` tree; the main bundle has no `oxfmt`, `tinypool` or `image-size` references. This contextualizes those findings but does not prove the entire binary/runtime is unaffected by every advisory. Electron/Chromium/Node need separate maintenance review.

**Recommended correction:** update the affected toolchain on a dedicated branch with clean-install, test and packaging validation. Review compatible transitive fixes and remove unused platform makers where appropriate. Do not apply a blind forced audit fix: npm proposes major changes, including Forge downgrades, for some entries.

### S5 — Medium maintenance priority: Electron is behind the current stable patch

**OWASP:** A03 Software Supply Chain Failures.

The application pins Electron **45.6.0**. At the audit date, npm's `latest` and `45-x-y` tags report **45.8.3**. The [official 45.8.3 release notes](https://releases.electronjs.org/release/v45.8.3) include upstream Chromium backports and a protocol-related correction.

Update within the supported release line, review intervening release notes and retest the packaged app. An available newer version alone is not proof of a particular exploitable vulnerability here; the protocol API mentioned in those notes is not used by the current application.

### S6 — Distribution limitation: preview publisher trust remains incomplete

The [packaging configuration](../forge.config.mts#L26-L37) uses ad-hoc signing, without Developer ID, notarization or Hardened Runtime. This is already disclosed in the [installation guide](releases.md), not newly introduced by this audit. Preserve sandbox/fuse safeguards and use an appropriate Developer ID/notarization process before a trusted wider distribution. No certificate, signature or integrity mechanism was attacked in this assessment.

## OWASP coverage map

| Top 10:2025 category                       | Coverage and remaining limits                                                                                                                                                                                                                                                                                           |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A01 Broken Access Control                  | IPC frame/origin checks, invalid IDs, batch bounds, symlink/path boundaries and no-service-call cases pass; **S1** remains.                                                                                                                                                                                             |
| A02 Security Misconfiguration              | Sandbox, context isolation, no Node integration, CSP, popup denial pass; **S1–S3** and preview distribution limitations remain.                                                                                                                                                                                         |
| A03 Software Supply Chain Failures         | Lockfile/dependency audit, version check and runtime packaging inspection performed; **S4/S5** remain. No dependency exploit attempts.                                                                                                                                                                                  |
| A04 Cryptographic Failures                 | Not evaluated as a cryptographic assessment. No application-specific cryptographic implementation identified; no cryptanalysis or signature-bypass tests.                                                                                                                                                               |
| A05 Injection                              | HTML/attribute escaping, rejected image URL schemes, bounded plist/resource handling and inline-script CSP checks pass for selected inputs. Native `plutil` uses a fixed executable/argument array, stdin, timeout and output cap; no shell interpolation ([implementation](../src/main/inventory/bundle-metadata.ts)). |
| A06 Insecure Design                        | Native default-Cancel confirmations, selection/operation bounds and read-only scanner design covered; **S2** and same-user filesystem-race assumptions remain.                                                                                                                                                          |
| A07 Authentication Failures                | No application login/token/session feature. Relies on the logged-in OS user's permissions; no multi-user authentication guarantee asserted.                                                                                                                                                                             |
| A08 Software or Data Integrity Failures    | Journal schema/identity validation, preservation of unknown items, non-overwriting restore and packaging allowlist tested. No tamper resistance against an already privileged local process asserted.                                                                                                                   |
| A09 Security Logging and Alerting Failures | Partial review only: UI errors/warnings and startup diagnostics exist, but denied IPC has no dedicated security event log. Consider bounded, privacy-preserving local diagnostics; no SIEM/alerting certification.                                                                                                      |
| A10 Mishandling of Exceptional Conditions  | Worker crash/abort cleanup, operation-lock release, progress-listener cleanup, interrupted journals and permission/cross-volume failures covered. No exhaustive stress/failure-injection claim.                                                                                                                         |

## Reproduce safely

- `npm run test:security` executes the selected mocked/temporary-fixture safeguards. Passing does not clear the findings above.
- `npm test`, `npm run typecheck` and `npm run lint` check the full workspace.
- `npm audit --json` and `npm audit --omit=dev --json` report dependency findings at the time of execution; these send dependency metadata to the configured registry. The full audit is expected to return a nonzero vulnerability status on this baseline.
- On macOS, build first with `npm run make -- --platform=darwin --arch=arm64` (or `x64`), quit other copies, then run `npm run audit:security:runtime`. An executable path can be supplied as its final argument. Rebuilding is required before judging any runtime-code corrections.
- The [native diagnostic](../scripts/audit-electron-security.mjs) writes a timestamped local JSON report and harmless fixtures under the ignored build-output directory. **Exit zero means the diagnostic completed, not that security passed. Read its `status`, `findings` and individual results; it is not a clean-security CI gate.** JSON test reports can be requested with Vitest's JSON reporter. Raw evidence from this run is kept locally, not committed or uploaded.
- Added control coverage is in [Electron security tests](../tests/electron-security.test.ts), [OWASP input/resource tests](../tests/owasp-inputs.test.ts) and [preload tests](../tests/preload.test.ts). Existing IPC, Trash, worker and packaging regressions are included by the security command.

**No automatic fixes, dependency upgrades, commits, release replacements or production security-setting changes are part of this assessment.** Address the findings in a separate hardening change and repeat the native diagnostic against the newly built application before publishing another version.
