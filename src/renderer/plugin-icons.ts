import type { PluginFormat, PluginInstallation } from '../shared/plugin';
import { escapeHtml } from './inventory-view';
import { identifyVendor, type PublisherMetadata } from './vendor-brands';

// Original pictograms, not vendor logos. Shape (not just colour) identifies a format.
const symbols: Record<PluginFormat, string> = {
  AU: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/><path d="M10 10h4v4h-4z"/>',
  VST2: '<path d="M3 4v16h18M7 8v7m4-9v9"/><path d="M15 8c0-3 5-3 5 0 0 2-5 3-5 6h5"/>',
  VST3: '<path d="M3 4v16h18M7 8v7m4-9v9"/><path d="M15 6h3a2 2 0 0 1 0 4h-2m2 0a2 2 0 0 1 0 4h-3"/>',
  AAX: '<path d="m9 4-6 8 6 8m6-16 6 8-6 8M9 12h6m-3-3v6"/>',
  CLAP: '<path d="M7 3v6m5-6v6m5-6v6M5 9h14v4a7 7 0 0 1-14 0ZM12 20v2"/>',
  MAS: '<path d="M3 19V5l6 8 3-4 3 4 6-8v14"/>',
  RTAS: '<path d="M4 8h16M4 12h12M4 16h8"/><path d="m16 15 4 3-4 3"/>',
  TDM: '<path d="M3 6h18M7 6v14m10-14v14M3 20h18M7 13h10"/>',
  Unknown:
    '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 12h8m-4-4v8"/>',
};

export function formatIcon(format: PluginFormat): string {
  const known = Object.hasOwn(symbols, format) ? format : 'Unknown';
  return `<svg class="icon format-symbol" data-plugin-format="${known}" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[known]}</svg>`;
}

const failedArtwork = new Set<string>();

export function rejectPluginArtwork(dataUrl: string): void {
  failedArtwork.add(dataUrl);
}

export function pluginIcon(
  plugin: Pick<PluginInstallation, 'format' | 'iconDataUrl'> &
    PublisherMetadata,
): string {
  const url = plugin.iconDataUrl;
  // Only the main process's normalized PNG thumbnails are displayable. No local
  // paths, remote URLs, SVG payloads or arbitrary metadata HTML in image sources.
  const valid =
    typeof url === 'string' &&
    url.length <= 64 * 1024 &&
    /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(url) &&
    !failedArtwork.has(url);
  const brand = identifyVendor(plugin);
  const publisherLogo =
    brand?.logo && !failedArtwork.has(brand.logo) ? brand.logo : null;
  const publisherTitle = brand
    ? `${brand.name} — publisher logo, not product artwork`
    : '';
  const title = valid
    ? 'Embedded plugin icon'
    : publisherLogo
      ? publisherTitle
      : `${plugin.format} — format pictogram`;
  return `<span class="bundle-icon${valid || publisherLogo ? ' has-artwork' : ''}" data-icon-source="${valid ? 'embedded' : publisherLogo ? 'publisher' : 'format'}" title="${escapeHtml(title)}" aria-hidden="true">${formatIcon(plugin.format)}${publisherLogo ? `<img class="plugin-artwork vendor-artwork${brand?.background === 'dark' ? ' vendor-artwork-dark' : ''}" data-icon-source="publisher" data-icon-label="${escapeHtml(publisherTitle)}" src="${escapeHtml(publisherLogo)}" alt="" decoding="async" />` : ''}${valid ? `<img class="plugin-artwork embedded-artwork" data-icon-source="embedded" data-icon-label="Embedded plugin icon" src="${url}" alt="" decoding="async" />` : ''}</span>`;
}
