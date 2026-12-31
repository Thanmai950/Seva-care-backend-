import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qr, qrPath } from '../src/core/qr';

/** Reads the squares back the way a scanner does: walk the columns, undo the mask, take the length and the letters. */
function read(m: boolean[][]) {
  const n = m.length, bits: number[] = []; let up = true;
  const fixed = (r: number, c: number) => (r < 9 && c < 9) || (r < 9 && c > n - 9) || (r > n - 9 && c < 9) || r === 6 || c === 6 || (r > 15 && r < 21 && c > 15 && c < 21);
  for (let c = n - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let k = 0; k < n; k++) for (const x of [c, c - 1]) { const r = up ? n - 1 - k : k; if (!fixed(r, x)) bits.push(+(m[r][x] !== ((r + x) % 2 === 0))); }
    up = !up;
  }
  const take = (at: number, len: number) => bits.slice(at, at + len).reduce((a, b) => a * 2 + b, 0);
  assert.equal(take(0, 4), 4); return String.fromCharCode(...Array.from({ length: take(4, 8) }, (_, i) => take(12 + i * 8, 8)));
}
test('a hospital number, a token and a pass read back from their QR codes', () => {
  for (const x of ['H251105453', 'T-14', 'https://seva.example/7788']) assert.equal(read(qr(x)), x);
  assert.match(qrPath('H251105453'), /^M0 0h1v1h-1z/);
});
