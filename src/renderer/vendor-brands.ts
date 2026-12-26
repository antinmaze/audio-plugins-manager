import catalog from '../shared/vendor-catalog.json';
import manifest from '../assets/vendors/manifest.json';
import type { PluginInstallation } from '../shared/plugin';

interface VendorBrand {
  id: string;
  name: string;
  logo: string | null;
  aliases: string[];
  website: string | null;
  background: 'light' | 'dark';
  namespaces: string[];
}

const assets = import.meta.glob<string>('../assets/vendors/*.{png,svg}', {
  eager: true,
  query: '?url',
  import: 'default',
});

interface IconRecord {
  status: string;
  file?: string;
  background?: string;
}
const icons = manifest.icons as Record<string, IconRecord>;

export const vendorBrands: VendorBrand[] = catalog.brands.map((brand) => {
  const image = icons[brand.id];
  return {
    ...brand,
    logo:
      image?.status === 'collected'
        ? (assets[`../assets/vendors/${image.file}`] ?? null)
        : null,
    background: image?.background === 'dark' ? 'dark' : 'light',
  };
});

function normalized(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const publisherRules = vendorBrands.map((brand) => ({
  brand,
  names: [...new Set([brand.name, ...brand.aliases].map(normalized))],
}));

// Common words and short initials are only accepted when they are the complete
// publisher field (possibly inside a plain copyright/legal wrapper).
const exactOnly = new Set([
  'output',
  'flux',
  'maat',
  'spl',
  'uvi',
  'korg',
  'roland',
  'fors',
  'prominy',
  '8dio',
]);
function legalName(value: string): string {
  return value
    .replace(
      /^\s*(?:(?:copyright|©|\(c\))\s*)*(?:\d{4}(?:\s*[-–]\s*\d{4})?\s*)?/i,
      '',
    )
    .replace(
      /(?:\s*[,©.]?\s*(?:incorporated|inc|llc|ltd|limited|gmbh|ab|all rights reserved)[.,\s]*)+$/i,
      '',
    )
    .trim();
}

export type PublisherMetadata = Partial<
  Pick<PluginInstallation, 'vendor' | 'bundleIdentifier'>
>;

export function identifyVendor(plugin: PublisherMetadata): VendorBrand | null {
  const identifier = plugin.bundleIdentifier?.trim().toLowerCase();
  if (identifier) {
    const match = vendorBrands.find((brand) =>
      brand.namespaces.some(
        (prefix) =>
          identifier === prefix || identifier.startsWith(`${prefix}.`),
      ),
    );
    if (match) return match;
  }
  const publisher = plugin.vendor?.trim();
  if (!publisher) return null;
  const value = normalized(publisher);
  const complete = normalized(legalName(publisher));
  const mentions = publisherRules.filter(({ names }) =>
    names.some((name) => name && ` ${value} `.includes(` ${name} `)),
  );
  if (mentions.length > 1) return null;
  const matches = publisherRules
    .filter(({ names }) =>
      names.some((name) => {
        if (!name) return false;
        if (exactOnly.has(name) || name.length < 4) return complete === name;
        return ` ${value} `.includes(` ${name} `);
      }),
    )
    .map(({ brand }) => brand);
  // Ambiguous copyright strings may mention multiple license holders.
  return matches.length === 1 ? matches[0] : null;
}
