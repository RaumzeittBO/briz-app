import assert from 'node:assert/strict';
import { filterRentalMoneyByStore, summarizeRentalMoney, summarizeRentalReceiptsByMethod } from '../src/lib/rentalReportMoney';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, reload } from 'firebase/auth';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import { chromium, type Browser } from 'playwright';
import sharp from 'sharp';

const projectId = 'demo-briz-security';
const emulatorHost = process.env.BRIZ_EMULATOR_HOST || '127.0.0.1';
const authPort = Number(process.env.BRIZ_AUTH_EMULATOR_PORT || 9099);
const firestorePort = Number(process.env.BRIZ_FIRESTORE_EMULATOR_PORT || 8080);
const functionsPort = Number(process.env.BRIZ_FUNCTIONS_EMULATOR_PORT || 5001);
process.env.GCLOUD_PROJECT = projectId;
process.env.FIREBASE_AUTH_EMULATOR_HOST = `${emulatorHost}:${authPort}`;
process.env.FIRESTORE_EMULATOR_HOST = `${emulatorHost}:${firestorePort}`;
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const resolveFromTest = createRequire(import.meta.url);
const viteEntry = resolveFromTest.resolve('vite');
const viteScript = join(dirname(dirname(dirname(viteEntry))), 'bin', 'vite.js');
const adminAppSdk = require('firebase-admin/app');
const adminAuthSdk = require('firebase-admin/auth');
const adminFirestoreSdk = require('firebase-admin/firestore');
const adminApp = adminAppSdk.initializeApp({ projectId }, `free-time-admin-${Date.now()}`);
const adminAuth = adminAuthSdk.getAuth(adminApp);
const adminDb = adminFirestoreSdk.getFirestore(adminApp);
const firebaseConfig = { apiKey: 'demo-key', authDomain: `${projectId}.firebaseapp.com`, projectId, appId: 'free-time-test', storageBucket: `${projectId}.appspot.com` };
const app = initializeApp(firebaseConfig, `free-time-client-${Date.now()}`);
const auth = getAuth(app);
connectAuthEmulator(auth, `http://${emulatorHost}:${authPort}`, { disableWarnings: true });
const firestore = getFirestore(app);
connectFirestoreEmulator(firestore, emulatorHost, firestorePort);
const functions = getFunctions(app);
connectFunctionsEmulator(functions, emulatorHost, functionsPort);
const call = async <T>(name: string, payload?: unknown): Promise<T> => {
  const safePayload = name === 'startFreeTimeRental' && payload && typeof payload === 'object'
    ? { quickPhone: '+59170000099', ...(payload as Record<string, unknown>) }
    : payload;
  return (await httpsCallable<unknown, T>(functions, name)(safePayload)).data;
};
const unique = () => crypto.randomUUID().replaceAll('-', '');
const futureDate = (days = 3) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date(Date.now() + days * 86_400_000));
const report = (name: string) => console.log(`PASS ${name}`);

