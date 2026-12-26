// Checks on the built files: every local reference resolves, and what the first
// page loads stays within its size budgets.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BASE = '/twc/';
const SITE = 'https://randyharrogates.github.io/twc/';

async function references(dist, attributes = 'src|href|content') {
  const html = await readFile(join(dist, 'index.html'), 'utf8');
  const found = [...html.matchAll(new RegExp(`(?:${attributes})="([^"]+)"`, 'g'))].map((m) => m[1]);
  return found
    .map((ref) => (ref.startsWith(SITE) ? BASE + ref.slice(SITE.length) : ref))
    .filter((ref) => ref.startsWith('/') && ref !== BASE)
    .map((ref) => ({ ref, path: join(dist, ref.startsWith(BASE) ? ref.slice(BASE.length) : ref), local: ref.startsWith(BASE) }));
}

export async function checkReferences(dist) {
  const broken = (await references(dist)).filter((r) => !r.local || !existsSync(r.path));
  if (broken.length) throw new Error(`broken links in index.html: ${broken.map((r) => r.ref).join(', ')}`);
}

export async function checkFirstLoad(dist, budgets) {
  const files = new Set([join(dist, 'index.html')]);
  // `content` holds the social preview image, which opening the page does not load.
  for (const { path } of await references(dist, 'src|href')) if (existsSync(path)) files.add(path);
  const sizes = { jsBytes: 0, jsGzipBytes: 0, cssBytes: 0, cssGzipBytes: 0, htmlBytes: 0, imageBytes: 0 };
  for (const file of files) {
    const body = await readFile(file);
    const kind = file.split('.').pop();
    if (kind === 'js' || kind === 'css') {
      sizes[`${kind}Bytes`] += body.length;
      sizes[`${kind}GzipBytes`] += gzipSync(body).length;
    } else if (kind === 'html') sizes.htmlBytes += body.length;
    else if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'ico'].includes(kind)) sizes.imageBytes += body.length;
    else throw new Error(`first load has a file of a kind with no budget: ${file}`);
  }
  console.log(`        sizes: ${Object.entries(sizes).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  const over = Object.entries(sizes)
    .filter(([name, size]) => !(size <= budgets[name]))
    .map(([name, size]) => `${name} is ${size}, budget ${budgets[name]}`);
  if (over.length) throw new Error(`first load grew past its budget: ${over.join('; ')}`);
}
