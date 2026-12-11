import assert from 'node:assert/strict';
import { filterRentalMoneyByStore, formatElapsedHms, rentalContractualBalance, summarizeRentalMoney, summarizeRentalPaymentMethods, summarizeRentalReceiptsByMethod, summarizeSalesByMethod } from '../src/lib/rentalReportMoney';

const rows = [
  { id: 'future-paid', reservationCode: 'future', date: '2026-10-22', createdAt: '2026-10-21T10:00:00.000Z', paidAt: '2026-10-21T14:00:00.000Z', total: 120, amountPaid: 120, paymentStatus: 'paid', status: 'confirmed' },
  { id: 'returned-paid', reservationCode: 'returned', date: '2026-10-20', paidAt: '2026-10-21T15:00:00.000Z', total: 80, amountPaid: 80, paymentStatus: 'paid', status: 'returned' },
  { id: 'returned-unpaid', reservationCode: 'unpaid', date: '2026-10-21', total: 50, paymentStatus: 'unpaid', status: 'returned' },
  { id: 'cancelled-paid', reservationCode: 'cancelled', date: '2026-10-21', paidAt: '2026-10-21T16:00:00.000Z', total: 15, amountPaid: 15, paymentStatus: 'paid', status: 'cancelled' },
  { id: 'legacy-paid', reservationCode: 'legacy', date: '2025-02-10', total: 40, paymentStatus: 'paid', status: 'Devuelto' },
  { id: 'accessory-line', reservationCode: 'future', date: '2026-10-22', paidAt: '2026-10-21T14:00:00.000Z', total: 20, amountPaid: 20, paymentStatus: 'paid', status: 'confirmed' },
  { id: 'store-a-advance', store: 'Cochabamba', date: '2026-10-23', paidAt: '2026-10-21T12:00:00.000Z', total: 100, amountPaid: 100, paymentStatus: 'paid', status: 'confirmed' },
  { id: 'store-b-paid', store: 'La Paz', date: '2026-10-21', paidAt: '2026-10-21T13:00:00.000Z', total: 50, amountPaid: 50, paymentStatus: 'paid', status: 'returned' },
  { id: 'store-a-pending', store: 'Cochabamba', date: '2026-10-21', total: 30, amountPaid: 25, paymentStatus: 'pending_review', status: 'confirmed' },
  { id: 'store-b-pending', store: 'La Paz', date: '2026-10-21', total: 40, paymentStatus: 'unpaid', status: 'confirmed' },
];

const today = summarizeRentalMoney(rows, '2026-10-21', '2026-10-21');
assert.deepEqual(today, { contracted: 170, collected: 385, refunded: 0, corrected: 0, netCash: 385, netRecognized: 385, pending: 120, collectedDateUnknown: 0 });

const allTime = summarizeRentalMoney(rows, '2000-01-01', '2099-12-31', true);
assert.deepEqual(allTime, { contracted: 530, collected: 385, refunded: 0, corrected: 0, netCash: 385, netRecognized: 385, pending: 120, collectedDateUnknown: 40 });

const beforePayment = summarizeRentalMoney(rows, '2026-10-20', '2026-10-20');
assert.deepEqual(beforePayment, { contracted: 80, collected: 0, refunded: 0, corrected: 0, netCash: 0, netRecognized: 0, pending: 0, collectedDateUnknown: 0 });

const cochabamba = summarizeRentalMoney(filterRentalMoneyByStore(rows, 'Cochabamba'), '2026-10-21', '2026-10-21');
assert.deepEqual(cochabamba, { contracted: 80, collected: 335, refunded: 0, corrected: 0, netCash: 335, netRecognized: 335, pending: 80, collectedDateUnknown: 0 });
const laPaz = summarizeRentalMoney(filterRentalMoneyByStore(rows, 'La Paz'), '2026-10-21', '2026-10-21');
assert.deepEqual(laPaz, { contracted: 90, collected: 50, refunded: 0, corrected: 0, netCash: 50, netRecognized: 50, pending: 40, collectedDateUnknown: 0 });
const allBranches = summarizeRentalMoney(filterRentalMoneyByStore(rows, 'all'), '2026-10-21', '2026-10-21');
assert.deepEqual(allBranches, { contracted: 170, collected: 385, refunded: 0, corrected: 0, netCash: 385, netRecognized: 385, pending: 120, collectedDateUnknown: 0 });

