import { createHash } from 'node:crypto';
import sharp from 'sharp';

/** Validate the bytes as well as the declared type before storing identity images. */
export async function validatePrivateDocumentImage(body: unknown, contentType: string, suppliedHash: string): Promise<boolean> {
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > 10 * 1024 * 1024
        || !/^[a-f0-9]{64}$/.test(suppliedHash)
        || createHash('sha256').update(body).digest('hex') !== suppliedHash) return false;
    const formats: Record<string, string> = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
    const expected = formats[contentType];
    if (!expected) return false;
    try {
        const image = sharp(body, { limitInputPixels: 20_000_000, failOn: 'warning', sequentialRead: true });
        const metadata = await image.metadata();
        if (metadata.format !== expected || !metadata.width || !metadata.height || (metadata.pages || 1) !== 1) return false;
        // Decode the full source, rather than accepting a forged signature or truncated file.
        await image.resize(1, 1).raw().toBuffer();
        return true;
    } catch { return false; }
}
