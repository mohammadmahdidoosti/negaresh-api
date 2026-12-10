import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanErrorCode } from '../src/lib/content/errorCodes.ts';

test('error code: cleans a row and keeps reviewed_at only when it is a Gregorian date', () => {
  const ok = cleanErrorCode({ device: 'boiler', brand: 'butane', code: 'E01', title: 'عدم تشکیل شعله', aliases: 'e1، e 01', danger: 'بله', needs_tech: 'گاهی', reviewed_at: '2026-12-11' });
  assert.equal(ok.item.anchor, 'e01');
  assert.deepEqual(ok.item.aliases, ['e1', 'e 01']);
  assert.equal(ok.item.danger, true);
  assert.equal(ok.item.reviewed_at, '2026-12-11');
  assert.ok(cleanErrorCode({ device: 'boiler', brand: 'butane', code: 'E01', title: 'x', reviewed_at: '1405/09/20' }).error);
  assert.ok(cleanErrorCode({ device: 'Boiler', brand: 'butane', code: 'E01', title: 'x' }).error);
  assert.equal(cleanErrorCode({ device: 'boiler', brand: 'butane', code: 'چراغ قرمز ثابت', title: 'x', anchor: 'led-red' }).item.anchor, 'led-red');
});

test('error code: hyphenated brand slug, popular and article pass through', () => {
  const r = cleanErrorCode({ device: 'boiler', brand: 'iran-radiator', code: 'E1', title: 'افت فشار', popular: '12', article: 744001 });
  assert.equal(r.item.brand, 'iran-radiator');
  assert.equal(r.item.popular, 12);
  assert.equal(r.item.article, 744001);
  assert.equal(r.item.meaning, 'افت فشار');
});
