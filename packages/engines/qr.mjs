// AV-13.2 the QR code printed on a lot slip. Pure: it turns a short string into a grid of dark
// and light squares and nothing else — no canvas, no network, no library.
//
// One fixed shape, chosen and not configurable: QR Model 2, **version 2, error correction L,
// byte mode, mask 0**. That is a 25 x 25 grid holding up to 32 ASCII characters, which a lot ID
// comfortably fits. Fixing the version keeps this file to the few hundred bytes of table that
// one version needs instead of the whole standard, and keeps every printed slip the same size on
// the page. If a lot ID ever has to carry more than 32 characters, this becomes a real encoder
// rather than a bigger constant.
//
// What goes in the code is the **lot ID alone** — not a URL, not JSON, not the plant or the
// revision. A scanner on the floor is pointed at a lot, and the answer it gives is which lot it
// is; everything else about that lot is already on the slip in print, and in the database behind
// the operator's screen. A code carrying a link would also be a code that leaves the building.

// Version 2-L: 44 codewords in one block -- 34 of data, 10 of error correction.
const DATA_CODEWORDS = 34;
const ECC_CODEWORDS = 10;
const SIZE = 25;
// Mode 0100 is byte mode; version 2 spends 8 bits on the character count.
const MODE_BYTE = 0b0100;
const COUNT_BITS = 8;
export const MAX_CHARACTERS = Math.floor((DATA_CODEWORDS * 8 - (4 + COUNT_BITS)) / 8);

// A lot ID that cannot be printed is refused by name, because the planner can still rename the
// order. Non-ASCII is refused rather than encoded: byte mode would carry the bytes, but what a
// hand scanner then shows the operator depends on the scanner's own character set, and a lot ID
// that reads differently on the slip and on the screen is worse than no code at all.
export function qrProblem(value) {
  const text = String(value ?? '');
  if (!text) return 'A lot slip needs a lot ID to print its code.';
  if (text.length > MAX_CHARACTERS)
    return `A lot ID must be at most ${MAX_CHARACTERS} characters to fit the printed code; this one is ${text.length}.`;
  for (const character of text)
    if (character.charCodeAt(0) > 127)
      return 'A lot ID must be plain ASCII to print a code a hand scanner reads the same way.';
  return '';
}

// ---------- Galois field GF(256), the arithmetic Reed-Solomon is defined over ----------

// Multiplication modulo the QR standard's polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D, whose low
// byte is 285). Written out rather than table-driven: ten codewords of parity is little enough
// work that a pair of lookup tables would cost more to read than it saves to run.
function times(a, b) {
  let product = 0;
  for (let bit = 7; bit >= 0; bit -= 1) {
    product = (product << 1) ^ (product & 0x80 ? 285 : 0);
    if ((b >>> bit) & 1) product ^= a;
  }
  return product & 0xff;
}

// The generator polynomial for `count` parity codewords: (x - 2^0)(x - 2^1)...(x - 2^(count-1)).
function generator(count) {
  let poly = [1];
  let root = 1;
  for (let i = 0; i < count; i += 1) {
    const next = Array(poly.length + 1).fill(0);
    poly.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= times(coefficient, root);
    });
    poly = next;
    root = times(root, 2);
  }
  return poly;
}

function parityOf(data) {
  const poly = generator(ECC_CODEWORDS);
  const parity = Array(ECC_CODEWORDS).fill(0);
  for (const codeword of data) {
    const factor = codeword ^ parity.shift();
    parity.push(0);
    for (let i = 0; i < ECC_CODEWORDS; i += 1) parity[i] ^= times(poly[i + 1], factor);
  }
  return parity;
}

// ---------- The message ----------

export function qrCodewords(value) {
  const problem = qrProblem(value);
  if (problem) throw Error(problem);
  const text = String(value);
  const bits = [];
  const put = (number, width) => {
    for (let i = width - 1; i >= 0; i -= 1) bits.push((number >>> i) & 1);
  };
  put(MODE_BYTE, 4);
  put(text.length, COUNT_BITS);
  for (const character of text) put(character.charCodeAt(0), 8);
  // A terminator of up to four zero bits, then zeros to the next byte boundary.
  put(0, Math.min(4, DATA_CODEWORDS * 8 - bits.length));
  while (bits.length % 8) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8)
    data.push(bits.slice(i, i + 8).reduce((n, bit) => n * 2 + bit, 0));
  // The standard's pad bytes, alternating and always starting with 0xEC. A decoder stops at the
  // character count and never reads these, so getting the order wrong still decodes -- which is
  // exactly why it is worth getting right here rather than discovering it on a scanner that is
  // stricter than the one we tested with.
  const message = data.length;
  while (data.length < DATA_CODEWORDS) data.push((data.length - message) % 2 ? 0x11 : 0xec);
  return data.concat(parityOf(data));
}

