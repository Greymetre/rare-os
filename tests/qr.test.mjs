import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  MAX_CHARACTERS,
  QUIET_ZONE,
  qrCodewords,
  qrMatrix,
  qrPath,
  qrProblem,
  qrViewBox,
} from '../packages/engines/qr.mjs';

// The whole point of these tests. `jsqr` is a third-party decoder that knows nothing about our
// encoder; it is the same library the Nilkamal demo keeps in its own tests. An encoder checked
// only by a decoder written beside it proves that the two agree, not that either is right — and
// what has to be right here is a hand scanner on a shop floor, which has read the standard and
// not our source.
const jsQR = createRequire(import.meta.url)('jsqr');

// Paint a matrix the way the slip does -- dark modules black, a quiet zone of light around it --
// and hand the pixels to the decoder. The scale is what a printed 31 mm code gives a camera.
function decode(text, scale = 4) {
  const matrix = qrMatrix(text);
  const modules = qrViewBox();
  const width = modules * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < width; y += 1)
    for (let x = 0; x < width; x += 1) {
      const row = Math.floor(y / scale) - QUIET_ZONE;
      const column = Math.floor(x / scale) - QUIET_ZONE;
      const dark =
        row >= 0 &&
        row < matrix.length &&
        column >= 0 &&
        column < matrix.length &&
        matrix[row][column] === 1;
      const at = (y * width + x) * 4;
      pixels[at] = pixels[at + 1] = pixels[at + 2] = dark ? 0 : 255;
    }
  return jsQR(pixels, width, width)?.data ?? null;
}

test('an independent decoder reads back exactly what was encoded', () => {
  for (const lotId of [
    'A',
    'WO1',
    'F917042-WO1',
    // Odd and even lengths both matter: they land the pad bytes on opposite parities, which is
    // where an encoder that starts the 0xEC / 0x11 alternation on the wrong one goes wrong.
    'ABCDE',
    'ABCDEF',
    // The shape AV-13.4 will print for the remaining half of a split lot.
    'F917042-WO1~R1',
    // Every printable ASCII character a lot ID can carry.
    'AZaz09-_./',
    // The maximum, exactly.
    'X'.repeat(MAX_CHARACTERS),
  ])
    assert.equal(decode(lotId), lotId, `decoder did not read back ${lotId}`);
});

test('the code is version 2: 25 modules square, every one of them decided', () => {
  const matrix = qrMatrix('F917042-WO1');
  assert.equal(matrix.length, 25);
  for (const row of matrix) {
    assert.equal(row.length, 25);
    for (const module of row) assert.ok(module === 0 || module === 1, 'a module was left unset');
  }
});

test('the fixed patterns a scanner locks on to are where the standard puts them', () => {
  const m = qrMatrix('F917042-WO1');
  // Three finder patterns: a dark 7x7 ring with a dark 3x3 core, at three corners.
  for (const [left, top] of [
    [0, 0],
    [18, 0],
    [0, 18],
  ]) {
    assert.equal(m[top][left], 1);
    assert.equal(m[top + 1][left + 1], 0, 'the light ring inside the finder');
    assert.equal(m[top + 3][left + 3], 1, 'the dark core of the finder');
  }
  // The timing patterns alternate along row 6 and column 6.
  for (let i = 8; i < 17; i += 1) {
    assert.equal(m[6][i], i % 2 === 0 ? 1 : 0);
    assert.equal(m[i][6], i % 2 === 0 ? 1 : 0);
  }
  // The alignment pattern, centred at (18, 18): dark centre, light ring, dark edge.
  assert.equal(m[18][18], 1);
  assert.equal(m[17][18], 0);
  assert.equal(m[16][18], 1);
  // The dark module, which is set in every QR code ever made and belongs to no pattern.
  assert.equal(m[17][8], 1);
});

test('version 2-L is 34 data codewords and 10 of error correction, whatever the message', () => {
  for (const text of ['A', 'F917042-WO1', 'X'.repeat(MAX_CHARACTERS)])
    assert.equal(qrCodewords(text).length, 44);
  // The pad bytes alternate and start with 0xEC, for a message of either parity.
  const short = qrCodewords('A');
  assert.deepEqual(short.slice(0, 3), [0b01000000 | 0, 0b00010100, 0b00010000]);
  assert.deepEqual(short.slice(3, 7), [0xec, 0x11, 0xec, 0x11]);
});

test('a lot ID that cannot be printed is refused by name, not encoded badly', () => {
  assert.match(qrProblem(''), /needs a lot ID/);
  assert.match(qrProblem('X'.repeat(MAX_CHARACTERS + 1)), /at most 32 characters.*is 33/);
  assert.match(qrProblem('LOT‑1'), /plain ASCII/); // a non-breaking hyphen, not a minus sign
  assert.equal(qrProblem('X'.repeat(MAX_CHARACTERS)), '');
  assert.throws(() => qrMatrix('X'.repeat(MAX_CHARACTERS + 1)), /at most 32 characters/);
});

test('the printed path covers every dark module and nothing else', () => {
  const matrix = qrMatrix('WO1');
  const path = qrPath(matrix);
  const squares = path.match(/M\d+ \d+h1v1h-1z/g) ?? [];
  assert.equal(squares.length, matrix.flat().filter((v) => v === 1).length);
  // The quiet zone is real: no square is drawn inside it, on any side.
  const box = qrViewBox();
  for (const square of squares) {
    const [x, y] = square.slice(1, -8).split(' ').map(Number);
    assert.ok(x >= QUIET_ZONE && y >= QUIET_ZONE, 'a module was drawn in the quiet zone');
    assert.ok(x < box - QUIET_ZONE && y < box - QUIET_ZONE, 'a module ran past the quiet zone');
  }
  assert.equal(box, 25 + QUIET_ZONE * 2);
});
