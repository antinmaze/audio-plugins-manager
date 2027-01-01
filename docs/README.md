# Development status

For installable DMG/ZIP downloads, supported Mac architectures and the preview's signing limitations, see [Releases and installation](releases.md).

For reproducible security checks, the tested OWASP/Electron scope and remaining findings, see the [OWASP-oriented security assessment](owasp-security-audit.md).

The [0.1.2 remediation follow-up](security-remediation.md) records the confined renderer protocol, exact-document IPC policy, default-deny browser permissions, dependency updates and remaining prerequisites.

The [administrator authorization guide](administrator-operations.md) describes the 0.1.3 macOS fallback for confirmed protected operations, its credential boundary and what has or has not been tested. Batch moves and cleanup make one OS authorization invocation for protected items rather than one per plugin. The older 0.1.2 DMG does not include it.

The application is named **AudioPlugins Manager**. Its macOS application menu is **AudioPlugins**, with native About, Services, Hide and Quit actions. The original `Audio Plugin Manager` user-data directory is deliberately retained so the rename does not abandon existing preferences, Chromium data or the internal Trash vault. The profile is configured before the single-instance lock and window creation. New profiles are private (0700); existing verified user-owned, non-symlink profiles are made private without recursively changing vault contents or plugin permissions.

The sidebar logo also reads **AudioPlugins / Manager**. macOS's menu-bar application name comes from the native bundle's property list, not just Electron's JavaScript menu or `app.setName()`. The Vite/Forge development launcher therefore uses a cached, locally re-signed copy of Electron under `.vite/dev-runtime`, whose `CFBundleName` and `CFBundleDisplayName` are **AudioPlugins**. The installed Electron dependency is never modified. Packaging sets those same native names while the product filename and window title remain **AudioPlugins Manager**. The application name was verified with AppKit's `NSRunningApplication.localizedName`, rather than only inspecting JavaScript menu objects.

The scanner is read-only and presents static bundle metadata. A separate internal Trash service can move a scanned bundle out of the plugin folders, restore it, or permanently delete stored bundles after native confirmation. Plugin code is never executed and no privileged helper is installed.

## Supported evidence levels

- **AU:** static `.component` bundle inventory plus standard Components roots.
- **VST2:** `.vst` bundles in standard VST roots.
- **VST3:** `.vst3` bundles in standard VST3 roots.
- **CLAP:** `.clap` bundles in standard CLAP roots.
- **AAX:** `.aaxplugin` bundles in documented Avid roots.
- **MAS:** not yet enabled for mutation or discovery; MOTU MAS support is confirmed for Digital Performer, but exact filesystem layouts and file identifiers remain to be fixture-validated.
- **RTAS/TDM:** legacy formats are not yet enabled.

Bundle moves are supported for directory bundles in the listed AU, VST2, VST3, CLAP and AAX roots. Other formats, loose files and symlinked locations are not eligible. No compatibility or complete vendor-uninstallation guarantee is implied.

## Safety boundaries

- The renderer has no Node.js integration and is sandboxed.
- The preload exposes `loadInventorySession()`, `scanInventory(onProgress?)`, `listTrash()`, `moveToTrash(id, onProgress?)`, `moveManyToTrash(ids, onProgress?)`, `restoreFromTrash(id, onProgress?)` and `emptyTrash(onProgress?)`. It never accepts arbitrary filesystem paths for mutations. Batch IDs are validated, bounded, deduplicated and resolved against main-process inventory before confirmation. Progress listeners are request-scoped and removed on success, cancellation or error.
- The main process validates the top-frame IPC sender, request identifiers and current inventory identity. Scans and mutations are serialized and a single application instance owns the vault.
- No plugin binary is loaded or instantiated.
- No filesystem mutation occurs in the scanner.

## Saved inventory session

