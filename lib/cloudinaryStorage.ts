import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  uploadPreset?: string;
}

/**
 * Parse CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@<cloud_name>
 * or individual CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET env vars.
 * Rejects masked placeholder secrets like '**********'.
 */
export function getCloudinaryConfig(): CloudinaryConfig | null {
  const rawUrl = (process.env.CLOUDINARY_URL || '').trim();
  let cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  let apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  let apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();
  const uploadPreset = (process.env.CLOUDINARY_UPLOAD_PRESET || '').trim() || undefined;

  if (rawUrl.startsWith('cloudinary://')) {
    const m = rawUrl.match(/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/);
    if (m) {
      apiKey = apiKey || m[1].trim();
      const candidateSecret = m[2].trim();
      if (!/^\*+$/.test(candidateSecret)) {
        apiSecret = apiSecret || candidateSecret;
      }
      cloudName = cloudName || m[3].trim();
    }
  }

  if (!cloudName) return null;
  if ((!apiKey || !apiSecret || /^\*+$/.test(apiSecret)) && !uploadPreset) {
    return null;
  }

  return { cloudName, apiKey, apiSecret, uploadPreset };
}

export interface ImageSaveResult {
  url: string;
  provider: 'cloudinary' | 'local';
  publicId?: string;
  localPath?: string;
}

/**
 * Upload a base64 dataUrl (or raw base64 image) to Cloudinary using zero extra transformations
 * (preserving the 25 monthly free-tier credits!), with automatic local disk fallback under
 * ml_customs/data/product_images so saving item images NEVER fails.
 */
export async function saveClearanceProductImage(
  dataUrl: string,
  options: {
    containerNo?: string;
    marka?: string;
    itemName?: string;
    rowIdx?: number;
  } = {},
): Promise<ImageSaveResult> {
  const cleanDataUrl = String(dataUrl || '').trim();
  if (!cleanDataUrl) {
    throw new Error('Empty image data');
  }
  if (/^https?:\/\//i.test(cleanDataUrl)) {
    return { url: cleanDataUrl, provider: 'cloudinary' };
  }

  const slugPart = (s: string | undefined, fallback: string, maxLen = 28) =>
    String(s || fallback)
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, maxLen) || fallback;

  const containerSlug = slugPart(options.containerNo, 'container', 32);
  const markaSlug = slugPart(options.marka, 'marka', 24);
  const itemSlug = slugPart(options.itemName, 'item', 28);
  const hash8 = crypto.createHash('sha1').update(cleanDataUrl).digest('hex').slice(0, 10);
  const rowTag = options.rowIdx !== undefined ? `r${options.rowIdx}_` : '';
  const publicBase = `${rowTag}${markaSlug}_${itemSlug}_${hash8}`;

  const cfg = getCloudinaryConfig();
  if (cfg) {
    try {
      const folder = `clearance_packing_lists/${containerSlug}`;
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const form = new FormData();
      form.append('file', cleanDataUrl);
      form.append('folder', folder);
      form.append('public_id', publicBase);

      if (cfg.apiSecret && cfg.apiKey) {
        // Signed REST upload: SHA-1 of sorted params + api_secret (no SDK bloat, zero extra transformation credits)
        const toSign = `folder=${folder}&overwrite=true&public_id=${publicBase}&timestamp=${timestamp}${cfg.apiSecret}`;
        const signature = crypto.createHash('sha1').update(toSign).digest('hex');
        form.append('overwrite', 'true');
        form.append('timestamp', timestamp);
        form.append('api_key', cfg.apiKey);
        form.append('signature', signature);
      } else if (cfg.uploadPreset) {
        form.append('upload_preset', cfg.uploadPreset);
      }

      const resp = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloudName}/image/upload`, {
        method: 'POST',
        body: form,
      });
      if (resp.ok) {
        const json: any = await resp.json();
        if (json?.secure_url) {
          return {
            url: String(json.secure_url),
            provider: 'cloudinary',
            publicId: String(json.public_id || `${folder}/${publicBase}`),
          };
        }
      }
    } catch {
      // Fall through cleanly to local persistence + dataUrl
    }
  }

  // Automatic local disk fallback under ml_customs/data/product_images
  const m = cleanDataUrl.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
  if (m) {
    try {
      const rawExt = m[1].toLowerCase();
      const ext = rawExt === 'jpeg' ? 'jpg' : rawExt === 'webp' ? 'webp' : 'png';
      const buf = Buffer.from(m[2], 'base64');
      const localDir = path.join(process.cwd(), 'ml_customs', 'data', 'product_images', containerSlug);
      fs.mkdirSync(localDir, { recursive: true });
      const filePath = path.join(localDir, `${publicBase}.${ext}`);
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, buf);
      }
      return {
        url: cleanDataUrl,
        provider: 'local',
        localPath: path.relative(process.cwd(), filePath).replace(/\\/g, '/'),
      };
    } catch {
      // Serverless read-only FS fallback: return compressed dataUrl directly so MongoDB saves it
    }
  }

  return { url: cleanDataUrl, provider: 'local' };
}