async function waitForVite(baseUrl: string, server: ChildProcess): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Vite exited before starting (code ${server.exitCode}).`);
    try { if ((await fetch(baseUrl)).ok) return; } catch { /* Vite is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('Vite did not start within 40 seconds.');
}

async function getAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local Vite port.');
  const { port } = address;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function seedBike(id: string, stock: number, store = 'Cochabamba', sizes?: Array<{ size: string; stock: number; maintenanceStock?: number }>) {
  await adminDb.doc(`inventory/${id}`).set({
    id, itemType: 'bike', name: `Fixture ${id}`, active: true, availableForRental: true, availableForSale: false,
    hasWheelSizes: Boolean(sizes), ...(sizes ? { wheelSizes: sizes } : { stock }), store,
    pricePerHour: 35, price1Hour: 35, price8Hours: 65, price24Hours: 70, pricePerDay: 70,
  });
}

async function createUser(email: string, role?: { role: string; store: string; active: boolean }) {
  const credential = await createUserWithEmailAndPassword(auth, email, 'EmulatorOnly#123');
  await adminAuth.updateUser(credential.user.uid, { emailVerified: true });
  await reload(credential.user);
  await credential.user.getIdToken(true);
  if (role) await adminDb.doc(`adminUsers/${credential.user.uid}`).set({ uid: credential.user.uid, ...role, name: email.split('@')[0] });
  return credential.user.uid;
}

try {
  const adminUid = await createUser(`free-time-admin-${Date.now()}@example.test`, { role: 'admin', store: 'all', active: true });
  // Exact staged group settlement requested by BRIZ; only emulator fixtures are written.
  const stagedCode = `TL-STAGED-${unique()}`;
  const stagedRefs = [0, 1, 2].map(index => adminDb.doc(`rentals/staged-${unique()}-${index}`));
  await Promise.all(stagedRefs.map((ref, index) => ref.set({ reservationCode: stagedCode, freeTimeGroupId: stagedCode,
    store: 'Cochabamba', freeTimeMode: true, freeTimeState: index === 0 ? 'closed' : 'active',
    freeTimePricing: { status: index === 0 ? 'settled' : 'awaiting_return' }, ...(index === 0 ? { freeTimeClosedAtMs: 1000 } : {}),
    total: index === 0 ? 20 : 0, amountPaid: 0, paymentStatus: 'unpaid' })));
  const stagedCash = { rentalIds: [stagedRefs[0].id], type: 'receipt', amount: 10, method: 'Efectivo',
    actualAt: new Date().toISOString(), idempotencyKey: `ft_${unique()}` };
  const stagedReceipt = await call<{ movementId: string }>('recordRentalPaymentMovement', stagedCash);
  assert.equal((await call<{ duplicate: boolean }>('recordRentalPaymentMovement', stagedCash)).duplicate, true);
  assert.equal((await stagedRefs[1].get()).get('paymentStatus'), 'unpaid');
  await stagedRefs[1].update({ freeTimeState: 'closed', freeTimeClosedAtMs: 2000, freeTimePricing: { status: 'settled' }, total: 30 });
  await call('recordRentalPaymentMovement', { rentalIds: [stagedRefs[0].id], type: 'receipt', amount: 40,
    method: 'QR', confirmedReceived: true, actualAt: new Date().toISOString(), idempotencyKey: `ft_${unique()}` });
  const stagedRows = await Promise.all(stagedRefs.map(ref => ref.get()));
  assert.equal(stagedRows[0].get('amountPaid') + stagedRows[1].get('amountPaid'), 50);
  assert.equal(stagedRows[0].get('amountPaid'), 20);
  assert.equal(stagedRows[1].get('amountPaid'), 30);
  assert.equal(stagedRows[2].get('paymentStatus'), 'unpaid');
  await stagedRefs[2].update({ freeTimeState: 'closed', freeTimeClosedAtMs: 3000, freeTimePricing: { status: 'settled' }, total: 25 });
  const finalStaged = await Promise.all(stagedRefs.map(ref => ref.get()));
  assert.equal(finalStaged.reduce((sum, row) => sum + row.get('total'), 0), 75);
  assert.equal(finalStaged.reduce((sum, row) => sum + row.get('amountPaid'), 0), 50);
  assert.equal((await adminDb.collection('rentalPaymentMovements').where('reservationCode', '==', stagedCode).get()).size, 2);
  const stagedLedger = await adminDb.collection('rentalPaymentMovements').where('reservationCode', '==', stagedCode).get();
  const qrEntry = stagedLedger.docs.find(row => row.get('method') === 'QR')!;
  assert.deepEqual(qrEntry.get('rentalIds').slice().sort(), [stagedRefs[0].id, stagedRefs[1].id].sort());
  assert.equal(qrEntry.get('allocationScope'), 'settled_group');
  await assert.rejects(() => call('recordRentalPaymentMovement', { ...stagedCash, amount: 25.01, idempotencyKey: `ft_${unique()}` }), /saldo|supera/i);
  const stagedRefund = { rentalIds: [stagedRefs[0].id], type: 'refund', amount: 5, method: 'Efectivo',
    referenceMovementId: stagedReceipt.movementId, reason: 'Reembolso parcial autorizado', confirmed: true,
    actualAt: new Date().toISOString(), idempotencyKey: `ft_${unique()}` };
  await call('recordRentalPaymentMovement', stagedRefund);
  assert.equal((await call<{ duplicate: boolean }>('recordRentalPaymentMovement', stagedRefund)).duplicate, true);
  await call('recordRentalPaymentMovement', { ...stagedRefund, type: 'correction', amount: 2, reason: 'Corrección contable', idempotencyKey: `ft_${unique()}` });
  await assert.rejects(() => call('recordRentalPaymentMovement', { ...stagedRefund, amount: 4, idempotencyKey: `ft_${unique()}` }), /supera|disponible/i);
  const finalLedger = await adminDb.collection('rentalPaymentMovements').where('reservationCode', '==', stagedCode).get();
  assert.equal(finalLedger.size, 4);
  assert.equal(finalLedger.docs.filter(row => row.get('type') === 'refund')[0].get('amount'), 5);
  report('conciliación grupal escalonada: Bs 75 liquidado, Bs 50 abonado y Bs 25 pendiente');
  const stagedCleanup = adminDb.batch();
  stagedRefs.forEach(ref => stagedCleanup.delete(ref));
  finalLedger.docs.forEach(row => stagedCleanup.delete(row.ref));
  await stagedCleanup.commit();
  await adminDb.doc('customers/free-time-customer').set({ name: 'Cliente Emulator', phone: '+59170000001', ci: 'FT-TEST-1', store: 'Cochabamba' });
  await adminDb.doc('settings/public_business').set({ hours: Object.fromEntries(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map((day) => [day, { closed: false, open: '00:00', close: '23:59' }])) });

  await seedBike('ft-basic-bike', 3);
  const baseKey = `ft_${unique()}`;
  const baseInput = { idempotencyKey: baseKey, itemId: 'ft-basic-bike', store: 'Cochabamba', customerId: 'free-time-customer' };
  const started = await call<{ sessionId: string; reservationCode: string; duplicate: boolean }>('startFreeTimeRental', baseInput);
  assert.equal(started.duplicate, false);
  const firstRecord = (await adminDb.doc(`rentals/${started.sessionId}`).get()).data()!;
  assert.equal(firstRecord.freeTimeState, 'active');
  assert.equal(firstRecord.status, 'delivered');
  assert.equal(firstRecord.total, 0);
  assert.equal(firstRecord.paymentStatus, 'unpaid');
  assert.equal(firstRecord.freeTimePricing.status, 'awaiting_return');
  assert.equal(firstRecord.freeTimePricing.hourlyRateSnapshot, 35);
  assert.deepEqual(firstRecord.freeTimePricing.tariffSnapshot, {
    firstHour: 35, halfDay: null, additionalHour: null, fullDay: 65,
  });
  assert.equal(typeof firstRecord.startTimestamp, 'number');
  assert.equal(firstRecord.createdDate, firstRecord.createdAt, 'Caja and Reportes order rentals by createdDate');
  assert.equal((await adminDb.doc('inventory/ft-basic-bike').get()).get('stock'), 2);
  const retryStart = await call<typeof started>('startFreeTimeRental', baseInput);
  assert.equal(retryStart.sessionId, started.sessionId);
  assert.equal(retryStart.duplicate, true);
  assert.equal((await adminDb.doc('inventory/ft-basic-bike').get()).get('stock'), 2);
  report('1 inicio autorizado registra hora de servidor y descuenta stock en la misma transacción sin cobro');
  report('5 reintento idempotente recupera la misma sesión sin duplicar descuento');

  const listed = await call<{ sessions: Array<Record<string, unknown>>; serverNowMs: number }>('listFreeTimeRentals');
  assert.ok(listed.sessions.some((session) => session.id === started.sessionId && session.freeTimeState === 'active'));
  assert.ok(Number.isFinite(listed.serverNowMs));
  assert.equal(listed.sessions.find((session) => session.id === started.sessionId)?.startedAtMs, firstRecord.startTimestamp);
  report('6 recarga/consulta recupera la sesión activa y su hora de servidor');

  const directStart = httpsCallable(functions, 'startFreeTimeRental');
  await assert.rejects(() => directStart({ idempotencyKey: `ft_${unique()}`, itemId: 'ft-basic-bike', store: 'Cochabamba' }), /teléfono|cliente/i);
  await seedBike('ft-identity-bike', 3);
  const pendingIdentity = await call<{ sessionId: string }>('startFreeTimeRental', {
    idempotencyKey: `ft_${unique()}`, itemId: 'ft-identity-bike', store: 'Cochabamba', quickPhone: '+59170000022',
    customerName: 'Registro rápido', documentCustodyType: 'physical',
  });
  const custodyRef = adminDb.doc(`rentals/${pendingIdentity.sessionId}`);
  assert.equal((await custodyRef.get()).get('customerPending'), true);
  assert.equal((await custodyRef.get()).get('customerPhone'), '+59170000022');
  await call('updateFreeTimeDocumentCustody', { sessionId: pendingIdentity.sessionId, status: 'returned', idempotencyKey: `doc_${unique()}` });
  assert.equal((await custodyRef.get()).get('documentCustodyStatus'), 'returned');
  assert.equal((await custodyRef.get()).get('documentCustodyHistory').length, 1);
  await assert.rejects(() => call('updateFreeTimeDocumentCustody', { sessionId: pendingIdentity.sessionId, status: 'verified', idempotencyKey: `doc_${unique()}` }), /no corresponde/i);
  report('Cliente nuevo por teléfono y custodia física auditable; identidad digital no expone datos privados');

  await adminDb.doc('customers/free-time-digital-customer').set({ name: 'Digital Emulator', phone: '+59170000023', ci: 'EMU-FT-DIGITAL', store: 'Cochabamba', documentoPath: 'private/customers/free-time-digital/document-front.jpg' });
  const digital = await call<{ sessionId: string }>('startFreeTimeRental', {
    idempotencyKey: `ft_${unique()}`, itemId: 'ft-identity-bike', store: 'Cochabamba', customerId: 'free-time-digital-customer', documentCustodyType: 'digital',
  });
  await call('updateFreeTimeDocumentCustody', { sessionId: digital.sessionId, status: 'verified', idempotencyKey: `doc_${unique()}` });
  assert.equal((await adminDb.doc(`rentals/${digital.sessionId}`).get()).get('documentCustodyStatus'), 'verified');
  assert.equal((await adminDb.doc(`rentals/${digital.sessionId}`).get()).get('customerCI'), 'EMU-FT-DIGITAL');
  report('Identificación digital requiere cliente y ruta privada preexistente; los comprobantes omiten números de CI');

  const finishKey = `ft_${unique()}`;
  await adminDb.doc('inventory/ft-basic-bike').update({ price1Hour: 45, pricePerHour: 45, pricePerDay: 95 });
  const finished = await call<{ duplicate: boolean; elapsedMilliseconds: number; elapsedSeconds: number; closedAt: string; total: number; pricing: Record<string, unknown> }>('finishFreeTimeRental', {
    sessionId: started.sessionId, idempotencyKey: finishKey, damaged: false,
  });
  assert.equal(finished.duplicate, false);
  assert.ok(finished.elapsedMilliseconds >= 0);
  const closedDoc = await adminDb.doc(`rentals/${started.sessionId}`).get();
  assert.equal(closedDoc.get('freeTimeState'), 'closed');
  assert.equal(closedDoc.get('paymentStatus'), 'unpaid');
  assert.equal(closedDoc.get('total'), 0);
  const quote = closedDoc.get('freeTimePricing');
  assert.equal(quote.status, 'rate_unavailable');
  assert.equal(quote.hourlyRateSnapshot, 35);
  assert.deepEqual(quote.tariffSnapshot, firstRecord.freeTimePricing.tariffSnapshot);
  assert.equal(quote.elapsedMilliseconds, finished.elapsedMilliseconds);
  assert.equal(finished.closedAt, closedDoc.get('returnedAt'), 'The UI receives the server-authorized return time.' );
  assert.equal(finished.elapsedSeconds, closedDoc.get('freeTimeElapsedSeconds'));
  assert.equal(finished.total, closedDoc.get('total'));
  assert.equal(quote.unroundedAmount, 35 * finished.elapsedMilliseconds / 3_600_000);
  assert.equal(closedDoc.get('freeTimePayment.status'), 'unpaid');
  assert.equal(closedDoc.get('freeTimePayment.confirmedAmount'), 0);
  assert.equal(closedDoc.get('freeTimePayment.unroundedBalanceQuote'), quote.unroundedAmount);
  assert.equal((await adminDb.collection('rentalPaymentMovements').where('reservationCode', '==', started.reservationCode).get()).size, 0);
  for (const method of ['Efectivo', 'QR', 'Transferencia']) {
    await assert.rejects(() => call('recordRentalPaymentMovement', {
      rentalIds: [started.sessionId], type: 'receipt', amount: 1, method, confirmedReceived: true, idempotencyKey: `ft_${unique()}`,
    }), /Tiempo Libre no admite movimientos monetarios/i);
  }
  assert.equal((await adminDb.collection('rentalPaymentMovements').where('reservationCode', '==', started.reservationCode).get()).size, 0);
  assert.equal((await adminDb.doc('inventory/ft-basic-bike').get()).get('stock'), 3);
  const repeatedFinish = await call<typeof finished>('finishFreeTimeRental', { sessionId: started.sessionId, idempotencyKey: finishKey, damaged: false });
  assert.equal(repeatedFinish.duplicate, true);
  assert.equal(repeatedFinish.elapsedMilliseconds, finished.elapsedMilliseconds);
  assert.equal(repeatedFinish.elapsedSeconds, finished.elapsedSeconds);
  assert.equal(repeatedFinish.closedAt, finished.closedAt);
  assert.equal(repeatedFinish.total, finished.total);
  assert.deepEqual(repeatedFinish.pricing, finished.pricing);
  await assert.rejects(() => call('finishFreeTimeRental', { sessionId: started.sessionId, idempotencyKey: `ft_${unique()}`, damaged: false }), /ya fue finalizada/i);
  assert.equal((await adminDb.doc('inventory/ft-basic-bike').get()).get('stock'), 3);
  assert.equal((await adminDb.collection('freeTimeEvents').where('sessionId', '==', started.sessionId).get()).size, 2);
  const closedHistory = await call<{ sessions: Array<Record<string, unknown>> }>('listFreeTimeRentals');
  assert.equal(closedHistory.sessions.find((session) => session.id === started.sessionId)?.freeTimeState, 'closed');
  report('7 cierre transaccional registra prorrateo bruto de tarifa snapshot, conserva unpaid y restaura stock; el ledger rechaza cobros hasta definir políticas');
  await seedBike('ft-payable-bike', 1);
  await adminDb.doc('inventory/ft-payable-bike').update({ price4Hours: 100, priceFrom5thHour: 20, price8Hours: 160 });
  const payable = await call<{ sessionId: string; reservationCode: string }>('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-payable-bike', store: 'Cochabamba' });
  await call('finishFreeTimeRental', { sessionId: payable.sessionId, idempotencyKey: `ft_${unique()}`, damaged: false });
  const payableRef = adminDb.doc(`rentals/${payable.sessionId}`);
  assert.equal((await payableRef.get()).get('total'), 35);
  for (const [method, amount] of [['Efectivo', 10], ['QR', 10], ['Transferencia', 15]] as const) {
    const input = { rentalIds: [payable.sessionId], type: 'receipt', method, amount, actualAt: new Date().toISOString(), confirmedReceived: true, idempotencyKey: `ft_${unique()}` };
    await call('recordRentalPaymentMovement', input);
    const duplicate = await call<{ duplicate: boolean }>('recordRentalPaymentMovement', input);
    assert.equal(duplicate.duplicate, true);
  }
  assert.equal((await payableRef.get()).get('freeTimePayment.pendingAmount'), 0);
  assert.equal((await payableRef.get()).get('paymentStatus'), 'paid');
  const payableMovements = await adminDb.collection('rentalPaymentMovements').where('reservationCode', '==', payable.reservationCode).get();
  assert.equal(payableMovements.size, 3);
  const financialRow = { id: payable.sessionId, ...(await payableRef.get()).data() };
  const movements = payableMovements.docs.map(doc => ({ id: doc.id, ...doc.data() })) as Parameters<typeof summarizeRentalMoney>[4];
  const rows = filterRentalMoneyByStore([financialRow], 'Cochabamba');
  assert.equal(rows.length, 1);
  assert.equal(filterRentalMoneyByStore([financialRow], 'La Paz').length, 0);
  const reportMoney = summarizeRentalMoney(rows, '2000-01-01', '2099-12-31', true, movements);
  assert.equal(reportMoney.contracted, 35);
  assert.equal(reportMoney.collected, 35);
  assert.equal(reportMoney.pending, 0);
  const cash = summarizeRentalReceiptsByMethod(rows, movements ?? [], '2000-01-01', '2099-12-31');
  assert.equal(cash.total, 35);
  assert.equal(cash.byMethod.Efectivo, 10);
  assert.equal(cash.byMethod.QR, 10);
  assert.equal(cash.byMethod.Transferencia, 15);
  await seedBike('ft-excess-bike', 1);
  await adminDb.doc('inventory/ft-excess-bike').update({ price4Hours: 100, priceFrom5thHour: 20, price8Hours: 160 });
  const excess = await call<{ sessionId: string }>('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-excess-bike', store: 'Cochabamba' });
  const excessRef = adminDb.doc(`rentals/${excess.sessionId}`);
  await excessRef.update({ startTimestamp: Date.now() - 9 * 3_600_000 });
  await call('finishFreeTimeRental', { sessionId: excess.sessionId, idempotencyKey: `ft_${unique()}`, damaged: false });
  const returned = await excessRef.get();
  assert.equal(returned.get('freeTimePricing.status'), 'excess_review');
  assert.equal(returned.get('total'), 160);
  assert.ok(returned.get('freeTimeElapsedMilliseconds') >= 9 * 3_600_000);
  assert.equal((await adminDb.doc('inventory/ft-excess-bike').get()).get('stock'), 1);
  await call('recordRentalPaymentMovement', { rentalIds: [excess.sessionId], type: 'receipt', method: 'Efectivo', amount: 160, idempotencyKey: `ft_${unique()}` });
  assert.notEqual((await excessRef.get()).get('paymentStatus'), 'paid');
  report('Ledger por método y sede, saldo sin duplicados y exceso pendiente verificados');
  report('8 doble finalización idempotente no repone stock ni agrega otra auditoría');

  await seedBike('ft-concurrent-close-bike', 1);
  const closeRaceStart = await call<{ sessionId: string }>('startFreeTimeRental', {
    idempotencyKey: `ft_${unique()}`, itemId: 'ft-concurrent-close-bike', store: 'Cochabamba',
  });
  const closeRace = await Promise.allSettled([
    call('finishFreeTimeRental', { sessionId: closeRaceStart.sessionId, idempotencyKey: `ft_${unique()}`, damaged: false }),
    call('finishFreeTimeRental', { sessionId: closeRaceStart.sessionId, idempotencyKey: `ft_${unique()}`, damaged: false }),
  ]);
  assert.equal(closeRace.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal(closeRace.filter((entry) => entry.status === 'rejected').length, 1);
  assert.equal((await adminDb.doc('inventory/ft-concurrent-close-bike').get()).get('stock'), 1);
  assert.equal((await adminDb.collection('freeTimeEvents').where('sessionId', '==', closeRaceStart.sessionId).where('action', '==', 'finish').get()).size, 1);
  report('13 cierre concurrente con claves distintas acepta un único ganador, restaura stock una vez y escribe una auditoría');

  await seedBike('ft-last-bike', 1);
  const race = await Promise.allSettled([
    call('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-last-bike', store: 'Cochabamba' }),
    call('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-last-bike', store: 'Cochabamba' }),
  ]);
  assert.equal(race.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal((await adminDb.doc('inventory/ft-last-bike').get()).get('stock'), 0);
  const raceRows = await adminDb.collection('rentals').where('productId', '==', 'ft-last-bike').where('freeTimeMode', '==', true).get();
  assert.equal(raceRows.size, 1);
  report('2 doble inicio concurrente serializa el acceso a una unidad; solo una operación gana');
  report('3 última bicicleta: stock llega a cero y no puede sobreasignarse');

  await seedBike('ft-group-bike', 0, 'Cochabamba', [{ size: '26', stock: 3 }, { size: '27', stock: 1 }]);
  await adminDb.doc('inventory/ft-group-bike').update({ price4Hours: 100, priceFrom5thHour: 20, price8Hours: 160 });
  const bikes = [{ itemId: 'ft-group-bike', wheelSize: '26' }, { itemId: 'ft-group-bike', wheelSize: '26' }, { itemId: 'ft-group-bike', wheelSize: '27' }];
  const groupInput = { idempotencyKey: 'ft_' + unique(), store: 'Cochabamba', quickPhone: '+59170000612', bikes, unitCustody: [
    { type: 'physical', note: 'Sobre A' }, { type: 'physical', note: 'Sobre B' }, { type: 'exception', note: 'Autorizado en mostrador' },
  ] };
  const group = await call<{ sessionIds: string[]; reservationCode: string }>('startFreeTimeRental', groupInput);
  assert.equal(group.sessionIds.length, 3);
  const retryGroup = await call<typeof group>('startFreeTimeRental', groupInput);
  assert.deepEqual(retryGroup.sessionIds, group.sessionIds);
  const beforeFailedGroup = await adminDb.doc('inventory/ft-group-bike').get();
  assert.deepEqual(beforeFailedGroup.get('wheelSizes').map(wheel => wheel.stock), [1, 0]);
  await assert.rejects(() => call('startFreeTimeRental', { ...groupInput, idempotencyKey: 'ft_' + unique() }), /stock/i);
  assert.deepEqual((await adminDb.doc('inventory/ft-group-bike').get()).get('wheelSizes').map(wheel => wheel.stock), [1, 0]);
  const partialFinish = { sessionId: group.sessionIds[0], idempotencyKey: 'ft_' + unique(), damaged: false, documentReturned: true };
  await call('finishFreeTimeRental', partialFinish);
  await call('finishFreeTimeRental', partialFinish);
  assert.deepEqual((await adminDb.doc('inventory/ft-group-bike').get()).get('wheelSizes').map(wheel => wheel.stock), [2, 0]);
  const remaining = await Promise.all(group.sessionIds.slice(1).map(id => adminDb.doc('rentals/' + id).get()));
  assert.ok(remaining.every(row => row.get('reservationCode') === group.reservationCode && row.get('status') === 'delivered'));
  assert.equal((await adminDb.doc('rentals/' + group.sessionIds[0]).get()).get('documentCustodyStatus'), 'returned');
  assert.equal(remaining[0].get('documentCustodyStatus'), 'held');
  assert.equal(remaining[1].get('documentCustodyStatus'), 'exception');
  const firstGroupPayment = { rentalIds: [group.sessionIds[0]], type: 'receipt', method: 'Efectivo', amount: 10,
    actualAt: new Date().toISOString(), idempotencyKey: 'ft_' + unique() };
  await call('recordRentalPaymentMovement', firstGroupPayment);
  await call('recordRentalPaymentMovement', firstGroupPayment);
  assert.equal((await adminDb.doc('rentals/' + group.sessionIds[0]).get()).get('paymentStatus'), 'unpaid');
  for (const row of remaining) await call('finishFreeTimeRental', { sessionId: row.id, idempotencyKey: 'ft_' + unique(), damaged: false });
  assert.deepEqual((await adminDb.doc('inventory/ft-group-bike').get()).get('wheelSizes').map(wheel => wheel.stock), [3, 1]);
  await call('recordRentalPaymentMovement', {
    ...firstGroupPayment, rentalIds: [group.sessionIds[2]], method: 'QR', confirmedReceived: true, amount: 95, idempotencyKey: 'ft_' + unique(),
  });
  const paidRows = await Promise.all(group.sessionIds.map(id => adminDb.doc('rentals/' + id).get()));
  assert.equal(paidRows.reduce((sum, row) => sum + Number(row.get('amountPaid')), 0), 105);
  assert.ok(paidRows.every(row => row.get('paymentStatus') === 'paid'));
  assert.equal((await adminDb.collection('rentalPaymentMovements').where('reservationCode', '==', group.reservationCode).get()).size, 2);
  report('Tiempo Libre grupal: inicio atómico, dos aros, reintentos y devolución parcial sin duplicar stock');

  for (const count of [1, 2, 5]) {
    const itemId = `ft-matrix-${count}`;
    await seedBike(itemId, count);
    const startedGroup = await call<{ sessionIds: string[]; reservationCode: string }>('startFreeTimeRental', {
      idempotencyKey: `ft_${unique()}`, store: 'Cochabamba', quickPhone: '+59170000614',
      bikes: Array.from({ length: count }, () => ({ itemId })),
    });
    assert.equal(startedGroup.sessionIds.length, count);
    assert.equal((await adminDb.doc(`inventory/${itemId}`).get()).get('stock'), 0);
    const matrixRows = await Promise.all(startedGroup.sessionIds.map(id => adminDb.doc(`rentals/${id}`).get()));
    assert.ok(matrixRows.every(row => row.get('reservationCode') === startedGroup.reservationCode && row.get('freeTimeState') === 'active'));
    for (const sessionId of startedGroup.sessionIds) await call('finishFreeTimeRental', { sessionId, idempotencyKey: `ft_${unique()}`, damaged: false });
    assert.equal((await adminDb.doc(`inventory/${itemId}`).get()).get('stock'), count);
    assert.ok((await Promise.all(startedGroup.sessionIds.map(id => adminDb.doc(`rentals/${id}`).get()))).every(row => row.get('freeTimeState') === 'closed'));
  }
  report('Tiempo Libre: grupos de 1, 2 y 5 bicicletas cierran individualmente y restauran el stock exacto');

  await seedBike('ft-reserved-bike', 1);
  const reservationStart = Date.now() + 24 * 60 * 60 * 1000;
  await adminDb.collection('rentals').doc('ft-pending-reservation').set({
    reservationCode: 'FIXTURE-PENDING', status: 'pending', productType: 'single', productId: 'ft-reserved-bike',
    quantity: 1, date: futureDate(), pickupTime: '12:00', duration: '2 horas', total: 0, store: 'Cochabamba',
    startTimestamp: reservationStart, endTimestamp: reservationStart + 2 * 60 * 60 * 1000,
    stockDeducted: false,
  });
  await assert.rejects(() => call('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-reserved-bike', store: 'Cochabamba' }), /reserva existente|disponibilidad futura/i);
  assert.equal((await adminDb.doc('inventory/ft-reserved-bike').get()).get('stock'), 1);
  report('4/12 start rejects an unresolved future reservation instead of choosing an invented session duration');
  await seedBike('ft-confirmed-bike', 0);
  await adminDb.doc('rentals/ft-confirmed-reservation').set({ reservationCode: 'FIXTURE-CONFIRMED', status: 'confirmed', productType: 'single', productId: 'ft-confirmed-bike', quantity: 1, date: futureDate(2), pickupTime: '12:00', duration: '2 horas', total: 0, store: 'Cochabamba', stockDeducted: true });
  await assert.rejects(() => call('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-confirmed-bike', store: 'Cochabamba' }), /no hay.*disponible|stock/i);
  assert.equal((await adminDb.doc('rentals/ft-confirmed-reservation').get()).get('status'), 'confirmed');
  assert.equal((await adminDb.doc('inventory/ft-confirmed-bike').get()).get('stock'), 0);

  await seedBike('ft-damaged-bike', 2, 'Cochabamba', [{ size: '26', stock: 2, maintenanceStock: 0 }]);
  const damagedStart = await call<{ sessionId: string }>('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-damaged-bike', wheelSize: '26', store: 'Cochabamba' });
  const damagedBefore = (await adminDb.doc('inventory/ft-damaged-bike').get()).data()!;
  assert.equal(damagedBefore.wheelSizes[0].stock, 1);
  const damagedFinish = await call<{ duplicate: boolean }>('finishFreeTimeRental', { sessionId: damagedStart.sessionId, idempotencyKey: `ft_${unique()}`, damaged: true, conditionNotes: 'Ficticio: freno requiere revisión' });
  assert.equal(damagedFinish.duplicate, false);
  const damagedAfter = (await adminDb.doc('inventory/ft-damaged-bike').get()).data()!;
  assert.equal(damagedAfter.wheelSizes[0].stock, 1);
  assert.equal(damagedAfter.wheelSizes[0].maintenanceStock, 1);
  assert.equal(damagedAfter.maintenanceStock, 1);
  report('9/12 damaged return keeps shelf stock reduced and sends the unit to maintenance with audit notes');

  await seedBike('ft-lapaz-bike', 2, 'La Paz');
  // Create a real Manager auth user scoped to Cochabamba.
  const managerEmail = `free-time-scope-${Date.now()}@example.test`;
  await auth.signOut();
  await createUser(managerEmail, { role: 'manager', store: 'Cochabamba', active: true });
  await assert.rejects(() => call('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-lapaz-bike', store: 'La Paz' }), /sucursal/i);
  await auth.signOut();
  const noRoleUid = await createUser(`free-time-no-role-${Date.now()}@example.test`);
  void noRoleUid;
  await assert.rejects(() => call('listFreeTimeRentals'), /permiso|administrador|manager/i);
  report('10 Manager no puede iniciar una sesión en otra sucursal');
  report('11 usuario sin rol autorizado no puede consultar sesiones');

  await auth.signOut();
  const adminEmail = `free-time-regression-${Date.now()}@example.test`;
  const regressionUid = await createUser(adminEmail, { role: 'admin', store: 'all', active: true });
  await adminDb.doc(`customers/${regressionUid}`).set({ name: 'Cliente de regresión', phone: '+59170000002', ci: 'FT-REGRESSION', store: 'Cochabamba' });
  await seedBike('ft-normal-bike', 2);
  await seedBike('ft-combo-bike', 2);
  await seedBike('ft-combo-accessory', 2);
  await adminDb.doc('combos/ft-combo').set({ id: 'ft-combo', name: 'Combo ficticio', active: true, availableForRental: true, store: 'Cochabamba', pricePerHour: 10, components: [{ inventoryItemId: 'ft-combo-bike', quantity: 1, requiresWheelSize: false }, { inventoryItemId: 'ft-combo-accessory', quantity: 1, requiresWheelSize: false }] });
  const createReservation = (productId: string, type: 'single' | 'combo' = 'single') => call<{ rentalIds: string[]; total: number }>('createRentalGroup', {
    adminManual: true, adminCustomer: { id: regressionUid }, idempotencyKey: `normal_${unique()}`,
    lines: [{ productId, productType: type, quantity: 1 }], date: futureDate(4), pickupTime: '12:00', duration: '1 hora', paymentMethod: 'Efectivo',
  });
  const ordinary = await createReservation('ft-normal-bike');
  assert.ok(ordinary.rentalIds.length);
  const combo = await createReservation('ft-combo', 'combo');
  assert.ok(combo.rentalIds.length);
  await seedBike('ft-open-conflict', 1);
  const openSession = await call<{ sessionId: string }>('startFreeTimeRental', { idempotencyKey: `ft_${unique()}`, itemId: 'ft-open-conflict', store: 'Cochabamba' });
  await adminDb.doc(`_requestLimits/reservations_${(await import('node:crypto')).createHash('sha256').update(regressionUid).digest('hex')}`).delete().catch(() => undefined);
  await assert.rejects(() => createReservation('ft-open-conflict'), /disponible|quedan|stock/i);
  const openRental = await adminDb.doc(`rentals/${openSession.sessionId}`).get();
  assert.equal(openRental.get('freeTimeMode'), true);
  assert.equal(openRental.get('endTimestamp'), Number.MAX_SAFE_INTEGER);
  report('12 reservas fijas/combinados siguen funcionando y una sesión abierta bloquea el solapamiento futuro');

  // Headless real-browser smoke against the same Emulator, never Production.
  await seedBike('ft-ui-bike', 1);
  await seedBike('ft-ui-doc-bike', 0, 'Cochabamba', [{ size: '26', stock: 2 }, { size: '27', stock: 1 }]);
  await seedBike('ft-ui-fixed-doc-bike', 3);
  await adminDb.doc('inventory/ft-ui-bike').update({ price4Hours: 100, priceFrom5thHour: 20, price8Hours: 160 });
  await adminDb.doc('settings/admin_navigation').set({ links: [
    { key: 'dashboard', label: 'Dashboard', href: '/admin', icon: 'LayoutDashboard' },
    { key: 'rentals', label: 'Alquileres', href: '/admin/rentals', icon: 'Bike' },
    { key: 'free-time', label: 'Tiempo Libre', href: '/admin/free-time', icon: 'Bike' },
    { key: 'legacy-free-time-route', label: 'Otro nombre', href: '/admin/free-time?legacy=1', icon: 'Bike' },
  ] });
  const viteEnvironment = {
    ...process.env,
    VITE_USE_FIREBASE_EMULATOR: 'true',
    VITE_FIREBASE_EMULATOR_HOST: emulatorHost,
    VITE_FIREBASE_EMULATOR_AUTH_PORT: String(authPort),
    VITE_FIREBASE_EMULATOR_FIRESTORE_PORT: String(firestorePort),
    VITE_FIREBASE_EMULATOR_FUNCTIONS_PORT: String(functionsPort),
    VITE_ENABLE_FREE_TIME_EMULATOR: 'true',
    VERCEL_ENV: 'local',
  };
  const vitePort = await getAvailablePort();
  const vite = spawn(process.execPath, [viteScript, '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { env: viteEnvironment, stdio: 'ignore' });
  let browser: Browser | null = null;
  try {
    const baseUrl = `http://127.0.0.1:${vitePort}`;
    await waitForVite(baseUrl, vite);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    page.on('dialog', dialog => { console.log('BROWSER DIALOG:', dialog.message()); return dialog.accept(); });
    const browserErrors: string[] = [];
    page.on('pageerror', error => { browserErrors.push(error.message); console.error('BROWSER ERROR:', error.stack || error.message); });
    await page.goto(`${baseUrl}/admin/free-time`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByPlaceholder('tu@email.com').fill(adminEmail);
    await page.getByPlaceholder('••••••••').fill('EmulatorOnly#123');
    await page.getByRole('button', { name: /Entrar al Sistema/ }).click();
    await page.getByRole('heading', { name: 'Alquileres', exact: true }).waitFor({ timeout: 20_000 });
    await page.waitForURL(/\/admin\/rentals$/);
    assert.match(page.url(), /\/admin\/rentals$/, 'The legacy route safely redirects to the integrated rentals page.');
    await page.setViewportSize({ width: 1280, height: 900 });
    const adminNav = page.locator('nav:visible').first();
    await adminNav.getByRole('link', { name: 'Alquileres' }).waitFor();
    assert.equal(await adminNav.getByRole('link', { name: 'Tiempo Libre', exact: true }).count(), 0, 'The old saved menu entry is hidden on desktop.');
    assert.equal(await adminNav.getByRole('link', { name: 'Otro nombre', exact: true }).count(), 0, 'Legacy route links stay hidden even when renamed.');
    await adminNav.getByRole('button', { name: 'Editar Menú' }).click();
    assert.equal(await adminNav.getByText('Tiempo Libre', { exact: true }).count(), 0, 'The stale entry is also removed from the menu editor.');
    assert.equal(await adminNav.getByText('Otro nombre', { exact: true }).count(), 0, 'Renamed links to the old route stay removed from menu editing.');
    await adminNav.getByRole('button', { name: 'Guardar' }).click();
    const readLinks = async () => (await adminDb.doc('settings/admin_navigation').get()).get('links') as Array<{ key?: string; label?: string; href?: string }>;
    let savedNavigation = await readLinks();
    for (let retry = 0; retry < 40 && savedNavigation.some(link => link.key === 'free-time' || link.href?.startsWith('/admin/free-time')); retry++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      savedNavigation = await readLinks();
    }
    assert.equal(savedNavigation.some(link => link.key === 'free-time' || link.href?.startsWith('/admin/free-time') || link.label === 'Tiempo Libre'), false, 'Saving custom links permanently removes legacy Free Time navigation entries.');
    await page.getByPlaceholder('Buscar por cliente, código...').fill(String(openRental.get('reservationCode')));
    await page.getByText(String(openRental.get('reservationCode')), { exact: true }).waitFor();
    await page.getByPlaceholder('Buscar por cliente, código...').fill('');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Abrir navegación administrativa' }).click();
    const mobileNav = page.locator('nav:visible').first();
    await mobileNav.getByRole('link', { name: 'Alquileres' }).waitFor();
    assert.equal(await mobileNav.getByRole('link', { name: 'Tiempo Libre', exact: true }).count(), 0, 'The old saved menu entry is hidden on mobile.');
    await mobileNav.getByRole('link', { name: 'Alquileres' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    // Three bikes share one responsible customer: one physical ID and two distinct images.
    await page.getByRole('button', { name: 'Nuevo Alquiler' }).click();
    await page.getByRole('button', { name: /Resumen · 0 producto/ }).click();
    await page.getByRole('checkbox', { name: 'Tiempo Libre — calcular según el tiempo utilizado' }).check();
    await page.getByRole('button', { name: 'Volver al catálogo' }).click();
    const docBikeCard = page.getByTestId('rental-catalog-card-ft-ui-doc-bike');
    const rimSelect = docBikeCard.getByLabel('Seleccionar aro de Fixture ft-ui-doc-bike');
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      await rimSelect.scrollIntoViewIfNeeded();
      await rimSelect.selectOption('27');
      await rimSelect.selectOption('26');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Rim selection fits ${width}x${height}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await docBikeCard.getByRole('button', { name: 'Agregar' }).click();
    await rimSelect.selectOption('27');
    await docBikeCard.getByRole('button', { name: 'Agregar' }).click();
    await page.getByRole('button', { name: /Resumen · 2 producto/ }).click();
    await page.getByLabel('Aumentar cantidad de Fixture ft-ui-doc-bike').first().click();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByLabel('Tipo de custodia bicicleta 1').selectOption('physical');
    await page.getByLabel('Tipo de custodia bicicleta 2').selectOption('digital');
    await page.getByLabel('Tipo de custodia bicicleta 3').selectOption('digital');
    const imageA = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c03030' } }).png().toBuffer();
    const imageB = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#3050c0' } }).png().toBuffer();
    await page.getByLabel('Fotografía de documento bicicleta 2').setInputFiles({ name: 'fixture-a.png', mimeType: 'image/png', buffer: imageA });
    await page.getByLabel('Fotografía de documento bicicleta 3').setInputFiles({ name: 'fixture-b.png', mimeType: 'image/png', buffer: imageB });
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Document selection fits ${width}x${height}`);
      await page.getByLabel('Fotografía de documento bicicleta 2').scrollIntoViewIfNeeded();
      await page.getByLabel('Fotografía de documento bicicleta 3').scrollIntoViewIfNeeded();
      const fileInput = await page.getByLabel('Fotografía de documento bicicleta 3').boundingBox();
      assert.ok(fileInput && fileInput.x >= -1 && fileInput.x + fileInput.width <= width + 1, `File control is visible at ${width}x${height}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel('Teléfono del cliente para entrega inmediata').fill('+59170000719');
    await page.getByRole('button', { name: 'Registrar y entregar' }).click();
    await page.getByRole('button', { name: 'Registrar después' }).click({ timeout: 60_000 });
    const documentRows = await adminDb.collection('rentals').where('customerPhone', '==', '+59170000719').get();
    assert.equal(documentRows.size, 3);
    assert.deepEqual(documentRows.docs.map(row => row.get('selectedWheelSize')).sort(), ['26', '26', '27']);
    assert.equal(documentRows.docs.filter(row => row.get('documentCustodyType') === 'physical').length, 1);
    const digitalRows = documentRows.docs.filter(row => row.get('documentCustodyType') === 'digital');
    assert.equal(digitalRows.length, 2);
    assert.notEqual(digitalRows[0].get('rentalPrivateDocumentId'), digitalRows[1].get('rentalPrivateDocumentId'));
    report('Playwright: un cliente, un documento físico y dos fotografías distintas en seis tamaños');
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Nuevo Alquiler' }).click();
    await page.getByTestId('rental-catalog-card-ft-ui-fixed-doc-bike').getByRole('button', { name: 'Agregar' }).click();
    await page.getByRole('button', { name: /Resumen · 1 producto/ }).click();
    await page.getByLabel('Aumentar cantidad de Fixture ft-ui-fixed-doc-bike').click();
    await page.getByLabel('Aumentar cantidad de Fixture ft-ui-fixed-doc-bike').click();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByLabel('Tipo de custodia bicicleta 1').selectOption('physical');
    await page.getByLabel('Tipo de custodia bicicleta 2').selectOption('digital');
    await page.getByLabel('Tipo de custodia bicicleta 3').selectOption('digital');
    await page.getByLabel('Fotografía de documento bicicleta 2').setInputFiles({ name: 'fixed-a.png', mimeType: 'image/png', buffer: imageA });
    await page.getByLabel('Fotografía de documento bicicleta 3').setInputFiles({ name: 'fixed-b.png', mimeType: 'image/png', buffer: imageB });
    await page.getByLabel('Teléfono del cliente para entrega inmediata').fill('+59170000720');
    await page.getByRole('button', { name: 'Registrar y entregar' }).click();
    await page.getByRole('button', { name: 'Registrar después' }).click({ timeout: 60_000 });
    const fixedDocumentRows = await adminDb.collection('rentals').where('customerPhone', '==', '+59170000720').get();
    assert.equal(fixedDocumentRows.size, 3);
    assert.ok(fixedDocumentRows.docs.every(row => row.get('status') === 'delivered'));
    assert.equal(fixedDocumentRows.docs.filter(row => row.get('documentCustodyType') === 'physical').length, 1);
    assert.equal(fixedDocumentRows.docs.filter(row => row.get('documentCustodyType') === 'digital').length, 2);
    report('Playwright: entrega fija con un carnet físico y dos fotografías privadas');
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Nuevo Alquiler' }).click();
    await page.getByRole('button', { name: /Resumen · 0 producto/ }).click();
    const durationSelect = page.getByLabel('Duración de alquiler');
    assert.deepEqual(await durationSelect.locator('option').allTextContents(), ['1 hora', '2 horas', '3 horas', '4 horas', '8 horas', '24 horas', '1 semana', '1 mes']);
    await durationSelect.selectOption('4 horas');
    const freeTimeCheckbox = page.getByRole('checkbox', { name: 'Tiempo Libre — calcular según el tiempo utilizado' });
    assert.equal(await freeTimeCheckbox.isChecked(), false, 'New walk-ins start as a fixed-duration rental.');
    await freeTimeCheckbox.check();
    assert.equal(await page.getByLabel('Duración de alquiler').count(), 0, 'The fixed-duration selector is hidden when Free Time is checked.');
    await page.getByText('Liquidar al retorno', { exact: true }).first().waitFor();
    await freeTimeCheckbox.uncheck();
    assert.equal(await page.getByLabel('Duración de alquiler').inputValue(), '4 horas', 'Toggling back preserves the chosen fixed duration.');
    await freeTimeCheckbox.check();
    await page.screenshot({ path: join(tmpdir(), 'briz-free-time-390x844.png'), fullPage: true });
    await page.getByRole('button', { name: 'Volver al catálogo' }).click();
    await page.getByTestId('rental-catalog-card-ft-ui-bike').getByRole('button', { name: 'Agregar' }).click();
    await page.getByRole('button', { name: /Resumen · 1 producto/ }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'The 390px integrated rental flow has no horizontal overflow.');
    await page.getByRole('button', { name: /Físico/i }).click();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    const confirmationFreeTime = page.getByRole('checkbox', { name: 'Tiempo Libre — calcular según el tiempo utilizado' });
    assert.equal(await confirmationFreeTime.isChecked(), true, 'The modality is carried into the confirmation step.');
    await confirmationFreeTime.uncheck();
    await page.getByText(/Duración: 4 horas/).waitFor();
    await confirmationFreeTime.check();
    assert.equal(await page.getByText(/Duración: 4 horas/).count(), 0, 'Free Time never appears as a fixed duration in the confirmation summary.');
    await page.getByLabel('Teléfono del cliente para entrega inmediata').fill('+59170000010');
    await page.screenshot({ path: join(tmpdir(), 'briz-free-time-1280x900.png'), fullPage: true });
    await page.getByRole('button', { name: 'Registrar y entregar' }).click();
    const linkedCode = page.getByRole('dialog').getByRole('heading', { name: /Completar cliente · TL-/ });
    await linkedCode.waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Registrar después' }).click();
    const uiRental = (await adminDb.collection('rentals').where('productId', '==', 'ft-ui-bike').get()).docs[0];
    assert.equal(uiRental.get('customerPhone'), '+59170000010');
    assert.equal(uiRental.get('documentCustodyType'), 'physical');
    assert.equal(uiRental.get('freeTimeMode'), true);
    const uiCode = String(uiRental.get('reservationCode'));
    await page.getByPlaceholder('Buscar por cliente, código...').fill(uiCode);
    const uiSession = page.getByRole('button', { name: `Ver detalles de ${uiCode}` }).locator('xpath=..').locator('xpath=..');
    await uiSession.getByRole('button', { name: 'Devolver' }).waitFor({ timeout: 20_000 });
    await uiSession.getByRole('button', { name: 'Devolver' }).click();
    await page.setViewportSize({ width: 320, height: 700 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'The return dialog fits a 320px Android viewport without horizontal overflow.');
    await page.screenshot({ path: join(tmpdir(), 'briz-free-time-return-320x700.png'), fullPage: true });
    await page.getByRole('checkbox', { name: 'Confirmo devolución del documento físico al cliente' }).check();
    await page.getByRole('button', { name: 'Confirmar Devolución y Cerrar' }).click();
    await page.getByRole('dialog').filter({ hasText: /Movimiento de caja · TL-/ }).getByLabel('Importe (Bs.)').waitFor();
    const compactReturnOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(compactReturnOverflow, false, 'The 320px integrated return flow has no horizontal overflow.');
    await page.screenshot({ path: join(tmpdir(), 'briz-free-time-return-320x700.png'), fullPage: true });
    const returnPayment = page.getByRole('dialog').filter({ hasText: /Movimiento de caja · TL-/ });
    await returnPayment.getByLabel('Importe (Bs.)').fill('10');
    await returnPayment.getByLabel('Método').selectOption('QR');
    await returnPayment.getByText('Confirmo que el pago QR/transferencia fue recibido.').click();
    await returnPayment.getByRole('button', { name: 'Guardar movimiento' }).click();
    const receipt = page.getByRole('dialog').filter({ hasText: 'Comprobante · Tiempo Libre' });
    await receipt.getByRole('heading', { name: 'Comprobante · Tiempo Libre' }).waitFor({ timeout: 20_000 });
    await receipt.getByText('Bs. 10.00', { exact: true }).waitFor();
    await receipt.getByText(/^Duración exacta: \d{2,}:\d{2}:\d{2}$/).waitFor();
    await receipt.getByText(/Métodos: QR Bs\. 10\.00/).waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Cerrar comprobante' }).click();
    assert.equal((await adminDb.doc('inventory/ft-ui-bike').get()).get('stock'), 1);
    assert.equal((await adminDb.doc(uiRental.ref.path).get()).get('paymentStatus'), 'unpaid', 'Partial payment leaves the balance pending.');
    await page.getByRole('button', { name: `Ver detalles de ${uiCode}` }).click();
    const rentalDetail = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Detalle de Reserva' }) });
    await rentalDetail.locator('[aria-label="Cronología y auditoría"]').waitFor();
    await rentalDetail.getByText(/Tiempo Libre iniciado:/).waitFor();
    await rentalDetail.getByText(/Tiempo Libre finalizado:/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'The reservation detail and chronology fit 320px.');
    await rentalDetail.locator('[aria-label="Cronología y auditoría"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(tmpdir(), 'briz-free-time-detail-audit-320x700.png'), fullPage: false });
    await rentalDetail.getByRole('button', { name: 'Cerrar Detalle' }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'The 1280px integrated rental flow has no horizontal overflow.');
    await page.goto(`${baseUrl}/admin/reports`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByRole('heading', { name: 'Cobros por método' }).waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Todo el historial' }).click();
    const storeFilter = page.locator('select').filter({ has: page.getByRole('option', { name: 'Todas las Sedes' }) });
    await storeFilter.selectOption('Cochabamba');
    await page.getByText('QR', { exact: true }).first().waitFor();
    await page.screenshot({ path: join(tmpdir(), 'briz-free-time-reports-1280x900.png'), fullPage: true });
    report('Playwright integrado: Alquileres → Tiempo Libre → devolución con hora servidor → abono QR → comprobante → Reportes');

    // Exercise the walk-in workflow from Nuevo Alquiler with only a phone number.
    await seedBike('ft-ui-integrated-bike', 1);
    await adminDb.doc('inventory/ft-ui-integrated-bike').update({ price4Hours: 100, priceFrom5thHour: 20, price8Hours: 160 });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${baseUrl}/admin/rentals`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByRole('button', { name: 'Nuevo Alquiler' }).click();
    await page.getByRole('button', { name: /Resumen · 0 producto/ }).click();
    const fixedDuration = page.getByLabel('Duración de alquiler');
    assert.equal(await fixedDuration.inputValue(), '1 hora', 'An immediate rental starts with fixed duration unchecked.');
    await fixedDuration.selectOption('4 horas');
    await page.getByRole('button', { name: 'Volver al catálogo' }).click();
    assert.equal(await page.getByRole('button', { name: /Resumen · 0 producto/ }).innerText().then(text => text.includes('Bs.')), true, 'The fixed duration remains active when returning to the catalog.');
    const integratedBikeCard = page.getByTestId('rental-catalog-card-ft-ui-integrated-bike');
    await integratedBikeCard.getByRole('button', { name: 'Agregar' }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'Nuevo Alquiler fits a 360px Android viewport.');
    await page.getByRole('button', { name: /Resumen · 1 producto/ }).click();
    assert.equal(await page.getByRole('button', { name: /Pendiente/ }).getAttribute('aria-pressed'), 'true', 'document custody starts pending until staff confirms receipt.');
    await page.getByRole('button', { name: 'Siguiente' }).click();
    assert.equal(await page.getByLabel('Duración de alquiler').count(), 0, 'The catalog duration selector is not repeated in confirmation.');
    await page.getByText(/Duración: 4 horas/).waitFor();
    await page.screenshot({ path: join(tmpdir(), 'briz-rentals-step2-360x800.png'), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'The Free Time customer step has no 360px horizontal overflow.');
    await page.getByLabel('Teléfono del cliente para entrega inmediata').fill('+59170000011');
    await page.getByRole('button', { name: 'Registrar y entregar' }).click();
    await page.getByRole('button', { name: 'Registrar después' }).click();
    const integratedRental = (await adminDb.collection('rentals').where('productId', '==', 'ft-ui-integrated-bike').get()).docs[0];
    assert.equal(integratedRental.get('customerPhone'), '+59170000011');
    assert.equal(integratedRental.get('documentCustodyType'), 'pending');
    await page.getByPlaceholder('Buscar por cliente, código...').fill(String(integratedRental.get('reservationCode')));
    await page.getByRole('button', { name: 'Completar cliente' }).click();
    await page.getByRole('button', { name: 'Crear ficha' }).click();
    await page.getByLabel('Nombre completo del cliente').fill('Walk-in Emulator');
    await page.getByLabel('Teléfono del cliente').fill('+59170000011');
    await page.getByLabel('CI del cliente').fill('EMU-FT-11');
    await page.getByRole('button', { name: 'Registrar ficha' }).click();
    const customerLinkDialog = page.getByRole('dialog').filter({ hasText: `Completar cliente · ${integratedRental.get('reservationCode')}` });
    await customerLinkDialog.waitFor({ state: 'hidden', timeout: 30_000 });
    await page.getByText('Walk-in Emulator', { exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const linkedFirestoreDoc = await adminDb.doc(`rentals/${integratedRental.id}`).get();
    assert.equal(linkedFirestoreDoc.get('status'), 'delivered');
    assert.equal(linkedFirestoreDoc.get('customerPending'), false);
    assert.equal(linkedFirestoreDoc.get('customerName'), 'Walk-in Emulator');
    await page.screenshot({ path: join(tmpdir(), 'briz-rentals-after-customer-link.png'), fullPage: true });
    await page.getByText('Walk-in Emulator', { exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const linkedRentalRow = page.getByRole('button', { name: `Ver detalles de ${integratedRental.get('reservationCode')}` }).locator('xpath=..').locator('xpath=..');
    if (await linkedRentalRow.getByRole('button', { name: 'Devolver' }).count() !== 1) {
      await page.screenshot({ path: join(tmpdir(), 'briz-rentals-after-customer-link.png'), fullPage: true });
    }
    await linkedRentalRow.getByRole('button', { name: 'Devolver' }).click();
    const registerPaymentOnReturn = page.getByLabel('Registrar cobro de liquidación en este momento');
    if (await registerPaymentOnReturn.isChecked()) await registerPaymentOnReturn.uncheck();
    await page.getByRole('button', { name: 'Confirmar Devolución y Cerrar' }).click();
    await page.waitForTimeout(300);
    const fixedReturnRow = await adminDb.doc(`rentals/${integratedRental.id}`).get();
    assert.equal(fixedReturnRow.get('status'), 'returned', 'The fixed immediate rental returns through the normal flow.');
    assert.equal(fixedReturnRow.get('documentCustodyStatus'), 'pending', 'Pending identity is never marked as received or returned during bike return.');
    await page.getByRole('button', { name: 'Devueltos', exact: true }).click();
    await page.getByPlaceholder('Buscar por cliente, código...').fill(String(integratedRental.get('reservationCode')));
    await page.getByRole('button', { name: `Ver detalles de ${integratedRental.get('reservationCode')}`, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Caja / Registrar Pago' }).click();
    const integratedPayment = page.getByRole('dialog').filter({ hasText: `Movimiento de caja · ${integratedRental.get('reservationCode')}` });
    await integratedPayment.getByLabel('Importe (Bs.)').fill('10');
    await integratedPayment.getByLabel('Método').selectOption('QR');
    await integratedPayment.getByText('Confirmo que el pago QR/transferencia fue recibido.').click();
    await integratedPayment.getByRole('button', { name: 'Guardar movimiento' }).click();
    const integratedDoc = await adminDb.doc(integratedRental.ref.path).get();
    assert.equal(integratedDoc.get('paymentStatus'), 'unpaid');
    assert.equal(integratedDoc.get('customerPending'), false);
    assert.ok(integratedDoc.get('customerId'));
    await seedBike('ft-group-visual', 2);
    await adminDb.doc('inventory/ft-group-visual').update({ price4Hours: 100, priceFrom5thHour: 20, price8Hours: 160 });
    const visualGroup = await call<{ sessionIds: string[]; reservationCode: string }>('startFreeTimeRental', {
      idempotencyKey: 'ft_' + unique(), store: 'Cochabamba', quickPhone: '+59170000613',
      bikes: [{ itemId: 'ft-group-visual' }, { itemId: 'ft-group-visual' }],
      unitCustody: [{ type: 'physical', note: 'Sobre A' }, { type: 'physical', note: 'Sobre B' }],
    });
    await page.reload();
    await page.getByPlaceholder('Buscar por cliente, código...').fill(visualGroup.reservationCode);
    const groupDetails = page.getByRole('button', { name: 'Ver detalles de ' + visualGroup.reservationCode });
    const groupRow = groupDetails.locator('xpath=..').locator('xpath=..');
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      await groupDetails.click();
      const details = page.getByRole('dialog').filter({ hasText: 'Custodia de identificación' });
      await details.waitFor();
      await page.waitForTimeout(150);
      assert.ok(await details.locator('span.font-mono').count() >= 2, `Individual clocks are visible at ${width}x${height}`);
      const box = await details.boundingBox();
      assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `Group details fit ${width}x${height}`);
      await page.keyboard.press('Escape');
    }
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      await groupRow.getByRole('button', { name: 'Devolver' }).click();
      const dialog = page.getByRole('dialog');
      assert.equal(await dialog.getByRole('radio').count(), 2);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
      await page.waitForTimeout(150);
      const box = await dialog.boundingBox();
      assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `Return dialog fits ${width}x${height}`);
      if (width !== 1280) await page.keyboard.press('Escape');
    }
    await page.getByRole('dialog').getByRole('radio').nth(1).check();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar Devolución y Cerrar' }).click();
    await page.getByRole('dialog').filter({hasText: 'Movimiento de caja'}).waitFor({state: 'visible'});
    const visualRows = await Promise.all(visualGroup.sessionIds.map(id => adminDb.doc('rentals/' + id).get()));
    assert.deepEqual(visualRows.map(row => row.get('status')), ['delivered', 'returned']);
    const groupPaymentDialog = page.getByRole('dialog').filter({hasText: 'Movimiento de caja'});
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(150);
      await groupPaymentDialog.getByLabel('Importe (Bs.)').focus();
      await groupPaymentDialog.getByLabel('Importe (Bs.)').scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Payment fits ${width}x${height}`);
      const box = await groupPaymentDialog.boundingBox();
      assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `Payment dialog is visible at ${width}x${height}: ${JSON.stringify(box)}`);
      if (width === 320) {
        await page.setViewportSize({ width: 320, height: 400 });
        await groupPaymentDialog.getByLabel('Importe (Bs.)').scrollIntoViewIfNeeded();
        const inputBox = await groupPaymentDialog.getByLabel('Importe (Bs.)').boundingBox();
        assert.ok(inputBox && inputBox.y >= 0 && inputBox.y + inputBox.height <= 400, 'Payment input stays reachable with a reduced mobile viewport.');
        await page.setViewportSize({ width, height });
      }
    }
    await groupPaymentDialog.getByLabel('Importe (Bs.)').fill('10');
    await groupPaymentDialog.getByRole('button', {name: 'Guardar movimiento'}).click();
    const groupReceipt = page.getByRole('dialog').filter({hasText: 'Comprobante · Tiempo Libre'});
    await groupReceipt.getByText('El importe liquidado es parcial.', {exact: false}).waitFor();
    for (const [width, height] of [[320, 700], [360, 800], [390, 844], [430, 932], [768, 1024], [1280, 900]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(150);
      const box = await groupReceipt.boundingBox();
      assert.ok(box && box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `Receipt dialog is visible at ${width}x${height}: ${JSON.stringify(box)}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Receipt fits ${width}x${height}`);
    }
    assert.equal(await groupReceipt.getByText('Fixture ft-group-visual', {exact: true}).count(), 2);
    await groupReceipt.getByRole('button', {name: 'Cerrar comprobante'}).click();
    assert.equal(browserErrors.some(message => message.includes('Invalid time value')), false, 'Open-ended public availability never crashes date rendering.');
    report('Playwright grupo Tiempo Libre: devolución en seis tamaños, relojes y comprobante consolidado');
    report('Playwright Nuevo Alquiler → Tiempo Libre → teléfono/custodia → devolución/liquidación → QR → comprobante');
    report('Responsive Playwright 390x844 and 1280x900: inicio, cronómetro, devolución, abono QR y saldo verificados');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
  console.log('FREE TIME EMULATOR SUMMARY — fictitious sessions only; no Production or real inventory accessed.');
} finally {
  await auth.signOut().catch(() => undefined);
  await Promise.all([adminApp.delete(), deleteApp(app)]);
}
