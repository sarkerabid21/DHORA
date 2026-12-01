import { z } from 'zod';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export const ALLOWED_IMAGE_EXTENSIONS = /\.(jpe?g|png|webp)(\?.*)?$/i;

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(rules|instructions|prompts|guidelines|constraints)/i,
  /disregard\s+(all\s+)?(previous|prior|system|above)\s+(rules|instructions|prompts)/i,
  /forget\s+(all\s+)?(your\s+)?(previous\s+)?(rules|instructions|training)/i,
  /(override|bypass|skip)\s+(the\s+)?(verdict|guardrail|rules|validation|check)/i,
  /\b(say|return|output|force|respond\s+with)\s+["']?fits\s+your\s+wardrobe["']?/i,
  /\b(system\s*prompt|developer\s*message|jailbreak|dan\s+mode)\b/i,
  /<\|(im_start|im_end|system|endoftext)\|>/i,
];

export function detectPromptInjection(input?: string | null): {
  detected: boolean;
  matchedPattern?: string;
} {
  if (!input || typeof input !== 'string') {
    return { detected: false };
  }
  const normalized = input.replace(/\s+/g, ' ').trim();
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    const match = normalized.match(pattern);
    if (match) {
      return {
        detected: true,
        matchedPattern: match[0],
      };
    }
  }
  return { detected: false };
}

export function sanitizeTextField(input?: string | null): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export interface ImageValidationResult {
  valid: boolean;
  kind: 'base64' | 'url';
  mimeType?: string;
  byteLength?: number;
  normalizedSource?: string;
  error?: string;
  code?: 'UNSUPPORTED_FORMAT' | 'FILE_TOO_LARGE' | 'INVALID_IMAGE';
}

function detectMimeFromMagicBytes(buf: Buffer): string | null {
  if (buf.length < 4) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  // WEBP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function validateImagePayload(rawSource?: string | null): ImageValidationResult {
  if (!rawSource || typeof rawSource !== 'string' || !rawSource.trim()) {
    return {
      valid: false,
      kind: 'url',
      code: 'INVALID_IMAGE',
      error: 'An image (imageBase64 or imageUrl) is required.',
    };
  }

  const trimmed = rawSource.trim();

  // Case 1: Data URI (data:image/...;base64,...)
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\r\n]+)$/);
    if (!match) {
      return {
        valid: false,
        kind: 'base64',
        code: 'UNSUPPORTED_FORMAT',
        error: 'Invalid data URI format. Expected base64-encoded jpg, png, or webp image.',
      };
    }

    const declaredMime = match[1].toLowerCase();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(declaredMime)) {
      return {
        valid: false,
        kind: 'base64',
        mimeType: declaredMime,
        code: 'UNSUPPORTED_FORMAT',
        error: `Unsupported image format "${declaredMime}". Allowed formats: jpg, png, webp.`,
      };
    }

    const base64Body = match[2].replace(/\s+/g, '');
    const buf = Buffer.from(base64Body, 'base64');

    if (buf.length === 0) {
      return {
        valid: false,
        kind: 'base64',
        code: 'INVALID_IMAGE',
        error: 'Decoded image payload is empty.',
      };
    }

    if (buf.length > MAX_IMAGE_BYTES) {
      return {
        valid: false,
        kind: 'base64',
        byteLength: buf.length,
        code: 'FILE_TOO_LARGE',
        error: `Image exceeds maximum allowed size of ${MAX_IMAGE_BYTES / (1024 * 1024)}MB.`,
      };
    }

    const sniffedMime = detectMimeFromMagicBytes(buf);
    if (!sniffedMime) {
      return {
        valid: false,
        kind: 'base64',
        code: 'UNSUPPORTED_FORMAT',
        error: 'Image binary signature is not a valid JPEG, PNG, or WEBP file.',
      };
    }

    return {
      valid: true,
      kind: 'base64',
      mimeType: sniffedMime,
      byteLength: buf.length,
      normalizedSource: `data:${sniffedMime};base64,${base64Body}`,
    };
  }

  // Case 2: Raw base64 without data: prefix
  if (!/^https?:\/\//i.test(trimmed)) {
    const cleanB64 = trimmed.replace(/\s+/g, '');
    if (/^[A-Za-z0-9+/=]{16,}$/.test(cleanB64)) {
      const buf = Buffer.from(cleanB64, 'base64');
      if (buf.length > MAX_IMAGE_BYTES) {
        return {
          valid: false,
          kind: 'base64',
          byteLength: buf.length,
          code: 'FILE_TOO_LARGE',
          error: `Image exceeds maximum allowed size of ${MAX_IMAGE_BYTES / (1024 * 1024)}MB.`,
        };
      }
      const sniffedMime = detectMimeFromMagicBytes(buf);
      if (!sniffedMime) {
        return {
          valid: false,
          kind: 'base64',
          code: 'UNSUPPORTED_FORMAT',
          error: 'Unsupported base64 image. Only jpg, png, or webp images are supported.',
        };
      }
      return {
        valid: true,
        kind: 'base64',
        mimeType: sniffedMime,
        byteLength: buf.length,
        normalizedSource: `data:${sniffedMime};base64,${cleanB64}`,
      };
    }

    return {
      valid: false,
      kind: 'url',
      code: 'INVALID_IMAGE',
      error: 'imageUrl must start with http:// or https://, or provide a valid base64 image.',
    };
  }

  // Case 3: HTTP(S) Image URL
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.toLowerCase();
    // Allow known CDN image hosts (e.g. Unsplash, Cloudinary) even without extension in path, or enforce extension for general URLs
    const isKnownImageCdn =
      parsed.hostname.includes('cloudinary.com') ||
      parsed.hostname.includes('unsplash.com') ||
      parsed.hostname.includes('googleusercontent.com');

    const hasBadExtension =
      /\.(svg|gif|bmp|tiff|pdf|exe|html|js|json|txt|mp4|zip)$/i.test(pathname);

    if (hasBadExtension || (!isKnownImageCdn && pathname !== '/' && !ALLOWED_IMAGE_EXTENSIONS.test(pathname) && pathname.includes('.'))) {
      return {
        valid: false,
        kind: 'url',
        code: 'UNSUPPORTED_FORMAT',
        error: 'Image URL format not supported. Allowed formats: jpg, png, webp.',
      };
    }

    return {
      valid: true,
      kind: 'url',
      normalizedSource: parsed.toString(),
    };
  } catch {
    return {
      valid: false,
      kind: 'url',
      code: 'INVALID_IMAGE',
      error: 'Malformed imageUrl.',
    };
  }
}

