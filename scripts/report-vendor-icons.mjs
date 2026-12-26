import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(
  await fs.readFile(path.join(root, 'src/shared/vendor-catalog.json'), 'utf8'),
);
const manifest = JSON.parse(
  await fs.readFile(
    path.join(root, 'src/assets/vendors/manifest.json'),
    'utf8',
  ),
);
const escape = (value) =>
  String(value ?? '—')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
const available = catalog.brands.filter(
  (brand) => manifest.icons[brand.id]?.status === 'collected',
);
const unavailable = catalog.brands.filter(
  (brand) => manifest.icons[brand.id]?.status !== 'collected',
);
const report = `# Vendor icon library\n\n${catalog.sourceEntries.length} supplied source rows resolve to **${catalog.brands.length} canonical brands**. **${available.length} local publisher icons** are available; **${unavailable.length} entries** deliberately retain the format fallback. This is a publisher-identification library, not a catalog of unique plugin product icons.\n\nAll display assets are bundled locally. No logo service, tracking endpoint or runtime website request is used. Embedded plugin artwork still takes precedence. Publisher detection uses explicit metadata names/aliases and only the verified namespace prefixes in the catalog; product names and filesystem paths never imply an editor. Ambiguous metadata yields no attribution.\n\n## Sources and ownership\n\nArtwork belongs to the respective trademark holders. It is included for identification only, without endorsement, and is not relicensed under this application's MIT license. Review applicable trademark guidelines before distributing the app. Raster files are normalized to small PNG thumbnails; reviewed SVGs have static styling flattened without changing brand shapes. Some official assets are low-resolution favicons or wide wordmarks, so their quality varies.\n\nThe machine-readable provenance, status, date and precise source URLs are in [manifest](../src/assets/vendors/manifest.json). The original 210-row mapping, duplicates and product aliases are preserved in [catalog](../src/shared/vendor-catalog.json).\n\n## Unavailable or withheld icons\n\n| Publisher | Reason | Official page |\n| --- | --- | --- |\n${unavailable
  .map((brand) => {
    const image = manifest.icons[brand.id];
    return `| ${escape(brand.name)} | ${escape(image?.reason)} | ${brand.website ?? 'Unverified'} |`;
  })
  .join(
    '\n',
  )}\n\n## Available local icons\n\n| Publisher | Local artwork | Official source page | Asset URL | Checked |\n| --- | --- | --- | --- | --- |\n${available
  .map((brand) => {
    const image = manifest.icons[brand.id];
    return `| ${escape(brand.name)} | [${image.file}](../src/assets/vendors/${image.file}) | ${image.sourcePage} | ${image.kind === 'local-bundle-artwork' ? 'Local bundle resource — see below' : image.sourceUrl} | ${image.checkedAt} |`;
  })
  .join(
    '\n',
  )}\n\n## Maintenance\n\n- Run the opt-in network collector with Node: scripts/collect-vendor-icons.mjs. It reports per-brand progress and records failures; it is never imported by the application. Use --only=id,id to scope collection; --retry also refreshes existing entries. Cross-domain redirects and unsupported active SVGs require manual review; never bypass access controls or use a platform favicon as a brand logo.\n- After collecting, run scripts/report-vendor-icons.mjs to regenerate this report and scripts/review-vendor-icons.mjs to create an offline contact sheet under the ignored Vite build directory. Review every new image: an official page may contain unrelated partner/testimonial/sign-in logos.\n- Run npm run typecheck, npm test and npm run lint; the catalog tests verify every source row, name and alias as well as local PNG/SVG bounds and the no-network fallback.\n`;
const localReport = `\n## Locally recovered artwork\n\nLocal sources are explicitly distinguished from website downloads. No personal home-directory path, license file or plugin executable is included. Only the reviewed graphical resource is cropped/normalized into the app's artwork library; installed plugin files are never modified. The website column is a publisher reference, not a claimed download URL for locally extracted images.\n\n${available
  .filter((brand) => manifest.icons[brand.id].kind === 'local-bundle-artwork')
  .map((brand) => {
    const image = manifest.icons[brand.id];
    return `- **${brand.name}**: ${image.localSource.bundleName}, bundle identifier ${image.localSource.bundleIdentifier}, resource ${image.localSource.resource}. ${image.localSource.extraction}.`;
  })
  .join(
    '\n',
  )}\n\nThe opt-in local metadata/resource search is scripts/find-local-vendor-icons.mjs; its private machine-specific report is written only under the ignored Vite directory. Search name hints are candidates, never proof of publisher identity. The explicitly reviewed local extraction is scripts/import-local-vendor-icons.mjs. Website recollection preserves local artwork records even with --retry.\n`;
await fs.writeFile(
  path.join(root, 'docs/vendor-icons.md'),
  report + localReport,
);
console.log(
  JSON.stringify({
    brands: catalog.brands.length,
    available: available.length,
    unavailable: unavailable.length,
    report: 'docs/vendor-icons.md',
  }),
);
