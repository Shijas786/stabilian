import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawingSize } from '../public/resolution.js';

test('phone drawings supersample above native resolution in both orientations', () => {
  for (const [w, h, dpr] of [[320, 568, 2], [390, 844, 3], [430, 932, 3], [412, 915, 4]]) {
    const [x, y] = drawingSize(w, h, dpr);
    assert.ok(x > w * dpr && y > h * dpr);
    assert.ok(x * y <= 6400000 && Math.max(x, y) <= 4096);
    assert.deepEqual(drawingSize(h, w, dpr), [y, x]);
    assert.deepEqual(drawingSize(w, h, dpr, true), [w * dpr, h * dpr]);
  }
  assert.deepEqual(drawingSize(1440, 900, 2), [2880, 1800]);
  assert.deepEqual(drawingSize(1440, 900, 2, true), [1800, 1125]);
});