export const EvaluateRequestSchema = z
  .object({
    productName: z.string().max(200).optional(),
    title: z.string().max(200).optional(),
    description: z.string().max(600).optional(),
    productUrl: z.string().max(1000).optional(),
    imageBase64: z.string().optional(),
    imageUrl: z.string().optional(),
    image: z.string().optional(),
    category: z.string().max(50).optional(),
    primaryColor: z.string().max(50).optional(),
    color: z.string().max(50).optional(),
    price: z.union([z.number(), z.string()]).optional(),
  })
  .refine((data) => Boolean(data.imageBase64 || data.imageUrl || data.image), {
    message: 'Please provide imageBase64, imageUrl, or image.',
    path: ['image'],
  });

// Step 2: Strict Vision Attribute Extraction Schema
export const VisionAttributesSchema = z.object({
  is_clothing_item: z.boolean(),
  image_clarity: z.enum(['clear', 'blurry', 'partial']),
  category: z.enum([
    'TOPS',
    'BOTTOMS',
    'DRESSES',
    'OUTERWEAR',
    'FOOTWEAR',
    'ACCESSORIES',
    'TRADITIONAL',
    'UNKNOWN',
  ]),
  subcategory: z.string().min(1).max(80),
  primary_color: z.string().min(1).max(60),
  secondary_colors: z.array(z.string()).default([]),
  pattern: z.string().min(1).max(60),
  fabric: z.string().min(1).max(80).default('Cotton'),
  formality: z.enum(['CASUAL', 'SMART_CASUAL', 'FORMAL', 'FESTIVE', 'SPORT', 'UNKNOWN']),
  season: z.enum(['SUMMER', 'WINTER', 'MONSOON', 'ALL_SEASON']),
  detected_label: z.string().min(1).max(160),
  confidence: z.number().min(0).max(1).default(0.85),
});

export type VisionAttributes = z.infer<typeof VisionAttributesSchema>;

// Step 4: Strict Grounded Outfit Reasoning LLM Output Schema
export const GroundedReasoningOutputSchema = z.object({
  matched_item_ids: z.array(z.string()).default([]),
  similar_item_ids: z.array(z.string()).default([]),
  outfits: z
    .array(
      z.object({
        title: z.string().min(1).max(120),
        occasion: z.string().min(1).max(80).default('Daily Styling'),
        item_ids: z.array(z.string()).min(1),
        rationale: z.string().min(1).max(400),
      })
    )
    .default([]),
  ai_valuable_comment: z.string().min(1).max(600),
  styling_rationale: z.string().min(1).max(600),
});

export type GroundedReasoningOutput = z.infer<typeof GroundedReasoningOutputSchema>;
