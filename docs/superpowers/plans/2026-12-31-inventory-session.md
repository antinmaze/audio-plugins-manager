# Persistent inventory session implementation plan

**Goal:** Reopen the last successful inventory immediately, with artwork, scan date, filters and sort, then automatically refresh it in the background without blocking that display.

**Decision:** The user requested persistence, then explicitly requested an automatic background scan on opening to update the local inventory. Use a display-only cache, explicitly marked as saved inventory while validation is pending. Do not persist selected checkboxes or inspected IDs. Moving to internal Trash requires the fresh scan to finish successfully in the current main process; existing restore/delete confirmations and vault validation remain unchanged. Administrator authorization is a separate feature, not part of this task.

**Architecture:** A versioned, bounded, private atomic snapshot in the existing legacy user-data profile, controlled by the main process. One fixed read-only IPC capability returns saved/current inventory. Main-process scan and mutation paths update the snapshot under the existing operation lock. Renderer-only versioned localStorage preserves the small validated view preferences. Loading the cache never registers filesystem candidates.

**Startup-selection correction:** Selecting cached rows must remain enabled once loading is complete, including during background refresh; it is local UI state, not permission to move files. Only the move actions require successful fresh validation. Keep selection clearing on a successful manual scan; automatic refresh retains only existing visible selected IDs. Never persist destructive selections across launches.

## Tasks

1. Write failing snapshot and preferences tests; implement the isolated filesystem cache and pure preferences validator. Test second-instance reload, missing/corrupt/oversized/symlink files, path/field validation, successful remove/restore persistence and failures retaining honest state.
2. Wire authorized `inventory:load-session` IPC and narrow preload capability, stamping fresh scans and persisting only successful mutations. Test no scanner/register calls on cached load and authorization before any cache I/O; cache failures must not convert successful mutations to failures.
3. Restore cached inventory and view on startup, visibly distinguish saved vs fresh state, keep scanning available and disable stale move actions. Avoid late startup responses overwriting a newer scan; retain prior inventory after failed scans. No destructive selections restored.
4. Verify the complete test suite/typecheck/lint and real Electron close/reopen without a scan, preferences/artwork retention, safe disabled move controls, cache corruption fallback and the native security checks. Tests never mutate installed plugins. Document behavior and limits. No automatic commit or release.
