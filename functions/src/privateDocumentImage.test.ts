import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { validatePrivateDocumentImage } from './privateDocumentImage';

const hash = (body: Buffer) => createHash('sha256').update(body).digest('hex');

test('private identity images require matching type, decodable bytes, digest and size', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#4090a0' } }).png().toBuffer();
    assert.equal(await validatePrivateDocumentImage(png, 'image/png', hash(png)), true);
    for (const format of ['jpeg', 'webp'] as const) {
        const image = await sharp(png).toFormat(format).toBuffer();
        assert.equal(await validatePrivateDocumentImage(image, `image/${format}`, hash(image)), true);
    }
    assert.equal(await validatePrivateDocumentImage(png, 'image/jpeg', hash(png)), false);
    assert.equal(await validatePrivateDocumentImage(png, 'image/png', '0'.repeat(64)), false);
    const forged = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(await validatePrivateDocumentImage(forged, 'image/png', hash(forged)), false);
    assert.equal(await validatePrivateDocumentImage(png.subarray(0, 32), 'image/png', hash(png.subarray(0, 32))), false);
    assert.equal(await validatePrivateDocumentImage(Buffer.alloc(0), 'image/png', hash(Buffer.alloc(0))), false);
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1);
    assert.equal(await validatePrivateDocumentImage(oversized, 'image/png', hash(oversized)), false);
});
