/**
 * Profile pictures.
 *
 * A picture is one small square image in the public `avatars` bucket, at
 * `<user id>/avatar-<time>.webp`, and its public address is kept on the
 * account itself (`user_metadata.avatar_url`) beside the name. A new file name
 * each time means a changed picture is never served from a stale cache.
 *
 * The browser shrinks the picture before it is sent, so what is stored is
 * always a 256 px square a few kilobytes big, whatever the person picked.
 */

export const AVATAR_BUCKET = "avatars";
export const AVATAR_SIZE = 256;
/** What a person may pick. The bucket's own limit is the backstop. */
export const AVATAR_MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const AVATAR_ACCEPT = "image/jpeg,image/png,image/webp";
const ACCEPTED_TYPES = AVATAR_ACCEPT.split(",");

export type AvatarCheck = { ok: true } | { ok: false; message: string };

/** The checks that need no image decoding, so they can be tested without a browser. */
export function checkAvatarFile(file: { type: string; size: number }): AvatarCheck {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    return { ok: false, message: "Choose a JPEG, PNG or WebP picture." };
  }
  if (file.size <= 0) return { ok: false, message: "That file is empty." };
  if (file.size > AVATAR_MAX_INPUT_BYTES) {
    return { ok: false, message: "That picture is over 8 MB. Choose a smaller one." };
  }
  return { ok: true };
}

/** The object path for a person's new picture. `type` is what the browser produced. */
export function avatarPath(userId: string, type: string = "image/webp", now: number = Date.now()): string {
  const extension = type === "image/png" ? "png" : type === "image/jpeg" ? "jpg" : "webp";
  return `${userId}/avatar-${now}.${extension}`;
}

/**
 * The picture address held on the account, or null. It is the user's own
 * metadata, which they can edit, so only an address in this project's public
 * `avatars` bucket is used: a made-up one can never make the app load, or
 * report to, anything else. (Where the project address is not known, as in an
 * offline check, any https address is allowed.)
 */
export function readAvatarUrl(
  metadata: Record<string, unknown> | null | undefined,
  projectUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  const value = metadata?.avatar_url;
  if (typeof value !== "string" || !value.startsWith("https://")) return null;
  if (!projectUrl) return value;
  const prefix = `${projectUrl.replace(/\/+$/, "")}/storage/v1/object/public/${AVATAR_BUCKET}/`;
  return value.startsWith(prefix) ? value : null;
}

/** The storage path behind a public address, so an old picture can be removed. */
export function avatarPathFromUrl(url: string | null): string | null {
  if (!url) return null;
  const marker = `/object/public/${AVATAR_BUCKET}/`;
  const at = url.indexOf(marker);
  if (at === -1) return null;
  return decodeURIComponent(url.slice(at + marker.length).split("?")[0]);
}

/** Cut the picture to a centred square and shrink it. Browser only. */
export async function squareAvatarBlob(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot prepare the picture.");
    context.imageSmoothingQuality = "high";
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      AVATAR_SIZE,
      AVATAR_SIZE,
    );
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.86));
    if (!blob) throw new Error("This browser cannot prepare the picture.");
    return blob;
  } finally {
    bitmap.close();
  }
}
