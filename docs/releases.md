# Downloads and release builds

Download packages from the [GitHub Releases page](https://github.com/antinmaze/audio-plugins-manager/releases). The repository is private: downloading requires GitHub access to this repository.

Version **0.1.2** includes the [security remediations](security-remediation.md). Choose its assets when available in the release list rather than the older 0.1.1 preview. Optional Developer ID/Keychain-profile signing is supported, but these preview artifacts remain ad-hoc because no valid identity is installed on the build workstation.

## Supported platforms

- **Apple Silicon Macs (M1 and later):** choose the `macOS-arm64.dmg` asset.
- **Intel Macs:** choose the `macOS-x64.dmg` asset.
- Requires **macOS 13 or later**, as required by the bundled Electron runtime.
- ZIP archives are provided as an alternative to the DMG. Each contains the same application bundle for that architecture.
- Windows EXE is **not supported in this release**. The scanner uses macOS plugin folders, property-list metadata and Mach-O binaries. A Windows installer alone would not add Windows VST/AAX discovery, metadata or safe file-operation support.

## Install and trust

Open the DMG, drag **AudioPlugins Manager** into **Applications**, eject the image, then launch the copied app. Quit another running development or installed copy first; they intentionally share one data profile and single-instance lock.

This preview uses **ad-hoc signing**, not an Apple Developer ID certificate, and is **not notarized by Apple**. Hardened Runtime is not enabled for this ad-hoc preview: its Team-ID-based library validation requires a real signing identity. The signatures verify bundle consistency locally but do not establish a trusted publisher for Gatekeeper. macOS may block a downloaded copy. Verify that the download came from the expected repository and review the published checksum. If you trust this preview and macOS offers it, use **System Settings → Privacy & Security → Open Anyway** after attempting to open it. Do not disable Gatekeeper globally or remove security checks to install it. If macOS does not offer a per-app approval, use the development source build instead or wait for a notarized release.

The legacy `Audio Plugin Manager` user-data directory remains unchanged. Installing an update does not move or empty the internal Trash vault. Scanning is read-only; moving, restoring or permanently deleting bundles still requires the separate native confirmations documented in the development guide.

`SHA256SUMS.txt` contains checksums for the exact downloadable DMG and ZIP files. A matching checksum detects a corrupted or mismatched download; it is not a substitute for publisher signing or notarization.

## Build locally

On macOS with Node.js 22.13 or later:

1. `npm ci`
2. `npm test`, `npm run typecheck` and `npm run lint`
3. `npm run make:mac` builds Apple Silicon and Intel packages.
4. `npm run release:assets` stages four downloads plus checksums in `out/release/<version>/`.

For a single architecture, use `npm run make -- --platform=darwin --arch=arm64` (or `x64`), followed by `npm run release:assets -- arm64` (or `x64`). Cross-building an x64 bundle on Apple Silicon does not test its runtime behavior on Intel hardware.

Signing errors fail packaging rather than silently publishing an invalid bundle. The existing Electron security fuses, ASAR integrity checks, renderer sandbox and IPC restrictions remain enabled. The default preview build requires no signing secrets and does not perform notarization. See the [Developer ID configuration](security-remediation.md#developer-id-and-apple-notarization) for the separately provisioned signing path.

The **Build macOS downloads** GitHub Actions workflow can be started manually to build both architectures with a clean locked dependency installation. It uploads workflow artifacts; it does not automatically publish a release or claim that an Intel build was runtime-tested on native Intel hardware. To publish, create a release for a verified merged commit and attach the staged files, checksums and truthful platform/signing notes. Keep a draft until all expected assets have uploaded.

## Version 0.1.2 verification

- Clean locked installation, **3,399 tests** (including **594 selected security tests**), TypeScript and lint passed.
- Both Mac architectures build as DMG and ZIP. Native security checks on Apple Silicon pass all seven selected observations; the previous three runtime findings are not reproduced. These checks are not an OWASP certification.
- Electron is updated to **45.8.3**. The full npm audit reports **one high-severity development dependency entry (`tar`)**, down from 27; the remaining prerequisite and signing limitations are documented in the [remediation follow-up](security-remediation.md).
- Intel packages are cross-built, not runtime-tested on native Intel hardware. This remains a non-notarized preview for macOS 13+.

## Version 0.1.1 verification (historical)

- Clean `npm ci`, all **3,290 tests**, TypeScript checks and lint passed on the release workstation.
- Both architectures built successfully. Both application bundles passed strict recursive signature verification; both DMGs and ZIP archives passed integrity checks. Packaged ASAR contents include the inventory worker and exclude source files, test reports and the development runtime.
- The packaged Apple Silicon application loaded its interface and preload from ASAR and scanned **837 installations without warnings** in a read-only smoke test on an M1 Mac. The measured scan took **4.92 seconds** on that machine; it is not a performance guarantee.
- Intel packages are cross-built and have not been runtime-tested on native Intel hardware. Downloaded-file Gatekeeper behavior has not been validated on another Mac.
- `npm ci` reports **27 dependency audit findings** (21 moderate, 4 high, 2 critical) in the full development dependency tree. No broad dependency upgrades are included in this release. `npm audit --omit=dev` reports zero findings for the production npm dependencies, but **does not assess the bundled Electron runtime**, which is declared as a development dependency. This preview is not a comprehensive security certification.
