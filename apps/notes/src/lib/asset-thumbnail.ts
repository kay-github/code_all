import sharp from "sharp";
import { MAX_FILE_SIZE } from "@/lib/config";
import { canInlineAsset } from "@/lib/asset-response";

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_SIGNATURE = Buffer.from("ffd8ff", "hex");
const THUMBNAIL_LIMIT = 48;
// Only thumbnails sit in memory. The route still checks the space and asset on every request.
const thumbnails = new Map<string, Promise<Buffer | null>>();

export function canThumbnailAsset(mimeType: string, size: number) {
  return mimeType.startsWith("image/") && canInlineAsset(mimeType) && size <= MAX_FILE_SIZE;
}

function isRasterImage(bytes: Buffer) {
  const type = bytes.toString("ascii", 0, 4);
  return bytes.subarray(0, 8).equals(PNG_SIGNATURE)
    || bytes.subarray(0, 3).equals(JPEG_SIGNATURE)
    || (type === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
    || ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))
    || (bytes.toString("ascii", 4, 8) === "ftyp" && ["avif", "avis"].includes(bytes.toString("ascii", 8, 12)));
}

async function resizeThumbnail(bytes: Buffer) {
  if (bytes.length > MAX_FILE_SIZE || !isRasterImage(bytes)) return null;
  return sharp(bytes, { limitInputPixels: 64_000_000, failOn: "warning" })
    .autoOrient()
    .resize(640, 352, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 76 })
    .toBuffer();
}

export async function getAssetThumbnail(assetId: string, readOriginal: () => Promise<Buffer | null>) {
  const cached = thumbnails.get(assetId);
  if (cached) return cached;

  const thumbnail = (async () => {
    const original = await readOriginal();
    return original ? resizeThumbnail(original) : null;
  })().catch(() => null);
  thumbnails.set(assetId, thumbnail);
  if (thumbnails.size > THUMBNAIL_LIMIT) {
    const oldest = thumbnails.keys().next();
    if (!oldest.done) thumbnails.delete(oldest.value);
  }
  const result = await thumbnail;
  if (!result && thumbnails.get(assetId) === thumbnail) thumbnails.delete(assetId);
  return result;
}
