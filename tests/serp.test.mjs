import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const jiti = createJiti(import.meta.url, { alias: { '@': new URL('../src', import.meta.url).pathname } });
test('serp: url normalisation and overlap', async () => {
  const { normUrl, overlap } = await jiti.import('../src/lib/content/serp.ts');
  assert.equal(normUrl('https://www.torob.com/browse/%DA%A9%D9%88%D9%84%D8%B1/'), 'torob.com/browse/کولر');
  const o = overlap(['a.com/x', 'b.com/y', 'c.com/z'], ['a.com/x', 'b.com/q']);
  assert.deepEqual(o, { urls: 1, domains: 2 });
});
