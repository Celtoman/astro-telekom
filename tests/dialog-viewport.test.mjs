import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dialogViewport, scrollCorrection } from '../apps/web/src/lib/dialog-viewport.mjs';

test('public layout requests content resizing when the on-screen keyboard opens', async () => {
  const layout = await readFile(new URL('../apps/web/src/layouts/BaseLayout.astro', import.meta.url), 'utf8');
  const tags = layout.match(/<meta\b[^>]*\bname="viewport"[^>]*>/gi) ?? [];
  assert.equal(tags.length, 1);
  const directives = tags[0].match(/content="([^"]+)"/)?.[1].split(/\s*,\s*/);
  assert.ok(directives?.includes('width=device-width'));
  assert.ok(directives.includes('interactive-widget=resizes-content'));
});

test('visual viewport is used once, including browser pan and fractional positions', () => {
  assert.deepEqual(dialogViewport({height:323,offsetTop:56},690), {top:56,height:323,bottom:311});
  assert.deepEqual(dialogViewport({height:358,offsetTop:0},690), {top:0,height:358,bottom:332});
  assert.deepEqual(dialogViewport({height:690,offsetTop:0},690), {top:0,height:690,bottom:0});
  assert.deepEqual(dialogViewport({height:200.5,offsetTop:20.5,scale:2},690), {top:20.5,height:200.5,bottom:469});
  assert.equal(dialogViewport(undefined,690),null);
  assert.equal(dialogViewport({height:0},690),null);
});
test('correct only clipped fields and leave a visible group stationary', () => {
  assert.equal(scrollCorrection(104,303,125,287),0);
  assert.equal(scrollCorrection(104,303,179,340),45);
  assert.equal(scrollCorrection(104,303,72,194),-40);
  assert.equal(scrollCorrection(104,303,130,390),0);
});
