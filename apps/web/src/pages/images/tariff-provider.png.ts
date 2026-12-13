import sharp from 'sharp';
import { resolve } from 'node:path';

// A deterministic fallback for snapshots published before the media slot existed.
export async function GET() {
  const png = await sharp(resolve('public/images/figma/domru-logo.png'))
    .resize(1200, 1200, { fit: 'contain', background: '#fff' })
    .flatten({ background: '#fff' }).png().toBuffer();
  return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } });
}
