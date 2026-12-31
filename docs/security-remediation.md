# Security remediation — version 0.1.2

December 31, 2026. Follow-up to the [baseline OWASP assessment](owasp-security-audit.md). Version **0.1.2** contains the corrections below. Downloads are listed on [GitHub Releases](https://github.com/antinmaze/audio-plugins-manager/releases); the original 0.1.1 assets are retained as a historical version, not overwritten.

## Applied corrections

### S1: owned renderer and exact document

- The main process explicitly registers each created WebContents and its expected document in a private WeakMap.
- Every IPC handler requires that owner, its actual main-frame object, a non-destroyed sender, the exact document URL and the matching origin. A different local page, same-origin different document, detached/subframe or unregistered owner is refused before service access.
- Production loads only `audioplugins://app/index.html`. Vite's actual loopback HTTP document is allowed only outside packaged builds; no production localhost allowlist remains.
- Unexpected top-level navigation, frame navigation, redirects, webview attachment and new windows are blocked.

### S2: confined asset protocol

- The standard, secure application scheme is registered before app readiness, without CSP bypass or service-worker privileges.
- Its handler serves only the entry document and known emitted asset types beneath the renderer root, using bounded regular-file reads and parent/leaf symlink checks. It is not a general filesystem or network proxy.
- Responses have explicit MIME types, `nosniff` and CSP restrictions including no objects, frames, base URL changes or form submissions. The renderer retains context isolation, sandboxing and disabled Node integration.
- The separate main-process scanner still has its original filesystem responsibilities; this change does not add plugin-folder access to the renderer.

### S3: default-deny browser permissions

Both session permission-check and permission-request handlers deny requests before the window is created. This does not disable main-process static plugin reads or require audio device access.

### S4/S5: dependency maintenance

- Electron pinned from **45.6.0 to 45.8.3**; oxfmt updated from **0.41.0 to 0.85.0**, with patched tinypool **2.2.0**.
- Compatible lockfile updates include `ws`, `appdmg`, minimatch and related matching packages. Unused Linux/Windows makers and the unused native-unpack plugin were removed; Forge remains 8.0.1 and the configured Mac makers remain intact.
- A scoped `@electron/asar → glob 15.0.20` override replaces the vulnerable matcher dependency. ASAR packaging and real worker loading were verified; no wholesale forced audit fix or Forge downgrade was applied.
- Clean `npm ci` passes under the existing Node **22.18.0** environment. The full audit goes from **27 affected dependency entries to 1 high, 0 critical**. Production npm dependency audit remains zero, which alone still does not assess bundled Electron.

## Remaining constraints

### One high-severity development dependency: tar

The remaining `tar@7.5.24` dependency is reached through `@electron/rebuild → node-gyp@12.4.0`. It is a build-time archive extraction dependency, not an application renderer dependency. The audit entry aggregates several advisories; no exploit attempt was made.

A forced override to tar 8 is not safe for this chain: node-gyp 12 pipes a Node stream into `tar.extract()`, whereas tar 8 changes that API. The corresponding newer node-gyp requires Node **22.22.2+** in the Node 22 line. The workstation is on 22.18.0. No system Node upgrade or unsupported override was performed.

To finish: agree the newer Node floor, use a supported rebuild/node-gyp combination with patched tar, and revalidate clean installation and native-addon rebuilds. In the meantime, build only reviewed/trusted source and avoid untrusted archive inputs. The app has no native npm addon requiring rebuild in its current dependency set; that does not erase the tooling advisory.

### Developer ID and Apple notarization

The build workstation reports **zero valid code-signing identities**. The 0.1.2 packages therefore remain ad-hoc previews; this work does not claim notarization or Hardened Runtime for those artifacts.

The build now supports a separately provisioned signing path through these **non-secret references**:

- `AUDIOPLUGINS_SIGNING_IDENTITY`: name of an installed **Developer ID Application** identity.
- `AUDIOPLUGINS_NOTARIZATION_PROFILE`: name of an existing notarization Keychain profile.
- `AUDIOPLUGINS_REQUIRE_NOTARIZATION=1`: require both rather than silently falling back.

With a configured Developer ID, identity validation and Hardened Runtime are enabled, secure timestamps retain their default, and signing failures stop packaging. An existing profile enables notarization through the established Electron packager. An incomplete required configuration fails immediately. Actual Apple signing/notarization cannot be tested until the identity and profile are provisioned locally. Never paste passwords or API credentials into source, chat or environment files.

## Verification

- **594 selected security tests** and **3,399 total tests** pass; TypeScript, lint and whitespace checks pass. The original baseline had 3,290 tests before the audit additions.
- Regression tests cover the original unsafe navigation, wrong documents/owners, loopback-vs-production configuration, subframes, redirects, permission denial, encoded paths, symlink resources and signing-mode fail-closed behavior.
- The rebuilt Apple Silicon app passed the **seven native observations with zero findings**, twice consecutively: outside-ASAR canary unreadable, other local document blocked, all four queried permissions denied, Node isolation/narrow bridge/CSP/popup denial retained.
- The enforced diagnostic was also run against a separately extracted original 0.1.1 ZIP: it correctly returned **three findings and exit status 1**. The rebuilt 0.1.2 then returned **zero findings and exit status 0**. This verifies that the native gate detects the original regression, rather than merely completing successfully.
- A separate real read-only scan through the custom protocol completed **837 installations**, with **645 loaded artwork images and zero broken artwork images**. No real plugin was moved, restored or deleted. Observed end-to-end scan/artwork time was **6.4 seconds** on this M1, not a performance guarantee.
- Both arm64/x64 DMG and ZIP builds succeeded. Both bundles passed strict recursive signature verification, both DMGs verified and both ZIP archives passed integrity tests. Runtime execution was tested on Apple Silicon only, not Intel hardware.
- Development startup was also checked in real Electron at the actual Vite URL: interface initialized, a read-only IPC list call succeeded and permission queries were denied. Its temporary diagnostic process was stopped.
- The manual packaging workflow runs the enforced native security check when the build architecture matches its runner. That new remote workflow step has not been executed in GitHub during this local change.

### Repeatable checks

`npm run test:security` runs selected security regressions. `npm test`, `npm run typecheck` and `npm run lint` check the full workspace. Rebuild before testing runtime corrections.

`npm run audit:security:runtime` remains a reporting diagnostic. **`npm run test:security:runtime` additionally exits nonzero if any of its selected observations reports a finding.** Neither command is a certification or a substitute for dependency, platform and design review. The diagnostic uses a temporary loopback debugging endpoint and terminates its child app; never enable a persistent debugging listener for distribution.

The legacy data profile, native default-Cancel confirmations, batch limits, operation locks, vault recovery and security fuses remain unchanged. Release publication is separate from build commands and requires a verified merged commit and complete asset upload.