const ledgerRows = [
  { id: 'cbba', reservationCode: 'ledger-cbba', store: 'Cochabamba', date: '2026-10-22', total: 100, status: 'returned', paymentStatus: 'paid' },
  { id: 'lpz', reservationCode: 'ledger-lpz', store: 'La Paz', date: '2026-10-22', total: 80, status: 'returned', paymentStatus: 'paid' },
];
const movements = [
  { id: 'cbba-1', reservationCode: 'ledger-cbba', store: 'Cochabamba', type: 'receipt' as const, amount: 40, method: 'Efectivo', actualAt: '2026-10-21T12:00:00-04:00' },
  { id: 'cbba-2', reservationCode: 'ledger-cbba', store: 'Cochabamba', type: 'receipt' as const, amount: 60, method: 'QR', actualAt: '2026-10-22T12:00:00-04:00' },
  { id: 'cbba-refund', reservationCode: 'ledger-cbba', store: 'Cochabamba', type: 'refund' as const, amount: 25, actualAt: '2026-10-22T15:00:00-04:00', referenceMovementId: 'cbba-1' },
  { id: 'cbba-correction', reservationCode: 'ledger-cbba', store: 'Cochabamba', type: 'correction' as const, amount: 5, actualAt: '2026-10-22T16:00:00-04:00', referenceMovementId: 'cbba-2' },
  { id: 'lpz-1', reservationCode: 'ledger-lpz', store: 'La Paz', type: 'receipt' as const, amount: 80, method: 'Transferencia', actualAt: '2026-10-21T13:00:00-04:00' },
];
const cbbaLedgerDay = summarizeRentalMoney(filterRentalMoneyByStore(ledgerRows, 'Cochabamba'), '2026-10-22', '2026-10-22', false, filterRentalMoneyByStore(movements, 'Cochabamba'));
assert.deepEqual(cbbaLedgerDay, { contracted: 100, collected: 60, refunded: 25, corrected: 5, netCash: 35, netRecognized: 30, pending: 0, collectedDateUnknown: 0 });
assert.equal(cbbaLedgerDay.pending, 0, 'A non-cash correction never increases contractual debt, even when recognized net is lower than cash net.');
const lpzLedgerDay = summarizeRentalMoney(filterRentalMoneyByStore(ledgerRows, 'La Paz'), '2026-10-22', '2026-10-22', false, filterRentalMoneyByStore(movements, 'La Paz'));
assert.deepEqual(lpzLedgerDay, { contracted: 80, collected: 0, refunded: 0, corrected: 0, netCash: 0, netRecognized: 0, pending: 0, collectedDateUnknown: 0 });
const cbbaAdvanceDay = summarizeRentalMoney(filterRentalMoneyByStore(ledgerRows, 'Cochabamba'), '2026-10-21', '2026-10-21', false, filterRentalMoneyByStore(movements, 'Cochabamba'));
assert.equal(cbbaAdvanceDay.contracted, 0, 'A future rental is not contracted in the payment period.');
assert.equal(cbbaAdvanceDay.collected, 40, 'An advance receipt is recognized on its actual payment date.');
assert.deepEqual(
  summarizeRentalReceiptsByMethod(ledgerRows, movements, '2026-10-22', '2026-10-22').byMethod,
  { Efectivo: 0, QR: 60, Transferencia: 0, 'Sin especificar': 0 },
  'Partial receipts are assigned by their method and actual payment date.'
);
assert.equal(summarizeRentalReceiptsByMethod(ledgerRows, movements, '2026-10-22', '2026-10-22').total, 60);
assert.equal(summarizeRentalReceiptsByMethod(ledgerRows, movements, '2026-10-21', '2026-10-21').byMethod.Efectivo, 40);
assert.equal(summarizeRentalReceiptsByMethod(ledgerRows, filterRentalMoneyByStore(movements, 'Cochabamba'), '2026-10-21', '2026-10-21').total, 40);