- After a successful scan, the main process automatically saves a private, versioned inventory snapshot in the existing application profile. It includes metadata, normalized artwork and the original scan date. Reopening displays this saved inventory immediately, then starts one automatic read-only background scan to update the inventory and persisted snapshot.
- During this background update, the saved rows remain available for browsing, filtering, sorting and checkbox selection. Real scan progress is shown; the interface does not wait for a full rescan before showing the cache. External changes are reconciled on opening; **Rescan** remains available for later changes while the app stays open.
- Search, format/location/date filters and sort order are restored locally. Checked installations and the open plugin inspector are deliberately not persisted.
- Saved inventory is **display-only** until the automatic scan succeeds. Loading the cache never registers old filesystem identities as new mutation candidates. File-operation controls wait for fresh validation and remain subject to the existing native confirmations and filesystem checks; no plugin mutation is automatic.
- Individual checkboxes and **Select all filtered plugins** remain available on a restored inventory: selecting rows is only local UI state. Background results retain only selections that still exist and remain visible; newly discovered rows are not selected automatically. A manually requested successful rescan clears selections. No checked rows are restored across application launches.
- Confirmed successful moves and restorations update the saved inventory. Cancelled or failed scans do not overwrite the last successful scan. An uncertain mutation outcome invalidates history rather than claiming that old rows are current.
- A missing, corrupt, outdated, oversized or unsafe cache is ignored without blocking startup. If saving fails, the current scan remains available and an explicit warning explains that it may not survive a restart. No plugin bundle is modified by saving the session.
- The snapshot is bounded to 64 MiB/10,000 installations, written atomically with owner-only permissions and validated again when read. It is not a backup or an authority for filesystem operations. Cache/view data stays local; it is not uploaded.

Initial cache verification on December 31, 2026 restored 837 installations and 91 embedded PNG icons across process restarts in a local Apple Silicon build. The follow-up startup policy now adds an automatic background refresh. Isolated renderer tests verify a single automatic scan, usable checkbox selection during refresh, current filters retained, removed IDs pruned and new rows unselected. A simulated scan failure leaves previous rows/selections visible, disables stale moves and shows an explicit error without an automatic retry loop. These features ship in 0.1.3; the older 0.1.2 DMG does not contain them.

Native automatic-refresh verification: two consecutive packaged launches displayed cached rows while a real background scan was running, without a Rescan click. The latest check completed 834 installations and increased the persisted snapshot's scan timestamp. A VST3 selection and filter remained usable during both scans, survived fresh validation, and no plugin mutation was requested. Final source verification passed 3,974 tests (one skipped), including 1,177 selected security tests (one skipped), type checking, lint and seven native security observations.

## Concurrent inventory scans

- Standard format directories are discovered concurrently, with at most four active directory reads. The total plugin count stays unknown until all directories have been enumerated.
- Non-empty directories are then processed by at most four native Node.js worker threads. Each worker reads one directory's plugins sequentially; additional directories start as workers finish. AU, VST2, VST3, CLAP and AAX directories can therefore progress independently without unbounded filesystem or process pressure.
- Workers handle static bundle metadata, creation dates, architecture evidence and apparent sizes. Electron's native image decoding stays in the main process through a per-worker icon request/reply bridge. No Electron API is imported into the worker and no plugin code is executed.
- Architecture reads allocate at most 4096 bytes per executable, inspecting only thin Mach-O headers or bounded universal-header tables (at most 64 entries). Executables are never decoded as UTF-8 or loaded in full. Missing, malformed, unsupported or linked headers remain Unknown; arbitrary payload strings are not architecture evidence. This prevents large audio-plugin binaries from exhausting a worker's heap and aborting the entire Electron process.
- The main process aggregates real completed-plugin counts across workers. Results, scanned roots and warnings retain stable ordering regardless of which worker finishes first. The interface can show a different current format as workers report progress; counts never reset per format.
- The global scan/mutation lock remains held for the whole scan. A worker crash, premature exit or progress-handler failure rejects the scan, stops sibling workers and waits for their shutdown before releasing the lock. No automatic retry or file mutation is introduced; the renderer keeps its previous inventory on failure.
- Electron Forge builds the worker and its shared Node-only code beside the main entry in both development and production. Tests compile and execute real workers, covering concurrent directories, icon replies, crashes, aborts and global progress. Performance depends on bundle sizes, disk contention and filesystem caches; concurrency does not imply a fixed speedup.

