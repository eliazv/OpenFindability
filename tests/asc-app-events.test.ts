import assert from "node:assert/strict";
import test from "node:test";
import { pngInfo } from "../scripts/asc-app-events";

function png(width: number, height: number, colorType: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a", "hex").copy(b, 0);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[24] = 8;
  b[25] = colorType;
  return b;
}

test("event media PNG header gives size and alpha", () => {
  assert.deepEqual(pngInfo(png(1920, 1080, 2)), { width: 1920, height: 1080, alpha: false });
  assert.equal(pngInfo(png(1080, 1920, 6)).alpha, true);
  assert.equal(pngInfo(png(1080, 1920, 4)).alpha, true);
  assert.throws(() => pngInfo(Buffer.from("not a png at all, definitely not")), /PNG/);
});
