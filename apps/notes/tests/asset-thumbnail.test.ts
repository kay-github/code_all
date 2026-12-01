import { expect, test } from "bun:test";
import sharp from "sharp";
import { canThumbnailAsset, getAssetThumbnail } from "../src/lib/asset-thumbnail";

test("existing raster assets return a small WebP and concurrent requests reuse the resize", async () => {
  const original = await sharp({
    create: { width: 1600, height: 900, channels: 3, background: "#446789" },
  }).png().toBuffer();
  let reads = 0;
  const read = async () => {
    reads += 1;
    return original;
  };
  const [first, second] = await Promise.all([
    getAssetThumbnail("concurrent-raster", read),
    getAssetThumbnail("concurrent-raster", read),
  ]);
  expect(reads).toBe(1);
  expect(first).toEqual(second);
  expect(first).not.toBeNull();
  const info = await sharp(first!).metadata();
  expect(info.format).toBe("webp");
  expect(info.width).toBeLessThanOrEqual(640);
  expect(info.height).toBeLessThanOrEqual(352);
  expect(first!.byteLength).toBeLessThan(original.byteLength);
});

test("active content has no thumbnail and an unsuccessful source read can be retried", async () => {
  expect(canThumbnailAsset("image/svg+xml", 100)).toBe(false);
  expect(canThumbnailAsset("video/mp4", 100)).toBe(false);
  expect(await getAssetThumbnail("retry-raster", async () => Buffer.from("<svg/>"))).toBeNull();
  const original = await sharp({
    create: { width: 20, height: 20, channels: 3, background: "#446789" },
  }).jpeg().toBuffer();
  expect(await getAssetThumbnail("retry-raster", async () => original)).not.toBeNull();
});
