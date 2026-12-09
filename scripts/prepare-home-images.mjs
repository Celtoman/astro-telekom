import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
  ['/images/movix/v1/hero.webp', [360, 540, 700], false],
  ['/images/movix/v1/ultra-hd.webp', [400, 640, 900], false],
  ['/images/movix/v1/about-devices.webp', [420, 720, 1080], false],
  ['/images/movix/v1/about-films.webp', [420, 720, 1080], false],
  ['/images/official-site/v1/hero-16c4c3a2c8d854e0.png', [480, 720, 1200, 1448], false],
  ['/images/official-site/v1/overview-c5da044f96e4e279.png', [720, 1581], true],
  ['/images/support/v1/introduction-3928f4daecce4a9d1ce95787.png', [340, 640, 1020, 1168], true],
  ['/images/support/v1/callbackform-5d45af31654b989b701622b9.png', [768, 1554], true],
  ['/images/support/v1/social-069c4ed1610673e35a9d7fbb.png', [360, 640, 921], true],
  ['/images/support/v1/business-734271a567ea7bc8a3fd98df.png', [420, 840, 1053], true],
  ['/images/account/v1/capabilities-overview-1e6afb354b5163bd.png', [360, 640, 960, 1520], true],
  ['/images/account/v1/interface-dashboard-f6a48fbd3d7e55aa.png', [360, 720, 1080, 1509], true],
  ['/images/routers/v1/delivery.webp', [420, 720, 1080], false],
  ['/images/routers/v1/mesh.webp', [420, 720, 1080], false],
];
const manifest = {};
for (const [source, widths, lossless] of inputs) {
  const original = await readFile(path.join(publicRoot, source));
  const filename = path.parse(source).name;
  const group = source.split('/')[2];
  const stem = source.includes('/v1/') ? group + '-' + filename : filename;
  let byteLimit = original.length;
  const variants = [];
  for (const width of [...widths].reverse()) {
    const { data, info } = await sharp(original).resize({ width, withoutEnlargement: true })
      .webp({ lossless, quality: 94, alphaQuality: 100, effort: 5 }).toBuffer({ resolveWithObject: true });
    // The full-size original remains available. A smaller candidate should save bytes.
    // Keep the accepted home assets and their URLs byte-for-byte, including the lossless logos.
    if (source.includes('/v1/') && data.length >= byteLimit) continue;
    byteLimit = data.length;
    const name = stem + '-' + info.width + '.webp';
    await writeFile(path.join(destination, name), data);
    variants.unshift({ src: '/images/home-variants/' + name, width: info.width, height: info.height });
  }
  if (variants.length) manifest[source] = variants;
}
await writeFile(path.join(root, 'apps/web/src/data/home-image-variants.json'), JSON.stringify(manifest, null, 2) + '\n');
