# Local publisher artwork search

Read-only search performed on 2026-12-23 for the ten publishers whose official-site artwork was unavailable. The search inspected metadata in 839 local plugin/application candidates, then only bounded image resources in relevant bundles and publisher support folders. It did not load plugin code, inspect executables, parse licenses, contact websites or modify installed bundles.

## Recovered

**Analog Obsession**: a separate PNG resource inside BUSTERse contains two stacked publisher-wordmark states. The lower red wordmark was visually confirmed, cropped and normalized to 128×12 PNG. This is the actual publisher name artwork, not a crop of compressor controls and not a product icon. Its precise bundle identifier, relative resource path and crop are recorded in the artwork manifest. No personal home-directory path is packaged.

The verified `com.analogobsession` namespace now identifies these bundles even when the copyright field is absent. Namespace segment boundaries remain required; unrelated names and product paths are not used to assign an editor.

## No recoverable publisher logo in the inspected resources

- **HY-Plugins**: local HY-Lofi2 bundles were found, but no separate usable publisher image. Their generic `com.yourcompany` identifier was not registered as a publisher namespace.
- **Two Notes Audio Engineering**: local bundles and a publisher support directory were found, but no separate usable publisher logo. Cabinet libraries, presets and license files were not interpreted as artwork.
- **Supertone**: local Goyo bundles were found, without a separate usable publisher logo. No executable extraction or successor-brand substitution was attempted.
- **Audiomodern**: a publisher support directory was found, but no usable artwork in the inspected resources.
- **Exponential Audio**: search-name matches were unrelated Spitfire bundles and were discarded after metadata review.
- **Dear Reality, discoDSP, Variety of Sound, Analog Empire**: no confirmed matching bundle or usable publisher artwork in the searched locations.

This does not prove a logo is absent everywhere on the machine. Some resources may be compiled into plugin code or stored in unsupported resource banks; no reverse engineering or execution was attempted. The remaining entries keep the embedded-product-icon/format fallback.

## Reproducibility and privacy

- The opt-in search script is [scripts/find-local-vendor-icons.mjs](../scripts/find-local-vendor-icons.mjs). Its machine-specific results remain in the ignored Vite build directory and are not shipped.
- The explicit reviewed import is [scripts/import-local-vendor-icons.mjs](../scripts/import-local-vendor-icons.mjs), using the image-only [crop helper](../scripts/crop-local-vendor-icon.cjs). It writes only a project thumbnail and its provenance manifest.
- Artwork remains the publisher's property and is not relicensed under the application's license. Local installed resources are not evidence of permission to redistribute; review applicable terms before public distribution.
