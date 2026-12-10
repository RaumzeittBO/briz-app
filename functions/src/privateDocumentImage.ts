import { createHash } from 'node:crypto';

/** Validate the bytes as well as the declared type before storing identity images. */
export function validatePrivateDocumentImage(body: unknown, contentType: string, suppliedHash: string): boolean {
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > 10 * 1024 * 1024
        || !/^[a-f0-9]{64}$/.test(suppliedHash)
        || createHash('sha256').update(body).digest('hex') !== suppliedHash) return false;
    if (contentType === 'image/jpeg') return body.length >= 4 && body[0] === 0xff && body[1] === 0xd8 && body.at(-2) === 0xff && body.at(-1) === 0xd9;
    if (contentType === 'image/png') return body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (contentType === 'image/webp') return body.length >= 12 && body.toString('ascii', 0, 4) === 'RIFF' && body.toString('ascii', 8, 12) === 'WEBP';
    return false;
}
