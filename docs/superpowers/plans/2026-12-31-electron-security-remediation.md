# Electron security remediation implementation plan

**Goal:** Close the three reproduced native boundaries without changing plugin scan/Trash behavior, and reduce dependency exposure.

**Approved scope:** the preceding remediation proposal and OWASP assessment; the user requested implementation. Preserve the existing audit additions. The subsequent explicit request authorizes commit, PR, squash merge and DMG publication. No migration or destructive real-plugin test is authorized.

**Architecture:** Serve production renderer assets at `audioplugins://app/index.html` through a confined, read-only protocol handler. Authorize IPC by an explicitly registered WebContents, its main frame, exact document and expected origin. Deny browser permission checks and requests before opening the window. Keep Vite's actual document URL development-only.

## Constraints and review focus

- Keep the legacy user-data/Trash location, default-Cancel confirmations, operation locks, sandbox, security fuses and static-only scanner.
- Serve only index/startup and emitted assets; no source maps, arbitrary HTML, symlink escape, file URLs or network proxying.
- Test malformed encodings, encoded path separators, dot segments, same-origin wrong documents, foreign WebContents and subframes.
- Development HMR and packed vendor artwork must still work. Runtime checks must target a rebuilt app.
- Never claim Developer ID/notarization without an installed valid identity and authorized Apple credentials.

## Tasks

1. Write failing protocol/policy tests; strengthen real-window tests for file navigation, redirects, subframes, permission denial and protocol registration. Update IPC fixtures to register only their own sender and assert other documents/owners are refused before service access.
2. Implement renderer-document policy and confined protocol modules; wire main startup and strict CSP framing/base restrictions. Run affected tests, full tests and type checking.
3. Update Electron and vulnerable build dependencies selectively, retaining Node 22.18 compatibility. Run clean installation and audit; document unresolved upstream dependencies rather than force incompatible overrides.
4. Build both Mac architectures, verify bundle signatures and disk images, rerun native OWASP diagnostic twice and perform a read-only scan/UI smoke test plus development startup. No installed plugin mutations.
5. Review the diff, update OWASP/installation docs with before/after evidence and remaining signing/dependency limits. Commit to the topic branch, create a PR and squash merge after validation; publish a versioned preview only after all assets are verified and uploaded.
