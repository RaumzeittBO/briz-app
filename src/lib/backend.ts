import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';

export interface PublicCustomerProfile {
    id: string;
    authUid: string;
    email: string;
    name: string;
    phone: string;
    ci: string;
    nacionalidad?: string;
    departamento?: string;
    comoNosConociste?: string;
    rentalsCount?: number;
    purchasesCount?: number;
    legacyCustomerId?: string;
    autofotoPath?: string;
    missingPrivateFiles?: Array<'autofoto' | 'documento' | 'documentoReverso'>;
    privateFilesNeedReview?: Array<'autofoto' | 'documento' | 'documentoReverso'>;
}

export interface CustomerRecoveryFiles {
    autofoto?: File | null;
    documento?: File | null;
    documentoReverso?: File | null;
}

export interface ReservationGroupInput {
    idempotencyKey: string;
    lines: Array<{ productId: string; productType: 'single' | 'combo'; quantity: number; wheelSize?: string }>;
    accessories?: Array<{ itemId: string; quantity: number }>;
    date: string;
    pickupTime: string;
    endTime?: string;
    duration: string;
    paymentMethod: 'QR' | 'Transferencia' | 'Efectivo';
    discountCode?: string;
    transport?: { delivery: boolean; pickup: boolean; address: string; lat: number; lng: number };
    adminManual?: boolean;
    adminCustomer?: { id?: string; name: string; phone: string; ci: string; email?: string; nacionalidad?: string; departamento?: string; comoNosConociste?: string };
    adminCustomerPending?: boolean;
    adminImmediateWalkIn?: boolean;
    adminNotes?: string;
    adminPaymentStatus?: 'paid' | 'unpaid';
    adminDeliveryService?: boolean;
    adminPickupService?: boolean;
    adminMapsLink?: string;
}

export async function beginCustomerRegistration(data: Record<string, unknown>): Promise<void> {
    await httpsCallable(functions, 'beginCustomerRegistration')(data);
}

export async function sendCustomerVerificationEmail(language: 'es' | 'en'): Promise<'sent' | 'verified'> {
    const result = await httpsCallable<{ language: 'es' | 'en' }, { status: 'sent' | 'verified' }>(functions, 'sendCustomerVerificationEmail')({ language });
    return result.data.status;
}

export async function createCustomerProfile(): Promise<PublicCustomerProfile> {
    const result = await httpsCallable<void, { profile: PublicCustomerProfile }>(functions, 'createCustomerProfile')();
    return result.data.profile;
}

export async function completeCustomerProfile(input: { name?: string; phone?: string; ci?: string; privateFiles?: Partial<Record<'autofoto' | 'documento' | 'documentoReverso', string>> }): Promise<PublicCustomerProfile> {
    const result = await httpsCallable<typeof input, { profile: PublicCustomerProfile }>(functions, 'completeCustomerProfile')(input);
    return result.data.profile;
}

export async function getMyRentals(): Promise<Record<string, unknown>[]> {
    const result = await httpsCallable<void, { rentals: Record<string, unknown>[] }>(functions, 'getMyRentals')();
    return result.data.rentals;
}

export async function getAdminCustomers(): Promise<Record<string, unknown>[]> {
    const customers: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    do {
        const result: { data: { customers: Record<string, unknown>[]; nextCursor: string | null } } = await httpsCallable<{ cursor?: string }, { customers: Record<string, unknown>[]; nextCursor: string | null }>(functions, 'getAdminCustomers')(cursor ? { cursor } : {});
        customers.push(...result.data.customers);
        cursor = result.data.nextCursor;
    } while (cursor);
    return customers;
}

export interface AdminCustomerFiles {
    files: Record<'autofoto' | 'documento' | 'documentoReverso', {
        url: string | null;
        state: 'available' | 'missing' | 'needs_review' | 'technical_error';
        error?: string;
        fallbackReason?: string;
    }>;
    expiresInSeconds: number;
}

export async function getAdminCustomerFiles(customerId: string): Promise<AdminCustomerFiles> {
    const result = await httpsCallable<{ customerId: string }, AdminCustomerFiles>(functions, 'getAdminCustomerFiles')({ customerId });
    return result.data;
}

