# Interface direction

## Product and scope

AudioPlugins Manager is a desktop utility for finding, inspecting and safely managing installed audio-plugin bundles. Its primary surface is a library, not a marketing page or an analytics dashboard. This refinement uses the globally installed anti-ui-slop skill's polish playbook and the project's frontend-design guidance. The existing working application is the reference; no paid reference service, external design kit, new UI dependency or remotely loaded font is used.

Keep the familiar format navigation, installation table, publisher artwork, inspector and internal Trash workflow. Change presentation and redundant introductory text, not scanner APIs, filesystem behavior or confirmation rules.

## Design contract

- **Hierarchy:** the library and its rows take precedence. One compact toolbar identifies the current view and provides the primary scan action. Remove the repeated breadcrumb, brand slogan and decorative uppercase labels.
- **Typography:** use macOS's system sans-serif. Main headings are 22 px; plugin names 13 px; controls and metadata 12 px; secondary annotations generally 11 px. Use tabular numerals for comparable counts and sizes. Reserve monospace for actual filesystem paths and identifiers.
- **Surfaces:** white content (`#ffffff`), light gray sidebar (`#f0f1f3`), subdued chrome (`#f8f9fa`), charcoal text (`#252930`), secondary text (`#626973`), and separators (`#dce0e5`). The distinction is between navigation, commands and data, not a grid of decorative cards.
- **Action color:** blue (`#2364a8`) identifies the scan action and keyboard focus; pale blue identifies selection. Red (`#a42f39`) is reserved for destructive actions and errors. Keep the existing per-format icon colors and reviewed publisher artwork: these identify real audio objects.
- **Density:** reduce the toolbar from 139 px to 88 px and rows from 66 px to 56 px while increasing text sizes. Keep enough row space for the plugin name and publisher, rather than trading readability for maximal density.
- **Controls:** search has a visible input boundary and a single focus ring. Location and date are recognizable selectors. Native roles, keyboard shortcuts, checked states and sorting semantics are retained.
- **Inspector:** in windows at least 1100 px wide, reserve room beside the table rather than obscuring rows. In smaller windows, retain the established drawer. Both table and inspector can scroll independently; the application window minimum remains 760 × 560.
- **Empty state:** explain where plugins will appear and direct the user to the toolbar scan action. Keep the standard-folder information; do not repeat a competing primary call to action in the middle of the window. Recovery and no-results actions remain secondary.
- **Safety:** preserve clear warnings about internal Trash, permanent deletion, closing the DAW, unknown metadata and unverified signatures. Keep real progress and elapsed time, disabled mutation controls, preserved inventory after failure, reduced-motion support and native macOS window controls.

## Surfaces to inspect

Check initial load, first-use empty library, populated multi-format library, long names and missing metadata, row inspection, filtered/no-results states, checked selection, custom-date validation, rescan progress, scan error with retained inventory, empty/populated Trash and unavailable restore actions. Check at 1440 × 900, 1120 × 720, 900 × 680 and the 760 × 560 minimum.

Browser-only interaction checks use an injected, in-memory fixture API. This is separate from native Electron/preload verification and is cleared by reloading. No sample inventory or replacement filesystem API is included in application source.

## Verification on December 31, 2026

- The existing 3,267 tests, TypeScript checks and full lint passed; main, preload, inventory worker and renderer production builds succeeded.
- Fourteen browser interaction checks covered search, sorting, filtered selection and pruning, clearing filters, invalid custom dates, error retention, actual progress callbacks, scan-time selection locks, Trash navigation, unavailable restore and Escape focus restoration. The search keyboard shortcut was checked separately.
- All four window sizes above kept page overflow, brand width, search bounds, footer placement and inspector bounds within the viewport. The table retains its own horizontal scroll in narrow layouts.
- Ten representative text/background pairs measured between 4.91:1 and 14.6:1, above the 4.5:1 normal-text threshold. Reduced-motion mode disabled the scan icon's animation. This is targeted checking, not a claim of a complete accessibility audit.
- Native Electron loaded all 837 installed bundles through the real preload/main-process scan path, with no scan or renderer errors. The inspector reserved its table space at 1120 px, native menu branding remained AudioPlugins, and the 760 × 560 layout remained within bounds. Real plugin files were not moved or deleted.
- Native captures waited for compositor frames after DOM updates, so the images matched the completed library and open-inspector states rather than a stale loading frame.
