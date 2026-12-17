import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneCopy } from '../apps/web/scripts/public-phone-copy.mjs';

test('CMS text, accessible labels and templates use 8 while dialing, schema and masks stay intact', () => {
  const script = '<script type="application/ld+json">{"telephone":"+78005557244"}</script>';
  const mask = '<input placeholder="+7 (___) ___-__-__">';
  const html = '<a href="tel:+78005557244" aria-label="Звонок +78005557244">+7 (800) 555-72-44</a>'
    + '<template>Помощь 7-800-250-77-77, +7 900 000 00 00, 178005557244, +780055572440</template>';
  const result = phoneCopy(html + script + mask);
  assert.equal(result, '<a href="tel:+78005557244" aria-label="Звонок 88005557244">8 (800) 555-72-44</a>'
    + '<template>Помощь 8-800-250-77-77, +7 900 000 00 00, 178005557244, +780055572440</template>' + script + mask);
  assert.equal(phoneCopy(result), result);
});

test('formats only human-readable meta values, preserving URLs', () => {
  const url = '<meta property="og:url" content="https://example.org/+78005557244">';
  for (const attr of ['name="description"', 'property="og:title"', 'property="og:description"', 'name="twitter:description"']) {
    const tag = '<meta ' + attr + ' content="Звоните +7 (800) 555-72-44">';
    assert.equal(phoneCopy(tag + url), tag.replace('+7', '8') + url);
  }
});
