/** The long side of a picture that goes to golem. A larger one is shrunk in the browser before it is uploaded. */
export const MAX_SIDE = 1568;
/** A PNG at or under this stays a PNG after it is re-encoded; a larger one (a photo, mostly) becomes a JPEG. */
const KEEP_PNG_BYTES = 1_000_000;
const JPEG_QUALITY = 0.85;

export type Prepared = {
  bytes: Uint8Array;
  name: string;
  width: number;
  height: number;
  /** An object URL for the small preview in the chip, or null where the browser cannot make one. */
  preview: string | null;
};

/** The size a picture of `width` × `height` gets: the same shape, the long side at most `max`. */
export function fitSize(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max) return { width, height };
  const scale = max / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Whether a dropped or pasted file is a picture, going by its type. */
export function isPicture(file: File): boolean {
  return file.type.startsWith("image/");
}

function withExtension(name: string, extension: string): string {
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.${extension}`;
}

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, JPEG_QUALITY));
}

/**
 * Reads a picture, shrinks it to `MAX_SIDE` on the long side and encodes it again: a small PNG stays a PNG,
 * everything else becomes a JPEG. Drawing it onto a canvas drops what the file carried besides the pixels,
 * such as the location. Rejects with a short reason when the browser cannot read it.
 */
export async function preparePicture(file: File): Promise<Prepared> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("not a picture golem can read");
  }
  try {
    const { width, height } = fitSize(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("not a picture golem can read");
    let blob: Blob | null = null;
    let extension = "jpg";
    if (file.type === "image/png") {
      context.drawImage(bitmap, 0, 0, width, height);
      const png = await encode(canvas, "image/png");
      if (png !== null && png.size <= KEEP_PNG_BYTES) {
        blob = png;
        extension = "png";
      }
    }
    if (blob === null) {
      // A JPEG has no transparency: paint white under the picture first.
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = "white";
      context.fillRect(0, 0, width, height);
      context.globalCompositeOperation = "source-over";
      context.drawImage(bitmap, 0, 0, width, height);
      blob = await encode(canvas, "image/jpeg");
    }
    if (blob === null) throw new Error("not a picture golem can read");
    const preview = typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : null;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), name: withExtension(file.name === "" ? "image" : file.name, extension), width, height, preview };
  } finally {
    bitmap.close();
  }
}
