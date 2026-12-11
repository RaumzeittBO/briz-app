import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDoc, getFirestore } from 'firebase/firestore';
import { connectStorageEmulator, getBytes, getStorage, ref } from 'firebase/storage';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

const projectId = 'demo-briz-custody';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:21080';
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const admin = require('firebase-admin/app').initializeApp({ projectId }, 'custody-test');
const db = require('firebase-admin/firestore').getFirestore(admin);
const config = { apiKey: 'demo', projectId, appId: 'demo', authDomain: `${projectId}.local`, storageBucket: `${projectId}.appspot.com` };
async function client(name: string) {
  const app = initializeApp(config, name);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:21099', { disableWarnings: true });
  const user = (await createUserWithEmailAndPassword(auth, `${name}@example.test`, 'Testing#12345')).user;
  const firestore = getFirestore(app); connectFirestoreEmulator(firestore, '127.0.0.1', 21080);
  const storage = getStorage(app); connectStorageEmulator(storage, '127.0.0.1', 21199);
  const functions = getFunctions(app); connectFunctionsEmulator(functions, '127.0.0.1', 26001);
  return { user, firestore, storage, functions };
}
const a = await client('custody-manager-a');
const b = await client('custody-manager-b');
const administrator = await client('custody-administrator');
const visitor = await client('custody-visitor');
await db.doc(`adminUsers/${a.user.uid}`).set({ active: true, role: 'manager', store: 'Cochabamba' });
await db.doc(`adminUsers/${b.user.uid}`).set({ active: true, role: 'manager', store: 'La Paz' });
await db.doc(`adminUsers/${administrator.user.uid}`).set({ active: true, role: 'admin', store: 'all' });
await Promise.all(['one', 'two', 'three'].map(id => db.doc(`rentals/${id}`).set({ reservationCode: 'GROUP-CUSTODY', store: 'Cochabamba', documentCustodyType: 'pending' })));
const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c03030' } }).png().toBuffer();
const second = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#3050c0' } }).png().toBuffer();
async function upload(user: typeof a.user, rentalId: string, body: Buffer, type = 'image/png') {
  return fetch(`http://127.0.0.1:26001/${projectId}/us-central1/uploadRentalCustodyDocument`, {
    method: 'POST', headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': type, 'X-Rental-Id': rentalId,
      'X-File-Sha256': createHash('sha256').update(body).digest('hex') }, body,
  });
}
assert.equal((await upload(b.user, 'one', png)).status, 403);
assert.equal((await upload(visitor.user, 'one', png)).status, 403);
assert.equal((await upload(visitor.user, 'one', png.subarray(0, 8))).status, 403);
assert.equal((await upload(a.user, 'one', png, 'image/jpeg')).status, 400);
assert.equal((await upload(a.user, 'one', png.subarray(0, 8))).status, 400);
const first = await upload(a.user, 'one', png); assert.equal(first.status, 201);
const firstResult = await first.json() as { documentId: string };
assert.equal((await upload(a.user, 'one', png)).status, 200);
assert.equal((await upload(a.user, 'two', png)).status, 409);
assert.equal((await upload(a.user, 'two', second)).status, 201);
assert.equal((await db.doc('rentals/three').get()).get('documentCustodyType'), 'pending');
const privateDoc = await db.doc(`rentalPrivateDocuments/${firstResult.documentId}`).get();
await assert.rejects(() => getDoc(doc(a.firestore, `rentalPrivateDocuments/${firstResult.documentId}`)));
await assert.rejects(() => getBytes(ref(a.storage, privateDoc.get('storagePath'))));
assert.equal((await db.collection('rentalPrivateDocumentAudits').get()).size, 2);
await assert.rejects(() => httpsCallable(b.functions, 'getRentalCustodyDocument')({ rentalId: 'one' }));
await assert.rejects(() => httpsCallable(visitor.functions, 'getRentalCustodyDocument')({ rentalId: 'one' }));
const authorized = await httpsCallable<{ rentalId: string }, { url: string }>(a.functions, 'getRentalCustodyDocument')({ rentalId: 'one' });
assert.match(authorized.data.url, /^data:image\/png;base64,/);
assert.equal((await db.collection('rentalPrivateDocumentAudits').where('action', '==', 'access_requested').get()).size, 1);
await assert.rejects(() => httpsCallable(b.functions, 'closeRentalCustodyDocument')({ rentalId: 'one' }));
await httpsCallable(a.functions, 'closeRentalCustodyDocument')({ rentalId: 'one' });
assert.equal((await db.doc('rentals/one').get()).get('documentCustodyStatus'), 'returned');
assert.equal((await db.doc('rentals/two').get()).get('documentCustodyStatus'), 'verified');
assert.equal((await db.doc(`rentalPrivateDocuments/${firstResult.documentId}`).get()).get('status'), 'closed');
const physicalInput = { sessionId: 'three', status: 'held', idempotencyKey: 'physical_custody_test_0001' };
await assert.rejects(() => httpsCallable(b.functions, 'updateFreeTimeDocumentCustody')(physicalInput));
await assert.rejects(() => httpsCallable(a.functions, 'updateFreeTimeDocumentCustody')({ ...physicalInput, status: 'returned', idempotencyKey: 'physical_custody_test_0000' }));
await httpsCallable(a.functions, 'updateFreeTimeDocumentCustody')(physicalInput);
await httpsCallable(a.functions, 'updateFreeTimeDocumentCustody')({ ...physicalInput, status: 'returned', idempotencyKey: 'physical_custody_test_0002' });
assert.equal((await db.doc('rentals/three').get()).get('documentCustodyStatus'), 'returned');
assert.equal((await db.doc('rentals/two').get()).get('documentCustodyStatus'), 'verified');
const deletion = { rentalId: 'one', reason: 'Fin de conservación', confirmed: true };
await assert.rejects(() => httpsCallable(administrator.functions, 'deleteRentalCustodyDocument')(deletion));
await db.doc('settings/rental_document_retention').set({ retentionDays: 1 });
await assert.rejects(() => httpsCallable(administrator.functions, 'deleteRentalCustodyDocument')(deletion));
await db.doc('settings/rental_document_retention').set({ retentionDays: 30 });
await assert.rejects(() => httpsCallable(a.functions, 'deleteRentalCustodyDocument')(deletion));
await assert.rejects(() => httpsCallable(administrator.functions, 'deleteRentalCustodyDocument')(deletion));
await db.doc(`rentalPrivateDocuments/${firstResult.documentId}`).update({ closedAt: require('firebase-admin/firestore').Timestamp.fromMillis(Date.now() - 31 * 86_400_000) });
await httpsCallable(administrator.functions, 'deleteRentalCustodyDocument')(deletion);
assert.equal((await db.doc(`rentalPrivateDocuments/${firstResult.documentId}`).get()).get('status'), 'deleted');
assert.equal((await db.doc(`rentalPrivateDocuments/${firstResult.documentId}`).get()).get('storagePath'), undefined);
await assert.rejects(() => httpsCallable(a.functions, 'closeRentalCustodyDocument')({ rentalId: 'one' }));
assert.equal((await httpsCallable<typeof deletion, { duplicate: boolean }>(administrator.functions, 'deleteRentalCustodyDocument')(deletion)).data.duplicate, true);
console.log('PASS custody upload: separate images, branch isolation, retries, invalid files and private storage');
process.exit(0);
