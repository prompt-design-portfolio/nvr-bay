// A PMTiles v3 file's header (its first 127 bytes): whether its tiles are in
// tile-id order (clustered), how its directories and tiles are compressed
// (1 none, 2 gzip), tile type (4 WebP), zooms and bounds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
export function pmHeader(file) {
  const b = Buffer.alloc(127), fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 127, 0); fs.closeSync(fd);
  assert.equal(b.subarray(0, 7).toString(), 'PMTiles'); assert.equal(b[7], 3);
  return { clustered: b[96], internalCompression: b[97], tileCompression: b[98], tileType: b[99], minZoom: b[100], maxZoom: b[101],
    w: b.readInt32LE(102) / 1e7, s: b.readInt32LE(106) / 1e7, e: b.readInt32LE(110) / 1e7, n: b.readInt32LE(114) / 1e7 };
}