The macOS WorkerThread SIGABRT report from December 26, 2026 included Node's OOM handler and UTF-8 string decoding. The old architecture scan read entire executables as text; local AU binaries reached 426 MB, multiplying memory pressure across four workers. Regression tests now include a 3 GB sparse executable in a real worker. After bounding header reads, two read-only scans under Electron 45.6.0 completed all 837 local installations without warnings or crashes (9.85 s then 2.75 s with warm caches; observed process RSS peaked around 201 MiB). These are observations on that library, not guaranteed timings or a universal memory ceiling.

## Internal Trash

- Scan first, open a plugin's details, then choose **Move to internal Trash…**. The native confirmation identifies the exact installation and defaults to Cancel. Close DAWs and other audio applications first; running applications are not detected automatically.
- For a group, check the desired installation rows or the header checkbox (**Select all filtered plugins**), then **Move selected to Trash…**. A single native confirmation lists the selected bundles (first 12 with paths, plus a remaining count). At most 1000 installations are processed per batch. Only the selected formats/installations are moved; this is never a permanent-delete shortcut.
- Sorting preserves checked IDs. Changing search/format/location/date filters discards selected items that become hidden, so a group operation never silently targets filtered-out rows. A successful manual scan clears selection; a startup background scan retains only still-visible surviving IDs. A failed scan or cancelled confirmation preserves selection. Clear selection unchecks every row.
- Group moves use one exclusive lock, the same per-bundle journal/identity checks as a single move, and a final vault refresh. Progress counts processed attempts, not successful moves. Permission or identity failures are shown individually while other confirmed items continue. Only successful moves leave the library; failed items stay checked. A final vault-listing failure still returns the completed moves and a visible refresh error, so already-moved bundles are never mistaken for failures.
- Only that bundle is moved. Other plugin formats, presets and licenses stored outside the bundle are untouched. This is not a vendor uninstaller.
- The vault is stored in the application's user-data directory, in `PluginTrash`. Each opaque entry has a private directory, a versioned recovery journal containing the original path and filesystem identity, and its payload. The journal is persisted before mutation.
- Moves use a same-volume rename to preserve the bundle's bytes, permissions and filesystem metadata. Cross-volume moves are refused rather than silently copied/deleted. Since 0.1.3, an EACCES/EPERM refusal at a confirmed move/restore/delete can request macOS administrator authorization through a restricted native worker. Batch moves and Empty Trash group all permission-denied items into **one OS authorization invocation**, not one per plugin; per-item results and already-completed ordinary operations are preserved. No plugin ownership/permissions are changed, Electron does not run as root, and cancellation never starts another authorization request for that batch. The older 0.1.2 version reports permission failures without this fallback.
- **Internal Trash → Restore** moves a bundle back to the exact original path. It does not redownload or reinstall vendor components. The original parent must still exist and be safe, and existing files, bundles, directories or links are never intentionally replaced. A temporary empty directory reserves an absent restore destination; only that verified empty reservation can be removed after a failed attempt.
- **Empty Trash…** requires a separate native irreversible confirmation. Stored bundles are permanently deleted, not sent to the macOS Trash; after successful deletion, this application cannot restore them. A vendor installer or external backup would be needed.
- Unknown or invalid vault entries are preserved with warnings. Missing payload records are retained for inspection. Interrupted move/restore journals are reconciled on the next list; interrupted deletion is explicitly marked non-restorable and can be retried. Cleanup never recursively removes the vault or unknown entry directories.
- The vault is local application data, not a backup. Do not remove the application's data directory while it contains bundles you wish to restore.
- File operations show current action, item and elapsed time. Multi-item cleanup reports completed attempts; retained items and errors remain visible. Only confirmed entries from the cleanup snapshot are processed.