export interface ReconcileMaintenanceInput {
    itemId: string;
    operationId: string;
    reason: string;
    adminConfirmation: boolean;
}

export async function reconcileInventoryMaintenanceDiscrepancy(input: ReconcileMaintenanceInput): Promise<{
    duplicate: boolean;
    before?: unknown;
    after?: unknown;
    activeOrdersCount?: number;
    message: string;
}> {
    const result = await httpsCallable<ReconcileMaintenanceInput, {
        duplicate: boolean;
        before?: unknown;
        after?: unknown;
        activeOrdersCount?: number;
        message: string;
    }>(functions, 'reconcileInventoryMaintenanceDiscrepancy')(input);
    return result.data;
}

export async function createRentalGroup(input: ReservationGroupInput): Promise<{ reservationCode: string; rentalIds: string[]; total: number; duplicate: boolean }> {
    const result = await httpsCallable<ReservationGroupInput, { reservationCode: string; rentalIds: string[]; total: number; duplicate: boolean }>(functions, 'createRentalGroup')(input);
    return result.data;
}

export async function associateManualRentalCustomer(reservationCode: string, customer: { id?: string; name?: string; phone?: string; ci?: string; email?: string; nacionalidad?: string; departamento?: string; comoNosConociste?: string }): Promise<{ ok: boolean; customerId: string; linkedRentals: number }> {
    const result = await httpsCallable<{ reservationCode: string; customer: typeof customer }, { ok: boolean; customerId: string; linkedRentals: number }>(functions, 'associateManualRentalCustomer')({ reservationCode, customer });
    return result.data;
}

export type AdminRentalActionName = 'confirm' | 'deliver' | 'return' | 'cancel' | 'expire';
export async function runAdminRentalAction(action: AdminRentalActionName, rentalIds: string[], options: Record<string, unknown> = {}): Promise<{ ok: boolean }> {
    const result = await httpsCallable<{ action: AdminRentalActionName; rentalIds: string[] } & Record<string, unknown>, { ok: boolean }>(functions, 'adminRentalAction')({ action, rentalIds, ...options });
    return result.data;
}

export interface UpdateRentalGroupInput {
    reservationCode: string;
    rentalIds: string[];
    date: string;
    pickupTime: string;
    duration: string;
    deliveryService: boolean;
    pickupService: boolean;
    mapsLink: string;
    notes: string;
    items: Array<{ id: string; productId: string; productType: 'single' | 'combo'; quantity: number; selectedWheelSize?: string }>;
}
export async function updateRentalGroup(input: UpdateRentalGroupInput): Promise<void> {
    await httpsCallable<UpdateRentalGroupInput, { ok: boolean }>(functions, 'updateRentalGroup')(input);
}

export interface FreeTimeSessionView {
    id: string;
    reservationCode: string;
    status: string;
    freeTimeState: 'active' | 'closed';
    itemId: string;
    productName: string;
    store: string;
    wheelSize: string | null;
    customerName: string;
    customerId: string | null;
    startedAt: string;
    startedAtMs: number;
    closedAt: string | null;
    elapsedMilliseconds: number | null;
    elapsedSeconds: number | null;
    damagedOnReturn: boolean;
    returnConditionNotes: string;
    createdAt: string;
    total: number;
    amountPaid: number;
    paymentStatus: string;
    pricingStatus: string | null;
    tariffSnapshot: { firstHour: number | null; halfDay: number | null; additionalHour: number | null; fullDay: number | null } | null;
}

export async function startFreeTimeRental(input: { idempotencyKey: string; itemId?: string; bikes?: {itemId: string; wheelSize?: string}[]; unitCustody?: {type: 'physical' | 'digital' | 'pending' | 'exception'; note: string}[]; store: string; wheelSize?: string; customerId?: string; quickPhone?: string; customerName?: string; documentCustodyType?: 'physical' | 'digital' | 'pending'; documentCustodyNote?: string }): Promise<{ sessionId: string; sessionIds?: string[]; reservationCode: string; duplicate: boolean }> {
    const result = await httpsCallable<typeof input, { sessionId: string; reservationCode: string; duplicate: boolean }>(functions, 'startFreeTimeRental')(input);
    return result.data;
}

