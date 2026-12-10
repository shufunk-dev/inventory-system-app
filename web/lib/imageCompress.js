/**
 * Client-side browser image compression helper.
 * Resizes large raster photos (max 1600px) and compresses them before upload
 * so server disk usage stays small, uploads are fast, and zero server CPU is spent.
 * Preserves the original filename stem (important for Quick Photo auto-naming).
 */

const COMPRESSIBLE_EXT_RE = /\.(jpe?g|png|webp|bmp)$/i;
const COMPRESSIBLE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/bmp',
]);

export async function compressImageFile(
  file,
  { maxDimension = 1600, quality = 0.85, skipBelowBytes = 250 * 1024 } = {}
) {
  if (!file || typeof document === 'undefined' || typeof Image === 'undefined') {
    return file;
  }

  const isCompressibleMime = file.type && COMPRESSIBLE_MIME_TYPES.has(file.type.toLowerCase());
  const isCompressibleExt = file.name && COMPRESSIBLE_EXT_RE.test(file.name);
  if (!isCompressibleMime && !isCompressibleExt) {
    return file;
  }

  if (file.size <= skipBelowBytes) {
    return file;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Image load failed'));
      image.src = objectUrl;
    });

    const srcWidth = img.naturalWidth || img.width;
    const srcHeight = img.naturalHeight || img.height;
    if (!srcWidth || !srcHeight) {
      return file;
    }

    const scale = Math.min(1, maxDimension / Math.max(srcWidth, srcHeight));
    const targetWidth = Math.max(1, Math.round(srcWidth * scale));
    const targetHeight = Math.max(1, Math.round(srcHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }

    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const lowerName = (file.name || '').toLowerCase();
    const keepAlpha = file.type === 'image/png' || file.type === 'image/webp' || lowerName.endsWith('.png') || lowerName.endsWith('.webp');
    const targetMime = keepAlpha ? 'image/webp' : 'image/jpeg';
    const targetExt = keepAlpha ? '.webp' : '.jpg';

    const blob = await new Promise((resolve) => {
      canvas.toBlob(resolve, targetMime, quality);
    });

    if (!blob || blob.size >= file.size) {
      return file;
    }

    const stem = file.name ? file.name.replace(/\.[^.]+$/, '') : 'photo';
    return new File([blob], `${stem}${targetExt}`, {
      type: targetMime,
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    // Gracefully fall back to original file if browser cannot decode
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