## Interface

- The format sidebar and location selector filter the current inventory; counts represent installations, not unique plugin products.
- Search matches names, maker metadata, bundle identifiers and paths. Use Command-F (or Control-F) to focus it.
- **Date added** filters by the bundle's filesystem birth time: last 7/30/90/365 local calendar days, an inclusive custom date range, or unavailable dates. The table's **Date added** heading sorts both ways with unknown dates last. The date is also visible in plugin details. This is indicative disk metadata, not a verified installation date; copying/replacing a bundle may change it. Modification time is never substituted for missing birth time.
- Click a table heading to sort, or a plugin name to inspect its static metadata and full installation path. Escape closes the inspector and restores focus.
- Rescanning preserves the previous inventory if it fails. Unreadable locations are surfaced as scan warnings.
- Scans report folder discovery, the current bundle and phase (metadata or size), completed/total plugin counts, and elapsed time. The total is indeterminate until discovery finishes; the count only advances after actual work completes. Progress remains visible during a rescan.
- Apparent sizes are estimates. Unknown architecture and unverified signatures are shown explicitly; no compatibility or signing check is implied.
- The renderer does not include sample inventory or make filesystem changes.
- Original, distinct and colored format pictograms identify AU (blue), VST2 (ochre), VST3 (green), AAX (violet) and CLAP (teal) in the sidebar and rows. Shape and labels remain available; color is not the only identifier. They are not vendor logos.
- When a bundle declares `CFBundleIconFile`, its local PNG or PNG-backed ICNS artwork is normalized to a 64-pixel thumbnail and displayed in the row and inspector. XML and binary property lists are read using macOS's built-in `plutil` tool, not plugin code.
- Missing icons, unsupported legacy/JPEG2000 ICNS frames, asset-catalog-only icons and decoding errors fall back first to the local publisher library (186 canonical brands from the supplied 210 rows, currently 176 official-site icons plus one locally recovered publisher wordmark), then to the format pictogram. The [coverage and source report](vendor-icons.md) lists all available assets and the 9 unavailable/withheld entries. Local artwork provenance is distinct from website sources. Publisher namespaces or explicit maker metadata are used; a name like “1176” or short initials never imply a publisher. Ambiguous copyright strings are not attributed. Tooltips distinguish publisher logos from product artwork. No runtime Internet lookup, generic Finder icon, platform favicon or guessed screenshot is presented as plugin artwork.
- Icon reads are bounded (4 MB input, 2048-pixel dimensions, 64 KB output), confined to regular bundle resources without symlinks. The renderer accepts only normalized PNG data URLs; no new filesystem IPC or CSP permission is introduced.

### Long-running operations

Always keep the user informed during operations that can take time: acknowledge the start immediately, display real phases and measurable progress, and provide regular status updates even while one item is slow. Use an indeterminate indicator if the total is unknown; never simulate a percentage or an ETA. Finish with an explicit result or actionable error, preserve existing data on failure, and clean up timers and event subscriptions.

### Interface loading and recovery

The HTML document includes a loading screen and its own stylesheet before renderer modules are imported. A minimal bootstrap catches module/import/initialization errors and displays a diagnostic and **Reload interface** button. After 15 seconds it explains a slow startup without aborting the import or claiming success. No reload happens automatically.

Electron document-load failures and renderer-process exits produce an explicit native recovery prompt, rather than silently retaining a blank window. Reloading never replays scan or Trash operations. If a move was underway when the interface stopped, check internal Trash before retrying it. Do not remove application data or empty the vault to troubleshoot a loading issue.

## Run locally

```sh
npm ci
npm run typecheck
npm test
npm run lint
npm start
```
