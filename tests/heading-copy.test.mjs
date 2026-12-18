import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headingCopy } from '../apps/web/scripts/heading-copy.mjs';

test('binds short words across emphasis in H1 and leaves metadata, attributes, script and links intact', () => {
  const before = '<title>В Казани</title><script>const text = "<h1>В Казани</h1>"</script>';
  const after = '<p>В Казани</p><a href="/news">О сайте</a>';
  const html = before + '<h1 title="В Казани">ТВ и <span>интернет в</span> Казани от Дом.ру</h1>' + after;
  const result = headingCopy(html);
  assert.equal(result, before + '<h1 title="В Казани">ТВ и\u00a0<span>интернет в</span>\u00a0Казани от\u00a0Дом.ру</h1>' + after);
  assert.equal(headingCopy(result), result);
});

test('preserves words, punctuation, manual breaks and existing nonbreaking spaces', () => {
  assert.equal(headingCopy('<h1>В Уфе и в Казани: не найдено</h1>'), '<h1>В\u00a0Уфе и\u00a0в\u00a0Казани: не\u00a0найдено</h1>');
  const html = '<h1>Дом.ру в&nbsp;Уфе для\u00a0дома и<br>офиса</h1><h2>В городе</h2>';
  assert.equal(headingCopy(html), html);
});
