import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const sharp = createRequire(path.join(root, 'apps/api/package.json'))('sharp');
const publicRoot = path.join(root, 'apps/web/public');
const destination = path.join(publicRoot, 'images/home-variants');
await mkdir(destination, { recursive: true });
const inputs = [
  ['/images/figma/domru-logo.png', [112, 224, 336, 448], true],
  ['/images/figma/home-hero.png', [480, 720, 1080, 1448], false],
  ['/images/general-home/movix-devices.png', [360, 720, 1080, 1586], false],
  ['/images/general-home/address-house.png', [320, 640, 960], false],
  ['/images/general-home/cinema-kinopoisk.png', [88, 176, 264], true],
  ['/images/general-home/cinema-start.png', [88, 176, 264], true],
];
const manifest = {};
for (const [source, widths, lossless] of inputs) {
  manifest[source] = [];
  for (const width of widths) {
    const name = path.basename(source, '.png') + '-' + width + '.webp';
    const result = await sharp(path.join(publicRoot, source)).resize({ width, withoutEnlargement: true })
      .webp({ lossless, quality: 94, alphaQuality: 100, effort: 5 }).toFile(path.join(destination, name));
    manifest[source].push({ src: '/images/home-variants/' + name, width: result.width, height: result.height });
  }
}
await writeFile(path.join(root, 'apps/web/src/data/home-image-variants.json'), JSON.stringify(manifest, null, 2) + '\n');
