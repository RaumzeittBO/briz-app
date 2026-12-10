import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { validatePrivateDocumentImage } from './privateDocumentImage';

const hash = (body: Buffer) => createHash('sha256').update(body).digest('hex');

test('private identity images require matching type, bytes, digest and size', () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(validatePrivateDocumentImage(png, 'image/png', hash(png)), true);
    assert.equal(validatePrivateDocumentImage(png, 'image/jpeg', hash(png)), false);
    assert.equal(validatePrivateDocumentImage(png, 'image/png', '0'.repeat(64)), false);
    assert.equal(validatePrivateDocumentImage(Buffer.alloc(0), 'image/png', hash(Buffer.alloc(0))), false);
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1);
    assert.equal(validatePrivateDocumentImage(oversized, 'image/png', hash(oversized)), false);
});