export async function listFreeTimeRentals(): Promise<{ sessions: FreeTimeSessionView[]; serverNowMs: number }> {
    const result = await httpsCallable<void, { sessions: FreeTimeSessionView[]; serverNowMs: number }>(functions, 'listFreeTimeRentals')();
    return result.data;
}

export async function finishFreeTimeRental(input: { sessionId: string; idempotencyKey: string; damaged: boolean; conditionNotes?: string; documentReturned?: boolean }): Promise<{ duplicate: boolean; elapsedMilliseconds: number; elapsedSeconds?: number; closedAt?: string | null; total?: number; pricing?: Record<string, unknown> }> {
    const result = await httpsCallable<typeof input, { duplicate: boolean; elapsedMilliseconds: number; elapsedSeconds?: number; closedAt?: string | null; total?: number; pricing?: Record<string, unknown> }>(functions, 'finishFreeTimeRental')(input);
    return result.data;
}

export async function updateFreeTimeDocumentCustody(input: { sessionId: string; status: 'held' | 'returned' | 'verified' | 'pending'; idempotencyKey: string }): Promise<{ duplicate: boolean; status: string }> {
    const result = await httpsCallable<typeof input, { duplicate: boolean; status: string }>(functions, 'updateFreeTimeDocumentCustody')(input);
    return result.data;
}

export type RecordRentalPaymentMovementInput = {
    rentalIds: string[];
    type: 'receipt' | 'refund' | 'correction';
    amount: number;
    method: 'Efectivo' | 'QR' | 'Transferencia';
    actualAt: string;
    idempotencyKey: string;
    referenceMovementId?: string;
    reason?: string;
    confirmedReceived?: boolean;
    confirmed?: boolean;
};
export async function recordRentalPaymentMovement(input: RecordRentalPaymentMovementInput): Promise<{ movementId: string; duplicate: boolean }> {
    const result = await httpsCallable<RecordRentalPaymentMovementInput, { ok: boolean; movementId: string; duplicate: boolean }>(functions, 'recordRentalPaymentMovement')(input);
    return { movementId: result.data.movementId, duplicate: result.data.duplicate };
}

export async function createServiceOrder(data: Record<string, unknown>): Promise<void> {
    await httpsCallable(functions, 'createServiceOrder')(data);
}

export async function createBrizMaintenanceOrder(data: Record<string, unknown>): Promise<{ id: string }> {
    const result = await httpsCallable<Record<string, unknown>, { id: string }>(functions, 'createBrizMaintenanceOrder')(data);
    return result.data;
}

export async function updateBrizMaintenanceOrder(id: string, updates: Record<string, unknown>): Promise<void> {
    await httpsCallable<{ id: string; updates: Record<string, unknown> }, { ok: boolean }>(functions, 'updateBrizMaintenanceOrder')({ id, updates });
}

export async function releaseBrizMaintenanceOrder(id: string): Promise<void> {
    await httpsCallable<{ id: string }, { ok: boolean }>(functions, 'releaseBrizMaintenanceOrder')({ id });
}

export async function adjustInventoryStock(itemId: string, delta: number, wheelSize?: string): Promise<void> {
    await httpsCallable<{ itemId: string; delta: number; wheelSize?: string }, { ok: boolean }>(functions, 'adjustInventoryStock')({
        itemId, delta, ...(wheelSize ? { wheelSize } : {}),
    });
}

export async function releaseUnlinkedMaintenanceStock(data: { itemId: string; wheelSize?: string; operationId: string }): Promise<void> {
    await httpsCallable<typeof data, { ok: boolean }>(functions, 'releaseUnlinkedMaintenanceStock')(data);
}

export async function provisionAdminUser(data: { uid: string; role: string; store?: string; name?: string; active?: boolean }): Promise<void> {
    await httpsCallable(functions, 'provisionAdminUser')(data);
}

export async function saveComboComposition(input: {
    id: string; patch: object; expected: object; create?: boolean; acknowledgeUnusual?: boolean;
}) {
    return httpsCallable(functions, 'saveComboComposition')(input);
}