const unknownLegacy = summarizeRentalReceiptsByMethod(
  [{ id: 'legacy-unknown', reservationCode: 'legacy-unknown', paymentStatus: 'paid', total: 25, paidAt: '2026-10-22T12:00:00Z' }],
  [], '2026-10-22', '2026-10-22'
);
assert.equal(unknownLegacy.byMethod['Sin especificar'], 25, 'An old payment without a verifiable method is never assigned to cash.');
const seededLegacy = summarizeRentalReceiptsByMethod(
  [{ id: 'legacy-cash', reservationCode: 'legacy-cash', paymentStatus: 'paid', total: 25, paymentMethod: 'efectivo', paidAt: '2026-10-22T12:00:00Z' }],
  [{ id: 'legacy_movement', reservationCode: 'legacy-cash', rentalIds: ['legacy-cash'], type: 'receipt', amount: 25, method: 'Efectivo', actualAt: '2026-10-22T12:00:00Z', legacy: true }],
  '2026-10-22', '2026-10-22'
);
assert.equal(seededLegacy.byMethod.Efectivo, 25, 'A legacy ledger projection is counted once and only if its rental source verifies the method.');
const unverifiedLegacyProjection = summarizeRentalReceiptsByMethod(
  [{ id: 'legacy-no-method', reservationCode: 'legacy-no-method', paymentStatus: 'paid', total: 25, paidAt: '2026-10-22T12:00:00Z' }],
  [{ id: 'legacy_no_method', reservationCode: 'legacy-no-method', rentalIds: ['legacy-no-method'], type: 'receipt', amount: 25, method: 'Efectivo', actualAt: '2026-10-22T12:00:00Z', legacy: true }],
  '2026-10-22', '2026-10-22'
);
assert.equal(unverifiedLegacyProjection.byMethod['Sin especificar'], 25);
assert.equal(unverifiedLegacyProjection.total, 25, 'The historical row is not counted in addition to its ledger projection.');
const methodSummary = summarizeRentalPaymentMethods(ledgerRows.slice(0, 1), [
  { id: 'cash-receipt', reservationCode: 'ledger-cbba', type: 'receipt', amount: 40, method: 'Efectivo' },
  { id: 'qr-receipt', reservationCode: 'ledger-cbba', type: 'receipt', amount: 60, method: 'QR' },
  { id: 'cash-refund', reservationCode: 'ledger-cbba', type: 'refund', amount: 25, referenceMovementId: 'cash-receipt' },
  { id: 'accounting-correction', reservationCode: 'ledger-cbba', type: 'correction', amount: 5, referenceMovementId: 'qr-receipt' },
]);
assert.deepEqual(methodSummary.byMethod, { Efectivo: 15, QR: 60, Transferencia: 0, 'Sin especificar': 0 });
assert.equal(methodSummary.netReceipts, 75, 'Refunds reduce the method they reference while corrections remain accounting-only.');
assert.equal(rentalContractualBalance(100, methodSummary), 0, 'Refunds and corrections do not recreate debt after full payment.');
assert.equal(rentalContractualBalance(125, methodSummary), 25, 'Outstanding contractual debt is based on gross receipts.');
assert.equal(methodSummary.corrections, 5);
assert.equal(summarizeRentalPaymentMethods([{ id: 'old', reservationCode: 'old', total: 20, paymentStatus: 'paid' }], []).byMethod['Sin especificar'], 20);
assert.equal(summarizeRentalPaymentMethods([{ id: 'open', reservationCode: 'open', total: 20, paymentStatus: 'unpaid' }], []).netReceipts, 0);
assert.equal(formatElapsedHms(0), '00:00:00');
assert.equal(formatElapsedHms(3_723_999), '01:02:03');
assert.equal(formatElapsedHms(90_061_000), '25:01:01');
assert.equal(formatElapsedHms(null), 'No disponible');
assert.deepEqual(summarizeSalesByMethod([
  { status: 'Completado', total: 30, paymentMethod: 'efectivo' },
  { status: 'Completado', total: 20, paymentMethod: 'QR' },
  { status: 'Completado', total: 10, paymentMethod: 'método anterior' },
]), { byMethod: { Efectivo: 30, QR: 20, Transferencia: 0, 'Sin especificar': 10 }, total: 60 });

console.log('Rental report money regression passed: store-scoped contracts and cash dates, advance receipts, refunds, legacy unknown date, and combo accessory lines.');
