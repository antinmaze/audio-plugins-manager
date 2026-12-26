// Maintenance-only network collection. Never imported by the application.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = path.join(root, 'src/assets/vendors');
const manifestPath = path.join(assets, 'manifest.json');
const catalog = JSON.parse(
  await fs.readFile(path.join(root, 'src/shared/vendor-catalog.json'), 'utf8'),
);
const run = promisify(execFile);
const only = process.argv
  .find((arg) => arg.startsWith('--only='))
  ?.slice(7)
  .split(',');
const retry = process.argv.includes('--retry');
let manifest;
try {
  manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
} catch {
  manifest = { version: 1, icons: {} };
}
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'vendor-icons-'));

function htmlValue(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function attrs(tag) {
  return Object.fromEntries(
    [...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)].map(
      (m) => [m[1].toLowerCase(), htmlValue(m[2] ?? m[3] ?? m[4])],
    ),
  );
}
function safeUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    if (
      /localhost|(^|\.)(?:127|0|10|192\.168)\.|\[|\]|\.local$/i.test(
        url.hostname,
      )
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}
async function download(url, maxBytes, timeout = 9000) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: {
      'User-Agent':
        'AudioPluginManager-BrandAssets/0.1 (local asset collection)',
      Accept: '*/*',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!safeUrl(response.url)) throw new Error('Unsupported redirect');
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('Resource too large');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Resource too large');
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks), url: response.url };
}