// ---------- The grid ----------

// Version 2 carries one alignment pattern, centred at (18, 18).
const ALIGNMENT_CENTRE = 18;

function reserve(grid) {
  // Three finder patterns with their one-module separators.
  for (const [left, top] of [
    [0, 0],
    [SIZE - 7, 0],
    [0, SIZE - 7],
  ])
    for (let dy = -1; dy <= 7; dy += 1)
      for (let dx = -1; dx <= 7; dx += 1) {
        const x = left + dx;
        const y = top + dy;
        if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) continue;
        const onRing = dx === 0 || dx === 6 || dy === 0 || dy === 6;
        const inCore = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
        const inside = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        grid[y][x] = inside && (onRing || inCore) ? 1 : 0;
      }
  // The timing patterns: alternating modules along row 6 and column 6.
  for (let i = 8; i < SIZE - 8; i += 1) {
    grid[6][i] = i % 2 === 0 ? 1 : 0;
    grid[i][6] = i % 2 === 0 ? 1 : 0;
  }
  // The alignment pattern: a 5 x 5 square whose middle ring is light.
  for (let dy = -2; dy <= 2; dy += 1)
    for (let dx = -2; dx <= 2; dx += 1)
      grid[ALIGNMENT_CENTRE + dy][ALIGNMENT_CENTRE + dx] =
        Math.max(Math.abs(dx), Math.abs(dy)) === 1 ? 0 : 1;
}

// Format information: five bits saying "level L, mask 0", ten bits of BCH parity, the whole
// fifteen XORed with the standard's 0x5412 so that an all-zero format is not a valid one.
function formatBits() {
  const message = 0b01000;
  let remainder = message << 10;
  for (let bit = 14; bit >= 10; bit -= 1)
    if ((remainder >>> bit) & 1) remainder ^= 0x537 << (bit - 10);
  return ((message << 10) | remainder) ^ 0x5412;
}

function placeFormat(grid) {
  const format = formatBits();
  for (let i = 0; i < 15; i += 1) {
    const bit = (format >>> i) & 1;
    // The copy beside the top-left finder, running down column 8 and along row 8.
    if (i < 6) grid[i][8] = bit;
    else if (i < 8) grid[i + 1][8] = bit;
    else grid[SIZE - 15 + i][8] = bit;
    // The second copy, split between the top-right and bottom-left finders.
    if (i < 8) grid[8][SIZE - i - 1] = bit;
    else if (i === 8) grid[8][7] = bit;
    else grid[8][14 - i] = bit;
  }
  // The dark module, which is always set and belongs to no pattern.
  grid[SIZE - 8][8] = 1;
}

// The payload walks the grid in two-module columns, upwards then downwards, skipping column 6
// (the vertical timing pattern) and every module already spoken for. Mask 0 inverts a module
// whenever row + column is even, which is what stops a code of mostly zeros from printing as a
// large blank area no scanner can lock on to.
function placePayload(grid, codewords) {
  const payload = [];
  for (const codeword of codewords)
    for (let bit = 7; bit >= 0; bit -= 1) payload.push((codeword >>> bit) & 1);

  let at = 0;
  let upward = true;
  for (let column = SIZE - 1; column > 0; column -= 2) {
    if (column === 6) column -= 1;
    for (let step = 0; step < SIZE; step += 1) {
      const y = upward ? SIZE - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const x = column - dx;
        if (grid[y][x] !== null) continue;
        grid[y][x] = (payload[at] ?? 0) ^ ((y + x) % 2 === 0 ? 1 : 0);
        at += 1;
      }
    }
    upward = !upward;
  }
}

// The finished code: `SIZE` rows of `SIZE` modules, 1 dark and 0 light.
export function qrMatrix(value) {
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  reserve(grid);
  placeFormat(grid);
  placePayload(grid, qrCodewords(value));
  return grid;
}

// ---------- Printing ----------

// Four light modules on every side. The standard calls this the quiet zone and a scanner needs
// it; a slip that packs the code tight against a cut line reads as damaged.
export const QUIET_ZONE = 4;

export function qrViewBox(quiet = QUIET_ZONE) {
  return SIZE + quiet * 2;
}

// One SVG path covering every dark module, as a string of one-unit squares. Kept here rather
// than in the screen because it is arithmetic over the grid, and a screen that did its own
// arithmetic over a QR code would be a second place for the code to go wrong.
export function qrPath(matrix, quiet = QUIET_ZONE) {
  let path = '';
  matrix.forEach((row, y) =>
    row.forEach((module, x) => {
      if (module) path += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }),
  );
  return path;
}
