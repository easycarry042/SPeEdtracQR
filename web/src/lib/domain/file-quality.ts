/**
 * Refuses a citizen's file that could never serve as a requirement: a tiny or
 * one-colour picture, an empty text file, or one that does not open. Runs after
 * the size, extension and signature checks, on the server only.
 */
const MIN_SHORT_SIDE = 400;
/** Spread of shades (0–255) below which a picture is one flat colour. */
const FLAT_SPREAD = 2;

const UNREADABLE = 'That file could not be opened. Please save it again, or attach a photo or PDF instead.';

export async function checkFileQuality(bytes: Uint8Array, filename: string): Promise<string | null> {
  const extension = (/\.([^.]+)$/.exec(filename)?.[1] ?? '').toLowerCase();

  if (['jpg', 'jpeg', 'png', 'webp'].includes(extension)) {
    try {
      const { default: sharp } = await import('sharp');
      const { width, height } = await sharp(bytes).metadata();

      if (Math.min(width ?? 0, height ?? 0) < MIN_SHORT_SIDE) {
        return `That picture is too small to read. Please use one at least ${MIN_SHORT_SIDE} pixels on its shorter side.`;
      }

      const { channels } = await sharp(bytes).flatten({ background: '#ffffff' }).stats();

      if (channels.every((channel) => channel.stdev < FLAT_SPREAD)) {
        return 'That picture looks blank. Please attach a clear photo or scan of the document.';
      }
    } catch {
      return UNREADABLE;
    }
  }

  if (extension === 'pdf') {
    try {
      const { PDFDocument } = await import('pdf-lib');
      const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });

      return pdf.getPageCount() > 0 ? null : UNREADABLE;
    } catch {
      return UNREADABLE;
    }
  }

  if (['txt', 'csv'].includes(extension) && new TextDecoder().decode(bytes).trim() === '') {
    return 'That file is empty. Please attach the document itself.';
  }

  // HEIC and office formats cannot be read here; staff still open every file.
  return null;
}