async function normalize(bytes, id) {
  let text = bytes
    .toString('utf8')
    .trim()
    .replace(/<!DOCTYPE\s+svg\s+PUBLIC\s+"[^"]*"\s+"[^"]*"\s*>/gi, '');
  if (id === 'hofa-plugins') {
    const style = text
      .match(/<style\b[^>]*>([\s\S]*?)<\/style>/i)?.[1]
      ?.replace(/\s+/g, '');
    if (
      style !==
      '.st0{fill:#212121;}.st1{enable-background:new;}.st2{fill:#EE8005;}.st3{fill:#FFFFFF;}'
    )
      throw new Error('Reviewed HOFA SVG style changed');
    text = text
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/class="st0"/g, 'fill="#212121"')
      .replace(/class="st1"/g, '')
      .replace(/class="st2"/g, 'fill="#EE8005"')
      .replace(/class="st3"/g, 'fill="#FFFFFF"');
  }
  if (id === 'meldaproduction') {
    const clip =
      /<defs>\s*<clipPath id="clip0">\s*<rect width="224" height="46" fill="white"\s*\/>\s*<\/clipPath>\s*<\/defs>/;
    if (!clip.test(text))
      throw new Error('Reviewed Melda SVG viewport clip changed');
    text = text.replace(' clip-path="url(#clip0)"', '').replace(clip, '');
  }
  // These exact first-party style blocks were reviewed: flatten colour-only
  // rules into presentation attributes without allowing general remote CSS.
  if (['brainworx', 'crumplepop', 'getgood-drums'].includes(id)) {
    const styles = [
      ...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi),
    ].map((match) => match[1]);
    if (
      styles.some((style) =>
        /url\s*\(|@import|expression|javascript/i.test(style),
      )
    )
      throw new Error('Unsafe reviewed SVG style');
    if (
      id === 'brainworx' &&
      styles.every((style) =>
        /^\s*\.st0\s*\{\s*fill:\s*#FFFFFF;?\s*\}\s*$/i.test(style),
      )
    )
      text = text.replace(/class="st0"/g, 'fill="#FFFFFF"');
    else if (
      id === 'crumplepop' &&
      styles.every((style) =>
        /^\s*\.cls-1\s*\{\s*fill:\s*#1b442c;\s*\}\s*\.cls-2\s*\{\s*fill:\s*#40b26e;\s*\}\s*$/i.test(
          style,
        ),
      )
    )
      text = text
        .replace(/class="cls-1"/g, 'fill="#1b442c"')
        .replace(/class="cls-2"/g, 'fill="#40b26e"');
    else if (
      id === 'getgood-drums' &&
      styles.every((style) =>
        /^\s*path\s*\{\s*fill:\s*#171818;\s*\}\s*@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*path\s*\{\s*fill:\s*#DBDBDB;\s*\}\s*\}\s*$/i.test(
          style,
        ),
      )
    )
      text = text.replace(/<path\b/g, '<path fill="#171818"');
    else throw new Error('Reviewed SVG style has changed');
    text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  }
  if (/<svg[\s>]/i.test(text.slice(0, 1000))) {
    // Static packaged artwork only: no script, event handlers, external content,
    // CSS, embedded HTML, entities, animation or foreign namespaces.
    if (
      text.length > 150000 ||
      /<!DOCTYPE|<!ENTITY|<\s*(?:script|style|foreignObject|image|use|iframe|animate|set|a)(?:\s|>)/i.test(
        text,
      ) ||
      /\bon[a-z]+\s*=|(?:href|src)\s*=|url\s*\(|@import|javascript:/i.test(text)
    )
      throw new Error('SVG requires manual review');
    const start = text.indexOf('<svg');
    const end = text.lastIndexOf('</svg>');
    if (start < 0 || end < 0) throw new Error('Invalid SVG');
    return { extension: 'svg', bytes: Buffer.from(text.slice(start, end + 6)) };
  }
  const input = path.join(temporary, `${id}.input`);
  const output = path.join(temporary, `${id}.png`);
  await fs.writeFile(input, bytes, { flag: 'wx' }).catch(async (error) => {
    if (error.code === 'EEXIST') await fs.writeFile(input, bytes);
    else throw error;
  });
  const properties = await run(
    '/usr/bin/sips',
    ['-g', 'pixelWidth', '-g', 'pixelHeight', input],
    { timeout: 5000, maxBuffer: 16000 },
  );
  const width = Number(properties.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]);
  const height = Number(properties.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
  if (
    !width ||
    !height ||
    width > 4096 ||
    height > 4096 ||
    width / height > 10 ||
    height / width > 10 ||
    width < 16 ||
    height < 16
  )
    throw new Error('Unsuitable image dimensions');
  await run(
    '/usr/bin/sips',
    [
      '-s',
      'format',
      'png',
      '--resampleHeightWidthMax',
      '128',
      input,
      '--out',
      output,
    ],
    { timeout: 5000, maxBuffer: 16000 },
  );
  const png = await fs.readFile(output);
  if (
    png.length > 128 * 1024 ||
    !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    throw new Error('Invalid thumbnail');
  return { extension: 'png', bytes: png };
}

const seeds = {
  'universal-audio': [
    'universal-audio.png',
    'https://www.uaudio.com/cdn/shop/files/ua_favicon.png?crop=center&height=180&v=1718641802&width=180',
  ],
  fabfilter: [
    'fabfilter.png',
    'https://www.fabfilter.com/static/img/favicon/apple-touch-icon.png',
  ],
  arturia: [
    'arturia.png',
    'https://medias.arturia.net/images/apple-icon-120x120.png',
  ],
  'native-instruments': [
    'native-instruments.svg',
    'https://www.native-instruments.com/cdn/shop/files/Native-Instruments-favicon.svg?crop=center&height=32&v=1772641539&width=32',
  ],
};
for (const [id, [file, sourceUrl]] of Object.entries(seeds)) {
  if (!manifest.icons[id])
    manifest.icons[id] = {
      status: 'collected',
      file,
      sourcePage: catalog.brands.find((b) => b.id === id).website,
      sourceUrl,
      checkedAt: '2026-12-23',
      kind: 'official-site-icon',
    };
}

const generic =
  /(?:patreon|wordpress|shopify|squarespace|wixstatic|webflow|framer|godaddy|sedoparking|cloudflare).*(?:favicon|apple-touch)|(?:favicon|apple-touch).*(?:wordpress|shopify|squarespace|webflow)/i;
const darkArtwork = new Set([
  'brainworx',
  'meldaproduction',
  'kazrog',
  'audio-assault',
  '8dio',
  'musiclab',
  'aom',
]);
// First-party assets manually traced from the indicated official page. These
// overrides never guess a renamed company or substitute an acquiring group.
const verifiedAssets = {
  'hofa-plugins': [
    'https://hofa-plugins.de/',
    'https://cdn.hofa-plugins.de/wp-content/uploads/sites/8/2025/01/favicon.svg',
  ],
  meldaproduction: [
    'https://www.meldaproduction.com/',
    'https://www.meldaproduction.com/images/assets/meldaproduction-logo-hinted-224x46.svg',
  ],
  bettermaker: [
    'https://bettermaker.eu/',
    'https://bettermaker.eu/environment/cache/images/storefrontImages_7de04621-dd86-4e1f-bfdf-cc2cc31443db_0_0.png',
  ],
  aom: [
    'https://aom-factory.jp/',
    'https://aom-factory.jp/assets/img/logo.svg',
  ],
  'd16-group': ['https://d16.pl/', 'https://d16.pl/images/web/logo.svg'],
  discodsp: [
    'https://www.discodsp.com/',
    'https://www.discodsp.com/favicon.ico',
  ],
  'audio-damage': [
    'https://www.audiodamage.com/',
    'https://www.audiodamage.com/cdn/shop/files/auda_logo_330x.png?v=1768568955',
  ],
  celemony: [
    'https://www.celemony.com/fr/start',
    'https://www.celemony.com/WebObjects/CMSApp.woa/Contents/WebServerResources/img/celemony_logo.png',
  ],
  'tse-audio': [
    'https://www.tseaudio.com/home',
    'https://www.tseaudio.com/assets/ico/favicon.png',
  ],
  crumplepop: [
    'https://borisfx.com/products/crumplepop/',
    'https://borisfx-com-res.cloudinary.com/image/upload/v1772151244/Marketing/2026%20Logos/CrumplePop/Icon/SVG/CrumplePop.svg',
  ],
  'getgood-drums': [
    'https://ggd.co/',
    'https://ggd.co/cdn/shop/t/75/assets/favicon.svg?v=107346828094330745311743465079',
  ],
  klanghelm: [
    'https://klanghelm.com/contents/common/main.html',
    'https://klanghelm.com/assets/img/icons/Klanghelm-touch-icon-128.png',
  ],
  'metric-halo': [
    'https://mhsecure.com/metric_halo/',
    'https://mhsecure.com/metric_halo/templates/MHv2/images/MHLogoWeb.png',
  ],
  musiclab: [
    'https://www.musiclab.com/',
    'https://www.musiclab.com/assets/templates/musiclab/slider/img/RG5/logo-musiclab.png',
  ],
  brainworx: [
    'https://www.plugin-alliance.com/collections/brainworx',
    'https://cdn.shopify.com/s/files/1/0915/1276/6728/files/brainworx_logo.svg',
  ],
};
async function collect(brand) {
  if (brand.id === 'variety-of-sound')
    throw new Error(
      'Official site has text-only publisher branding; WordPress platform icon excluded',
    );
  if (brand.id === 'exponential-audio')
    throw new Error(
      'Official site serves the iZotope group icon, not an Exponential Audio logo; not substituted',
    );
  if (brand.id === 'supertone')
    throw new Error(
      'Supertone product line moved to Antinode Audio; successor logo not substituted for original publisher',
    );
  if (verifiedAssets[brand.id]) {
    const [sourcePage, sourceUrl] = verifiedAssets[brand.id];
    const image = await download(sourceUrl, 1024 * 1024);
    const normalized = await normalize(image.bytes, brand.id);
    const file = `${brand.id}.${normalized.extension}`;
    await fs.writeFile(path.join(assets, file), normalized.bytes);
    return {
      status: 'collected',
      file,
      sourcePage,
      sourceUrl: image.url,
      checkedAt: new Date().toISOString().slice(0, 10),
      kind: 'official-site-icon',
      ...([
        'brainworx',
        'meldaproduction',
        'kazrog',
        'audio-assault',
        '8dio',
        'musiclab',
        'aom',
      ].includes(brand.id)
        ? { background: 'dark' }
        : {}),
    };
  }
  if (!brand.website) throw new Error('Official website not verified');
  if (new URL(brand.website).hostname.endsWith('patreon.com'))
    throw new Error('Hosted profile: platform favicon is not a vendor logo');
  const candidates = [];
  let pageUrl = brand.website;
  let pageError = '';
  try {
    const page = await download(brand.website, 2 * 1024 * 1024);
    pageUrl = page.url;
    const originalHost = new URL(brand.website).hostname.replace(/^www\./, '');
    const finalHost = new URL(pageUrl).hostname.replace(/^www\./, '');
    if (originalHost !== finalHost)
      throw new Error(`Cross-domain redirect requires review: ${finalHost}`);
    const html = page.bytes.toString('utf8');
    if (
      /domain (?:is )?for sale|buy this domain|sedo domain parking|just a moment\.\.\./i.test(
        html.slice(0, 20000),
      )
    )
      throw new Error('Website challenge or parked domain');
    for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
      const a = attrs(tag);
      if (
        !a.href ||
        !a.rel ||
        !/(?:^|\s)(?:icon|apple-touch-icon)(?:\s|$)/i.test(a.rel)
      )
        continue;
      const url = safeUrl(a.href, pageUrl);
      if (!url || generic.test(url)) continue;
      const size = Number(a.sizes?.match(/(\d+)x/)?.[1] ?? 0);
      candidates.push({
        url,
        score: /apple-touch/i.test(a.rel)
          ? 100
          : a.type === 'image/svg+xml'
            ? 85
            : size >= 64
              ? 90
              : size >= 32
                ? 70
                : 60,
      });
    }
    for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
      const a = attrs(tag);
      if (!/logo/i.test(`${a.alt ?? ''} ${a.class ?? ''} ${a.src ?? ''}`))
        continue;
      const url = safeUrl(a.src ?? a['data-src'], pageUrl);
      if (url && !generic.test(url)) candidates.push({ url, score: 30 });
    }
  } catch (error) {
    pageError = error.message;
    if (/Cross-domain|parked/.test(pageError)) throw error;
  }
  for (const name of [
    '/apple-touch-icon.png',
    '/favicon.svg',
    '/favicon.ico',
    '/favicon.png',
  ])
    candidates.push({ url: new URL(name, brand.website).href, score: 10 });
  const visited = new Set();
  const failures = [];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (visited.has(candidate.url)) continue;
    visited.add(candidate.url);
    if (visited.size > 5) break;
    try {
      const image = await download(candidate.url, 1024 * 1024, 6000);
      const normalized = await normalize(image.bytes, brand.id);
      const file = `${brand.id}.${normalized.extension}`;
      await fs.writeFile(path.join(assets, file), normalized.bytes);
      return {
        status: 'collected',
        file,
        sourcePage: pageUrl,
        sourceUrl: image.url,
        checkedAt: new Date().toISOString().slice(0, 10),
        kind: 'official-site-icon',
      };
    } catch (error) {
      failures.push(error.message);
    }
  }
  throw new Error(
    [pageError, ...new Set(failures)]
      .filter(Boolean)
      .join('; ')
      .slice(0, 240) || 'No supported official image found',
  );
}

