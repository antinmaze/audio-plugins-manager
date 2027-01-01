# macOS administrator-authorized plugin operations

## Approved behavior

The user explicitly requests the native administrator-password prompt when ordinary permissions prevent confirmed plugin moves or deletion. Support restoration too, so a protected system bundle remains reversible until separately emptied. Preserve all current cache/startup work. No real installed plugin or permission is changed during development tests.

## Design

Use a bounded **one-shot native worker**, not a persistent root service or root Electron. Main first performs its usual validations, durable journal and native default-Cancel confirmation, then tries the operation without elevation. Only EACCES/EPERM at the actual filesystem operation may invoke the worker through macOS Standard Additions `do shell script … with administrator privileges`. The OS owns the credential dialog; no password is supplied, stored, logged or sent over IPC. macOS may reuse its authorization according to OS policy; the application does not cache credentials.

The build embeds production worker bytes in the main bundle. After system authentication, a fixed bootstrap creates a root-owned private temporary directory, writes those embedded bytes there, runs exactly one bounded request, and cleans only its own executable/directory. Never execute a worker from a user-writable path after authentication. The worker has no shell, arbitrary path or command API, and is never installed. This path does not require provisioning a persistent LaunchDaemon identity; Developer ID/notarization for normal trusted distribution remains a separate prerequisite.

The request contains only fixed operation/version, invoking UID, supported format/scope, bundle basename, UUID and captured inode/device identities. The native worker independently derives roots and the legacy user profile/vault from the OS account, opens path components without following links and verifies identities/private vault ownership. Moves/restores use atomic exclusive rename, never copy/delete or overwrite. Permanent deletion traverses only the verified payload by descriptors, never follows its links or crosses volumes, and never recursively deletes the vault/entry directory. Journals remain unprivileged and are not trusted as root commands.

## Single-authorization batch follow-up

The user explicitly requests one administrator request for a multi-plugin operation, rather than per-file requests. Collect permission-denied batch moves or deletions after their normal attempts, prepare a fixed-path private bounded manifest, and invoke the OS once for its descriptor. The native worker validates all items before mutation and returns ordered per-item outcomes, using native child operations without further authentication. Preserve successful ordinary operations and durable journals. Cancellation/error yields results for every protected item without retrying authentication. Single moves/restores keep the bounded single-item path; no authorization is cached beyond the operation. Test the manifest, correlation, cancellation and actual invocation count without submitting real credentials or mutating installed plugins.

## Implementation and verification

1. Native fixture tests first, then Objective-C worker and universal compile/embedding helper. Fixture build refuses root execution and uses only temporary roots; production build refuses fixture paths.
2. Typed adapter tests for bounded inputs, fixed AppleScript/bootstrap, error/cancellation mapping and no shell injection. No test automatically submits admin credentials or authenticates real operations.
3. Inject optional privileged adapter into PluginTrash. Preserve journals/identities on failure; stop additional prompts after cancellation and preserve partial successes. Tests simulate EACCES/EPERM only on temporary bundles; unknown IDs, EXDEV, conflicts and changed identities never elevate.
4. Wire main/build and progress text (`authorizing`) while preserving global lock/native confirmations. Show distinct format/path for repeated product names.
5. Validate full tests, build architectures, package startup/security and no-elevation fixture paths. A real system authentication approval must be tested interactively by the user; never claim it succeeded without that observation. No automatic commit or release.
