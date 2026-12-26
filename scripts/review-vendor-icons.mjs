// Local, offline contact sheet for human review; no application/runtime network.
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
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );
const cards = await Promise.all(
  catalog.brands.map(async (brand) => {
    const item = manifest.icons[brand.id];
    const bytes = item.file
      ? await fs.readFile(path.join(root, 'src/assets/vendors', item.file))
      : null;
    const image = bytes
      ? `<img src="data:image/${item.file.endsWith('.svg') ? 'svg+xml' : 'png'};base64,${bytes.toString('base64')}" alt="${escape(brand.name)}" />`
      : '<span>Not available</span>';
    return `<article data-vendor="${brand.id}"><div class="art ${item.background === 'dark' ? 'dark' : ''}">${image}</div><b>${escape(brand.name)}</b><small>${escape(item.status)}</small><p>${escape(item.reason ?? (item.kind === 'local-bundle-artwork' ? 'Verified local bundle resource' : new URL(item.sourceUrl).hostname))}</p></article>`;
  }),
);
const html = `<!doctype html><meta charset="utf-8"><title>Vendor artwork review</title><style>body{font:12px system-ui;background:#f5f4ef;padding:20px}main{display:grid;grid-template-columns:repeat(10,1fr);gap:10px}article{padding:10px;background:white;border:1px solid #ddd;min-width:0}.art{height:75px;display:grid;place-items:center;margin-bottom:8px}.art img{max-width:90px;max-height:70px}.dark{background:#282b2d}small{display:block;color:#777;margin-top:3px}p{font-size:9px;overflow-wrap:anywhere;color:#777;margin-bottom:0}b{font-size:11px}</style><h1>${catalog.brands.length} brands — ${catalog.brands.filter((b) => manifest.icons[b.id].status === 'collected').length} local icons</h1><main>${cards.join('')}</main>`;
const output = path.join(root, '.vite/vendor-icons-review.html');
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, html);
console.log(output);