let completed = 0;
const work = catalog.brands.filter(
  (brand) =>
    manifest.icons[brand.id]?.kind !== 'local-bundle-artwork' &&
    (!only || only.includes(brand.id)) &&
    (retry || manifest.icons[brand.id]?.status !== 'collected'),
);
let next = 0;
try {
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (;;) {
        const brand = work[next++];
        if (!brand) return;
        try {
          manifest.icons[brand.id] = await collect(brand);
        } catch (error) {
          manifest.icons[brand.id] = {
            status: 'unavailable',
            sourcePage: brand.website,
            checkedAt: new Date().toISOString().slice(0, 10),
            reason: error.message,
          };
        }
        completed++;
        console.log(
          `[${completed}/${work.length}] ${brand.name}: ${manifest.icons[brand.id].status}${manifest.icons[brand.id].reason ? ` (${manifest.icons[brand.id].reason})` : ''}`,
        );
      }
    }),
  );
  manifest.icons = Object.fromEntries(
    catalog.brands
      .map((brand) => [brand.id, manifest.icons[brand.id]])
      .filter(([, value]) => value),
  );
  for (const [id, image] of Object.entries(manifest.icons)) {
    if (image.status === 'collected' && darkArtwork.has(id))
      image.background = 'dark';
  }
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  // Remove obsolete *generated brand images* only, not arbitrary local files.
  const expected = new Set(
    Object.values(manifest.icons)
      .map((image) => image.file)
      .filter(Boolean),
  );
  for (const file of await fs.readdir(assets)) {
    const id = file.replace(/\.(?:png|svg)$/, '');
    if (
      /\.(?:png|svg)$/.test(file) &&
      catalog.brands.some((brand) => brand.id === id) &&
      !expected.has(file)
    )
      await fs.unlink(path.join(assets, file));
  }
  console.log(
    JSON.stringify({
      catalog: catalog.brands.length,
      collected: Object.values(manifest.icons).filter(
        (icon) => icon.status === 'collected',
      ).length,
      unavailable: Object.values(manifest.icons).filter(
        (icon) => icon.status === 'unavailable',
      ).length,
    }),
  );
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
