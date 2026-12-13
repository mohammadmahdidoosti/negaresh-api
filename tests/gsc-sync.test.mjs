import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const jiti = createJiti(import.meta.url, { tryNative: false, alias: { '@': new URL('../src', import.meta.url).pathname } });
test('gsc sync: parts of 500', async () => {
  const { splitParts } = await jiti.import('../src/lib/content/gscSync.ts');
  const p = splitParts(Array.from({ length: 1201 }, (_, i) => i), 500);
  assert.deepEqual(p.map(x => x.length), [500, 500, 201]);
  assert.equal(splitParts(Array.from({ length: 250 })).length, 3);
});
