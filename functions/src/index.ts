import { distributeGroupedDiscount, splitBikeRentalLine } from './groupedRentalLines';
import { validatePrivateDocumentImage } from './privateDocumentImage';
import { isDeepStrictEqual } from 'node:util';
import { normalizedPhoneIdentity } from './phoneIdentity';
import { exactIndividualRate, usesIndividualDurationRates } from './accessoryRentalRates';
import { createHash, randomUUID } from 'node:crypto';
import { initializeApp, getApps } from 'firebase-admin/app';
import { FieldPath, FieldValue, Timestamp, getFirestore, type DocumentData, type DocumentReference, type DocumentSnapshot, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onCall, onRequest, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import {
    aggregateDemands,
    accessoryUnitPrice,
    calculateIndividualAccessoryPrice,
    calculateAccessoryAddonPrice,
    isAccessoryDurationAllowedForIndividual,
    calculatePrice,
    findComboComponentItem,
    getRentalWindow,
    isBlocking,
    isHolding,
    isInsideDeliveryZone,
    isEligibleRentalAddon,
    hasConfiguredRentalAddonPrice,
    parseDateTime,
    parseDurationHours,
    rentalDemands,
    resizeComboDemand,
    shippingFee,
    type CatalogItem,
    type Combo,
    type Demand,
    type RentalLike,
} from './domain';
import { DEFAULT_RENTAL_HOURS, validateRentalBusinessHours } from './businessHours';
import { CUSTOMER_PRIVATE_FILE_SPECS, bucketNamesMatch, getPathVariants, ownedCustomerStoragePath, resolveCustomerPrivateFiles } from './customerPrivateFiles';
import { Resend } from 'resend';
import { calculateFreeTimeProration, elapsedFreeTimeMilliseconds, freeTimeMinimum, isFreeTimeRuntimeEnabled, quoteFreeTime } from './freeTime';
import { buildBrizVerificationUrl, createVerificationEmail, deliverVerificationEmail, nextVerificationRateState, rollbackDefinitiveVerificationAttempt, VerificationDeliveryError, type EmailLanguage, type VerificationRateState } from './customerVerificationEmail';

if (getApps().length === 0) initializeApp();
const db = getFirestore();
const TELEGRAM_BOT_TOKEN = defineSecret('TELEGRAM_BOT_TOKEN');
const TELEGRAM_CHAT_ID = defineSecret('TELEGRAM_CHAT_ID');
const RESEND_API_KEY = defineSecret('RESEND_API_KEY');

// Runtime identity is provisioned with least-privilege Firestore/Auth access.
// Function secrets are bound only to the function that needs each secret.
setGlobalOptions({ serviceAccount: 'briz-functions-runtime@briz-4ef3a.iam.gserviceaccount.com' });

type BookingLine = {
    productId: string;
    productType: 'single' | 'combo';
    quantity: number;
    wheelSize?: string;
    componentSelections?: Array<{ inventoryItemId: string; wheelSize?: string }>;
};
type BookingRequest = {
    idempotencyKey: string;
    lines: BookingLine[];
    accessories?: Array<{ itemId: string; quantity: number }>;
    date: string;
    pickupTime: string;
    endTime?: string;
    duration: string;
    paymentMethod: 'QR' | 'Transferencia' | 'Efectivo';
    discountCode?: string;
    transport?: { delivery: boolean; pickup: boolean; address: string; lat: number; lng: number };
};

const ACTIVE_STATUSES = ['pending', 'Pendiente', 'confirmed', 'Confirmado', 'delivered', 'Entregado'];
const MAX_REQUEST_BYTES = 24_000;
function callable(options: { enforceAppCheck?: boolean } = {}) {
    return { region: 'us-central1', maxInstances: 10, enforceAppCheck: options.enforceAppCheck ?? false } as const;
}

function cleanString(value: unknown, max: number): string {
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, max);
}

function normalizedCustomerCI(value: unknown): string {
    return String(value || '').trim().toUpperCase().replace(/[\s.-]/g, '');
}

function phoneLookupCandidates(value: unknown): string[] {
    const raw = cleanString(value, 40);
    const digits = raw.replace(/\D/g, '');
    const identity = normalizedPhoneIdentity(raw);
    if (!identity) return raw ? [raw] : [];
    if (!/^591\d{8}$/.test(identity)) return [...new Set([raw, digits, identity, `+${identity}`, `00${identity}`].filter(Boolean))];
    const local = identity.slice(3);
    if (!local) return raw ? [raw] : [];
    const spacedLocal = `${local.slice(0, 4)} ${local.slice(4)}`;
    return [...new Set([raw, digits, local, `591${local}`, `+591${local}`, `591 ${local}`, `+591 ${local}`, spacedLocal, `+591 ${spacedLocal}`].filter(Boolean))];
}

function requireAuth(request: CallableRequest<unknown>, requireVerifiedEmail = false): { uid: string; email: string } {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Inicia sesión para continuar.');
    const email = typeof request.auth.token.email === 'string' ? request.auth.token.email.toLowerCase().trim() : '';
    if (requireVerifiedEmail && request.auth.token.email_verified !== true) {
        throw new HttpsError('failed-precondition', 'Verifica tu correo electrónico antes de continuar.');
    }
    return { uid: request.auth.uid, email };
}

function requireFreeTimeRuntime(): void {
    if (!isFreeTimeRuntimeEnabled(process.env)) {
        throw new HttpsError('failed-precondition', 'Tiempo Libre no está habilitado en este entorno.');
    }
}

function digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

function exactObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function coordinatesFromMapUrl(value: unknown): { lat: number; lng: number } | null {
    const url = cleanString(value, 500);
    const match = url.match(/[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i)
        || url.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (!match) return null;
    const lat = Number(match[1]); const lng = Number(match[2]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

function validateBooking(data: unknown): BookingRequest {
    if (!exactObject(data) || Buffer.byteLength(JSON.stringify(data), 'utf8') > MAX_REQUEST_BYTES) {
        throw new HttpsError('invalid-argument', 'La solicitud de reserva no es válida.');
    }
    const lines = data.lines;
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > 20) {
        throw new HttpsError('invalid-argument', 'Agrega entre 1 y 20 productos.');
    }
    const cleanLines: BookingLine[] = lines.map((line) => {
        if (!exactObject(line)
            || typeof line.productId !== 'string'
            || !['single', 'combo'].includes(String(line.productType))
            || !Number.isInteger(line.quantity)
            || Number(line.quantity) < 1
            || Number(line.quantity) > 20
            || (line.wheelSize !== undefined && typeof line.wheelSize !== 'string')) {
            throw new HttpsError('invalid-argument', 'Un producto tiene datos inválidos.');
        }
        return {
            productId: cleanString(line.productId, 100),
            productType: line.productType as BookingLine['productType'],
            quantity: Number(line.quantity),
            ...(line.wheelSize ? { wheelSize: cleanString(line.wheelSize, 20) } : {}),
            ...(Array.isArray(line.componentSelections) ? {
                componentSelections: line.componentSelections.map((selection) => {
                    if (!exactObject(selection) || typeof selection.inventoryItemId !== 'string'
                        || (selection.wheelSize !== undefined && typeof selection.wheelSize !== 'string')) {
                        throw new HttpsError('invalid-argument', 'La selección de aro de un combo no es válida.');
                    }
                    return {
                        inventoryItemId: cleanString(selection.inventoryItemId, 100),
                        ...(selection.wheelSize ? { wheelSize: cleanString(selection.wheelSize, 20) } : {}),
                    };
                }),
            } : {}),
        };
    });
    const accessoriesInput = data.accessories === undefined ? [] : data.accessories;
    if (!Array.isArray(accessoriesInput) || accessoriesInput.length > 30) {
        throw new HttpsError('invalid-argument', 'La lista de accesorios no es válida.');
    }
    const accessories = accessoriesInput.map((item) => {
        if (!exactObject(item) || typeof item.itemId !== 'string'
            || !Number.isInteger(item.quantity) || Number(item.quantity) < 1 || Number(item.quantity) > 20) {
            throw new HttpsError('invalid-argument', 'Un accesorio tiene datos inválidos.');
        }
        return { itemId: cleanString(item.itemId, 100), quantity: Number(item.quantity) };
    });
    const date = cleanString(data.date, 10);
    const pickupTime = cleanString(data.pickupTime, 5);
    const duration = cleanString(data.duration, 60);
    const idempotencyKey = cleanString(data.idempotencyKey, 80);
    if (!/^[a-zA-Z0-9_-]{16,80}$/.test(idempotencyKey)
        || !duration || parseDurationHours(duration) > 720
        || !['QR', 'Transferencia', 'Efectivo'].includes(String(data.paymentMethod))) {
        throw new HttpsError('invalid-argument', 'La solicitud de reserva no es válida.');
    }
    let transport: BookingRequest['transport'];
    if (data.transport !== undefined) {
        if (!exactObject(data.transport)
            || typeof data.transport.delivery !== 'boolean'
            || typeof data.transport.pickup !== 'boolean'
            || typeof data.transport.address !== 'string'
            || typeof data.transport.lat !== 'number'
            || typeof data.transport.lng !== 'number'
            || !Number.isFinite(data.transport.lat)
            || !Number.isFinite(data.transport.lng)
            || Math.abs(data.transport.lat) > 90 || Math.abs(data.transport.lng) > 180
            || (data.transport.lat === 0 && data.transport.lng === 0)
            || ((data.transport.delivery || data.transport.pickup) && !data.transport.address.trim())) {
            throw new HttpsError('invalid-argument', 'Los datos de entrega no son válidos.');
        }
        transport = {
            delivery: data.transport.delivery,
            pickup: data.transport.pickup,
            address: cleanString(data.transport.address, 500),
            lat: data.transport.lat,
            lng: data.transport.lng,
        };
    }
    try {
        const start = parseDateTime(date, pickupTime);
        let end = start + parseDurationHours(duration) * 3_600_000;
        if (data.endTime && parseDurationHours(duration) < 24) {
            const candidateEnd = parseDateTime(date, cleanString(data.endTime, 5));
            if (candidateEnd > start) end = candidateEnd;
        }
        if (end <= start) throw new Error('invalid window');
        const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date());
        const isToday = date === localToday;
        const minStart = isToday ? Date.now() - 60 * 60 * 1000 : Date.now();
        if (date < localToday || start < minStart) throw new Error('past date');
    } catch {
        throw new HttpsError('invalid-argument', 'La fecha o el horario no son válidos.');
    }
    const paymentMethod = data.paymentMethod as BookingRequest['paymentMethod'];
    return {
        idempotencyKey,
        lines: cleanLines,
        accessories,
        date,
        pickupTime,
        ...(data.endTime ? { endTime: cleanString(data.endTime, 5) } : {}),
        duration,
        paymentMethod,
        discountCode: cleanString(data.discountCode, 40).toUpperCase(),
        ...(transport ? { transport } : {}),
    };
}

function stockFor(item: CatalogItem, wheelSize?: string): number {
    if (item.hasWheelSizes && item.wheelSizes) {
        const wheel = wheelSize ? item.wheelSizes.find((entry) => entry.size === wheelSize) : undefined;
        if (wheelSize && !wheel) return 0;
        return wheel ? Math.max(0, Number(wheel.stock) || 0) : item.wheelSizes.reduce((sum, entry) => sum + Math.max(0, Number(entry.stock) || 0), 0);
    }
    return Math.max(0, Number(item.stock) || 0);
}

function resourceKey(demand: Demand): string {
    return digest(`${demand.itemId}\0${demand.wheelSize || ''}`);
}

function sumLinePrice(item: CatalogItem | Combo | undefined, duration: string, quantity: number): number {
    return calculatePrice(item, duration, quantity);
}

function normalizeLegacyRental(doc: QueryDocumentSnapshot<DocumentData>): RentalLike | null {
    const value = doc.data();
    if (typeof value.productId !== 'string' || !ACTIVE_STATUSES.includes(String(value.status))) return null;
    return {
        productType: value.productType === 'combo' ? 'combo' : 'single',
        productId: value.productId,
        quantity: Number(value.quantity) || 0,
        selectedWheelSize: typeof value.selectedWheelSize === 'string' ? value.selectedWheelSize : undefined,
        comboDemandSnapshot: value.comboDemandSnapshot,
        componentSelections: Array.isArray(value.componentSelections) ? value.componentSelections : undefined,
        selectedAccessories: Array.isArray(value.selectedAccessories) ? value.selectedAccessories : undefined,
        status: String(value.status),
        date: String(value.date || ''),
        pickupTime: String(value.pickupTime || '09:00'),
        endTime: typeof value.endTime === 'string' ? value.endTime : undefined,
        duration: typeof value.duration === 'string' || typeof value.duration === 'number' ? value.duration : '1 Hora',
        startTimestamp: typeof value.startTimestamp === 'number' ? value.startTimestamp : undefined,
        endTimestamp: typeof value.endTimestamp === 'number' ? value.endTimestamp : undefined,
        freeTimeMode: value.freeTimeMode === true,
    };
}

function mergeDemandsByResource(demands: Demand[]): Map<string, number> {
    const result = new Map<string, number>();
    for (const demand of demands) {
        const key = resourceKey(demand);
        result.set(key, (result.get(key) || 0) + demand.quantity);
    }
    return result;
}

function validateProfile(data: unknown): { name: string; phone: string; ci: string; address?: string; nacionalidad?: string; departamento?: string; comoNosConociste?: string } {
    if (!exactObject(data)) throw new HttpsError('invalid-argument', 'Los datos del cliente no son válidos.');
    const name = cleanString(data.name, 120);
    const phone = cleanString(data.phone, 40);
    const ci = cleanString(data.ci, 40);
    if (name.length < 2 || phone.replace(/\D/g, '').length < 7 || ci.length < 3) {
        throw new HttpsError('invalid-argument', 'Completa nombre, teléfono y documento de identidad.');
    }
    return {
        name,
        phone,
        ci,
        ...(data.address ? { address: cleanString(data.address, 250) } : {}),
        ...(data.nacionalidad ? { nacionalidad: cleanString(data.nacionalidad, 80) } : {}),
        ...(data.departamento ? { departamento: cleanString(data.departamento, 80) } : {}),
        ...(data.comoNosConociste ? { comoNosConociste: cleanString(data.comoNosConociste, 80) } : {}),
    };
}

function validateManualCustomerProfile(data: unknown): { name: string; phone: string; ci: string; email: string; nacionalidad?: string; departamento?: string; comoNosConociste?: string } {
    if (!exactObject(data)) throw new HttpsError('invalid-argument', 'Los datos del cliente no son válidos.');
    const name = cleanString(data.name, 120);
    const phone = cleanString(data.phone, 40);
    const phoneDigits = phone.replace(/\D/g, '');
    const ci = cleanString(data.ci, 40);
    const email = cleanString(data.email, 200).toLowerCase();
    if (name.length < 2 || phoneDigits.length < 7 || phoneDigits.length > 15 || (ci && ci.length < 3)) {
        throw new HttpsError('invalid-argument', 'Ingresa nombre y teléfono válidos. El CI solo es obligatorio cuando el cliente lo tiene disponible.');
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new HttpsError('invalid-argument', 'El correo del cliente no tiene un formato válido.');
    }
    return {
        name, phone, ci, email,
        ...(data.nacionalidad ? { nacionalidad: cleanString(data.nacionalidad, 80) } : {}),
        ...(data.departamento ? { departamento: cleanString(data.departamento, 80) } : {}),
        ...(data.comoNosConociste ? { comoNosConociste: cleanString(data.comoNosConociste, 80) } : {}),
    };
}

export const createCustomerProfile = onCall(callable(), async (request) => {
    const { uid, email } = requireAuth(request, true);
    if (!email) throw new HttpsError('failed-precondition', 'La cuenta necesita un correo electrónico.');
    const profileRef = db.doc(`customerProfiles/${uid}`);
    const existing = await profileRef.get();
    if (existing.exists) {
        let profile = existing.data()!;
        if (profile.authUid !== uid) {
            throw new HttpsError('permission-denied', 'El perfil existente no está vinculado de forma segura a esta cuenta. Contacta a BRIZ.');
        }
        if (profile.registrationSource === 'manual') {
            throw new HttpsError('permission-denied', 'Una ficha registrada en tienda no se convierte en una cuenta web. Contacta a BRIZ si necesitas vincular una cuenta.');
        }
        if (profile.registrationSource !== 'web') {
            await profileRef.update({ registrationSource: 'web', updatedAt: FieldValue.serverTimestamp() });
            profile = { ...profile, registrationSource: 'web' };
        }
        const sourceCustomerRef = db.doc(`customers/${cleanString(profile.legacyCustomerId, 120) || uid}`);
        const sourceCustomerSnap = await sourceCustomerRef.get();
        if (sourceCustomerSnap.exists && sourceCustomerSnap.data()?.authUid === uid && sourceCustomerSnap.data()?.registrationSource !== 'web') {
            await sourceCustomerRef.update({ registrationSource: 'web', updatedAt: FieldValue.serverTimestamp() });
        }
        if (String(profile.email || '').trim().toLowerCase() !== email.trim().toLowerCase()) {
            const customerId = cleanString(profile.legacyCustomerId, 120) || uid;
            const customerRef = db.doc(`customers/${customerId}`);
            await db.runTransaction(async tx => {
                const [latestProfile, customer] = await Promise.all([tx.get(profileRef), tx.get(customerRef)]);
                if (!latestProfile.exists || latestProfile.data()?.authUid !== uid) throw new HttpsError('permission-denied', 'El perfil cambió durante la actualización del correo.');
                tx.update(profileRef, { email, updatedAt: FieldValue.serverTimestamp() });
                if (customer.exists && customer.data()?.authUid === uid) tx.update(customerRef, { email, registrationSource: 'web', updatedAt: FieldValue.serverTimestamp() });
            });
            profile = { ...profile, email, registrationSource: 'web' };
        }
        const legacyCustomerId = cleanString(profile.legacyCustomerId, 120);
        const [privateSnap, legacySnap] = await Promise.all([
            db.doc(`customerPrivate/${uid}`).get(),
            legacyCustomerId ? db.doc(`customers/${legacyCustomerId}`).get() : Promise.resolve(null),
        ]);
        if (legacyCustomerId && (!legacySnap?.exists || legacySnap.data()?.authUid !== uid)) {
            throw new HttpsError('failed-precondition', 'El vínculo con el registro antiguo no pudo verificarse. Contacta a BRIZ para revisar los archivos.');
        }
        const legacyPrivateSnap = legacyCustomerId ? await db.doc(`customerPrivate/${legacyCustomerId}`).get() : null;
        const state = await resolveCustomerPrivateFiles(uid, legacyCustomerId,
            [privateSnap.data(), legacyPrivateSnap?.data(), legacySnap?.data()], getStorage().bucket(), 'review');
        if (JSON.stringify(profile.missingPrivateFiles || []) !== JSON.stringify(state.missing)
            || JSON.stringify(profile.privateFilesNeedReview || []) !== JSON.stringify(state.needsReview)) {
            await profileRef.update({ missingPrivateFiles: state.missing, privateFilesNeedReview: state.needsReview, updatedAt: FieldValue.serverTimestamp() });
            profile = { ...profile, missingPrivateFiles: state.missing, privateFilesNeedReview: state.needsReview };
        }
        return { profile: { ...profile, missingPrivateFiles: state.missing, privateFilesNeedReview: state.needsReview }, alreadyExists: true };
    }
    const pendingRef = db.doc(`pendingCustomerRegistrations/${uid}`);
    const privateRef = db.doc(`customerPrivate/${uid}`);
    const pendingSnap = await pendingRef.get();
    const pendingData = pendingSnap.data() || {};
    const profileInput = pendingSnap.exists
        ? validateProfile(pendingData)
        : { name: '', phone: '', ci: '' };

    // A legacy record is linked only after the account owner verified control of the same email.
    let legacy: QueryDocumentSnapshot<DocumentData> | undefined;
    if (request.auth?.token.email_verified === true) {
        const matches = await db.collection('customers').where('email', '==', email).limit(2).get();
        const webCandidates = matches.docs.filter((snapshot) => snapshot.data().registrationSource !== 'manual');
        if (webCandidates.length > 1) throw new HttpsError('failed-precondition', 'Hay varias cuentas antiguas con este correo. Contacta a BRIZ para verificarlas.');
        legacy = webCandidates[0];
    }
    const legacyData = legacy?.data();
    if (legacyData?.authUid && legacyData.authUid !== uid) {
        throw new HttpsError('failed-precondition', 'El registro antiguo ya está vinculado a otra cuenta. Contacta a BRIZ para revisar el acceso.');
    }
    const legacyCustomerId = legacy?.id || '';
    const [privateSnap, legacyPrivateSnap] = await Promise.all([
        privateRef.get(),
        legacyCustomerId ? db.doc(`customerPrivate/${legacyCustomerId}`).get() : Promise.resolve(null),
    ]);
    const privateState = await resolveCustomerPrivateFiles(uid, legacyCustomerId,
        [privateSnap.data(), pendingData, legacyPrivateSnap?.data(), legacyData], getStorage().bucket(), legacy || pendingSnap.exists ? 'review' : 'missing');
    if (legacy) {
        const old = legacyData || {};
        const linkedProfile = {
            id: uid,
            authUid: uid,
            registrationSource: 'web',
            email,
            name: cleanString(old.name, 120) || profileInput.name,
            phone: cleanString(old.phone, 40) || profileInput.phone,
            ci: cleanString(old.ci, 40) || profileInput.ci,
            nacionalidad: cleanString(old.nacionalidad, 80),
            departamento: cleanString(old.departamento, 80),
            comoNosConociste: cleanString(old.comoNosConociste, 80),
            legacyCustomerId: legacy.id,
            rentalsCount: Number(old.rentalsCount) || 0,
            purchasesCount: Number(old.purchasesCount) || 0,
            missingPrivateFiles: privateState.missing,
            privateFilesNeedReview: privateState.needsReview,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
        };
        await db.runTransaction(async (tx) => {
            const [latest, latestLegacy, latestPrivate, latestPending] = await Promise.all([
                tx.get(profileRef), tx.get(legacy!.ref), tx.get(privateRef), tx.get(pendingRef),
            ]);
            if (latest.exists) return;
            if (latestLegacy.data()?.authUid && latestLegacy.data()?.authUid !== uid) throw new HttpsError('failed-precondition', 'El registro antiguo ya está vinculado a otra cuenta.');
            tx.create(profileRef, linkedProfile);
            const currentPrivate = latestPrivate.data() || {};
            const preservedPaths = Object.fromEntries(CUSTOMER_PRIVATE_FILE_SPECS.flatMap(spec => {
                const resolved = privateState.paths[spec.key];
                return resolved ? [[spec.key, resolved]] : [];
            }));
            if (Object.keys(preservedPaths).length) tx.set(privateRef, { ...currentPrivate, ...preservedPaths, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            tx.update(legacy!.ref, {
                authUid: uid,
                registrationSource: 'web',
                password: FieldValue.delete(),
                linkedAt: FieldValue.serverTimestamp(),
            });
            if (latestPending.exists) tx.delete(pendingRef);
        });
        const saved = await profileRef.get();
        return { profile: { ...saved.data(), missingPrivateFiles: privateState.missing, privateFilesNeedReview: privateState.needsReview }, linkedLegacyAccount: true };
    }

    const newProfile = {
        id: uid,
        authUid: uid,
        registrationSource: 'web',
        email,
        ...profileInput,
        rentalsCount: 0,
        purchasesCount: 0,
        missingPrivateFiles: privateState.missing,
        privateFilesNeedReview: privateState.needsReview,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
    };
    await db.runTransaction(async (tx) => {
        const latestProfile = await tx.get(profileRef);
        const latestPending = await tx.get(pendingRef);
        const latestPrivate = await tx.get(privateRef);
        if (latestProfile.exists) return;
        tx.create(profileRef, newProfile);
        tx.set(db.doc(`customers/${uid}`), {
            id: uid, authUid: uid, registrationSource: 'web', email, ...profileInput,
            rentalsCount: 0, purchasesCount: 0,
            firstVisit: new Date().toISOString(), lastVisit: new Date().toISOString(), notes: '',
            createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        const currentPrivate = latestPrivate.data() || {};
        const preservedPaths = Object.fromEntries(CUSTOMER_PRIVATE_FILE_SPECS.flatMap(spec => {
            const resolved = privateState.paths[spec.key];
            return resolved ? [[spec.key, resolved]] : [];
        }));
        if (Object.keys(preservedPaths).length) tx.set(privateRef, { ...currentPrivate, ...preservedPaths, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        if (latestPending.exists) tx.delete(pendingRef);
    });
    return { profile: { ...newProfile, missingPrivateFiles: privateState.missing, privateFilesNeedReview: privateState.needsReview }, linkedLegacyAccount: false, recoveredWithoutPendingRegistration: !pendingSnap.exists };
});

export const completeCustomerProfile = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request, true);
    if (!exactObject(request.data) || Object.keys(request.data).some((key) => !['name', 'phone', 'ci', 'privateFiles'].includes(key))) {
        throw new HttpsError('invalid-argument', 'Completa únicamente los datos solicitados del perfil.');
    }
    const profileRef = db.doc(`customerProfiles/${uid}`);
    const first = await profileRef.get();
    if (!first.exists || first.data()?.authUid !== uid) throw new HttpsError('failed-precondition', 'No encontramos un perfil vinculado a esta cuenta.');
    const profile = first.data()!;
    const customerId = cleanString(profile.legacyCustomerId, 120) || uid;
    const customerRef = db.doc(`customers/${customerId}`);
    const privateRef = db.doc(`customerPrivate/${uid}`);
    const [firstPrivate, firstCustomer, legacyPrivate] = await Promise.all([
        privateRef.get(), db.doc(`customers/${customerId}`).get(),
        customerId === uid ? Promise.resolve(null) : db.doc(`customerPrivate/${customerId}`).get(),
    ]);
    if (!firstCustomer.exists || firstCustomer.data()?.authUid !== uid) throw new HttpsError('failed-precondition', 'No encontramos un perfil de cliente vinculado a esta cuenta.');
    const privateState = await resolveCustomerPrivateFiles(uid, customerId === uid ? '' : customerId,
        [firstPrivate.data(), legacyPrivate?.data(), firstCustomer.data()], getStorage().bucket(), (label) =>
            profile.privateFilesNeedReview === undefined || profile.privateFilesNeedReview.includes(label) ? 'review' : 'missing');
    const missing = (['name', 'phone', 'ci'] as const).filter((field) => !cleanString(profile[field], field === 'name' ? 120 : 40));
    const patch: Record<string, string> = {};
    for (const field of missing) {
        const value = cleanString(request.data[field], field === 'name' ? 120 : 40);
        if (field === 'name' && value.length < 2 || field === 'phone' && value.replace(/\D/g, '').length < 7 || field === 'ci' && value.length < 3) {
            throw new HttpsError('invalid-argument', 'Completa nombre, teléfono y documento de identidad que falten.');
        }
        patch[field] = value;
    }
    if (missing.some((field) => !patch[field])) throw new HttpsError('invalid-argument', 'Envía los datos que todavía faltan en tu perfil.');
    const rawPrivateFiles = request.data.privateFiles;
    if (rawPrivateFiles !== undefined && !exactObject(rawPrivateFiles)) throw new HttpsError('invalid-argument', 'Los archivos del perfil no son válidos.');
    const providedPrivateFiles = (rawPrivateFiles || {}) as Record<string, unknown>;
    const allowedFileKeys = new Set(['autofoto', 'documento', 'documentoReverso']);
    if (Object.keys(providedPrivateFiles).some(key => !allowedFileKeys.has(key))) throw new HttpsError('invalid-argument', 'Los archivos del perfil no son válidos.');
    const pathFields: Record<string, string> = { autofoto: 'autofotoPath', documento: 'documentoPath', documentoReverso: 'documentoReversoPath' };
    const safePrivateFiles: Record<string, string> = {};
    const allowedToUpload = new Set([...privateState.missing, ...privateState.needsReview]);
    for (const [label, rawPath] of Object.entries(providedPrivateFiles)) {
        if (!allowedToUpload.has(label as 'autofoto' | 'documento' | 'documentoReverso')) {
            throw new HttpsError('already-exists', 'Ese archivo ya está vinculado al perfil y no se reemplazó.');
        }
        const path = ownedCustomerStoragePath(uid, '', rawPath, getStorage().bucket().name);
        if (!path) throw new HttpsError('invalid-argument', 'La ruta del archivo no corresponde a esta cuenta.');
        const [exists] = await getStorage().bucket().file(path).exists();
        if (!exists) throw new HttpsError('not-found', 'No encontramos uno de los archivos que subiste. Vuelve a intentarlo.');
        safePrivateFiles[pathFields[label]] = path;
    }
    if (privateState.missing.some(label => !safePrivateFiles[pathFields[label]])) {
        throw new HttpsError('failed-precondition', 'Sube únicamente la fotografía o los lados del documento que todavía faltan.');
    }
    const uploadedLabels = new Set(Object.keys(safePrivateFiles).map(field => {
        const found = Object.entries(pathFields).find(([, p]) => p === field);
        return found ? (found[0] as 'autofoto' | 'documento' | 'documentoReverso') : null;
    }).filter(Boolean));
    const remainingMissing = privateState.missing.filter(label => !uploadedLabels.has(label));
    const remainingNeedsReview = privateState.needsReview.filter(label => !uploadedLabels.has(label));
    if (missing.length === 0 && Object.keys(safePrivateFiles).length === 0) {
        return { profile: { ...profile, missingPrivateFiles: remainingMissing, privateFilesNeedReview: remainingNeedsReview }, alreadyComplete: true };
    }
    await db.runTransaction(async (tx) => {
        const [latestProfile, latestCustomer, latestPrivate] = await Promise.all([tx.get(profileRef), tx.get(customerRef), tx.get(privateRef)]);
        if (!latestProfile.exists || latestProfile.data()?.authUid !== uid || !latestCustomer.exists || latestCustomer.data()?.authUid !== uid) {
            throw new HttpsError('failed-precondition', 'El perfil cambió. Vuelve a iniciar sesión e inténtalo de nuevo.');
        }
        const latest = latestProfile.data()!;
        const stillMissing = missing.filter((field) => !cleanString(latest[field], field === 'name' ? 120 : 40));
        const safePatch = stillMissing.reduce<Record<string, string>>((result, field) => {
            result[field] = patch[field];
            return result;
        }, {});
        const latestFiles = latestPrivate.data() || {};
        const privatePatch = Object.fromEntries(Object.entries(safePrivateFiles).map(([field, path]) => {
            const original = firstPrivate.data()?.[field];
            const current = latestFiles[field];
            if (current && current !== original && current !== path) throw new HttpsError('aborted', 'El vínculo de un archivo cambió durante la recuperación. Vuelve a intentarlo.');
            if (current && current === path) return [field, path];
            return [field, path];
        }));
        tx.update(profileRef, { ...safePatch, missingPrivateFiles: remainingMissing, privateFilesNeedReview: remainingNeedsReview, updatedAt: FieldValue.serverTimestamp() });
        tx.update(customerRef, { ...safePatch, updatedAt: FieldValue.serverTimestamp() });
        if (Object.keys(privatePatch).length) tx.set(privateRef, { ...privatePatch, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    });
    // Keep only non-sensitive completion flags on the owner's profile document;
    // the actual Storage paths remain in customerPrivate.
    return { profile: { ...profile, ...patch, missingPrivateFiles: remainingMissing, privateFilesNeedReview: remainingNeedsReview }, alreadyComplete: false };
});

export const beginCustomerRegistration = onCall(callable(), async (request) => {
    const { uid, email } = requireAuth(request);
    if (!email) throw new HttpsError('failed-precondition', 'La cuenta necesita un correo electrónico.');
    const profile = validateProfile(request.data);
    const privatePaths = ['autofotoPath', 'documentoPath', 'documentoReversoPath'].reduce<Record<string, string>>((result, field) => {
        const path = cleanString((request.data as Record<string, unknown>)[field], 300);
        if (path) {
            if (!path.startsWith(`customerUploads/${uid}/`) || path.includes('..')) {
                throw new HttpsError('invalid-argument', 'La ruta del archivo no corresponde a esta cuenta.');
            }
            result[field] = path;
        }
        return result;
    }, {});
    await db.doc(`pendingCustomerRegistrations/${uid}`).set({
        ...profile,
        ...privatePaths,
        email,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        updatedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true, verificationRequired: true };
});

export const sendCustomerVerificationEmail = onCall({
    ...callable(),
    serviceAccount: 'briz-resend-runtime@briz-4ef3a.iam.gserviceaccount.com',
    secrets: [RESEND_API_KEY],
}, async (request) => {
    const { uid, email: tokenEmail } = requireAuth(request);
    if (!exactObject(request.data) || Object.keys(request.data).some(key => key !== 'language')) {
        throw new HttpsError('invalid-argument', 'La solicitud de verificación no es válida.');
    }
    const languageValue = request.data.language;
    if (languageValue !== undefined && languageValue !== 'es' && languageValue !== 'en') {
        throw new HttpsError('invalid-argument', 'El idioma solicitado no es válido.');
    }
    const language: EmailLanguage = languageValue === 'en' ? 'en' : 'es';

    let user;
    try {
        user = await getAuth().getUser(uid);
    } catch {
        throw new HttpsError('unauthenticated', 'Vuelve a iniciar sesión para solicitar la verificación.');
    }
    const accountEmail = cleanString(user.email, 254).toLowerCase();
    if (user.disabled || !accountEmail || accountEmail !== tokenEmail) {
        throw new HttpsError('unauthenticated', 'Vuelve a iniciar sesión para solicitar la verificación.');
    }
    if (user.emailVerified) return { status: 'verified' as const };

    const now = Date.now();
    const attemptId = randomUUID();
    const rateRef = db.doc(`customerVerificationRateLimits/${digest(uid)}`);
    try {
        await db.runTransaction(async tx => {
            const snapshot = await tx.get(rateRef);
            const data = snapshot.data();
            const current: VerificationRateState | undefined = data
                && typeof data.windowStartedAt === 'number'
                && typeof data.lastAttemptAt === 'number'
                && typeof data.count === 'number'
                ? {
                    windowStartedAt: data.windowStartedAt,
                    lastAttemptAt: data.lastAttemptAt,
                    count: data.count,
                    deliveryState: data.deliveryState === 'pending' || data.deliveryState === 'sent' || data.deliveryState === 'ambiguous'
                        ? data.deliveryState
                        : undefined,
                }
                : undefined;
            const next = nextVerificationRateState(current, now);
            tx.set(rateRef, {
                ...next,
                previousLastAttemptAt: current?.lastAttemptAt ?? 0,
                attemptId,
                expiresAt: Timestamp.fromMillis(next.windowStartedAt + 30 * 24 * 60 * 60 * 1000),
                updatedAt: FieldValue.serverTimestamp(),
            });
        });
    } catch (error) {
        if (error instanceof Error && error.message === 'verification-cooldown') {
            throw new HttpsError('resource-exhausted', 'Espera un minuto antes de solicitar otro correo.');
        }
        if (error instanceof Error && error.message === 'verification-daily-limit') {
            throw new HttpsError('resource-exhausted', 'Alcanzaste el límite diario. Inténtalo más tarde.');
        }
        if (error instanceof Error && error.message === 'verification-result-ambiguous') {
            throw new HttpsError('resource-exhausted', 'No pudimos confirmar si el último correo se envió. Revisa tu bandeja antes de volver a intentarlo.');
        }
        throw error;
    }

    const settleAttempt = async (outcome: 'definitive' | 'ambiguous' | 'sent') => {
        await db.runTransaction(async tx => {
            const snapshot = await tx.get(rateRef);
            const data = snapshot.data();
            if (!data || data.attemptId !== attemptId || data.deliveryState !== 'pending') return;
            if (outcome === 'definitive') {
                const current: VerificationRateState = {
                    windowStartedAt: data.windowStartedAt,
                    lastAttemptAt: data.lastAttemptAt,
                    count: data.count,
                    deliveryState: 'pending',
                };
                const rolledBack = rollbackDefinitiveVerificationAttempt(
                    current,
                    typeof data.previousLastAttemptAt === 'number' ? data.previousLastAttemptAt : 0,
                );
                tx.set(rateRef, {
                    ...rolledBack,
                    attemptId: FieldValue.delete(),
                    previousLastAttemptAt: FieldValue.delete(),
                    updatedAt: FieldValue.serverTimestamp(),
                }, { merge: true });
                return;
            }
            tx.update(rateRef, {
                deliveryState: outcome,
                previousLastAttemptAt: FieldValue.delete(),
                updatedAt: FieldValue.serverTimestamp(),
            });
        });
    };

    let customActionUrl: string;
    try {
        const firebaseActionLink = await getAuth().generateEmailVerificationLink(accountEmail);
        const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'briz-4ef3a';
        customActionUrl = buildBrizVerificationUrl(firebaseActionLink, language, projectId, process.env.FIREBASE_AUTH_EMULATOR_HOST);
    } catch {
        await settleAttempt('definitive').catch(() => logger.error('Customer verification rate rollback failed.'));
        logger.error('Customer verification action link generation failed.');
        throw new HttpsError('unavailable', 'No pudimos preparar el enlace de verificación. Inténtalo más tarde.');
    }

    let payload;
    try {
        payload = createVerificationEmail(accountEmail, customActionUrl, language);
    } catch {
        await settleAttempt('definitive').catch(() => logger.error('Customer verification rate rollback failed.'));
        logger.error('Customer verification email rendering failed.');
        throw new HttpsError('unavailable', 'No pudimos preparar el correo de verificación. Inténtalo más tarde.');
    }

    try {
        const idempotencyKey = `briz-customer-verification/${digest(uid)}/${attemptId}`;
        const useEmulatorMailer = process.env.FUNCTIONS_EMULATOR === 'true'
            && (process.env.GCLOUD_PROJECT || '').startsWith('demo-')
            && process.env.BRIZ_VERIFICATION_MAILER === 'mock';
        if (useEmulatorMailer) {
            await db.collection('_emulatorVerificationOutbox').add({
                ...payload,
                idempotencyKey,
                createdAt: FieldValue.serverTimestamp(),
            });
        } else {
            const resend = new Resend(RESEND_API_KEY.value());
            await deliverVerificationEmail(resend.emails, payload, idempotencyKey);
        }
    } catch (error) {
        const outcome = error instanceof VerificationDeliveryError ? error.outcome : 'definitive';
        await settleAttempt(outcome).catch(() => logger.error('Customer verification attempt settlement failed.'));
        logger.error('Resend customer verification delivery failed.');
        const message = outcome === 'ambiguous'
            ? 'No pudimos confirmar el resultado del envío. Revisa tu bandeja antes de volver a intentarlo.'
            : 'No pudimos enviar el correo de verificación. Puedes intentarlo de nuevo en un momento.';
        throw new HttpsError('unavailable', message);
    }

    try {
        await settleAttempt('sent');
    } catch {
        await settleAttempt('ambiguous').catch(() => logger.error('Customer verification ambiguous state update failed.'));
        logger.error('Customer verification delivery result could not be saved.');
        throw new HttpsError('unavailable', 'No pudimos confirmar el resultado del envío. Revisa tu bandeja antes de volver a intentarlo.');
    }
    return { status: 'sent' as const };
});

export const getMyRentals = onCall(callable(), async (request) => {
    const { uid, email } = requireAuth(request, true);
    const profile = (await db.doc(`customerProfiles/${uid}`).get()).data();
    const legacyCustomerId = cleanString(profile?.legacyCustomerId, 120);
    const legacyRecord = legacyCustomerId ? (await db.doc(`customers/${legacyCustomerId}`).get()).data() : undefined;
    const emails = [...new Set([email, cleanString(legacyRecord?.email, 200)].filter(Boolean))];
    const queries = [db.collection('rentals').where('customerUid', '==', uid).limit(100).get()];
    emails.forEach((value) => queries.push(db.collection('rentals').where('customerEmail', '==', value).limit(100).get()));
    if (legacyCustomerId) queries.push(db.collection('rentals').where('customerId', '==', legacyCustomerId).limit(100).get());
    const results = await Promise.all(queries);
    const docs = new Map<string, QueryDocumentSnapshot<DocumentData>>();
    results.flatMap((result) => result.docs).forEach((snapshot) => docs.set(snapshot.id, snapshot));
    return { rentals: [...docs.values()].map((snapshot) => ({ id: snapshot.id, ...snapshot.data() })) };
});

export const getAdminCustomers = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    const roleSnap = await db.doc(`adminUsers/${uid}`).get();
    const role = roleSnap.data();
    if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) {
        throw new HttpsError('permission-denied', 'No tienes permiso para consultar clientes.');
    }
    const cursor = exactObject(request.data) ? cleanString(request.data.cursor, 150) : '';
    let query = db.collection('customers').orderBy(FieldPath.documentId()).limit(200);
    if (role.role !== 'admin' && role.store !== 'all') query = query.where('store', '==', role.store).orderBy(FieldPath.documentId()).limit(200);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    const customers = page.docs.map((snapshot) => {
        const data = snapshot.data();
        const registrationSource = data.registrationSource === 'web' || data.registrationSource === 'manual'
            ? data.registrationSource
            : data.authUid ? 'web' : undefined;
        const profileStatus = data.profileStatus === 'complete' || data.profileStatus === 'incomplete'
            ? data.profileStatus
            : cleanString(data.name, 120).length >= 2
                && cleanString(data.phone, 40).replace(/\D/g, '').length >= 7
                && cleanString(data.ci, 40).length >= 3 ? 'complete' : 'incomplete';
        for (const field of ['password', 'passwordHash', 'autofotoUrl', 'documentoUrl', 'documentoReversoUrl', 'autofotoPath', 'documentoPath', 'documentoReversoPath']) delete data[field];
        delete data.authUid;
        return { ...data, ...(registrationSource ? { registrationSource } : {}), profileStatus, id: snapshot.id };
    });
    return { customers, nextCursor: page.size === 200 ? page.docs.at(-1)?.id || null : null };
});

export const getAdminCustomerFiles = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Cliente inválido.');
    const roleSnap = await db.doc(`adminUsers/${uid}`).get();
    const role = roleSnap.data();
    if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) {
        throw new HttpsError('permission-denied', 'No tienes permiso para consultar archivos de clientes.');
    }
    const customerId = cleanString(request.data.customerId, 150);
    if (!customerId || customerId.includes('/')) throw new HttpsError('invalid-argument', 'Cliente inválido.');
    const customerSnap = await db.doc(`customers/${customerId}`).get();
    if (!customerSnap.exists) throw new HttpsError('not-found', 'No se encontró el cliente.');
    const customer = customerSnap.data()!;
    if (role.role === 'manager' && role.store !== 'all' && (!customer.store || customer.store !== role.store)) {
        throw new HttpsError('permission-denied', 'El cliente pertenece a otra sucursal.');
    }
    const claimedOwnerUid = cleanString(customer.authUid, 150);
    const ownerProfileSnap = claimedOwnerUid && !claimedOwnerUid.includes('/')
        ? await db.doc(`customerProfiles/${claimedOwnerUid}`).get()
        : null;
    const ownerProfile = ownerProfileSnap?.data();
    const verifiedOwnerUid = ownerProfileSnap?.exists
        && ownerProfile?.authUid === claimedOwnerUid
        && (ownerProfile?.legacyCustomerId === customerId
            || (claimedOwnerUid === customerId && !ownerProfile?.legacyCustomerId))
        ? claimedOwnerUid
        : '';
    const ownerUid = verifiedOwnerUid || customerId;
    const [privateSnap, legacySnap] = await Promise.all([
        db.doc(`customerPrivate/${ownerUid}`).get(),
        db.doc(`customers/${customerId}`).get(),
    ]);
    const privateData = privateSnap.data() || {};
    const legacyData = legacySnap.data() || {};
    const bucket = getStorage().bucket();
    const resolveObjectPath = (value: unknown): string => {
        const reference = cleanString(value, 1500);
        if (!reference) return '';

        let objectPath = reference;
        if (reference.startsWith('gs://')) {
            const match = /^gs:\/\/([^/]+)\/(.+)$/.exec(reference);
            if (!match || !bucketNamesMatch(match[1], bucket.name)) return '';
            objectPath = match[2];
        } else if (/^https?:\/\//i.test(reference)) {
            try {
                const url = new URL(reference);
                if (url.protocol !== 'https:' || url.hostname !== 'firebasestorage.googleapis.com') return '';
                const match = /^\/v0\/b\/([^/]+)\/o\/(.+)$/.exec(url.pathname);
                if (!match || !bucketNamesMatch(match[1], bucket.name)) return '';
                objectPath = decodeURIComponent(match[2]);
            } catch {
                return '';
            }
        } else if (reference.includes('?') || reference.includes('#')) {
            return '';
        }

        // Refuse ambiguous encodings and path traversal rather than guessing how
        // a legacy URL was normalized by Storage or an intermediary.
        if (objectPath.includes('%') || objectPath.includes('\\') || [...objectPath].some((character) => {
            const code = character.charCodeAt(0);
            return code <= 0x1f || code === 0x7f;
        })) return '';
        const segments = objectPath.split('/');
        if (segments.length < 3 || segments.some((segment) => !segment || segment === '.' || segment === '..')) return '';

        const ownedLegacyRoots = new Set([customerId, ...(verifiedOwnerUid ? [verifiedOwnerUid] : [])].map((id) => `customers/${id}/`));
        if (verifiedOwnerUid && objectPath.startsWith(`customerUploads/${verifiedOwnerUid}/`)) return objectPath;
        if (customer.registrationSource === 'manual' && !customer.authUid && objectPath.startsWith(`customerUploads/manual/${customerId}/`)) return objectPath;
        if ([...ownedLegacyRoots].some((root) => objectPath.startsWith(root))) return objectPath;
        return '';
    };
        let totalAggregateBytes = 0;
        const MAX_TOTAL_AGGREGATE_BYTES = 6 * 1024 * 1024; // 6MB total payload ceiling across all 3 customer files
        const MAX_FALLBACK_FILE_SIZE = 2 * 1024 * 1024;    // 2MB individual file ceiling for emergency fallback

        const signFile = async (...candidates: unknown[]): Promise<{ url: string | null; state: 'available' | 'missing' | 'needs_review' | 'technical_error'; error?: string; fallbackReason?: string }> => {
        // 1. Check if candidate is a legacy inline base64 data URL before length truncations
        for (const candidate of candidates) {
            if (typeof candidate === 'string' && candidate.startsWith('data:image/') && candidate.includes(';base64,')) {
                if (candidate.length > 2 * 1024 * 1024) {
                    return { url: null, state: 'technical_error', error: 'Archivo embebido excede el tamaño máximo permitido de 2MB.' };
                }
                totalAggregateBytes += candidate.length;
                if (totalAggregateBytes > MAX_TOTAL_AGGREGATE_BYTES) {
                    return { url: null, state: 'technical_error', error: 'El tamaño acumulado de documentos supera el límite de seguridad de 6MB.' };
                }
                return { url: candidate, state: 'available', fallbackReason: 'legacy_embedded_data_url' };
            }
        }

        const references = candidates.map(value => (typeof value === 'string' && !value.startsWith('data:') ? cleanString(value, 1500) : '')).filter(Boolean);
        const resolvedPaths = [...new Set(references.map(resolveObjectPath).filter(Boolean))];
        const hasUnresolvableReference = references.some(value => !resolveObjectPath(value));
        if (!resolvedPaths.length) return { url: null, state: 'needs_review' };

        // Expand candidate paths to include format variants (e.g. .jpg <-> .jpeg)
        const validPaths = [...new Set(resolvedPaths.flatMap(getPathVariants))];

        let file: ReturnType<typeof bucket.file> | undefined;
        let storageAccessError = false;
        for (const path of validPaths) {
            try {
                const candidate = bucket.file(path);
                const [exists] = await candidate.exists();
                if (exists) { file = candidate; break; }
            } catch (err: any) {
                storageAccessError = true;
            }
        }
        if (!file) {
            if (storageAccessError) {
                return { url: null, state: 'technical_error', error: 'Error de acceso a Storage o permisos insuficientes en el bucket.' };
            }
            return { url: null, state: hasUnresolvableReference ? 'needs_review' : 'missing' };
        }

        // The Storage Emulator has no signing identity. In local tests only,
        // return the already-authorized bytes through this callable response;
        // production always attempts a five-minute signed URL.
        if (process.env.FUNCTIONS_EMULATOR === 'true' || process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
            const [[contents], [metadata]] = await Promise.all([file.download(), file.getMetadata()]);
            return { url: `data:${metadata.contentType || 'image/jpeg'};base64,${contents.toString('base64')}`, state: 'available' };
        }

        try {
            const [url] = await file.getSignedUrl({ action: 'read', expires: Date.now() + 5 * 60 * 1000, version: 'v4' });
            return { url, state: 'available' };
        } catch (signErr: any) {
            // Emergency fallback: used only if Cloud Functions runtime identity lacks roles/iam.serviceAccountTokenCreator.
            // Enforce 2MB individual limit and 6MB aggregate limit to prevent Cloud Functions OOM and payload exhaustion.
            try {
                const [metadata] = await file.getMetadata();
                const fileSize = Number(metadata.size) || 0;
                if (fileSize > MAX_FALLBACK_FILE_SIZE) {
                    return {
                        url: null,
                        state: 'technical_error',
                        error: `El archivo supera el límite de 2MB para descarga directa (${Math.round(fileSize / (1024 * 1024))}MB > 2MB). Se requiere configurar el rol IAM 'Service Account Token Creator' en Google Cloud para URLs firmadas V4.`,
                    };
                }
                totalAggregateBytes += fileSize * 1.37;
                if (totalAggregateBytes > MAX_TOTAL_AGGREGATE_BYTES) {
                    return {
                        url: null,
                        state: 'technical_error',
                        error: 'El tamaño total acumulado de documentos supera el límite de 6MB para streaming directo. Configure el rol IAM V4.',
                    };
                }
                const contentType = String(metadata.contentType || 'image/jpeg');
                const isAllowedType = contentType.startsWith('image/') || contentType === 'application/pdf';
                if (!isAllowedType) {
                    return {
                        url: null,
                        state: 'technical_error',
                        error: 'Tipo de archivo no admitido para visualización privada.',
                    };
                }
                const [contents] = await file.download();
                return {
                    url: `data:${contentType};base64,${contents.toString('base64')}`,
                    state: 'available',
                    fallbackReason: 'iam_signing_unsupported',
                };
            } catch (downloadErr: any) {
                return {
                    url: null,
                    state: 'technical_error',
                    error: 'La cuenta de servicio de backend no tiene permiso para firmar URLs V4 ni para descargar el objeto de Storage.',
                };
            }
        }
    };
    const fields = [
        ['autofoto', ['autofotoPath', 'autofotoUrl', 'selfiePath', 'selfieUrl', 'photoPath', 'photoUrl']],
        ['documento', ['documentoPath', 'documentoUrl', 'documentFrontPath', 'documentFrontUrl']],
        ['documentoReverso', ['documentoReversoPath', 'documentoReversoUrl', 'documentBackPath', 'documentBackUrl']],
    ] as const;
    const resolvedFiles = await Promise.all(fields.map(async ([name, pathFields]) => [
        name,
        await signFile(...pathFields.flatMap((field) => [privateData[field], legacyData[field]])),
    ] as const));
    const files = Object.fromEntries(resolvedFiles) as Record<string, { url: string | null; state: 'available' | 'missing' | 'needs_review' | 'technical_error'; error?: string; fallbackReason?: string }>;
    return { files, expiresInSeconds: 300 };
});

export const uploadManualCustomerPrivateFile = onRequest({
    cors: [/^https:\/\/(?:[a-z0-9-]+\.)?briz\.com\.bo$/, /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/],
}, async (request, response) => {
    if (request.method !== 'POST') { response.status(405).json({ error: 'Método no permitido.' }); return; }
    const authorization = String(request.headers.authorization || '');
    const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1] || '';
    if (!token) { response.status(401).json({ error: 'Inicia sesión para subir el documento.' }); return; }
    let uid = '';
    try { uid = (await getAuth().verifyIdToken(token)).uid; }
    catch { response.status(401).json({ error: 'La sesión no es válida. Vuelve a iniciar sesión.' }); return; }
    const customerId = cleanString(request.headers['x-customer-id'], 150);
    const label = cleanString(request.headers['x-file-label'], 32);
    const suppliedHash = cleanString(request.headers['x-file-sha256'], 64).toLowerCase();
    const fileKeyByLabel = { autofoto: 'autofotoPath', documento: 'documentoPath', documentoReverso: 'documentoReversoPath' } as const;
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(customerId) || !(label in fileKeyByLabel)) {
        response.status(400).json({ error: 'La ficha o tipo de documento no es válido.' }); return;
    }
    const contentType = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const body = request.rawBody;
    const roleRef = db.doc(`adminUsers/${uid}`);
    const customerRef = db.doc(`customers/${customerId}`);
    const [roleSnap, customerSnap] = await Promise.all([roleRef.get(), customerRef.get()]);
    const role = roleSnap.data();
    const customer = customerSnap.data();
    if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) {
        response.status(403).json({ error: 'No tienes permiso para adjuntar archivos de clientes.' }); return;
    }
    if (!customerSnap.exists || customer?.registrationSource !== 'manual' || customer.authUid) {
        response.status(403).json({ error: 'Los documentos solo se pueden asociar a una ficha interna de tienda.' }); return;
    }
    if (role.role === 'manager' && role.store !== 'all' && customer.store !== role.store) {
        response.status(403).json({ error: 'El cliente pertenece a otra sucursal.' }); return;
    }
    if (!await validatePrivateDocumentImage(body, contentType, suppliedHash)) {
        response.status(400).json({ error: 'Usa una imagen JPEG, PNG o WebP válida de hasta 10 MB con una huella correcta.' }); return;
    }

    const extension = contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/png' ? 'png' : 'webp';
    const storagePath = `customerUploads/manual/${customerId}/${label}_${randomUUID().replaceAll('-', '')}.${extension}`;
    const file = getStorage().bucket().file(storagePath);
    try {
        await file.save(body, { resumable: false, metadata: { contentType, cacheControl: 'private, no-store', metadata: { uploadedBy: uid, sha256: suppliedHash } } });
        const privateRef = db.doc(`customerPrivate/${customerId}`);
        const auditRef = db.collection('customerPrivateFileAudits').doc();
        const field = fileKeyByLabel[label as keyof typeof fileKeyByLabel];
        const duplicate = await db.runTransaction(async (tx) => {
            const [latestRole, latestCustomer, privateSnap] = await Promise.all([tx.get(roleRef), tx.get(customerRef), tx.get(privateRef)]);
            const latestRoleData = latestRole.data();
            const latestCustomerData = latestCustomer.data();
            if (!latestRole.exists || latestRoleData?.active !== true || !['admin', 'manager'].includes(String(latestRoleData.role))) {
                throw new HttpsError('permission-denied', 'Tu permiso administrativo ya no está activo.');
            }
            if (!latestCustomer.exists || latestCustomerData?.registrationSource !== 'manual' || latestCustomerData.authUid
                || (latestRoleData.role === 'manager' && latestRoleData.store !== 'all' && latestCustomerData.store !== latestRoleData.store)) {
                throw new HttpsError('permission-denied', 'No tienes acceso a esta ficha interna o pertenece a otra sucursal.');
            }
            if (privateSnap.data()?.[field]) {
                if (privateSnap.data()?.[`${field}Sha256`] === suppliedHash) return true;
                throw new HttpsError('already-exists', 'Ya hay un archivo distinto para este campo.');
            }
            const at = Timestamp.now();
            tx.set(privateRef, { [field]: storagePath, [`${field}Sha256`]: suppliedHash, updatedAt: at }, { merge: true });
            tx.create(auditRef, { customerId, actorUid: uid, store: String(latestCustomerData.store || ''), label, storagePath, action: 'uploaded', createdAt: at });
            return false;
        });
        if (duplicate) await file.delete({ ignoreNotFound: true });
        response.status(duplicate ? 200 : 201).json({ ok: true, label, duplicate });
    } catch (error) {
        await file.delete({ ignoreNotFound: true }).catch(() => undefined);
        logger.error('Manual customer private upload failed', { uid, customerId, label, error });
        response.status(error instanceof HttpsError && error.code === 'already-exists' ? 409 : error instanceof HttpsError && error.code === 'permission-denied' ? 403 : 500)
            .json({ error: error instanceof Error ? error.message : 'No se pudo guardar el documento.' });
    }
});

/** Store a group identity image privately; never expose its storage path to clients. */
export const uploadRentalCustodyDocument = onRequest({
    cors: [/^https:\/\/(?:[a-z0-9-]+\.)?briz\.com\.bo$/, /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/],
}, async (request, response) => {
    if (request.method !== 'POST') { response.status(405).json({ error: 'Método no permitido.' }); return; }
    const token = String(request.headers.authorization || '').match(/^Bearer\s+(.+)$/i)?.[1];
    let uid: string;
    try { if (!token) throw new Error('missing token'); uid = (await getAuth().verifyIdToken(token)).uid; }
    catch { response.status(401).json({ error: 'Inicia sesión para subir el documento.' }); return; }
    const rentalId = cleanString(request.headers['x-rental-id'], 150);
    const hash = cleanString(request.headers['x-file-sha256'], 64).toLowerCase();
    const contentType = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const body = request.rawBody;
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(rentalId)) { response.status(400).json({ error: 'Alquiler inválido.' }); return; }
    const roleRef = db.doc(`adminUsers/${uid}`);
    const rentalRef = db.doc(`rentals/${rentalId}`);
    const [roleSnap, rentalSnap] = await Promise.all([roleRef.get(), rentalRef.get()]);
    const role = roleSnap.data();
    const rental = rentalSnap.data();
    if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))
        || !rentalSnap.exists || !rental?.reservationCode || !rental.store
        || (role.role === 'manager' && role.store !== 'all' && role.store !== rental.store)) {
        response.status(403).json({ error: 'No tienes acceso a este alquiler.' }); return;
    }
    if (!await validatePrivateDocumentImage(body, contentType, hash)) {
        response.status(400).json({ error: 'Imagen inválida.' }); return;
    }
    const group = String(rental.reservationCode);
    const documentRef = db.collection('rentalPrivateDocuments').doc(digest(`${group}:${hash}`));
    const extension = contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/png' ? 'png' : 'webp';
    const path = `rental-private-documents/${randomUUID()}.${extension}`;
    const file = getStorage().bucket().file(path);
    try {
        await file.save(body, { resumable: false, metadata: { contentType, cacheControl: 'private, no-store' } });
        const duplicate = await db.runTransaction(async tx => {
            const [latestRole, latestRental, existing] = await Promise.all([tx.get(roleRef), tx.get(rentalRef), tx.get(documentRef)]);
            const actor = latestRole.data();
            const current = latestRental.data();
            if (actor?.active !== true || !['admin', 'manager'].includes(String(actor.role)) || !current
                || current.reservationCode !== group || current.store !== rental.store
                || (actor.role === 'manager' && actor.store !== 'all' && actor.store !== current.store)) {
                throw new HttpsError('permission-denied', 'No tienes acceso a este alquiler.');
            }
            if (existing.exists) {
                if (existing.get('rentalId') === rentalId && current.rentalPrivateDocumentId === documentRef.id) return true;
                throw new HttpsError('already-exists', 'Esta imagen ya fue registrada en el grupo.');
            }
            if (current.documentCustodyType && current.documentCustodyType !== 'pending') {
                throw new HttpsError('failed-precondition', 'Esta bicicleta ya tiene una custodia registrada.');
            }
            const at = Timestamp.now();
            tx.create(documentRef, { reservationCode: group, rentalId, store: current.store, type: 'digital', status: 'held', storagePath: path, sha256: hash, registeredBy: uid, registeredAt: at, history: [] });
            tx.update(rentalRef, { documentCustodyType: 'digital', documentCustodyStatus: 'verified', rentalPrivateDocumentId: documentRef.id,
                documentCustodyHistory: FieldValue.arrayUnion({ action: 'digital_document_uploaded', actorUid: uid, at: at.toDate().toISOString(), store: current.store }), updatedAt: at.toDate().toISOString(), lastUpdatedBy: uid });
            tx.create(db.collection('rentalPrivateDocumentAudits').doc(), { documentId: documentRef.id, rentalId, reservationCode: group, store: current.store, actorUid: uid, action: 'uploaded', at });
            return false;
        });
        if (duplicate) await file.delete({ ignoreNotFound: true });
        response.status(duplicate ? 200 : 201).json({ ok: true, documentId: documentRef.id, duplicate });
    } catch (error) {
        await file.delete({ ignoreNotFound: true }).catch(() => undefined);
        const status = error instanceof HttpsError && ['already-exists', 'failed-precondition'].includes(error.code) ? 409 : error instanceof HttpsError && error.code === 'permission-denied' ? 403 : 500;
        logger.error('Rental custody upload failed', { uid, rentalId, code: error instanceof HttpsError ? error.code : 'internal' });
        response.status(status).json({ error: status === 409 ? 'Esta imagen ya fue registrada en el grupo.' : status === 403 ? 'No tienes acceso a este alquiler.' : 'No se pudo guardar el documento.' });
    }
});

/** Short-lived access is issued only after checking the current role and branch. */
export const getRentalCustodyDocument = onCall(callable(), async request => {
    const { uid } = requireAuth(request);
    const rentalId = cleanString(request.data?.rentalId, 150);
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(rentalId)) throw new HttpsError('invalid-argument', 'Alquiler inválido.');
    const roleRef = db.doc(`adminUsers/${uid}`);
    const rentalRef = db.doc(`rentals/${rentalId}`);
    const result = await db.runTransaction(async tx => {
        const [roleSnap, rentalSnap] = await Promise.all([tx.get(roleRef), tx.get(rentalRef)]);
        const role = roleSnap.data();
        requireRentalAdmin(role);
        const rental = rentalSnap.data();
        if (!rental || !rental.rentalPrivateDocumentId || !rental.store || (role?.role === 'manager' && role.store !== 'all' && role.store !== rental.store)) {
            throw new HttpsError('permission-denied', 'Documento no disponible.');
        }
        const documentRef = db.doc(`rentalPrivateDocuments/${rental.rentalPrivateDocumentId}`);
        const doc = await tx.get(documentRef);
        const data = doc.data();
        if (!data || !['held', 'closed'].includes(data.status) || data.rentalId !== rentalId || data.reservationCode !== rental.reservationCode || data.store !== rental.store
            || typeof data.storagePath !== 'string' || !/^rental-private-documents\/[0-9a-f-]+\.(jpg|png|webp)$/.test(data.storagePath)) {
            throw new HttpsError('permission-denied', 'Documento no disponible.');
        }
        tx.create(db.collection('rentalPrivateDocumentAudits').doc(), { documentId: doc.id, rentalId, reservationCode: rental.reservationCode,
            store: rental.store, actorUid: uid, action: 'access_requested', at: Timestamp.now() });
        return { path: data.storagePath as string };
    });
    const file = getStorage().bucket().file(result.path);
    try {
        if (process.env.FUNCTIONS_EMULATOR === 'true' && process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw new Error('Emulator cannot sign');
        const [url] = await file.getSignedUrl({ action: 'read', expires: Date.now() + 60_000, version: 'v4' });
        return { url, expiresInSeconds: 60 };
    } catch {
        const [metadata] = await file.getMetadata();
        if (Number(metadata.size) > 2 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(String(metadata.contentType))) {
            throw new HttpsError('failed-precondition', 'No se puede visualizar el archivo sin acceso de firma configurado.');
        }
        const [bytes] = await file.download();
        return { url: `data:${metadata.contentType};base64,${bytes.toString('base64')}`, expiresInSeconds: 60 };
    }
});

/** Close one digital custody record without changing other units or deleting evidence. */
export const closeRentalCustodyDocument = onCall(callable(), async request => {
    const { uid } = requireAuth(request);
    const rentalId = cleanString(request.data?.rentalId, 150);
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(rentalId)) throw new HttpsError('invalid-argument', 'Alquiler inválido.');
    return db.runTransaction(async tx => {
        const [roleSnap, rentalSnap] = await Promise.all([tx.get(db.doc(`adminUsers/${uid}`)), tx.get(db.doc(`rentals/${rentalId}`))]);
        const role = roleSnap.data(); requireRentalAdmin(role);
        const rental = rentalSnap.data();
        if (!rental?.rentalPrivateDocumentId || !rental.store || (role?.role === 'manager' && role.store !== 'all' && role.store !== rental.store)) throw new HttpsError('permission-denied', 'Documento no disponible.');
        const docRef = db.doc(`rentalPrivateDocuments/${rental.rentalPrivateDocumentId}`);
        const docSnap = await tx.get(docRef);
        if (!docSnap.exists || docSnap.get('rentalId') !== rentalId || docSnap.get('store') !== rental.store || docSnap.get('reservationCode') !== rental.reservationCode) throw new HttpsError('permission-denied', 'Documento no disponible.');
        if (docSnap.get('status') === 'closed') return { duplicate: true };
        if (docSnap.get('status') !== 'held') throw new HttpsError('failed-precondition', 'Esta custodia ya no se puede cerrar.');
        const now = Timestamp.now();
        const event = { action: 'digital_custody_closed', actorUid: uid, at: now.toDate().toISOString(), store: rental.store };
        tx.update(docRef, { status: 'closed', closedAt: now, history: FieldValue.arrayUnion(event) });
        tx.update(rentalSnap.ref, { documentCustodyStatus: 'returned', documentCustodyHistory: FieldValue.arrayUnion(event), updatedAt: event.at, lastUpdatedBy: uid });
        tx.create(db.collection('rentalPrivateDocumentAudits').doc(), { documentId: docRef.id, rentalId, reservationCode: rental.reservationCode, store: rental.store, actorUid: uid, action: 'closed', at: now });
        return { duplicate: false };
    });
});

/** BRIZ retains closed identity images for at least 30 days by default. */
export const deleteRentalCustodyDocument = onCall(callable(), async request => {
    const { uid } = requireAuth(request);
    const rentalId = cleanString(request.data?.rentalId, 150);
    const reason = cleanString(request.data?.reason, 200);
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(rentalId) || reason.length < 8 || /\d{5,}/.test(reason) || request.data?.confirmed !== true) {
        throw new HttpsError('invalid-argument', 'Confirma la eliminación e indica un motivo sin números de identidad.');
    }
    const result = await db.runTransaction(async tx => {
        const [role, rental, policy] = await Promise.all([tx.get(db.doc(`adminUsers/${uid}`)), tx.get(db.doc(`rentals/${rentalId}`)), tx.get(db.doc('settings/rental_document_retention'))]);
        if (role.get('active') !== true || role.get('role') !== 'admin') throw new HttpsError('permission-denied', 'Solo administración puede eliminar documentos.');
        const row = rental.data();
        if (!row?.rentalPrivateDocumentId) throw new HttpsError('not-found', 'No existe un documento privado para este alquiler.');
        const ref = db.doc(`rentalPrivateDocuments/${row.rentalPrivateDocumentId}`);
        const document = await tx.get(ref);
        const data = document.data();
        if (!data || data.rentalId !== rentalId || data.reservationCode !== row.reservationCode || data.store !== row.store) throw new HttpsError('permission-denied', 'Documento no disponible.');
        if (data.status === 'deleted') return { duplicate: true, path: '', documentId: ref.id };
        const days = policy.exists ? policy.get('retentionDays') : 30;
        if (!Number.isInteger(days) || days < 30 || days > 3650) throw new HttpsError('failed-precondition', 'La política debe conservar los documentos entre 30 y 3650 días.');
        const closedAt = data.closedAt instanceof Timestamp ? data.closedAt.toMillis() : 0;
        if (!closedAt || Date.now() < closedAt + days * 86_400_000 || !['closed', 'deleting'].includes(data.status)) throw new HttpsError('failed-precondition', 'El documento aún debe conservarse o su custodia sigue abierta.');
        if (typeof data.storagePath !== 'string' || !/^rental-private-documents\/[0-9a-f-]+\.(jpg|png|webp)$/.test(data.storagePath)) throw new HttpsError('failed-precondition', 'Ruta privada inválida.');
        if (data.status === 'closed') {
            const at = Timestamp.now();
            tx.update(ref, { status: 'deleting' });
            tx.create(db.collection('rentalPrivateDocumentAudits').doc(), { documentId: ref.id, rentalId, reservationCode: row.reservationCode, store: row.store, actorUid: uid, action: 'deletion_requested', reason, at });
        }
        return { duplicate: false, path: data.storagePath as string, documentId: ref.id };
    });
    if (result.duplicate) return { duplicate: true };
    await getStorage().bucket().file(result.path).delete({ ignoreNotFound: true });
    await db.runTransaction(async tx => {
        const ref = db.doc(`rentalPrivateDocuments/${result.documentId}`);
        const current = await tx.get(ref);
        if (current.get('status') === 'deleted') return;
        if (current.get('status') !== 'deleting' || current.get('storagePath') !== result.path) throw new HttpsError('failed-precondition', 'La custodia cambió durante la eliminación.');
        const at = Timestamp.now();
        tx.update(ref, { status: 'deleted', storagePath: FieldValue.delete(), deletedAt: at, deletedBy: uid });
        tx.update(db.doc(`rentals/${rentalId}`), { rentalPrivateDocumentDeleted: true });
        tx.create(db.collection('rentalPrivateDocumentAudits').doc(), { documentId: ref.id, rentalId, reservationCode: current.get('reservationCode'), store: current.get('store'), actorUid: uid, action: 'deleted', at });
    });
    return { duplicate: false };
});

export const createRentalGroup = onCall(callable(), async (request) => {
    const { uid, email } = requireAuth(request, true);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Solicitud inválida.');
    const adminManual = request.data.adminManual === true;
    const actorRoleRef = db.doc(`adminUsers/${uid}`);
    const actorRoleSnap = adminManual ? await actorRoleRef.get() : null;
    const actorRole = actorRoleSnap?.data();
    if (adminManual && (!actorRoleSnap?.exists || actorRole?.active !== true || !['admin', 'manager'].includes(String(actorRole.role)))) {
        throw new HttpsError('permission-denied', 'Solo un administrador o manager puede registrar alquileres manuales.');
    }
    const manualInput = adminManual && exactObject(request.data.adminCustomer) ? request.data.adminCustomer : null;
    const manualCustomerPending = adminManual && request.data.adminCustomerPending === true;
    const manualQuickPhone = manualCustomerPending ? cleanString(request.data.adminCustomerPhone, 40) : '';
    const manualQuickName = manualCustomerPending ? cleanString(request.data.adminCustomerName, 120) : '';
    const immediateManualEntry = adminManual && request.data.adminImmediateWalkIn === true;
    const requestedCustodyType = immediateManualEntry ? String(request.data.adminDocumentCustodyType || 'pending') : 'pending';
    const manualDocumentCustodyType = requestedCustodyType === 'physical' || requestedCustodyType === 'digital' || requestedCustodyType === 'pending'
        ? requestedCustodyType : 'pending';
    const manualDocumentCustodyNote = adminManual ? cleanString(request.data.adminDocumentCustodyNote, 240) : '';
    const unitCustody = immediateManualEntry && request.data.adminUnitCustody !== undefined
        ? parseUnitCustody(request.data.adminUnitCustody) : null;
    if (unitCustody?.some(doc => doc.type === 'digital') && requestedCustodyType !== 'digital') {
        throw new HttpsError('invalid-argument', 'Vincula la identificación privada del cliente antes de indicar custodia digital.');
    }
    if (adminManual && !manualInput && !manualCustomerPending) throw new HttpsError('invalid-argument', 'Selecciona un cliente o registra el alquiler como cliente pendiente.');
    if (adminManual && manualInput && manualCustomerPending) throw new HttpsError('invalid-argument', 'La solicitud no puede asociar un cliente y quedar pendiente a la vez.');
    const newManualCustomer = Boolean(manualInput && !cleanString(manualInput.id, 120));
    const manualCustomerRef = manualInput
        ? db.doc(`customers/${newManualCustomer ? db.collection('customers').doc().id : cleanString(manualInput.id, 120)}`)
        : null;
    const manualProfile = newManualCustomer && manualInput
        ? validateManualCustomerProfile(manualInput)
        : null;
    const manualNotes = adminManual ? cleanString(request.data.adminNotes, 1000) : '';
    const manualPaymentStatus = adminManual && request.data.adminPaymentStatus === 'paid' ? 'paid' : undefined;
    const manualDelivery = adminManual && request.data.adminDeliveryService === true;
    const manualPickup = adminManual && request.data.adminPickupService === true;
    const manualMapsLink = adminManual && typeof request.data.adminMapsLink === 'string'
        && /^https:\/\/www\.google\.com\/maps\//.test(request.data.adminMapsLink)
        ? cleanString(request.data.adminMapsLink, 500) : '';
    const input = validateBooking(request.data);
    const manualImmediateWalkIn = immediateManualEntry;
    if (manualCustomerPending) {
        const todayInBolivia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date());
        if (!manualImmediateWalkIn || input.date !== todayInBolivia) {
            throw new HttpsError('failed-precondition', 'Cliente pendiente solo se permite para una atención inmediata de mostrador del día actual.');
        }
        const phoneDigits = manualQuickPhone.replace(/\D/g, '');
        if (phoneDigits.length < 7 || phoneDigits.length > 15) {
            throw new HttpsError('invalid-argument', 'El cliente pendiente requiere un teléfono válido de 7 a 15 dígitos.');
        }
        if (manualDocumentCustodyType === 'digital') {
            throw new HttpsError('failed-precondition', 'La identificación digital requiere una ficha de cliente vinculada y un documento privado ya verificado.');
        }
    }
    const payloadFingerprint = digest(JSON.stringify({
        booking: { ...input, idempotencyKey: undefined },
        adminManual,
        manualCustomerPending,
        manualImmediateWalkIn,
        ...(unitCustody ? { unitCustody } : {}),
        manualQuickPhone,
        manualQuickName,
        manualDocumentCustodyType,
        manualDocumentCustodyNote,
        adminCustomerId: newManualCustomer ? '' : manualCustomerRef?.id || '',
        manualProfile,
        manualNotes,
        manualPaymentStatus,
        manualDelivery,
        manualPickup,
        manualMapsLink,
    }));
    const idempotencyRef = db.doc(`_reservationRequests/${digest(`${uid}:${input.idempotencyKey}`)}`);
    const profileRef = db.doc(`customerProfiles/${uid}`);
    const counterRef = db.doc('settings/rental_counter');
    const currentYear = Number(new Intl.DateTimeFormat('en', { timeZone: 'America/La_Paz', year: 'numeric' }).format(new Date()));
    const window: RentalLike = {
        productType: 'single', productId: 'srv_request', quantity: 1, status: 'pending',
        date: input.date, pickupTime: input.pickupTime, endTime: input.endTime, duration: input.duration,
    };
    const interval = getRentalWindow(window);
    const idempotencyDoc = await idempotencyRef.get();
    if (idempotencyDoc.exists) {
        const old = idempotencyDoc.data()!;
        if (old.payloadFingerprint !== payloadFingerprint) {
            throw new HttpsError('already-exists', 'Esta solicitud ya fue utilizada con otro contenido. Actualiza la página e inténtalo nuevamente.');
        }
        return { reservationCode: old.reservationCode, rentalIds: Array.isArray(old.rentalIds) ? old.rentalIds : [], total: old.total, duplicate: true };
    }
    const rateRef = db.doc(`_requestLimits/reservations_${digest(uid)}`);
    const directItemIds = new Set<string>();
    const comboIds = new Set<string>();
    input.lines.forEach((line) => line.productType === 'combo' ? comboIds.add(line.productId) : directItemIds.add(line.productId));
    input.accessories?.forEach((item) => directItemIds.add(item.itemId));

    const result = await db.runTransaction(async (tx) => {
        let transactionRole: DocumentData | undefined;
        const [profileSnap, idemSnap, rateSnap, counterSnap, inventorySnap, comboSnap, allRentalSnap, codeSnap, businessSnap] = await Promise.all([
            tx.get(profileRef), tx.get(idempotencyRef), tx.get(rateRef), tx.get(counterRef),
            tx.get(db.collection('inventory')), tx.get(db.collection('combos')),
            tx.get(db.collection('rentals').where('status', 'in', ACTIVE_STATUSES)),
            tx.get(db.collection('rentals').where('reservationCode', '>=', `BRIZ-${currentYear}-`).where('reservationCode', '<', `BRIZ-${currentYear}-\uf8ff`)),
            tx.get(db.doc('settings/public_business')),
        ]);
        if (manualCustomerPending) {
            const duplicatePhoneSnap = await tx.get(db.collection('customers').where('phone', 'in', phoneLookupCandidates(manualQuickPhone)));
            const phoneIdentity = normalizedPhoneIdentity(manualQuickPhone);
            if (duplicatePhoneSnap.docs.some((customer) => normalizedPhoneIdentity(customer.data().phone) === phoneIdentity)) {
                throw new HttpsError('already-exists', 'Ya existe una ficha con ese teléfono. Selecciónala antes de registrar el alquiler.');
            }
        }
        let adminCustomerSnap: DocumentSnapshot<DocumentData> | null = null;
        if (adminManual) {
            const roleSnap = await tx.get(actorRoleRef);
            if (!roleSnap.exists || roleSnap.data()?.active !== true || !['admin', 'manager'].includes(String(roleSnap.data()?.role))) {
                throw new HttpsError('permission-denied', 'Tu rol ya no permite registrar alquileres manuales.');
            }
            transactionRole = roleSnap.data();
            if (manualCustomerRef) adminCustomerSnap = await tx.get(manualCustomerRef);
            if (manualCustomerRef && !newManualCustomer && !adminCustomerSnap?.exists) throw new HttpsError('not-found', 'No se encontró el cliente seleccionado.');
            if (immediateManualEntry && manualDocumentCustodyType === 'digital') {
                const digitalCustomer = (newManualCustomer ? manualProfile : adminCustomerSnap?.data()) as Record<string, unknown> | undefined;
                if (!digitalCustomer || ![digitalCustomer.documentoPath, digitalCustomer.documentoUrl, digitalCustomer.documentFrontPath, digitalCustomer.documentFrontUrl]
                    .some((value) => typeof value === 'string' && value.trim())) {
                    throw new HttpsError('failed-precondition', 'La identificación digital requiere un archivo cargado en el espacio privado del cliente.');
                }
            }
            const customerStore = String(adminCustomerSnap?.data()?.store || '');
            if (manualCustomerRef && !manualCustomerPending
                && roleSnap.data()?.role === 'manager' && roleSnap.data()?.store !== 'all'
                && customerStore !== roleSnap.data()?.store) {
                throw new HttpsError('permission-denied', 'El cliente pertenece a otra tienda.');
            }
        } else {
            if (!profileSnap.exists) throw new HttpsError('failed-precondition', 'Completa el registro del cliente antes de reservar.');
            const profile = profileSnap.data()!;
            if (profile.authUid !== uid) throw new HttpsError('permission-denied', 'La cuenta del cliente no está autorizada.');
        }
        if (idemSnap.exists) {
            const old = idemSnap.data()!;
            if (old.payloadFingerprint !== payloadFingerprint) throw new HttpsError('already-exists', 'La clave de solicitud ya se usó para otra reserva.');
            return { reservationCode: old.reservationCode as string, rentalIds: Array.isArray(old.rentalIds) ? old.rentalIds as string[] : [], total: old.total as number, duplicate: true };
        }
        const limitData = rateSnap.data() || {};
        const windowStart = Math.floor(Date.now() / 60_000);
        const count = limitData.windowStart === windowStart ? Number(limitData.count) || 0 : 0;
        if (count >= 5) throw new HttpsError('resource-exhausted', 'Demasiadas solicitudes. Espera un minuto e inténtalo de nuevo.');

        const inventory = inventorySnap.docs.map((item) => ({ id: item.id, ...item.data() } as CatalogItem));
        const combos = comboSnap.docs.map((item) => ({ id: item.id, ...item.data() } as Combo));
        const scheduleError = validateRentalBusinessHours(businessSnap.data()?.hours || DEFAULT_RENTAL_HOURS, input.date, input.pickupTime, input.duration, input.endTime);
        if (scheduleError) throw new HttpsError('failed-precondition', scheduleError);
        const inventoryById = new Map(inventory.map((item) => [item.id, item]));
        const comboById = new Map(combos.map((item) => [item.id, item]));
        if (adminManual && transactionRole?.role === 'manager' && transactionRole.store !== 'all') {
            const productStoreIds = [
                ...input.lines.map((line) => line.productType === 'combo' ? comboById.get(line.productId)?.store : inventoryById.get(line.productId)?.store),
                ...(input.accessories || []).map((accessory) => inventoryById.get(accessory.itemId)?.store),
            ];
            if (productStoreIds.some((store) => store && store !== transactionRole?.store)) {
                throw new HttpsError('permission-denied', 'El inventario pertenece a otra tienda.');
            }
        }
        for (const line of input.lines) {
            if (line.productType === 'combo') {
                const combo = comboById.get(line.productId);
                if (!combo || !combo.active || !combo.availableForRental) throw new HttpsError('failed-precondition', 'Uno de los combos ya no está disponible.');
                if (!combo.components.length) throw new HttpsError('failed-precondition', 'El combo no tiene componentes configurados.');
                const componentIds = new Set(combo.components.map((component) => component.inventoryItemId));
                const selections = line.componentSelections || [];
                if (selections.some((selection) => !componentIds.has(selection.inventoryItemId))
                    || new Set(selections.map((selection) => selection.inventoryItemId)).size !== selections.length) {
                    throw new HttpsError('invalid-argument', 'Las selecciones no coinciden con los componentes del combo.');
                }
                for (const component of combo.components) {
                    const componentItem = inventoryById.get(component.inventoryItemId);
                    if (!componentItem) {
                        throw new HttpsError('failed-precondition', `El componente '${component.inventoryItemId}' de la combinada requiere vinculación administrativa explícita en Inventario antes de reservarse.`);
                    }
                    if (!componentItem.active) {
                        throw new HttpsError('failed-precondition', `El componente '${componentItem.name}' del combo ya no está disponible.`);
                    }
                    if (combo.store && componentItem.store && combo.store !== 'all' && componentItem.store !== 'all' && combo.store !== componentItem.store) {
                        throw new HttpsError('failed-precondition', `El componente '${componentItem.name}' está registrado en otra sucursal (${componentItem.store}) y no coincide con la combinada (${combo.store}).`);
                    }
                    const selectedWheel = selections.find((selection) => selection.inventoryItemId === component.inventoryItemId)?.wheelSize || line.wheelSize;
                    // A combo may use an active component that is not offered for standalone rental.
                    // The combo's own availability flag controls the offer; component inventory is
                    // still reserved below through the shared physical-demand calculation.
                    if ((component.requiresWheelSize || componentItem.hasWheelSizes)
                        && componentItem.hasWheelSizes
                        && componentItem.wheelSizes && componentItem.wheelSizes.length > 1
                        && !selectedWheel) {
                        throw new HttpsError('invalid-argument', 'Selecciona el aro para los componentes del combo.');
                    }
                    if (selectedWheel && componentItem.hasWheelSizes
                        && !componentItem.wheelSizes?.some((wheel) => wheel.size === selectedWheel)) {
                        throw new HttpsError('invalid-argument', 'El aro seleccionado no está disponible en un componente del combo.');
                    }
                }
            } else {
                const item = inventoryById.get(line.productId);
                if (!item || !item.active || !item.availableForRental) throw new HttpsError('failed-precondition', 'Uno de los productos ya no está disponible para alquiler.');
                if (item.itemType === 'accessory' && usesIndividualDurationRates(item)
                    && exactIndividualRate(item, parseDurationHours(input.duration)) === null) {
                    throw new HttpsError('failed-precondition', `${item.name}: tarifa individual pendiente de configurar para esta duración.`);
                }
                if (item.hasWheelSizes && (!line.wheelSize || !item.wheelSizes?.some((wheel) => wheel.size === line.wheelSize))) {
                    throw new HttpsError('invalid-argument', 'Selecciona un aro disponible para cada bicicleta.');
                }
            }
        }
        const onlyAccessories = input.lines.every((line) => {
            const item = inventoryById.get(line.productId);
            return item?.itemType === 'accessory';
        });
        if (onlyAccessories && !isAccessoryDurationAllowedForIndividual(input.duration)) {
            throw new HttpsError('invalid-argument', 'El alquiler individual de accesorios no admite modalidad semanal ni mensual (máximo 24 horas).');
        }

        const isUrbanBike = input.lines.some((line) => {
            const item = inventoryById.get(line.productId);
            const combo = comboById.get(line.productId);
            if (item?.category === 'Urbanas' || item?.id?.includes('urbana') || item?.name?.toLowerCase().includes('urbana')) return true;
            if (combo?.category === 'Urbanas' || combo?.id?.includes('urbana') || combo?.name?.toLowerCase().includes('urbana')) return true;
            return false;
        });
        const comboHasBasket = input.lines.some((line) => {
            if (line.productType === 'combo') {
                const combo = comboById.get(line.productId);
                return combo?.components.some((comp) => {
                    const compItem = inventoryById.get(comp.inventoryItemId);
                    return compItem?.id?.includes('canasta') || compItem?.name?.toLowerCase().includes('canasta');
                });
            }
            return false;
        });

        for (const accessory of input.accessories || []) {
            const item = inventoryById.get(accessory.itemId);
            if (!item || !isEligibleRentalAddon(item, combos)) throw new HttpsError('failed-precondition', 'Uno de los accesorios ya no está disponible como complemento.');
            if (!hasConfiguredRentalAddonPrice(item)) throw new HttpsError('failed-precondition', `${item.name} necesita una tarifa de alquiler o estar marcado expresamente como gratuito.`);
            try { accessoryUnitPrice(item, input.duration, { isUrbanBike, comboHasBasket }); }
            catch { throw new HttpsError('failed-precondition', `${item.name} no tiene una tarifa configurada para la duración seleccionada.`); }
        }

        const rentalLines: Array<Record<string, unknown>> = [];
        const requestedDemands: Demand[] = [];
        let bikes = 0;
        let subtotal = 0;
        for (const line of input.lines) {
            const product = line.productType === 'combo' ? comboById.get(line.productId) : inventoryById.get(line.productId);
            const lineTotal = product && 'itemType' in product && product.itemType === 'accessory'
                ? calculateIndividualAccessoryPrice(product, input.duration, line.quantity)
                : sumLinePrice(product, input.duration, line.quantity);
            const combo = line.productType === 'combo' ? comboById.get(line.productId) : undefined;
            const componentSelections = combo?.components.map((component) => {
                const componentItem = inventoryById.get(component.inventoryItemId);
                const needsWheel = component.requiresWheelSize || Boolean(componentItem?.hasWheelSizes);
                const selectedWheel = line.componentSelections?.find((selection) => selection.inventoryItemId === component.inventoryItemId)?.wheelSize || line.wheelSize;
                return { inventoryItemId: component.inventoryItemId, ...(needsWheel && selectedWheel ? { wheelSize: selectedWheel } : {}) };
            });
            const rental = {
                productType: line.productType,
                productId: line.productId,
                quantity: line.quantity,
                ...(line.wheelSize ? { selectedWheelSize: line.wheelSize } : {}),
                ...(componentSelections ? { componentSelections } : {}),
            };
            const units = rentalDemands(rental, inventory, combos);
            requestedDemands.push(...units);
            const comboDemandSnapshot = combo ? { version: 1, productId: line.productId, capturedAt: new Date().toISOString(), units } : undefined;
            rentalLines.push({ ...rental, ...(comboDemandSnapshot ? { comboDemandSnapshot } : {}), productName: product!.name, productNameSnapshot: product!.name, total: lineTotal });
            subtotal += lineTotal;
            if (line.productType === 'combo' || inventoryById.get(line.productId)?.itemType === 'bike') bikes += line.quantity;
        }
        for (const accessory of input.accessories || []) {
            const item = inventoryById.get(accessory.itemId)!;
            const lineTotal = calculateAccessoryAddonPrice(item, input.duration, accessory.quantity, { isUrbanBike, comboHasBasket });
            requestedDemands.push({ itemId: item.id, quantity: accessory.quantity });
            rentalLines.push({
                productType: 'single', productId: item.id, productName: item.name,
                productNameSnapshot: item.name, quantity: accessory.quantity,
                selectedWheelSize: '', total: lineTotal, notes: 'Accesorio adicional de alquiler', accessoryRentalMode: 'addon',
            });
            subtotal += lineTotal;
        }
        const deliveryZone = input.transport && isInsideDeliveryZone(input.transport.lat, input.transport.lng);
        const transportFee = deliveryZone ? shippingFee(bikes) : 0;
        if (input.transport?.delivery) {
            rentalLines.push({ productType: 'single', productId: 'srv_delivery', productName: 'Servicio de entrega', productNameSnapshot: 'Servicio de entrega', quantity: 1, selectedWheelSize: '', total: transportFee, deliveryService: true, transportQuoteStatus: transportFee > 0 ? 'priced' : 'pending_quote' });
            subtotal += transportFee;
        }
        if (input.transport?.pickup) {
            rentalLines.push({ productType: 'single', productId: 'srv_pickup', productName: 'Servicio de recojo', productNameSnapshot: 'Servicio de recojo', quantity: 1, selectedWheelSize: '', total: transportFee, pickupService: true, transportQuoteStatus: transportFee > 0 ? 'priced' : 'pending_quote' });
            subtotal += transportFee;
        }
        const discountRate = ['BRIZ10', 'DESCUENTO'].includes(input.discountCode || '') ? 0.1 : 0;
        if (input.discountCode && !discountRate) throw new HttpsError('invalid-argument', 'El código de descuento no es válido.');
        const total = Number((subtotal * (1 - discountRate)).toFixed(2));
        if (discountRate && immediateManualEntry) {
            const discounted = distributeGroupedDiscount(rentalLines.map(line => ({ ...line, total: Number(line.total) })), total);
            rentalLines.splice(0, rentalLines.length, ...discounted);
        } else if (discountRate) {
            rentalLines.forEach(line => { line.total = Number((Number(line.total) * 0.9).toFixed(2)); });
        }

        const requestedByKey = mergeDemandsByResource(aggregateDemands(requestedDemands));
        // Touch one lock document per physical inventory resource. Concurrent
        // bookings that share a bike/component/accessory are serialized here.
        const lockRefs = [...requestedByKey.keys()].map((key) => db.doc(`_availabilityLocks/${key}`));
        const lockSnaps = await Promise.all(lockRefs.map((reference) => tx.get(reference)));
        // All current and future reservations still participate, including legacy documents.
        const existing = allRentalSnap.docs.map(normalizeLegacyRental).filter((rental): rental is RentalLike => rental !== null);
        const reqStart = interval.startMs;
        const reqEnd = interval.endMs;
        const todayStart = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date()) + 'T00:00:00-04:00').getTime();
        const requestIsToday = reqStart < todayStart + 86_400_000;
        const existingDemands = existing.map((rental) => ({ rental, demands: rentalDemands(rental, inventory, combos) }));
        for (const demand of aggregateDemands(requestedDemands)) {
            const item = inventoryById.get(demand.itemId);
            if (!item) throw new HttpsError('failed-precondition', 'No se pudo verificar el inventario.');
            const relevant = existingDemands.flatMap(({ rental, demands }) => {
                const match = demands.find((value) => value.itemId === demand.itemId
                    && (value.wheelSize || '') === (demand.wheelSize || ''));
                if (!match) return [];
                return [{ rental, demand: match }];
            });
            const heldUnits = relevant.filter(({ rental }) => isHolding(rental.status)).reduce((sum, entry) => sum + entry.demand.quantity, 0);
            const overlappingUnits = relevant.filter(({ rental }) => {
                if (!isBlocking(rental.status)) return false;
                let existingWindow: { startMs: number; endMs: number };
                try { existingWindow = getRentalWindow(rental); } catch { return true; }
                const overlaps = existingWindow.startMs < reqEnd && reqStart < existingWindow.endMs;
                const overdueStillOut = isHolding(rental.status) && requestIsToday && existingWindow.endMs <= reqStart;
                return overlaps || overdueStillOut;
            }).reduce((sum, entry) => sum + entry.demand.quantity, 0);
            const available = Math.max(0, stockFor(item, demand.wheelSize) + heldUnits - overlappingUnits);
            if (demand.quantity > available) {
                throw new HttpsError('failed-precondition', `${item.name}${demand.wheelSize ? ` aro ${demand.wheelSize}` : ''}: solo quedan ${available} unidad(es) para ese horario.`);
            }
        }

        let legacyMax = 0;
        codeSnap.docs.forEach((snapshot) => {
            const code = String(snapshot.data().reservationCode || '');
            const seq = Number(code.split('-').at(-1));
            if (Number.isSafeInteger(seq)) legacyMax = Math.max(legacyMax, seq);
        });
        const counterData = counterSnap.data() || {};
        const storedSeq = Number(counterData.year) === currentYear ? Number(counterData.seq) || 0 : 0;
        const seq = Math.max(storedSeq, legacyMax) + 1;
        const reservationCode = `BRIZ-${currentYear}-${String(seq).padStart(4, '0')}`;
        const now = Timestamp.now();
        const manualCustomerData = adminManual
            ? (newManualCustomer ? manualProfile : adminCustomerSnap?.data()) || {}
            : profileSnap.data()!;
        const customerFields = {
            customerUid: adminManual ? '' : uid,
            customerId: adminManual ? manualCustomerRef?.id || '' : cleanString((manualCustomerData as Record<string, unknown>).legacyCustomerId, 120) || uid,
            customerName: manualCustomerPending ? manualQuickName || 'Cliente pendiente' : cleanString(manualCustomerData.name, 120),
            customerPhone: manualCustomerPending ? manualQuickPhone : cleanString(manualCustomerData.phone, 40),
            customerCI: cleanString(manualCustomerData.ci, 40),
            customerEmail: adminManual ? cleanString((manualCustomerData as Record<string, unknown>).email, 200).toLowerCase() : email,
            ...(manualCustomerPending ? { customerPending: true } : {}),
            ...(manualCustomerPending && manualQuickName ? { customerNamePending: manualQuickName } : {}),
            ...(immediateManualEntry ? {
                documentCustodyType: manualDocumentCustodyType,
                documentCustodyStatus: manualDocumentCustodyType === 'physical' ? 'held' : manualDocumentCustodyType === 'digital' ? 'verified' : 'pending',
                ...(manualDocumentCustodyNote ? { documentCustodyNote: manualDocumentCustodyNote } : {}),
            } : {}),
        };
        const availabilityGroupId = digest(`${uid}:${input.idempotencyKey}`);
        const storedLines = immediateManualEntry ? rentalLines.flatMap(line => {
            const product = inventoryById.get(String(line.productId));
            if (line.productType !== 'combo' && product?.itemType !== 'bike') return [line];
            const quantity = Number(line.quantity);
            const snapshot = line.comboDemandSnapshot as Parameters<typeof resizeComboDemand>[0] | undefined;
            const units = splitBikeRentalLine({ ...line, quantity, total: Number(line.total) });
            if (!snapshot || quantity === 1) return units;
            const unitDemand = resizeComboDemand(snapshot, quantity, 1);
            return units.map(unit => ({ ...unit, comboDemandSnapshot: { ...snapshot, units: unitDemand } }));
        }) : rentalLines;
        const isBikeLine = (line: Record<string, unknown>) => line.productType === 'combo'
            || inventoryById.get(String(line.productId))?.itemType === 'bike';
        if (unitCustody && unitCustody.length !== storedLines.filter(isBikeLine).length) {
            throw new HttpsError('invalid-argument', 'La custodia debe corresponder a cada bicicleta del grupo.');
        }
        let custodyIndex = 0;
        const groupDocs = storedLines.map((line, index) => {
            const id = `${reservationCode}_${String(index + 1).padStart(2, '0')}`;
            const product = line.productType === 'combo' ? comboById.get(String(line.productId)) : inventoryById.get(String(line.productId));
            const notes = [line.notes, input.transport?.address ? `Dirección: ${input.transport.address}` : '', manualNotes ? `[Manual] ${manualNotes}` : '', discountRate ? 'Descuento aplicado: 10%' : ''].filter(Boolean).join(' ');
            return {
                id,
                reservationCode,
                availabilityGroupId,
                ...customerFields,
                ...(unitCustody ? custodyFields(isBikeLine(line) ? unitCustody[custodyIndex++] : { type: 'pending', note: '' }) : {}),
                ...line,
                ...(immediateManualEntry ? { groupUnitNumber: index + 1 } : {}),
                productName: String(line.productName || ''),
                productNameSnapshot: String(line.productNameSnapshot || ''),
                ...(product?.store ? { store: product.store } : transactionRole?.role === 'manager' && transactionRole.store !== 'all' ? { store: transactionRole.store } : {}),
                duration: input.duration,
                date: input.date,
                pickupTime: input.pickupTime,
                endTime: input.endTime || '',
                startTimestamp: reqStart,
                endTimestamp: reqEnd,
                quantity: Number(line.quantity),
                total: Number(line.total),
                paymentMethod: input.paymentMethod,
                // A manual status selection is only persisted as paid after the UI
                // records a confirmed receipt through the idempotent payment ledger.
                paymentStatus: manualPaymentStatus === 'paid'
                    ? input.paymentMethod === 'QR' || input.paymentMethod === 'Transferencia' ? 'pending_review' : 'unpaid'
                    : manualPaymentStatus || (input.paymentMethod === 'QR' || input.paymentMethod === 'Transferencia' ? 'pending_review' : 'unpaid'),
                status: 'pending',
                source: adminManual ? 'manual' : 'web',
                ...(adminManual ? { createdBy: uid, deliveryService: manualDelivery, pickupService: manualPickup, ...(manualMapsLink ? { mapsLink: manualMapsLink } : {}) } : {}),
                notes,
                ...(input.transport ? { deliveryService: input.transport.delivery, pickupService: input.transport.pickup,
                    mapsLink: `https://www.google.com/maps/?q=${input.transport.lat},${input.transport.lng}` } : {}),
                createdAt: now.toDate().toISOString(),
                createdDate: now.toDate().toISOString(),
                updatedAt: now.toDate().toISOString(),
                stockDeducted: false,
            };
        });
        if (groupDocs.length > 450) throw new HttpsError('invalid-argument', 'La reserva contiene demasiados elementos.');
        tx.set(counterRef, { year: currentYear, seq, updatedAt: now.toDate().toISOString() });
        const rentalIds = groupDocs.map((rental) => String(rental.id));
        tx.set(idempotencyRef, { uid, payloadFingerprint, reservationCode, total, rentalIds, createdAt: now });
        tx.set(rateRef, { windowStart, count: count + 1, updatedAt: now });
        if (adminManual && newManualCustomer && manualCustomerRef) {
            tx.create(manualCustomerRef, {
                id: manualCustomerRef.id,
                ...manualProfile!,
                registrationSource: 'manual',
                profileStatus: manualProfile!.ci ? 'complete' : 'incomplete',
                ...(transactionRole?.role === 'manager' && transactionRole.store !== 'all' ? { store: transactionRole.store } : {}),
                rentalsCount: 1, purchasesCount: 0,
                firstVisit: now.toDate().toISOString(), lastVisit: now.toDate().toISOString(),
                notes: 'Registrado manualmente en alquiler administrativo',
                createdAt: now, updatedAt: now,
            });
        } else if (adminManual && manualCustomerRef) {
            tx.update(manualCustomerRef, { rentalsCount: FieldValue.increment(1), lastVisit: now.toDate().toISOString() });
        }
        lockRefs.forEach((reference, index) => tx.set(reference, {
            revision: (Number(lockSnaps[index].data()?.revision) || 0) + 1,
            updatedAt: now,
        }));
        groupDocs.forEach((rental) => tx.create(db.doc(`rentals/${rental.id}`), rental));
        const outboxRef = db.doc(`telegramOutbox/${digest(`${uid}:${input.idempotencyKey}`)}`);
        tx.create(outboxRef, {
            reservationCode,
            status: 'pending',
            attemptCount: 0,
            createdAt: now,
            payload: {
                total,
                customerName: customerFields.customerName,
                date: input.date,
                pickupTime: input.pickupTime,
                duration: input.duration,
                paymentMethod: input.paymentMethod,
                ...(input.transport && (input.transport.delivery || input.transport.pickup) ? {
                    transportAddress: input.transport.address,
                    transportMapsLink: `https://www.google.com/maps/?q=${input.transport.lat},${input.transport.lng}`,
                } : {}),
                items: rentalLines.map((rental) => ({ name: rental.productNameSnapshot, quantity: rental.quantity, total: rental.total,
                    ...(rental.transportQuoteStatus ? { transportQuoteStatus: rental.transportQuoteStatus } : {}),
                })),
            },
        });
        // The public projection contains only the resource, interval, quantity and status.
        aggregateDemands(requestedDemands).forEach((demand, index) => {
            const slotId = digest(`${reservationCode}:${index}:${resourceKey(demand)}`);
            tx.create(db.doc(`rentals_busy_slots/${slotId}`), {
                resourceKey: resourceKey(demand),
                availabilityGroupId,
                itemId: demand.itemId,
                ...(demand.wheelSize ? { wheelSize: demand.wheelSize } : {}),
                quantity: demand.quantity,
                startMs: reqStart,
                endMs: reqEnd,
                status: 'pending',
            });
        });
        return { reservationCode, total, rentalIds, duplicate: false };
    });
    return result;
});

export const associateManualRentalCustomer = onCall(callable(), async (request) => {
    // This callable is for the staff-side association flow. Authentication is
    // required, then an active admin/manager and branch are checked in the
    // transaction below. Customer email verification belongs to web accounts.
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Solicitud inválida.');
    const reservationCode = cleanString(request.data.reservationCode, 80);
    if (!reservationCode || !(/^(BRIZ-[0-9]{4}-[0-9]{4,}|TL-[0-9]{4}-[A-Z0-9]{10})$/i.test(reservationCode))) {
        throw new HttpsError('invalid-argument', 'Código de operación inválido.');
    }
    const customerInput = exactObject(request.data.customer) ? request.data.customer : null;
    if (!customerInput) throw new HttpsError('invalid-argument', 'Indica el cliente que se asociará.');
    const customerId = cleanString(customerInput.id, 120);
    const createCustomer = !customerId;
    const customerRef = db.doc(`customers/${createCustomer ? db.collection('customers').doc().id : customerId}`);
    const customerProfile = createCustomer ? validateManualCustomerProfile(customerInput) : null;
    const roleRef = db.doc(`adminUsers/${uid}`);
    const rentalsQuery = db.collection('rentals').where('reservationCode', '==', reservationCode);
    const auditRef = db.doc(`manualRentalCustomerLinks/${digest(reservationCode.toUpperCase())}`);
    const requestFingerprint = digest(JSON.stringify({ reservationCode: reservationCode.toUpperCase(), customerId, customerProfile }));

    return db.runTransaction(async (tx) => {
        const [roleSnap, customerSnap, rentalSnap, duplicatePhoneSnap, duplicateCISnap, linkSnap] = await Promise.all([
            tx.get(roleRef), tx.get(customerRef), tx.get(rentalsQuery),
            createCustomer ? tx.get(db.collection('customers').where('phone', 'in', phoneLookupCandidates(customerProfile?.phone))) : Promise.resolve(null),
            createCustomer && customerProfile?.ci ? tx.get(db.collection('customers').where('ci', '==', customerProfile.ci)) : Promise.resolve(null),
            tx.get(auditRef),
        ]);
        const role = roleSnap.data();
        if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) {
            throw new HttpsError('permission-denied', 'No tienes permiso para asociar clientes a alquileres.');
        }
        if (linkSnap.exists) {
            const linkedCustomerId = cleanString(linkSnap.get('customerId'), 150);
            if (linkSnap.get('requestFingerprint') !== requestFingerprint || !linkedCustomerId
                || rentalSnap.empty || rentalSnap.docs.some((rental) => rental.data().customerPending === true || rental.data().customerId !== linkedCustomerId)) {
                throw new HttpsError('failed-precondition', 'La ficha ya se asoció con otros datos. Revisa el cliente antes de volver a intentar.');
            }
            const linkedCustomerSnap = await tx.get(db.doc(`customers/${linkedCustomerId}`));
            if (!linkedCustomerSnap.exists) throw new HttpsError('not-found', 'No se encontró la ficha ya asociada.');
            const linkedStore = String(linkedCustomerSnap.data()?.store || rentalSnap.docs[0]?.data().store || '');
            if (role.role === 'manager' && role.store !== 'all'
                && (linkedStore !== role.store || rentalSnap.docs.some((rental) => String(rental.data().store || '') !== role.store))) {
                throw new HttpsError('permission-denied', 'El cliente o el alquiler pertenece a otra sucursal.');
            }
            return { ok: true, duplicate: true, customerId: linkedCustomerId, linkedRentals: rentalSnap.size };
        }
        if (rentalSnap.empty || rentalSnap.docs.some((rental) => rental.data().customerPending !== true
            || !(rental.data().source === 'manual' || rental.data().freeTimeMode === true))) {
            throw new HttpsError('failed-precondition', 'La operación no existe o ya tiene cliente asociado.');
        }
        if (createCustomer) {
            if (customerSnap.exists) throw new HttpsError('already-exists', 'No se pudo reservar el identificador de cliente. Inténtalo de nuevo.');
        } else if (!customerSnap.exists) {
            throw new HttpsError('not-found', 'No se encontró el cliente seleccionado.');
        }
        const profile: Record<string, unknown> = createCustomer ? customerProfile! : customerSnap.data()!;
        if (createCustomer && duplicatePhoneSnap?.docs.some((customer) =>
            normalizedPhoneIdentity(customer.data().phone) === normalizedPhoneIdentity(profile.phone))) {
            throw new HttpsError('already-exists', 'Ya existe una ficha con ese teléfono. Selecciónala para asociarla al alquiler.');
        }
        if (createCustomer && customerProfile?.ci && duplicateCISnap?.docs.some((customer) =>
            normalizedCustomerCI(customer.data().ci) === normalizedCustomerCI(customerProfile.ci))) {
            throw new HttpsError('already-exists', 'Ya existe una ficha con ese CI. Selecciónala para asociarla al alquiler.');
        }
        const quickPhones = rentalSnap.docs.map((rental) => normalizedPhoneIdentity(rental.data().customerPhone)).filter(Boolean);
        const linkedPhone = normalizedPhoneIdentity(profile.phone);
        if (quickPhones.some((phone) => phone !== linkedPhone)) {
            throw new HttpsError('failed-precondition', 'El teléfono no coincide con el registrado en la sesión. Verifica el cliente antes de asociarlo.');
        }
        const rentalStore = String(rentalSnap.docs[0]?.data().store || '');
        const customerStore = createCustomer && role.role === 'manager' && role.store !== 'all'
            ? String(role.store)
            : String(profile.store || rentalStore);
        if (role.role === 'manager' && role.store !== 'all'
            && (customerStore !== role.store || rentalSnap.docs.some((rental) => String(rental.data().store || '') !== role.store))) {
            throw new HttpsError('permission-denied', 'El cliente o el alquiler pertenece a otra sucursal.');
        }
        const now = Timestamp.now();
        if (createCustomer) {
            tx.create(customerRef, {
                id: customerRef.id,
                ...customerProfile!,
                registrationSource: 'manual',
                profileStatus: customerProfile!.ci ? 'complete' : 'incomplete',
                ...(customerStore ? { store: customerStore } : {}),
                rentalsCount: 1, purchasesCount: 0,
                firstVisit: now.toDate().toISOString(), lastVisit: now.toDate().toISOString(),
                notes: 'Registrado desde alquiler administrativo pendiente',
                createdAt: now, updatedAt: now,
            });
        } else {
            tx.update(customerRef, { rentalsCount: FieldValue.increment(1), lastVisit: now.toDate().toISOString() });
        }
        rentalSnap.docs.forEach((rental) => tx.update(rental.ref, {
            customerId: customerRef.id,
            customerName: cleanString(profile.name, 120),
            customerPhone: cleanString(profile.phone, 40),
            customerCI: cleanString(profile.ci, 40),
            customerEmail: cleanString(profile.email, 200).toLowerCase(),
            customerPending: false,
            customerNamePending: FieldValue.delete(),
            customerLinkedBy: uid,
            customerLinkedAt: now,
            updatedAt: now.toDate().toISOString(),
        }));
        tx.create(auditRef, { reservationCode, customerId: customerRef.id, actorUid: uid, requestFingerprint, createdAt: now });
        return { ok: true, customerId: customerRef.id, linkedRentals: rentalSnap.size };
    });
});

export const syncRentalAvailabilityProjection = onDocumentWritten('rentals/{rentalId}', async (event) => {
    const groupId = String(event.data?.after.data()?.availabilityGroupId || event.data?.before.data()?.availabilityGroupId || '');
    if (!groupId) return; // Historical rows need a controlled, read-only audit before projection.
    const lockRef = db.doc(`_projectionLocks/${groupId}`);
    await db.runTransaction(async (tx) => {
        const [lockSnap, rentalsSnap, inventorySnap, combosSnap, slotsSnap] = await Promise.all([
            tx.get(lockRef),
            tx.get(db.collection('rentals').where('availabilityGroupId', '==', groupId)),
            tx.get(db.collection('inventory')),
            tx.get(db.collection('combos')),
            tx.get(db.collection('rentals_busy_slots').where('availabilityGroupId', '==', groupId)),
        ]);
        const active = rentalsSnap.docs.map((rental) => rental.data()).filter((rental) => isBlocking(String(rental.status || '')));
        const inventory = inventorySnap.docs.map((item) => ({ id: item.id, ...item.data() } as CatalogItem));
        const combos = combosSnap.docs.map((item) => ({ id: item.id, ...item.data() } as Combo));
        const aggregated = aggregateDemands(active.flatMap((rental) => rentalDemands(rental as unknown as RentalLike, inventory, combos)));
        const now = Timestamp.now();
        const keep = new Set<string>();
        const first = active[0];
        const status = active.some((rental) => ['delivered', 'Entregado'].includes(String(rental.status)))
            ? 'delivered'
            : active.some((rental) => ['confirmed', 'Confirmado'].includes(String(rental.status))) ? 'confirmed' : 'pending';
        if (first) {
            const startMs = Number(first.startTimestamp) || getRentalWindow(first as unknown as RentalLike).startMs;
            const endMs = Number(first.endTimestamp) || getRentalWindow(first as unknown as RentalLike).endMs;
            aggregated.forEach((demand) => {
                const slotId = `${groupId}_${resourceKey(demand)}`;
                keep.add(slotId);
                tx.set(db.doc(`rentals_busy_slots/${slotId}`), {
                    availabilityGroupId: groupId,
                    resourceKey: resourceKey(demand),
                    itemId: demand.itemId,
                    ...(demand.wheelSize ? { wheelSize: demand.wheelSize } : {}),
                    quantity: demand.quantity,
                    startMs,
                    endMs,
                    status,
                    updatedAt: now,
                });
            });
        }
        slotsSnap.docs.forEach((slot) => {
            if (!keep.has(slot.id)) tx.delete(slot.ref);
        });
        tx.set(lockRef, { revision: (Number(lockSnap.data()?.revision) || 0) + 1, updatedAt: now });
    });
});

// Administrative rental mutations are deliberately server-only: the browser
// submits intent, while role, store scope, current state and stock are checked
// again inside the Firestore transaction.
type AdminRentalAction = 'confirm' | 'deliver' | 'return' | 'cancel' | 'expire';
const LEGACY_PENDING = ['pending', 'Pendiente'];
const LEGACY_CONFIRMED = ['confirmed', 'Confirmado'];
const LEGACY_DELIVERED = ['delivered', 'Entregado'];

function requireRentalAdmin(role: DocumentData | undefined): void {
    if (!role || role.active !== true || !['admin', 'manager'].includes(String(role.role))) {
        throw new HttpsError('permission-denied', 'Se requiere el rol de administrador o manager.');
    }
}

function rentalLinesDemands(rows: DocumentData[], inventory: CatalogItem[], combos: Combo[]): Demand[] {
    return aggregateDemands(rows.flatMap((row) => rentalDemands({
        productType: row.productType === 'combo' ? 'combo' : 'single', productId: String(row.productId || ''),
        quantity: Number(row.quantity) || 0, selectedWheelSize: row.selectedWheelSize,
        comboDemandSnapshot: row.comboDemandSnapshot,
        componentSelections: Array.isArray(row.componentSelections) ? row.componentSelections : undefined,
        selectedAccessories: Array.isArray(row.selectedAccessories) ? row.selectedAccessories : undefined,
    }, inventory, combos)));
}

function assertComboSelections(rows: DocumentData[], inventory: CatalogItem[], combos: Combo[]): void {
    const inventoryById = new Map(inventory.map((item) => [item.id, item]));
    const combosById = new Map(combos.map((combo) => [combo.id, combo]));
    for (const row of rows) {
        if (row.productType !== 'combo' || row.comboDemandSnapshot) continue;
        const combo = combosById.get(String(row.productId));
        if (!combo) throw new HttpsError('failed-precondition', `No se puede validar el combo histórico ${String(row.productName || row.productId)}.`);
        for (const component of combo.components) {
            const item = inventoryById.get(component.inventoryItemId) || findComboComponentItem(component.inventoryItemId, inventory).item;
            if (!item?.hasWheelSizes || (item.wheelSizes || []).length < 2) continue;
            const selection = Array.isArray(row.componentSelections) ? row.componentSelections.find((entry: { inventoryItemId?: string }) => entry.inventoryItemId === component.inventoryItemId) : undefined;
            const wheelSize = selection?.wheelSize || (combo.components.length === 1 ? row.selectedWheelSize : undefined);
            if (!wheelSize || !item.wheelSizes?.some((wheel) => wheel.size === wheelSize)) {
                throw new HttpsError('failed-precondition', `El alquiler histórico no identifica el aro del componente ${item.name}; requiere revisión antes de cambiar stock.`);
            }
        }
    }
}

function alterStock(item: CatalogItem, wheelSize: string | undefined, delta: number): CatalogItem {
    const next = structuredClone(item);
    if (next.hasWheelSizes && next.wheelSizes?.length) {
        const idx = next.wheelSizes.findIndex((wheel) => wheel.size === (wheelSize || (next.wheelSizes?.length === 1 ? next.wheelSizes[0].size : '')));
        if (idx < 0) throw new HttpsError('failed-precondition', `Selecciona un aro válido para ${next.name}.`);
        const stock = Number(next.wheelSizes[idx].stock) || 0;
        if (stock + delta < 0) throw new HttpsError('failed-precondition', `Stock insuficiente para ${next.name} aro ${next.wheelSizes[idx].size}.`);
        next.wheelSizes[idx].stock = stock + delta;
    } else {
        const stock = Number(next.stock) || 0;
        if (stock + delta < 0) throw new HttpsError('failed-precondition', `Stock insuficiente para ${next.name}.`);
        next.stock = stock + delta;
    }
    return next;
}

export const adjustInventoryStock = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Ajuste de inventario inválido.');
    const itemId = cleanString(request.data.itemId, 150);
    const wheelSize = cleanString(request.data.wheelSize, 20) || undefined;
    const delta = Number(request.data.delta);
    if (!itemId || !Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 500) {
        throw new HttpsError('invalid-argument', 'Indica un cambio de stock entero distinto de cero.');
    }
    const roleRef = db.doc(`adminUsers/${uid}`);
    const itemRef = db.doc(`inventory/${itemId}`);
    const auditRef = db.collection('inventoryStockAudits').doc();
    await db.runTransaction(async (tx) => {
        const [roleSnap, itemSnap, rentalsSnap, inventorySnap, combosSnap] = await Promise.all([
            tx.get(roleRef), tx.get(itemRef), tx.get(db.collection('rentals').where('status', 'in', ACTIVE_STATUSES)),
            tx.get(db.collection('inventory')), tx.get(db.collection('combos')),
        ]);
        const role = roleSnap.data();
        const item = itemSnap.data() as CatalogItem | undefined;
        if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) {
            throw new HttpsError('permission-denied', 'No tienes permiso para ajustar inventario.');
        }
        if (!itemSnap.exists || !item || item.active !== true) throw new HttpsError('not-found', 'No se encontró un artículo activo.');
        if (role.role === 'manager' && role.store !== 'all' && item.store !== role.store) {
            throw new HttpsError('permission-denied', 'El artículo pertenece a otra sucursal.');
        }
        if (item.hasWheelSizes && (!wheelSize || !item.wheelSizes?.some((wheel) => wheel.size === wheelSize))) {
            throw new HttpsError('invalid-argument', 'Selecciona un aro válido para este artículo.');
        }
        if (!item.hasWheelSizes && wheelSize) throw new HttpsError('invalid-argument', 'Este artículo no tiene stock separado por aro.');
        const currentStock = stockFor(item, wheelSize);
        const nextStock = currentStock + delta;
        if (nextStock < 0) throw new HttpsError('failed-precondition', 'El ajuste no puede dejar stock negativo.');

        const inventory = inventorySnap.docs.map((snapshot) => ({ id: snapshot.id, ...snapshot.data() } as CatalogItem));
        const combos = combosSnap.docs.map((snapshot) => ({ id: snapshot.id, ...snapshot.data() } as Combo));
        const events: Array<{ time: number; delta: number }> = [];
        const now = Date.now();
        for (const snapshot of rentalsSnap.docs) {
            const rental = normalizeLegacyRental(snapshot);
            if (!rental) continue;
            const matching = rentalDemands(rental, inventory, combos)
                .filter((demand) => demand.itemId === itemId && (demand.wheelSize || '') === (wheelSize || ''))
                .reduce((sum, demand) => sum + demand.quantity, 0);
            if (!matching) continue;
            const holding = isHolding(rental.status);
            if (!isBlocking(rental.status)) continue;
            const window = getRentalWindow(rental);
            const effectiveEnd = holding && window.endMs < now && window.startMs <= now ? now + 1 : window.endMs;
            if (effectiveEnd <= window.startMs) continue;
            events.push({ time: window.startMs, delta: matching }, { time: effectiveEnd, delta: -matching });
        }
        events.sort((left, right) => left.time - right.time || left.delta - right.delta);
        let active = 0;
        let peakReserved = 0;
        for (const event of events) {
            active += event.delta;
            peakReserved = Math.max(peakReserved, active);
        }
        if (peakReserved > nextStock) {
            throw new HttpsError('failed-precondition', 'Ese retiro reduciría una reserva existente. No se modificó el inventario.');
        }

        const lockRef = db.doc(`_availabilityLocks/${resourceKey({ itemId, wheelSize, quantity: 1 })}`);
        const lockSnap = await tx.get(lockRef);
        const updated = alterStock(item, wheelSize, delta);
        const wheelSizes = item.hasWheelSizes && item.wheelSizes
            ? item.wheelSizes.map((wheel) => wheel.size === wheelSize
                ? { ...wheel, stock: updated.wheelSizes?.find((entry) => entry.size === wheelSize)?.stock }
                : wheel)
            : undefined;
        tx.update(itemRef, {
            ...(wheelSizes ? { wheelSizes } : { stock: updated.stock }),
            availabilityVersion: FieldValue.increment(1),
        });
        tx.set(lockRef, { revision: (Number(lockSnap.data()?.revision) || 0) + 1, updatedAt: Timestamp.now() });
        tx.create(auditRef, {
            itemId, store: item.store || (role.store === 'all' ? 'principal' : role.store), actorUid: uid,
            action: 'stock_adjustment', source: 'combo_stock_manager',
            resource: wheelSize ? { wheelSize } : null, before: currentStock, after: nextStock, delta,
            createdAt: FieldValue.serverTimestamp(),
        });
    });
    return { ok: true };
});

function appendRentalAudit(row: DocumentData, uid: string, action: string, before: unknown, after: unknown, now: string): Record<string, unknown> {
    const history = Array.isArray(row.auditLog) ? row.auditLog.slice(-49) : [];
    return { auditLog: [...history, { action, actorUid: uid, at: now, before, after }] };
}

type FreeTimeStartInput = {
    idempotencyKey: string;
    itemId: string;
    store: string;
    wheelSize?: string;
    customerId?: string;
    quickPhone?: string;
    customerName?: string;
    documentCustodyType: 'physical' | 'digital' | 'pending';
    documentCustodyNote?: string;
};

type UnitCustody = { type: 'physical' | 'digital' | 'pending' | 'exception'; note: string };

function parseUnitCustody(value: unknown): UnitCustody[] {
    if (!Array.isArray(value) || !value.length || value.length > 100) {
        throw new HttpsError('invalid-argument', 'Registra una referencia de custodia por bicicleta.');
    }
    const custody = value.map(entry => {
        if (!exactObject(entry) || !['physical', 'digital', 'pending', 'exception'].includes(String(entry.type))
            || typeof entry.note !== 'string' || entry.note.length > 100 || /\d{5,}/.test(entry.note)
            || (entry.type === 'exception' && !entry.note.trim())) {
            throw new HttpsError('invalid-argument', 'Indica una referencia breve sin números de documento y explica cada excepción.');
        }
        return { type: entry.type as UnitCustody['type'], note: entry.note.trim() };
    });
    if (custody.filter(document => document.type === 'digital').length > 1) {
        throw new HttpsError('failed-precondition', 'La ficha permite verificar una sola identificación digital. Registra las demás custodias por separado.');
    }
    return custody;
}

function custodyFields(doc: UnitCustody) {
    return {
        documentCustodyType: doc.type,
        documentCustodyStatus: doc.type === 'physical' ? 'held' : doc.type === 'digital' ? 'verified'
            : doc.type === 'exception' ? 'exception' : 'pending',
        documentCustodyNote: doc.note,
    };
}

function validateFreeTimeStart(data: unknown): FreeTimeStartInput {
    const allowed = new Set(['idempotencyKey', 'itemId', 'store', 'wheelSize', 'customerId', 'quickPhone', 'customerName', 'documentCustodyType', 'documentCustodyNote']);
    if (!exactObject(data) || Object.keys(data).some((key) => !allowed.has(key))) throw new HttpsError('invalid-argument', 'Los datos de inicio no son válidos.');
    const idempotencyKey = cleanString(data.idempotencyKey, 100);
    const itemId = cleanString(data.itemId, 150);
    const store = cleanString(data.store, 80);
    const wheelSize = cleanString(data.wheelSize, 20);
    const customerId = cleanString(data.customerId, 150);
    const quickPhone = cleanString(data.quickPhone, 40);
    const customerName = cleanString(data.customerName, 120);
    const documentCustodyType = data.documentCustodyType === undefined ? 'pending' : String(data.documentCustodyType);
    const documentCustodyNote = cleanString(data.documentCustodyNote, 240);
    const phoneDigits = quickPhone.replace(/\D/g, '');
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey) || !itemId || itemId.includes('/')
        || !store || store.toLowerCase() === 'all' || store.includes('/')
        || (data.wheelSize !== undefined && !wheelSize)
        || (data.customerId !== undefined && (!customerId || customerId.includes('/')))
        || !['physical', 'digital', 'pending'].includes(documentCustodyType)
        || (quickPhone && (phoneDigits.length < 7 || phoneDigits.length > 15))
        || (customerName && customerName.length < 2)
        || (documentCustodyNote && /\d{5,}/.test(documentCustodyNote))
        || (documentCustodyType === 'digital' && !customerId)) {
        throw new HttpsError('invalid-argument', 'Selecciona una bicicleta, sucursal e identificador de operación válidos.');
    }
    if (!customerId && !quickPhone) throw new HttpsError('invalid-argument', 'Registra un teléfono o vincula un cliente antes de entregar la bicicleta.');
    return { idempotencyKey, itemId, store, documentCustodyType: documentCustodyType as FreeTimeStartInput['documentCustodyType'], ...(wheelSize ? { wheelSize } : {}), ...(customerId ? { customerId } : {}), ...(quickPhone ? { quickPhone } : {}), ...(customerName ? { customerName } : {}), ...(documentCustodyNote ? { documentCustodyNote } : {}) };
}

function isFreeTimeRequestPending(rental: DocumentData, nowMs: number): boolean {
    if (rental.freeTimeMode === true) return false;
    const status = String(rental.status || '');
    const needsUnallocatedCapacity = ['pending', 'Pendiente'].includes(status)
        || (['confirmed', 'Confirmado', 'delivered', 'Entregado'].includes(status) && rental.stockDeducted !== true);
    if (!needsUnallocatedCapacity) return false;
    try { return getRentalWindow(rental as unknown as RentalLike).endMs > nowMs; }
    catch { return true; }
}

function freeTimeRentalView(snapshot: QueryDocumentSnapshot<DocumentData>): Record<string, unknown> {
    const rental = snapshot.data();
    return {
        id: snapshot.id,
        reservationCode: rental.reservationCode,
        status: rental.status,
        freeTimeState: rental.freeTimeState,
        itemId: rental.productId,
        productName: rental.productNameSnapshot || rental.productName,
        store: rental.store,
        wheelSize: rental.selectedWheelSize || null,
        customerName: rental.customerNamePending || rental.customerName || 'Cliente pendiente',
        customerId: rental.customerId || null,
        customerPhone: cleanString(rental.customerPhone, 40),
        startedAt: rental.freeTimeStartedAt || rental.deliveredAt || null,
        startedAtMs: Number(rental.startTimestamp) || null,
        closedAt: rental.freeTimeClosedAt || rental.returnedAt || null,
        elapsedMilliseconds: Number(rental.freeTimeElapsedMilliseconds) || null,
        elapsedSeconds: Number(rental.freeTimeElapsedSeconds) || null,
        damagedOnReturn: rental.damagedOnReturn === true,
        returnConditionNotes: cleanString(rental.returnConditionNotes, 500),
        createdAt: rental.createdAt,
        total: Number(rental.total) || 0,
        amountPaid: Number(rental.amountPaid) || 0,
        paymentStatus: rental.paymentStatus || 'unpaid',
        pricingStatus: rental.freeTimePricing?.status || null,
        tariffSnapshot: rental.freeTimePricing?.tariffSnapshot || null,
        documentCustodyType: rental.documentCustodyType || 'pending',
        documentCustodyStatus: rental.documentCustodyStatus || 'pending',
    };
}

/** Emulator-only non-commercial start. Rental creation and stock deduction are atomic. */
export const startFreeTimeRental = onCall(callable(), async (request) => {
    requireFreeTimeRuntime();
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Inicio de Tiempo Libre inválido.');
    const { bikes, unitCustody: rawCustody, ...raw } = request.data;
    const custody = rawCustody === undefined ? null : parseUnitCustody(rawCustody);
    if (bikes !== undefined && !Array.isArray(bikes)) throw new HttpsError('invalid-argument', 'Selecciona bicicletas válidas.');
    const requested: unknown[] = Array.isArray(bikes) ? bikes : [raw];
    if (!requested.length || requested.length > 20) throw new HttpsError('invalid-argument', 'Selecciona entre una y veinte bicicletas.');
    const inputs = requested.map(bike => {
        if (!exactObject(bike)) throw new HttpsError('invalid-argument', 'Bicicleta inválida.');
        return validateFreeTimeStart({ ...raw, itemId: bike.itemId, wheelSize: bike.wheelSize });
    });
    const input = inputs[0];
    if (custody && (custody.length !== inputs.length || (custody.some(doc => doc.type === 'digital') && input.documentCustodyType !== 'digital'))) {
        throw new HttpsError('invalid-argument', 'La custodia debe corresponder a las bicicletas y a la identificación privada del cliente.');
    }
    const demands = aggregateDemands(inputs.map(bike => ({ itemId: bike.itemId, wheelSize: bike.wheelSize, quantity: 1 })));
    const roleRef = db.doc(`adminUsers/${uid}`);
    const customerRef = input.customerId ? db.doc(`customers/${input.customerId}`) : null;
    const requestRef = db.doc(`_freeTimeRequests/${digest(`${uid}:${input.idempotencyKey}`)}`);
    const rentalRefs = inputs.map(() => db.collection('rentals').doc());
    const lockRefs = demands.map(demand => db.doc('_availabilityLocks/' + resourceKey(demand)));
    const requestFingerprint = digest(JSON.stringify(custody ? { inputs, custody } : inputs));

    return db.runTransaction(async (tx) => {
        const [roleSnap, requestSnap, rentalsSnap, inventorySnap, combosSnap, lockSnaps, customerSnap] = await Promise.all([
            tx.get(roleRef), tx.get(requestRef),
            tx.get(db.collection('rentals').where('status', 'in', ACTIVE_STATUSES)),
            tx.get(db.collection('inventory')), tx.get(db.collection('combos')), tx.getAll(...lockRefs),
            customerRef ? tx.get(customerRef) : Promise.resolve(null),
        ]);
        const role = roleSnap.data();
        requireRentalAdmin(role);
        if (role?.role === 'manager' && role.store !== 'all' && role.store !== input.store) throw new HttpsError('permission-denied', 'No tienes acceso a esa sucursal.');
        if (requestSnap.exists) {
            if (requestSnap.get('requestFingerprint') !== requestFingerprint && !(!custody && inputs.length === 1 &&
                requestSnap.get('requestFingerprint') === digest(JSON.stringify({ itemId: input.itemId, store: input.store, wheelSize: input.wheelSize || '', customerId: input.customerId || '', quickPhone: input.quickPhone || '', customerName: input.customerName || '', documentCustodyType: input.documentCustodyType, documentCustodyNote: input.documentCustodyNote || '' })))) throw new HttpsError('already-exists', 'La clave de inicio ya se utilizó con otra bicicleta o cliente.');
            return { sessionId: String(requestSnap.get('sessionId')), reservationCode: String(requestSnap.get('reservationCode')), sessionIds: requestSnap.get('sessionIds') || [String(requestSnap.get('sessionId'))], duplicate: true };
        }
        if (customerRef && (!customerSnap?.exists || !customerSnap.data())) throw new HttpsError('not-found', 'No se encontró el cliente seleccionado.');
        const customer = customerSnap?.data() || {};
        if (customerRef && role?.role === 'manager' && role.store !== 'all' && customer.store !== role.store) throw new HttpsError('permission-denied', 'El cliente pertenece a otra sucursal.');
        if (input.customerId && input.documentCustodyType === 'digital'
            && ![customer.documentoPath, customer.documentoUrl, customer.documentFrontPath, customer.documentFrontUrl].some((value) => typeof value === 'string' && value.trim())) {
            throw new HttpsError('failed-precondition', 'Para registrar identificación digital, primero carga el archivo en el espacio privado del cliente.');
        }

        const inventory = inventorySnap.docs.map(snapshot => ({ id: snapshot.id, ...snapshot.data() } as CatalogItem));
        const combos = combosSnap.docs.map(snapshot => ({ id: snapshot.id, ...snapshot.data() } as Combo));
        const now = Timestamp.now();
        const nowMs = now.toMillis();
        const stockChanges = new Map<string, CatalogItem>();
        const pending = rentalsSnap.docs.flatMap(snapshot => {
            const rental = normalizeLegacyRental(snapshot);
            return rental && isFreeTimeRequestPending(snapshot.data(), nowMs) ? rentalDemands(rental, inventory, combos) : [];
        });
        for (const input of demands) {
            const item = stockChanges.get(input.itemId) || inventory.find(candidate => candidate.id === input.itemId);
            if (!item) throw new HttpsError('not-found', 'No se encontró la bicicleta seleccionada.');
            if (item.active !== true || item.itemType !== 'bike' || item.availableForRental !== true) throw new HttpsError('failed-precondition', 'La bicicleta no está habilitada para alquiler.');
            if (item.store && item.store !== 'all' && item.store !== inputs[0].store) throw new HttpsError('permission-denied', 'La bicicleta pertenece a otra sucursal.');
            if (item.hasWheelSizes && (!input.wheelSize || !item.wheelSizes?.some((wheel) => wheel.size === input.wheelSize))) throw new HttpsError('invalid-argument', 'Selecciona un aro disponible para esta bicicleta.');
            if (!item.hasWheelSizes && input.wheelSize) throw new HttpsError('invalid-argument', 'Esta bicicleta no utiliza stock separado por aro.');
            const pendingQuantity = pending.filter(part => resourceKey(part) === resourceKey(input)).reduce((sum, part) => sum + part.quantity, 0);
            if (stockFor(item, input.wheelSize) - input.quantity < pendingQuantity) {
                throw new HttpsError('failed-precondition', 'No hay stock suficiente para iniciar el grupo sin afectar una reserva existente.');
            }
            stockChanges.set(item.id, alterStock(item, input.wheelSize, -input.quantity));
        }
        const year = new Intl.DateTimeFormat('en', { timeZone: 'America/La_Paz', year: 'numeric' }).format(now.toDate());
        const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(now.toDate());
        const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/La_Paz', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now.toDate());
        const startedAt = now.toDate().toISOString();
        const reservationCode = `TL-${year}-${rentalRefs[0].id.slice(0, 10).toUpperCase()}`;
        for (const [id, nextItem] of stockChanges) {
            tx.update(db.doc('inventory/' + id), nextItem.hasWheelSizes ? { wheelSizes: nextItem.wheelSizes } : { stock: nextItem.stock });
        }
        for (const [index, input] of inputs.entries()) {
            const rentalRef = rentalRefs[index];
            const item = stockChanges.get(input.itemId)!;
            const auditRef = db.doc('freeTimeEvents/start_' + rentalRef.id);
            const availabilityGroupId = rentalRef.id;
            const demand = { itemId: input.itemId, wheelSize: input.wheelSize, quantity: 1 };
            const slotRef = db.doc(`rentals_busy_slots/${availabilityGroupId}_${resourceKey(demand)}`);
            const actorLabel = cleanString(role?.name, 120) || uid;
            const configuredHourlyRate = Number(item.pricePerHour);
            const hourlyRateSnapshot = Number.isFinite(configuredHourlyRate) && configuredHourlyRate > 0 ? configuredHourlyRate : undefined;
            const rental: DocumentData = {
                reservationCode, availabilityGroupId, groupUnitNumber: index + 1, freeTimeGroupId: rentalRefs[0].id, freeTimeMode: true, freeTimeState: 'active',
                productType: 'single', productId: input.itemId, productName: item.name, productNameSnapshot: item.name,
                quantity: 1, selectedWheelSize: input.wheelSize || '', date: localDate, pickupTime: localTime,
                duration: 'Tiempo Libre', startTimestamp: nowMs, endTimestamp: Number.MAX_SAFE_INTEGER,
                freeTimeStartedAt: startedAt, freeTimeStartedBy: uid, freeTimeStartedByLabel: actorLabel,
                customerId: input.customerId || '', customerName: input.customerId ? cleanString(customer.name, 120) : 'Cliente pendiente',
                customerPhone: input.customerId ? cleanString(customer.phone, 40) : input.quickPhone || '', customerCI: input.customerId ? cleanString(customer.ci, 40) : '',
                ...(input.customerName && !input.customerId ? { customerNamePending: input.customerName } : {}),
                customerPending: !input.customerId, status: 'delivered', deliveredAt: startedAt, stockDeducted: true,
                documentCustodyType: input.documentCustodyType,
                documentCustodyStatus: input.documentCustodyType === 'physical' ? 'held' : input.documentCustodyType === 'digital' ? 'verified' : 'pending',
                ...(input.documentCustodyNote ? { documentCustodyNote: input.documentCustodyNote } : {}),
                ...(custody ? custodyFields(custody[index]) : {}),
                freeTimePricing: {
                    status: hourlyRateSnapshot ? 'awaiting_return' : 'rate_unavailable', currency: 'BOB',
                    ...(hourlyRateSnapshot ? { hourlyRateSnapshot } : {}),
                    tariffSnapshot: {
                        firstHour: item.price1Hour ?? null,
                        halfDay: item.price4Hours ?? null,
                        additionalHour: item.priceFrom5thHour ?? null,
                        fullDay: item.price8Hours ?? null,
                    },
                    minimumSnapshot: freeTimeMinimum(item.category),
                },
                store: input.store, total: 0, amountPaid: 0, paymentStatus: 'unpaid', paymentMethod: 'Sin especificar',
                notes: 'Tiempo Libre — sesión operativa sin liquidación monetaria en esta fase.',
                createdAt: startedAt, createdDate: startedAt, updatedAt: startedAt, lastUpdatedBy: uid,
                auditLog: [{ action: 'free_time_start', actorUid: uid, actorLabel, store: input.store, at: startedAt, documentCustodyType: custody?.[index]?.type || input.documentCustodyType }],
            };
            tx.create(rentalRef, rental);
            tx.create(auditRef, { sessionId: rentalRef.id, action: 'start', actorUid: uid, store: input.store, at: now, itemId: input.itemId, wheelSize: input.wheelSize || null });
            tx.create(slotRef, { availabilityGroupId, resourceKey: resourceKey(demand), itemId: input.itemId, ...(input.wheelSize ? { wheelSize: input.wheelSize } : {}), quantity: 1, startMs: nowMs, endMs: Number.MAX_SAFE_INTEGER, openEnded: true, status: 'delivered' });
        }
        lockRefs.forEach((ref, index) => tx.set(ref, { revision: (Number(lockSnaps[index].data()?.revision) || 0) + 1, updatedAt: now }));
        const sessionIds = rentalRefs.map(ref => ref.id);
        tx.create(requestRef, { sessionId: sessionIds[0], sessionIds, reservationCode, requestFingerprint, actorUid: uid, createdAt: now });
        return { sessionId: sessionIds[0], sessionIds, reservationCode, duplicate: false };
    });
});

/** Returns sanitized session data and enforces the actor's branch scope. */
export const listFreeTimeRentals = onCall(callable(), async (request) => {
    requireFreeTimeRuntime();
    const { uid } = requireAuth(request);
    const role = (await db.doc(`adminUsers/${uid}`).get()).data();
    requireRentalAdmin(role);
    const [activeSnapshot, historySnapshot] = await Promise.all([
        db.collection('rentals').where('freeTimeState', '==', 'active').get(),
        db.collection('rentals').where('freeTimeState', '==', 'closed').limit(250).get(),
    ]);
    const scoped = [...activeSnapshot.docs, ...historySnapshot.docs]
        .filter((doc) => doc.get('freeTimeMode') === true)
        .filter((doc) => role?.role === 'admin' || role?.store === 'all' || doc.get('store') === role?.store);
    return { sessions: scoped.map(freeTimeRentalView).sort((a, b) => Number(b.startedAtMs || 0) - Number(a.startedAtMs || 0)), serverNowMs: Date.now() };
});

/** Operational close only. No tariff, charge, payment movement, or paid status is produced. */
export const finishFreeTimeRental = onCall(callable(), async (request) => {
    requireFreeTimeRuntime();
    const { uid } = requireAuth(request);
    if (!exactObject(request.data) || Object.keys(request.data).some((key) => !['sessionId', 'idempotencyKey', 'damaged', 'conditionNotes', 'documentReturned'].includes(key))) throw new HttpsError('invalid-argument', 'Los datos de devolución no son válidos.');
    const sessionId = cleanString(request.data.sessionId, 150);
    const idempotencyKey = cleanString(request.data.idempotencyKey, 100);
    const damaged = request.data.damaged === true;
    const conditionNotes = cleanString(request.data.conditionNotes, 500);
    const documentReturned = request.data.documentReturned === true;
    if (!sessionId || sessionId.includes('/') || !/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)
        || (request.data.damaged !== undefined && typeof request.data.damaged !== 'boolean')
        || (request.data.documentReturned !== undefined && typeof request.data.documentReturned !== 'boolean')) throw new HttpsError('invalid-argument', 'Selecciona una sesión e identificador de devolución válidos.');
    const roleRef = db.doc(`adminUsers/${uid}`);
    const rentalRef = db.doc(`rentals/${sessionId}`);
    const requestRef = db.doc(`_freeTimeRequests/${digest(`${uid}:${idempotencyKey}`)}`);
    const requestFingerprint = digest(JSON.stringify({ sessionId, damaged, conditionNotes, documentReturned }));

    return db.runTransaction(async (tx) => {
        const [roleSnap, rentalSnap, requestSnap] = await Promise.all([tx.get(roleRef), tx.get(rentalRef), tx.get(requestRef)]);
        const role = roleSnap.data();
        requireRentalAdmin(role);
        if (!rentalSnap.exists || rentalSnap.get('freeTimeMode') !== true) throw new HttpsError('not-found', 'No se encontró la sesión Tiempo Libre.');
        const rental = rentalSnap.data()!;
        if (role?.role === 'manager' && role.store !== 'all' && rental.store !== role.store) throw new HttpsError('permission-denied', 'La sesión pertenece a otra sucursal.');
        if (requestSnap.exists) {
            if (requestSnap.get('requestFingerprint') !== requestFingerprint) throw new HttpsError('already-exists', 'La clave de devolución ya se usó con otra operación.');
            // Return the original durable settlement. The rental document is the
            // source of truth so a retry after a lost response cannot show a
            // rounded or reconstructed duration/amount.
            return {
                duplicate: true,
                elapsedMilliseconds: Number(rental.freeTimeElapsedMilliseconds) || Number(requestSnap.get('elapsedMilliseconds')) || 0,
                elapsedSeconds: Number(rental.freeTimeElapsedSeconds) || Math.floor((Number(requestSnap.get('elapsedMilliseconds')) || 0) / 1000),
                closedAt: rental.freeTimeClosedAt || rental.returnedAt || null,
                total: Number(rental.total) || 0,
                pricing: rental.freeTimePricing || requestSnap.get('pricing') || null,
            };
        }
        if (rental.freeTimeState !== 'active' || !['delivered', 'Entregado'].includes(String(rental.status))) {
            if (rental.freeTimeState === 'closed') throw new HttpsError('already-exists', 'Esta sesión ya fue finalizada. No se repuso stock otra vez.');
            throw new HttpsError('failed-precondition', 'La sesión ya no está activa.');
        }
        const itemId = cleanString(rental.productId, 150);
        const wheelSize = cleanString(rental.selectedWheelSize, 20);
        const itemRef = db.doc(`inventory/${itemId}`);
        const lockRef = db.doc(`_availabilityLocks/${resourceKey({ itemId, wheelSize: wheelSize || undefined, quantity: 1 })}`);
        const demand = { itemId, wheelSize: wheelSize || undefined, quantity: 1 };
        const slotRef = db.doc(`rentals_busy_slots/${sessionId}_${resourceKey(demand)}`);
        const eventRef = db.doc(`freeTimeEvents/finish_${sessionId}`);
        const [itemSnap, lockSnap, slotSnap] = await Promise.all([tx.get(itemRef), tx.get(lockRef), tx.get(slotRef)]);
        if (!itemSnap.exists) throw new HttpsError('failed-precondition', 'No se encontró el artículo vinculado a esta sesión.');
        const item = { id: itemSnap.id, ...itemSnap.data() } as CatalogItem;
        if (role?.role === 'manager' && role.store !== 'all' && item.store && item.store !== role.store) throw new HttpsError('permission-denied', 'La bicicleta pertenece a otra sucursal.');
        const startedAtMs = Number(rental.startTimestamp);
        if (!Number.isSafeInteger(startedAtMs)) throw new HttpsError('failed-precondition', 'La hora de inicio no tiene una referencia verificable.');
        const closedAt = Timestamp.now();
        const elapsedMilliseconds = elapsedFreeTimeMilliseconds(startedAtMs, closedAt.toMillis());
        const elapsedSeconds = Math.floor(elapsedMilliseconds / 1000);
        const pricing = rental.freeTimePricing && typeof rental.freeTimePricing === 'object'
            ? rental.freeTimePricing as DocumentData
            : {};
        const hourlyRateSnapshot = Number(pricing.hourlyRateSnapshot);
        const quote = Number.isFinite(hourlyRateSnapshot) && hourlyRateSnapshot > 0
            ? calculateFreeTimeProration(hourlyRateSnapshot, startedAtMs, closedAt.toMillis())
            : null;
        const finalPricing: DocumentData = quote
            ? {
                status: 'awaiting_commercial_policy', currency: 'BOB', hourlyRateSnapshot,
                elapsedMilliseconds: quote.elapsedMilliseconds, elapsedMinutes: quote.elapsedMinutes,
                unroundedAmount: quote.unroundedAmount,
            }
            : { status: 'rate_unavailable', currency: 'BOB', elapsedMilliseconds, elapsedMinutes: elapsedMilliseconds / 60_000 };
        let settledTotal: number | null = null;
        if (pricing.tariffSnapshot && (pricing.minimumSnapshot === 'one_hour' || pricing.minimumSnapshot === 'actual_time')) {
            finalPricing.tariffSnapshot = pricing.tariffSnapshot;
            finalPricing.minimumSnapshot = pricing.minimumSnapshot;
            const commercialQuote = quoteFreeTime(pricing.tariffSnapshot, elapsedMilliseconds, pricing.minimumSnapshot);
            finalPricing.commercialQuote = commercialQuote;
            if (commercialQuote.status === 'calculated') {
                const divisor = BigInt(commercialQuote.centavoDenominator);
                const cents = (BigInt(commercialQuote.centavoNumerator) + divisor / 2n) / divisor;
                settledTotal = Number(cents) / 100;
                finalPricing.status = commercialQuote.excessMilliseconds ? 'excess_review' : 'settled';
            } else finalPricing.status = commercialQuote.status;
        }
        let nextItem: CatalogItem;
        if (damaged) {
            if (item.itemType !== 'bike') throw new HttpsError('failed-precondition', 'Solo las bicicletas pueden marcarse dañadas en esta operación.');
            nextItem = structuredClone(item);
            nextItem.maintenanceStock = (Number(nextItem.maintenanceStock) || 0) + 1;
            if (nextItem.hasWheelSizes && nextItem.wheelSizes) {
                const wheelIndex = nextItem.wheelSizes.findIndex((entry) => entry.size === wheelSize);
                if (wheelIndex < 0) throw new HttpsError('failed-precondition', 'No se encontró el aro de la bicicleta para registrar el daño.');
                nextItem.wheelSizes[wheelIndex].maintenanceStock = (Number(nextItem.wheelSizes[wheelIndex].maintenanceStock) || 0) + 1;
            }
        } else nextItem = alterStock(item, wheelSize || undefined, 1);
        const closedAtIso = closedAt.toDate().toISOString();
        const actorLabel = cleanString(role?.name, 120) || uid;
        const auditLog = Array.isArray(rental.auditLog) ? rental.auditLog.slice(-49) : [];
        const patch: DocumentData = {
            status: 'returned', freeTimeState: 'closed', freeTimeClosedAt: closedAtIso,
            freeTimeClosedAtMs: closedAt.toMillis(), freeTimeClosedBy: uid,
            freeTimeElapsedMilliseconds: elapsedMilliseconds, freeTimeElapsedSeconds: elapsedSeconds,
            freeTimeElapsedMinutes: elapsedMilliseconds / 60_000,
            returnedAt: closedAtIso, returnedBy: uid, returnCondition: damaged ? 'damaged' : 'ok',
            damagedOnReturn: damaged, damagedUnits: damaged ? 1 : 0, stockDeducted: false,
            updatedAt: closedAtIso, lastUpdatedBy: uid,
            ...(conditionNotes ? { returnConditionNotes: conditionNotes } : {}),
            ...(rental.documentCustodyType === 'physical' ? {
                documentCustodyStatus: documentReturned ? 'returned' : 'held',
                documentCustodyHistory: [...(Array.isArray(rental.documentCustodyHistory) ? rental.documentCustodyHistory : []), { action: documentReturned ? 'physical_document_returned' : 'physical_document_retained', actorUid: uid, at: closedAtIso, store: rental.store }].slice(-20),
            } : {}),
            auditLog: [...auditLog, { action: 'free_time_finish', actorUid: uid, actorLabel, store: rental.store, at: closedAtIso, damaged, elapsedMilliseconds }],
            freeTimePricing: finalPricing,
            freeTimePayment: {
                status: 'unpaid', confirmedAmount: 0,
                ...(quote ? { unroundedBalanceQuote: quote.unroundedAmount } : {}),
            },
            total: settledTotal ?? 0, amountPaid: 0, paymentStatus: 'unpaid',
        };
        tx.update(itemRef, item.hasWheelSizes
            ? { wheelSizes: nextItem.wheelSizes, ...(damaged ? { maintenanceStock: nextItem.maintenanceStock } : {}) }
            : damaged ? { maintenanceStock: nextItem.maintenanceStock } : { stock: nextItem.stock });
        tx.update(rentalRef, patch);
        if (slotSnap.exists) tx.update(slotRef, { endMs: closedAt.toMillis(), openEnded: false, status: 'returned', updatedAt: closedAt });
        tx.set(lockRef, { revision: (Number(lockSnap.data()?.revision) || 0) + 1, updatedAt: closedAt });
        tx.create(eventRef, { sessionId, action: 'finish', actorUid: uid, store: rental.store, at: closedAt, itemId, wheelSize: wheelSize || null, damaged, elapsedMilliseconds, elapsedSeconds, conditionNotes, pricing: finalPricing });
        tx.create(requestRef, { sessionId, requestFingerprint, actorUid: uid, createdAt: closedAt, elapsedMilliseconds, elapsedSeconds, closedAt: closedAtIso, total: settledTotal ?? 0, pricing: finalPricing });
        return { duplicate: false, elapsedMilliseconds, elapsedSeconds, closedAt: closedAtIso, total: settledTotal ?? 0, pricing: finalPricing };
    });
});

/** Explicit, audited changes to private identity-document custody after delivery. */
export const updateFreeTimeDocumentCustody = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data) || Object.keys(request.data).some((key) => !['sessionId', 'status', 'idempotencyKey'].includes(key))) {
        throw new HttpsError('invalid-argument', 'Los datos de custodia no son válidos.');
    }
    const sessionId = cleanString(request.data.sessionId, 150);
    const status = String(request.data.status);
    const idempotencyKey = cleanString(request.data.idempotencyKey, 100);
    if (!sessionId || sessionId.includes('/') || !['held', 'returned', 'verified', 'pending'].includes(status)
        || !/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) {
        throw new HttpsError('invalid-argument', 'Selecciona un estado de documento e identificador válidos.');
    }
    const rentalRef = db.doc(`rentals/${sessionId}`);
    const roleRef = db.doc(`adminUsers/${uid}`);
    const requestRef = db.doc(`_freeTimeRequests/${digest(`${uid}:${idempotencyKey}`)}`);
    const fingerprint = digest(JSON.stringify({ sessionId, status }));
    return db.runTransaction(async (tx) => {
        const [roleSnap, rentalSnap, requestSnap] = await Promise.all([tx.get(roleRef), tx.get(rentalRef), tx.get(requestRef)]);
        const role = roleSnap.data();
        requireRentalAdmin(role);
        if (!rentalSnap.exists) throw new HttpsError('not-found', 'No se encontró el alquiler.');
        const rental = rentalSnap.data()!;
        if (role?.role === 'manager' && role.store !== 'all' && rental.store !== role.store) throw new HttpsError('permission-denied', 'La sesión pertenece a otra sucursal.');
        if (requestSnap.exists) {
            if (requestSnap.get('requestFingerprint') !== fingerprint) throw new HttpsError('already-exists', 'La clave ya se usó para otro cambio de custodia.');
            return { duplicate: true, status: rental.documentCustodyStatus || 'pending' };
        }
        const currentType = String(rental.documentCustodyType || 'pending');
        if (status === 'returned' && (currentType !== 'physical' || rental.documentCustodyStatus !== 'held')) {
            throw new HttpsError('failed-precondition', 'Solo se puede devolver un documento físico recibido y todavía en custodia.');
        }
        if ((status === 'held' || status === 'returned') && !['physical', 'pending'].includes(currentType)
            || status === 'verified' && !['digital', 'pending'].includes(currentType)
            || status === 'pending' && currentType !== 'pending') {
            throw new HttpsError('failed-precondition', 'El estado solicitado no corresponde al tipo de documento registrado.');
        }
        if (status === 'verified') {
            const customerId = cleanString(rental.customerId, 150);
            const customerRef = customerId ? db.doc(`customers/${customerId}`) : null;
            if (!customerRef) throw new HttpsError('failed-precondition', 'La identificación digital requiere un cliente vinculado.');
            const customerSnap = await tx.get(customerRef);
            const customer = customerSnap.data() || {};
            if (!customerSnap.exists || ![customer.documentoPath, customer.documentoUrl, customer.documentFrontPath, customer.documentFrontUrl].some((value) => typeof value === 'string' && value.trim())) {
                throw new HttpsError('failed-precondition', 'No hay un archivo de identificación en el espacio privado del cliente.');
            }
        }
        const now = Timestamp.now();
        const at = now.toDate().toISOString();
        const history = Array.isArray(rental.documentCustodyHistory) ? rental.documentCustodyHistory : [];
        const auditLog = Array.isArray(rental.auditLog) ? rental.auditLog.slice(-49) : [];
        const actorLabel = cleanString(role?.name, 120) || uid;
        tx.update(rentalRef, {
            documentCustodyStatus: status,
            documentCustodyType: status === 'held' || status === 'returned' ? 'physical' : status === 'verified' ? 'digital' : 'pending',
            documentCustodyHistory: [...history, { action: `document_custody_${status}`, actorUid: uid, actorLabel, store: rental.store, at }].slice(-20),
            updatedAt: at, lastUpdatedBy: uid,
            auditLog: [...auditLog, { action: `document_custody_${status}`, actorUid: uid, actorLabel, store: rental.store, at }],
        });
        tx.create(requestRef, { sessionId, status, requestFingerprint: fingerprint, actorUid: uid, createdAt: now });
        return { duplicate: false, status };
    });
});

export const adminRentalAction = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Solicitud inválida.');
    const action = String(request.data.action) as AdminRentalAction;
    if (!['confirm', 'deliver', 'return', 'cancel', 'expire'].includes(action)) throw new HttpsError('invalid-argument', 'Acción inválida.');
    const ids = Array.isArray(request.data.rentalIds) ? [...new Set(request.data.rentalIds.map((id) => cleanString(id, 150)).filter(Boolean))] : [];
    if (!ids.length || ids.length > 100) throw new HttpsError('invalid-argument', 'El grupo de alquiler no es válido.');
    const roleRef = db.doc(`adminUsers/${uid}`);
    await db.runTransaction(async (tx) => {
        const roleSnap = await tx.get(roleRef);
        const rentalSnaps = await Promise.all(ids.map((id) => tx.get(db.doc(`rentals/${id}`))));
        const role = roleSnap.data();
        requireRentalAdmin(role);
        const refs = rentalSnaps.filter((snap) => snap.exists).map((snap) => snap.ref);
        const rows: DocumentData[] = rentalSnaps.filter((snap) => snap.exists).map((snap) => ({ ...snap.data()!, id: snap.id } as DocumentData));
        if (!rows.length || rows.length !== ids.length) throw new HttpsError('not-found', 'No se encontró el grupo completo.');
        if (rows.some((row) => row.freeTimeMode === true)) throw new HttpsError('failed-precondition', 'Las sesiones Tiempo Libre solo se finalizan desde su operación de devolución segura.');
        if (new Set(rows.map((row) => String(row.reservationCode || row.id))).size !== 1) throw new HttpsError('failed-precondition', 'La operación debe incluir líneas de un solo pedido.');
        if (role?.role === 'manager' && role.store !== 'all' && rows.some((row) => !row.store || row.store !== role.store)) {
            throw new HttpsError('permission-denied', 'El alquiler pertenece a otra tienda.');
        }
        const now = new Date().toISOString();
        const target = action === 'confirm' ? 'confirmed' : action === 'deliver' ? 'delivered' : action === 'return' ? 'returned'
            : action === 'cancel' ? 'cancelled' : 'expired';
        const allowed = action === 'confirm' ? rows.every((row) => LEGACY_PENDING.includes(String(row.status)))
            : action === 'deliver' ? rows.every((row) => LEGACY_CONFIRMED.includes(String(row.status)))
            : action === 'return' ? rows.every((row) => LEGACY_DELIVERED.includes(String(row.status)))
            : action === 'expire' ? rows.every((row) => LEGACY_PENDING.includes(String(row.status)))
            : rows.every((row) => LEGACY_PENDING.includes(String(row.status)) || LEGACY_CONFIRMED.includes(String(row.status)));
        if (!allowed) throw new HttpsError('failed-precondition', 'La acción no es válida para el estado actual del grupo.');
        const inventorySnap = await tx.get(db.collection('inventory'));
        const comboSnap = await tx.get(db.collection('combos'));
        const activeRentalsSnap = action === 'confirm' ? await tx.get(db.collection('rentals').where('status', 'in', ACTIVE_STATUSES)) : null;
        const inventory = inventorySnap.docs.map((snap) => ({ id: snap.id, ...snap.data() } as CatalogItem));
        const combos = comboSnap.docs.map((snap) => ({ id: snap.id, ...snap.data() } as Combo));
        assertComboSelections(rows, inventory, combos);
        const invMap = new Map(inventory.map((item) => [item.id, item]));
        const demands = rentalLinesDemands(rows, inventory, combos);
        const maintenanceTouched = new Set<string>();
        if (action === 'confirm' && activeRentalsSnap) {
            const currentIds = new Set(rows.map((row) => String(row.id)));
            const otherRows = activeRentalsSnap.docs.filter((snap) => !currentIds.has(snap.id)).map((snap) => snap.data()).filter((row) => isBlocking(String(row.status || '')));
            for (const requested of demands) {
                const item = invMap.get(requested.itemId);
                if (!item) throw new HttpsError('failed-precondition', `No existe el inventario ${requested.itemId}.`);
                const relevant = otherRows.flatMap((row) => rentalDemands(row as unknown as RentalLike, inventory, combos)
                    .filter((demand) => demand.itemId === requested.itemId && (demand.wheelSize || '') === (requested.wheelSize || ''))
                    .map((demand) => ({ row, demand })));
                const held = relevant.filter(({ row }) => isHolding(String(row.status))).reduce((sum, entry) => sum + entry.demand.quantity, 0);
                let interval: { startMs: number; endMs: number };
                try { interval = getRentalWindow(rows[0] as unknown as RentalLike); }
                catch { throw new HttpsError('failed-precondition', 'La fecha u horario del grupo no se pueden validar.'); }
                const todayBolivia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date());
                const isTodayRental = String(rows[0]?.date || '').trim().slice(0, 10) === todayBolivia;
                const minAllowedStart = isTodayRental ? Date.now() - 60 * 60 * 1000 : Date.now();
                if (interval.startMs < minAllowedStart) throw new HttpsError('failed-precondition', 'No se puede confirmar un alquiler con fecha u hora ya vencida.');
                const todayStart = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date()) + 'T00:00:00-04:00').getTime();
                const overlap = relevant.filter(({ row }) => {
                    try {
                        const window = getRentalWindow(row as unknown as RentalLike);
                        return window.startMs < interval.endMs && interval.startMs < window.endMs
                            || isHolding(String(row.status)) && interval.startMs < todayStart + 86_400_000 && window.endMs <= interval.startMs;
                    } catch { return true; }
                }).reduce((sum, entry) => sum + entry.demand.quantity, 0);
                const available = Math.max(0, stockFor(item, requested.wheelSize) + held - overlap);
                if (requested.quantity > available) throw new HttpsError('failed-precondition', `${item.name}: disponibilidad insuficiente para confirmar este horario; quedan ${available}.`);
            }
        }
        const stockDelta = new Map<string, Demand>();
        const addDelta = (demand: Demand, delta: number) => {
            const key = `${demand.itemId}\0${demand.wheelSize || ''}`;
            const old = stockDelta.get(key);
            stockDelta.set(key, { ...demand, quantity: (old?.quantity || 0) + delta });
        };
        if (action === 'confirm') {
            const docsToDeduct = rows.filter((row) => row.stockDeducted !== true);
            if (docsToDeduct.length) {
                const delta = rentalLinesDemands(docsToDeduct, inventory, combos);
                delta.forEach((demand) => addDelta(demand, -demand.quantity));
            }
        } else if (action === 'cancel' || action === 'return') {
            const restoreRows = rows.filter((row) => row.stockDeducted === true || (row.stockDeducted === undefined && [...LEGACY_CONFIRMED, ...LEGACY_DELIVERED].includes(String(row.status))));
            rentalLinesDemands(restoreRows, inventory, combos).forEach((demand) => addDelta(demand, demand.quantity));
            if (action === 'return') {
                const damaged = Number(request.data.damagedUnits) || 0;
                const restoredDemands = rentalLinesDemands(restoreRows, inventory, combos);
                const bikeUnits = restoredDemands.filter((demand) => {
                    const item = invMap.get(demand.itemId);
                    return Boolean(item) && item?.itemType !== 'accessory';
                }).reduce((sum, demand) => sum + demand.quantity, 0);
                if (!Number.isInteger(damaged) || damaged < 0 || damaged > bikeUnits) throw new HttpsError('invalid-argument', 'La cantidad dañada supera las bicicletas entregadas.');
                // Damaged bikes move to maintenance; accessories and healthy units return to shelf stock.
                let remaining = damaged;
                for (const demand of restoredDemands) {
                    if (remaining <= 0) break;
                    const item = invMap.get(demand.itemId);
                    if (item?.itemType !== 'bike') continue;
                    const qty = Math.min(remaining, demand.quantity);
                    remaining -= qty;
                    const key = `${item.id}\0${String(demand.wheelSize || '')}`;
                    const prior = stockDelta.get(key);
                    if (prior) prior.quantity -= qty;
                    const updated = invMap.get(item.id)!;
                    maintenanceTouched.add(item.id);
                    if (updated.hasWheelSizes && updated.wheelSizes) {
                        const idx = updated.wheelSizes.findIndex((wheel) => wheel.size === (demand.wheelSize || updated.wheelSizes?.[0]?.size));
                        if (idx >= 0) updated.wheelSizes[idx].maintenanceStock = (updated.wheelSizes[idx].maintenanceStock || 0) + qty;
                    }
                    updated.maintenanceStock = (updated.maintenanceStock || 0) + qty;
                }
            }
        }
        for (const demand of stockDelta.values()) {
            if (!demand.quantity) continue;
            const item = invMap.get(demand.itemId);
            if (!item) throw new HttpsError('failed-precondition', `No existe el inventario ${demand.itemId}.`);
            invMap.set(item.id, alterStock(item, demand.wheelSize, demand.quantity));
        }
        for (const [itemId, item] of invMap) {
            if (maintenanceTouched.has(itemId) || [...stockDelta.values()].some((demand) => demand.itemId === itemId && demand.quantity !== 0)) {
                tx.update(db.doc(`inventory/${itemId}`), { ...(item.hasWheelSizes ? { wheelSizes: item.wheelSizes } : { stock: item.stock }), ...(typeof item.maintenanceStock === 'number' ? { maintenanceStock: item.maintenanceStock } : {}) });
            }
        }
        rows.forEach((row, index) => {
            const status = target || row.status;
            const patch: Record<string, unknown> = { status, updatedAt: now, lastUpdatedBy: uid,
                ...appendRentalAudit(row, uid, action, row.status, status, now) };
            if (action === 'confirm') patch.stockDeducted = true;
            if (action === 'cancel' || action === 'return') patch.stockDeducted = false;
            if (action === 'deliver') patch.deliveredAt = now;
            if (action === 'return') {
                patch.returnedAt = now;
                patch.returnCondition = Number(request.data.damagedUnits) > 0 ? 'damaged' : 'ok';
                patch.damagedOnReturn = Number(request.data.damagedUnits) > 0;
                patch.damagedUnits = Number(request.data.damagedUnits) || 0;
                if (request.data.conditionNotes) patch.returnConditionNotes = cleanString(request.data.conditionNotes, 500);
                if (row.documentCustodyType === 'physical') {
                    const custodyStatus = request.data.documentReturned === true ? 'returned' : 'held';
                    const custodyHistory = Array.isArray(row.documentCustodyHistory) ? row.documentCustodyHistory : [];
                    patch.documentCustodyStatus = custodyStatus;
                    patch.documentCustodyHistory = [...custodyHistory, {
                        action: `document_custody_${custodyStatus}`, actorUid: uid,
                        actorLabel: cleanString(role?.name, 120) || uid, ...(row.store ? { store: row.store } : {}), at: now,
                    }].slice(-20);
                }
            }
            tx.update(refs[index], patch as DocumentData);
        });
    });
    return { ok: true };
});

type RentalPaymentMovementType = 'receipt' | 'refund' | 'correction';
type RentalPaymentMethod = 'Efectivo' | 'QR' | 'Transferencia' | 'Sin especificar';

export const recordRentalPaymentMovement = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Movimiento de caja inválido.');
    const rentalIds = Array.isArray(request.data.rentalIds)
        ? [...new Set(request.data.rentalIds.map((id) => cleanString(id, 150)).filter(Boolean))]
        : [];
    if (!rentalIds.length || rentalIds.length > 100) throw new HttpsError('invalid-argument', 'El grupo de alquiler no es válido.');
    const type = String(request.data.type) as RentalPaymentMovementType;
    if (!['receipt', 'refund', 'correction'].includes(type)) throw new HttpsError('invalid-argument', 'Tipo de movimiento inválido.');
    const amountNumber = Number(request.data.amount);
    const amount = Math.round(amountNumber * 100) / 100;
    if (!Number.isFinite(amountNumber) || amount <= 0 || Math.abs(amount - amountNumber) > 0.000001) {
        throw new HttpsError('invalid-argument', 'El importe debe ser positivo y tener máximo dos decimales.');
    }
    const method = String(request.data.method) as RentalPaymentMethod;
    if (!['Efectivo', 'QR', 'Transferencia'].includes(method)) throw new HttpsError('invalid-argument', 'Método de pago inválido.');
    const actualAtInput = cleanString(request.data.actualAt, 40);
    const actualAt = actualAtInput ? new Date(actualAtInput) : new Date();
    if (Number.isNaN(actualAt.getTime())) throw new HttpsError('invalid-argument', 'La fecha real del movimiento no es válida.');
    const idempotencyKey = cleanString(request.data.idempotencyKey, 100);
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(idempotencyKey)) throw new HttpsError('invalid-argument', 'Clave de idempotencia inválida.');
    const referenceMovementId = cleanString(request.data.referenceMovementId, 180);
    const reason = cleanString(request.data.reason, 500);
    if ((type === 'refund' || type === 'correction') && (!referenceMovementId || !reason || request.data.confirmed !== true)) {
        throw new HttpsError('failed-precondition', 'Confirma explícitamente la operación, referencia el cobro y explica el motivo.');
    }
    if (type === 'receipt' && method !== 'Efectivo' && request.data.confirmedReceived !== true) {
        throw new HttpsError('failed-precondition', 'Confirma que el abono por QR/transferencia fue recibido antes de registrarlo.');
    }
    const roleRef = db.doc(`adminUsers/${uid}`);
    const movementRef = db.doc(`rentalPaymentMovements/${uid}_${idempotencyKey}`);
    const fingerprint = JSON.stringify({ rentalIds: rentalIds.slice().sort(), type, amount, method, actualAt: actualAt.toISOString(), referenceMovementId, reason });
    const result = await db.runTransaction(async (tx) => {
        const [roleSnap, movementSnap, ...rentalSnaps] = await Promise.all([
            tx.get(roleRef), tx.get(movementRef), ...rentalIds.map((id) => tx.get(db.doc(`rentals/${id}`))),
        ]);
        const role = roleSnap.data();
        requireRentalAdmin(role);
        if (movementSnap.exists) {
            if (movementSnap.get('requestFingerprint') !== fingerprint) throw new HttpsError('already-exists', 'La clave ya se usó para otro movimiento.');
            return { movementId: movementSnap.id, duplicate: true };
        }
        let rows = rentalSnaps.filter((snap) => snap.exists).map((snap) => ({ ...snap.data()!, id: snap.id } as DocumentData));
        if (!rows.length || rows.length !== rentalIds.length) throw new HttpsError('not-found', 'No se encontró el grupo completo.');
        if (rows.some((row) => row.freeTimeMode === true)) {
            requireFreeTimeRuntime();
            if (rows.length !== 1 || rows[0].freeTimeState !== 'closed'
                || !['settled', 'excess_review'].includes(rows[0].freeTimePricing?.status)
                || !(Number(rows[0].total) > 0)) {
                throw new HttpsError('failed-precondition', 'Tiempo Libre no admite movimientos monetarios sin una liquidación válida.');
            }
        }
        const codes = new Set(rows.map((row) => String(row.reservationCode || row.id)));
        if (codes.size !== 1) throw new HttpsError('failed-precondition', 'El movimiento debe corresponder a un solo pedido.');
        const reservationCode = [...codes][0];
        if (role?.role === 'manager' && role.store !== 'all' && rows.some((row) => !row.store || row.store !== role.store)) {
            throw new HttpsError('permission-denied', 'El alquiler pertenece a otra tienda.');
        }
        const freeTimeGroupId = rows[0].freeTimeGroupId;
        let payableRefs = rentalSnaps.map(snap => snap.ref);
        let groupHasOpenUnits = false;
        if (rows[0].freeTimeMode === true && freeTimeGroupId) {
            const sessionGroup = await tx.get(db.collection('rentals').where('reservationCode', '==', reservationCode));
            if (sessionGroup.docs.some(doc => doc.get('freeTimeGroupId') !== freeTimeGroupId || doc.get('store') !== rows[0].store)) {
                throw new HttpsError('failed-precondition', 'El grupo de Tiempo Libre requiere revisión.');
            }
            groupHasOpenUnits = sessionGroup.docs.some(doc => doc.get('freeTimeState') !== 'closed');
            const payable = sessionGroup.docs.filter(doc => doc.get('freeTimeState') === 'closed'
                && ['settled', 'excess_review'].includes(doc.get('freeTimePricing.status')) && Number(doc.get('total')) > 0)
                .sort((a, b) => (Number(a.get('freeTimeClosedAtMs')) || 0) - (Number(b.get('freeTimeClosedAtMs')) || 0) || a.id.localeCompare(b.id));
            rows = payable.map(snap => ({ ...snap.data(), id: snap.id }));
            payableRefs = payable.map(snap => snap.ref);
        }
        const store = String(rows.find((row) => row.store)?.store || 'Cochabamba');
        const movementsQuery = db.collection('rentalPaymentMovements').where('reservationCode', '==', reservationCode);
        const existingSnap = await tx.get(movementsQuery);
        const legacyRefs = rows.map((row) => db.doc(`rentalPaymentMovements/legacy_${String(row.id).replace(/[^A-Za-z0-9_-]/g, '_')}`));
        const legacySnaps = await Promise.all(legacyRefs.map((ref) => tx.get(ref)));
        const existing: DocumentData[] = existingSnap.docs.map((snap) => ({ ...snap.data(), id: snap.id }));
        const legacyToCreate: Array<{ ref: DocumentReference; data: DocumentData }> = [];
        // A paid projection after the ledger starts is not a legacy receipt.
        // Seed legacy documents only once, before the first real movement exists.
        if (existingSnap.docs.length === 0) legacySnaps.forEach((snap, index) => {
            if (snap.exists) return;
            const row = rows[index];
            if (row.paymentStatus !== 'paid') return;
            const legacyAmount = Math.round((Number(row.amountPaid) || Number(row.total) || 0) * 100) / 100;
            if (legacyAmount <= 0) return;
            const legacyData: DocumentData = {
                reservationCode, rentalIds: [String(row.id)], store: String(row.store || store), type: 'receipt',
                amount: legacyAmount, method: ['QR', 'Transferencia', 'Efectivo'].includes(String(row.paymentMethod)) ? row.paymentMethod : 'Sin especificar',
                actualAt: typeof row.paidAt === 'string' ? row.paidAt : null, actorUid: null,
                recordedAt: row.updatedAt || row.createdAt || new Date().toISOString(), legacy: true,
            };
            existing.push({ ...legacyData, id: legacyRefs[index].id });
            legacyToCreate.push({ ref: legacyRefs[index], data: legacyData });
        });
        const groupTotal = Math.round(rows.reduce((sum, row) => sum + Math.max(0, Number(row.total) || 0), 0) * 100) / 100;
        const receipts = existing.filter((entry) => entry.type === 'receipt');
        const corrections = existing.filter((entry) => entry.type === 'correction');
        const refunds = existing.filter((entry) => entry.type === 'refund');
        const correctionByReference = new Map<string, number>();
        const refundByReference = new Map<string, number>();
        corrections.forEach((entry) => correctionByReference.set(String(entry.referenceMovementId), (correctionByReference.get(String(entry.referenceMovementId)) || 0) + Number(entry.amount)));
        refunds.forEach((entry) => refundByReference.set(String(entry.referenceMovementId), (refundByReference.get(String(entry.referenceMovementId)) || 0) + Number(entry.amount)));
        const grossReceipts = receipts.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
        const totalCorrections = corrections.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
        let reference: DocumentData | undefined;
        let availableForReference = 0;
        if (type !== 'receipt') {
            reference = receipts.find((entry) => String(entry.id) === referenceMovementId);
            if (!reference) throw new HttpsError('not-found', 'No se encontró el cobro que se quiere corregir/reembolsar.');
            availableForReference = Math.round((Number(reference.amount) - (correctionByReference.get(referenceMovementId) || 0) - (refundByReference.get(referenceMovementId) || 0)) * 100) / 100;
            if (amount > availableForReference) throw new HttpsError('failed-precondition', `El importe supera el disponible para esta referencia (Bs. ${Math.max(0, availableForReference)}).`);
        }
        if (type === 'receipt' && Math.round(amount * 100) > Math.max(0, Math.round(groupTotal * 100) - Math.round(grossReceipts * 100))) {
            throw new HttpsError('failed-precondition', 'El abono supera el saldo contractual pendiente.');
        }
        const now = new Date().toISOString();
        const movement = {
            reservationCode, rentalIds: rows[0].freeTimeMode === true && freeTimeGroupId ? rows.map(row => String(row.id)).sort() : rentalIds,
            ...(rows[0].freeTimeMode === true && freeTimeGroupId ? { allocationScope: 'settled_group' } : {}),
            store, type, amount, method, actualAt: actualAt.toISOString(),
            recordedAt: now, actorUid: uid, idempotencyKey,
            ...(referenceMovementId ? { referenceMovementId } : {}), ...(reason ? { reason } : {}),
            ...(type === 'receipt' && method !== 'Efectivo' ? { receivedConfirmed: true } : {}),
            requestFingerprint: fingerprint,
        };
        const afterAmounts = {
            receipts: grossReceipts + (type === 'receipt' ? amount : 0),
            refunds: refunds.reduce((sum, entry) => sum + Number(entry.amount || 0), 0) + (type === 'refund' ? amount : 0),
            corrections: totalCorrections + (type === 'correction' ? amount : 0),
        };
        const beforeAmounts = {
            receipts: grossReceipts,
            refunds: refunds.reduce((sum, entry) => sum + Number(entry.amount || 0), 0),
            corrections: totalCorrections,
        };
        // Corrections are accounting-only: they neither create contractual debt
        // nor reverse a payment status. Only a newly received receipt can move
        // a group to paid; refunds/corrections preserve the current projection.
        const currentPaymentStatus = String(rows.find((row) => row.paymentStatus)?.paymentStatus || 'unpaid');
        const excessPending = rows.some(row => row.freeTimeMode === true && row.freeTimePricing?.status === 'excess_review');
        const paymentStatus = type === 'receipt'
            ? !groupHasOpenUnits && !excessPending && afterAmounts.receipts + 0.001 >= groupTotal ? 'paid' : currentPaymentStatus
            : currentPaymentStatus;
        legacyToCreate.forEach(({ ref, data }) => tx.create(ref, data));
        tx.create(movementRef, movement);
        let unallocated = Math.round(afterAmounts.receipts * 100);
        rows.forEach((row, index) => {
            const rowTotal = Math.round((Number(row.total) || 0) * 100);
            const rowPaid = Math.min(rowTotal, unallocated);
            unallocated -= rowPaid;
            tx.update(payableRefs[index], {
            updatedAt: now, lastUpdatedBy: uid, paymentStatus,
            ...(row.freeTimeMode === true ? {
                amountPaid: rowPaid / 100,
                freeTimePayment: {
                    status: paymentStatus === 'paid' ? 'paid' : afterAmounts.receipts > 0 ? 'partial' : 'unpaid',
                    confirmedAmount: rowPaid / 100,
                    pendingAmount: (rowTotal - rowPaid) / 100,
                },
            } : {}),
            ...appendRentalAudit(row, uid, `payment_${type}`, beforeAmounts, afterAmounts, now),
            });
        });
        return { movementId: movementRef.id, duplicate: false };
    });
    return { ok: true, ...result };
});

export const updateRentalGroup = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data) || !Array.isArray(request.data.items) || request.data.items.length < 1 || request.data.items.length > 30) {
        throw new HttpsError('invalid-argument', 'El pedido debe tener entre 1 y 30 líneas.');
    }
    const code = cleanString(request.data.reservationCode, 120);
    const requestedIds = Array.isArray(request.data.rentalIds) ? [...new Set(request.data.rentalIds.map((id) => cleanString(id, 150)).filter(Boolean))] : [];
    if (!code && !requestedIds.length) throw new HttpsError('invalid-argument', 'El pedido no tiene identificadores válidos.');
    const date = cleanString(request.data.date, 10);
    const pickupTime = cleanString(request.data.pickupTime, 5);
    const duration = cleanString(request.data.duration, 60);
    const interval = getRentalWindow({ productType: 'single', productId: 'srv_edit', quantity: 1, status: 'pending', date, pickupTime, duration });
    const desired = request.data.items.map((raw) => {
        if (!exactObject(raw) || !['single', 'combo'].includes(String(raw.productType)) || !Number.isInteger(raw.quantity) || Number(raw.quantity) < 1 || Number(raw.quantity) > 20) {
            throw new HttpsError('invalid-argument', 'Una línea del pedido no es válida.');
        }
        return { id: cleanString(raw.id, 150), productId: cleanString(raw.productId, 100), productType: raw.productType as 'single' | 'combo', quantity: Number(raw.quantity), selectedWheelSize: cleanString(raw.selectedWheelSize, 20) };
    });
    const roleRef = db.doc(`adminUsers/${uid}`);
    await db.runTransaction(async (tx) => {
        const roleSnap = await tx.get(roleRef);
        requireRentalAdmin(roleSnap.data());
        const role = roleSnap.data()!;
        const groupSnap = code ? await tx.get(db.collection('rentals').where('reservationCode', '==', code)) : null;
        let groupDocs: DocumentSnapshot<DocumentData>[] = groupSnap?.docs || [];
        if (!groupDocs.length && requestedIds.length) groupDocs = await Promise.all(requestedIds.map((id) => tx.get(db.doc(`rentals/${id}`)))).then((snaps) => snaps.filter((snap) => snap.exists));
        const oldRows: DocumentData[] = groupDocs.map((snap) => ({ ...snap.data(), id: snap.id } as DocumentData));
        if (!oldRows.length) throw new HttpsError('not-found', 'No se encontró el grupo que deseas editar.');
        if (oldRows.some((row) => row.freeTimeMode === true)) throw new HttpsError('failed-precondition', 'Una sesión Tiempo Libre no se puede editar como reserva de duración fija.');
        const groupCode = String(oldRows[0].reservationCode || oldRows[0].id);
        if (oldRows.some((row) => String(row.reservationCode || row.id) !== groupCode)) throw new HttpsError('failed-precondition', 'Las líneas no pertenecen al mismo pedido.');
        if (role.role === 'manager' && role.store !== 'all' && oldRows.some((row) => !row.store || row.store !== role.store)) throw new HttpsError('permission-denied', 'No se puede validar la tienda de una línea histórica de este grupo.');
        const statuses = new Set(oldRows.map((row) => String(row.status)));
        if (statuses.size !== 1 || ![...LEGACY_PENDING, ...LEGACY_CONFIRMED, ...LEGACY_DELIVERED].includes([...statuses][0])) throw new HttpsError('failed-precondition', 'Solo se pueden editar pedidos pendientes, confirmados o entregados de forma coherente.');
        const delivered = LEGACY_DELIVERED.includes([...statuses][0]);
        if (!delivered && interval.startMs < Date.now()) throw new HttpsError('failed-precondition', 'La nueva fecha u hora del pedido debe estar en el futuro.');
        const hasPaid = oldRows.some((row) => row.paymentStatus === 'paid');
        const previousDelivery = oldRows.some((row) => row.deliveryService === true || row.productId === 'srv_delivery');
        const previousPickup = oldRows.some((row) => row.pickupService === true || row.productId === 'srv_pickup');
        if (hasPaid && (previousDelivery !== (request.data.deliveryService === true) || previousPickup !== (request.data.pickupService === true))) throw new HttpsError('failed-precondition', 'El pedido ya tiene un pago registrado. Ajusta el importe del servicio por separado.');
        if (delivered && (previousDelivery !== (request.data.deliveryService === true) || previousPickup !== (request.data.pickupService === true))) throw new HttpsError('failed-precondition', 'No se pueden cambiar entrega o recojo después de entregar el alquiler.');
        if (hasPaid && oldRows.some((row) => !desired.some((line) => line.id === String(row.id)))) throw new HttpsError('failed-precondition', 'No se pueden eliminar líneas de un pedido pagado; registra el ajuste del importe por separado.');
        if (delivered && (date !== oldRows[0].date || pickupTime !== oldRows[0].pickupTime || duration !== oldRows[0].duration)) throw new HttpsError('failed-precondition', 'No se puede cambiar fecha, hora o duración después de entregar el alquiler.');
        const [inventorySnap, comboSnap, allRentalsSnap] = await Promise.all([
            tx.get(db.collection('inventory')), tx.get(db.collection('combos')),
            tx.get(db.collection('rentals').where('status', 'in', ACTIVE_STATUSES)),
        ]);
        const inventory = inventorySnap.docs.map((snap) => ({ id: snap.id, ...snap.data() } as CatalogItem));
        const combos = comboSnap.docs.map((snap) => ({ id: snap.id, ...snap.data() } as Combo));
        assertComboSelections(oldRows, inventory, combos);
        const inventoryById = new Map(inventory.map((item) => [item.id, item]));
        const combosById = new Map(combos.map((item) => [item.id, item]));
        const existingById = new Map(oldRows.map((row) => [String(row.id), row]));
        const nextRows: Array<{ ref: FirebaseFirestore.DocumentReference; data: DocumentData }> = [];
        for (const line of desired) {
            const existing = line.id ? existingById.get(line.id) : undefined;
            const product = line.productType === 'combo' ? combosById.get(line.productId) : inventoryById.get(line.productId);
            if (line.productId.startsWith('srv_')) {
                if (!existing || !line.id) throw new HttpsError('invalid-argument', 'No se pueden agregar servicios manuales desde la edición.');
                if (line.productId === 'srv_delivery' && request.data.deliveryService !== true) continue;
                if (line.productId === 'srv_pickup' && request.data.pickupService !== true) continue;
                nextRows.push({ ref: db.doc(`rentals/${line.id}`), data: { ...existing, date, pickupTime, duration } });
                continue;
            }
            const addonLine = existing?.productId === line.productId
                && (existing.accessoryRentalMode === 'addon' || String(existing.notes || '').includes('adicional'));
            const editedAccessory = line.productType === 'single' ? inventoryById.get(line.productId) : undefined;
            if (!product || product.active !== true || (addonLine && editedAccessory?.itemType === 'accessory'
                ? !isEligibleRentalAddon(editedAccessory, combos)
                : product.availableForRental !== true)) throw new HttpsError('failed-precondition', 'Uno de los productos ya no está disponible.');
            if (role.role === 'manager' && role.store !== 'all' && product.store && product.store !== role.store) throw new HttpsError('permission-denied', 'El producto pertenece a otra tienda.');
            const item = line.productType === 'single' ? inventoryById.get(line.productId) : undefined;
            if (item?.hasWheelSizes && !line.selectedWheelSize) throw new HttpsError('invalid-argument', `Selecciona el aro para ${item.name}.`);
            const combo = line.productType === 'combo' ? combosById.get(line.productId) : undefined;
            const componentSelections = combo?.components.map((component) => {
                const componentItem = inventoryById.get(component.inventoryItemId);
                if ((component.requiresWheelSize || componentItem?.hasWheelSizes) && componentItem?.hasWheelSizes && componentItem.wheelSizes && componentItem.wheelSizes.length > 1 && !line.selectedWheelSize) throw new HttpsError('invalid-argument', 'Selecciona el aro del combo.');
                return { inventoryItemId: component.inventoryItemId, ...(componentItem?.hasWheelSizes && line.selectedWheelSize ? { wheelSize: line.selectedWheelSize } : {}) };
            });
            const keepPrice = existing && existing.productId === line.productId && existing.productType === line.productType
                && Number(existing.quantity) === line.quantity && existing.duration === duration;
            let computed: number;
            try {
                computed = keepPrice ? Number(existing.total) : item?.itemType === 'accessory'
                    ? (addonLine ? calculateAccessoryAddonPrice(item, duration, line.quantity) : calculateIndividualAccessoryPrice(item, duration, line.quantity))
                    : sumLinePrice(product, duration, line.quantity);
            } catch {
                throw new HttpsError('failed-precondition', 'Tarifa pendiente de configurar para la modalidad y duración seleccionadas.');
            }
            if (hasPaid && (!existing || existing.productId !== line.productId || existing.productType !== line.productType || Number(existing.quantity) !== line.quantity)) throw new HttpsError('failed-precondition', 'El pedido ya tiene un pago registrado. Cambiar productos o cantidades requiere registrar el ajuste de pago por separado.');
            const data: DocumentData = {
                ...oldRows[0], ...(existing || {}), id: line.id || db.collection('rentals').doc().id,
                reservationCode: groupCode, availabilityGroupId: oldRows[0].availabilityGroupId || digest(`legacy:${groupCode}`),
                productId: line.productId, productType: line.productType, productName: product.name, productNameSnapshot: product.name,
                quantity: line.quantity, selectedWheelSize: line.selectedWheelSize || '', ...(componentSelections ? { componentSelections } : {}),
                total: existing && hasPaid ? existing.total : computed, date, pickupTime, duration,
                startTimestamp: interval.startMs, endTimestamp: interval.endMs,
                deliveryService: request.data.deliveryService === true, pickupService: request.data.pickupService === true,
                mapsLink: cleanString(request.data.mapsLink, 500), notes: cleanString(request.data.notes, 1000),
                updatedAt: new Date().toISOString(), lastUpdatedBy: uid,
            };
            delete data.comboDemandSnapshot;
            if (combo) {
                const sameProduct = existing?.productType === 'combo' && existing.productId === line.productId;
                const sameWheel = sameProduct && (existing.selectedWheelSize || '') === (line.selectedWheelSize || '');
                const sameQuantity = sameProduct && Number(existing.quantity) === line.quantity;
                if (sameWheel && existing?.componentSelections) data.componentSelections = existing.componentSelections;
                if (sameWheel && existing?.comboDemandSnapshot) {
                    const snapshot = existing.comboDemandSnapshot;
                    data.comboDemandSnapshot = sameQuantity ? snapshot : {
                        ...snapshot, units: resizeComboDemand(snapshot, Number(existing.quantity), line.quantity),
                    };
                } else if (sameProduct && existing?.comboDemandSnapshot && !sameWheel) {
                    throw new HttpsError('failed-precondition', 'Cambia el aro reemplazando la línea del combinado para validar la nueva composición.');
                } else if (!(sameWheel && sameQuantity)) {
                    data.comboDemandSnapshot = {
                        version: 1, productId: line.productId, capturedAt: new Date().toISOString(),
                        units: rentalLinesDemands([{ ...data, selectedAccessories: [] }], inventory, combos),
                    };
                }
            }
            nextRows.push({ ref: db.doc(`rentals/${data.id}`), data });
        }
        const bikeCount = nextRows.reduce((sum, { data }) => {
            if (String(data.productId || '').startsWith('srv_')) return sum;
            if (data.productType === 'combo') return sum + (Number(data.quantity) || 0);
            const item = inventoryById.get(String(data.productId));
            return item?.itemType === 'accessory' ? sum : sum + (Number(data.quantity) || 0);
        }, 0);
        const mapCoordinates = coordinatesFromMapUrl(request.data.mapsLink);
        const deliveryFee = mapCoordinates && isInsideDeliveryZone(mapCoordinates.lat, mapCoordinates.lng) ? shippingFee(bikeCount) : 0;
        if (mapCoordinates && !hasPaid) nextRows.forEach(({ data }) => {
            if (data.productId === 'srv_delivery' || data.productId === 'srv_pickup') data.total = deliveryFee;
        });
        for (const service of [
            { enabled: request.data.deliveryService === true, productId: 'srv_delivery', name: 'Servicio de entrega', fee: deliveryFee },
            { enabled: request.data.pickupService === true, productId: 'srv_pickup', name: 'Servicio de recojo', fee: deliveryFee },
        ]) {
            if (!service.enabled || nextRows.some(({ data }) => data.productId === service.productId)) continue;
            const oldService = oldRows.find((row) => row.productId === service.productId);
            if (oldService) {
                nextRows.push({ ref: db.doc(`rentals/${String(oldService.id)}`), data: { ...oldService, date, pickupTime, duration } });
                continue;
            }
            if (!mapCoordinates) throw new HttpsError('failed-precondition', 'Para agregar entrega o recojo, registra un enlace de Maps que incluya las coordenadas; no se estimará una tarifa sin ubicación.');
            if (hasPaid) throw new HttpsError('failed-precondition', 'El pedido ya tiene un pago registrado. Ajusta el importe por separado antes de agregar un servicio.');
            const id = db.collection('rentals').doc().id;
            nextRows.push({ ref: db.doc(`rentals/${id}`), data: {
                ...oldRows[0], id, reservationCode: groupCode,
                availabilityGroupId: oldRows[0].availabilityGroupId || digest(`legacy:${groupCode}`),
                productType: 'single', productId: service.productId, productName: service.name,
                productNameSnapshot: service.name, quantity: 1, selectedWheelSize: '', total: service.fee,
                date, pickupTime, duration, startTimestamp: interval.startMs, endTimestamp: interval.endMs,
                deliveryService: service.productId === 'srv_delivery', pickupService: service.productId === 'srv_pickup',
                mapsLink: cleanString(request.data.mapsLink, 500), notes: cleanString(request.data.notes, 1000),
                updatedAt: new Date().toISOString(), lastUpdatedBy: uid,
            } });
        }
        if (!nextRows.some(({ data }) => !String(data.productId || '').startsWith('srv_'))) throw new HttpsError('failed-precondition', 'El alquiler debe conservar al menos una bicicleta, combo o accesorio.');
        const nextIds = new Set(nextRows.map(({ ref }) => ref.id));
        const nextDemand = rentalLinesDemands(nextRows.map(({ data }) => data), inventory, combos);
        const oldDemand = rentalLinesDemands(oldRows, inventory, combos);
        if (delivered && JSON.stringify(oldDemand) !== JSON.stringify(nextDemand)) throw new HttpsError('failed-precondition', 'No se pueden cambiar productos o cantidades después de entregar el alquiler.');
        const oldKeys = new Map(oldDemand.map((demand) => [`${demand.itemId}\0${demand.wheelSize || ''}`, demand]));
        const nextKeys = new Map(nextDemand.map((demand) => [`${demand.itemId}\0${demand.wheelSize || ''}`, demand]));
        const deltas = new Map<string, Demand>();
        for (const key of new Set([...oldKeys.keys(), ...nextKeys.keys()])) {
            const before = oldKeys.get(key); const after = nextKeys.get(key);
            deltas.set(key, { ...(after || before)!, quantity: (before?.quantity || 0) - (after?.quantity || 0) });
        }
        const holding = oldRows.some((row) => row.stockDeducted === true || (row.stockDeducted === undefined && [...LEGACY_CONFIRMED, ...LEGACY_DELIVERED].includes(String(row.status))));
        if (holding) {
            for (const delta of deltas.values()) {
                if (!delta.quantity) continue;
                const item = inventoryById.get(delta.itemId);
                if (!item) throw new HttpsError('failed-precondition', `No existe el inventario ${delta.itemId}.`);
                inventoryById.set(item.id, alterStock(item, delta.wheelSize, delta.quantity));
            }
        }
        const currentDate = oldRows[0].date; const currentTime = oldRows[0].pickupTime || '09:00';
        const scheduleChanged = date !== currentDate || pickupTime !== currentTime || duration !== String(oldRows[0].duration);
        if (scheduleChanged || !delivered) {
            const excluding = new Set(oldRows.map((row) => String(row.id)));
            const otherRows = allRentalsSnap.docs.filter((snap) => !excluding.has(snap.id)).map((snap) => snap.data()).filter((row) => isBlocking(String(row.status || '')));
            const todayStart = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date()) + 'T00:00:00-04:00').getTime();
            const requestIsToday = interval.startMs < todayStart + 86_400_000;
            for (const demand of nextDemand) {
                const item = inventoryById.get(demand.itemId)!;
                const relevant = otherRows.flatMap((row) => rentalDemands(row as unknown as RentalLike, inventory, combos).filter((other) => other.itemId === demand.itemId && (other.wheelSize || '') === (demand.wheelSize || '')).map((other) => ({ row, other })));
                const held = relevant.filter(({ row }) => isHolding(String(row.status))).reduce((sum, value) => sum + value.other.quantity, 0);
                const overlap = relevant.filter(({ row }) => { try { const window = getRentalWindow(row as unknown as RentalLike); return window.startMs < interval.endMs && interval.startMs < window.endMs || isHolding(String(row.status)) && requestIsToday && window.endMs <= interval.startMs; } catch { return true; } }).reduce((sum, value) => sum + value.other.quantity, 0);
                if (demand.quantity > Math.max(0, stockFor(item, demand.wheelSize) + held - overlap)) throw new HttpsError('failed-precondition', `${item.name}: no hay stock disponible para el nuevo horario.`);
            }
        }
        const lockKeys = new Set([...oldDemand, ...nextDemand].map(resourceKey));
        const lockRefs = [...lockKeys].map((key) => db.doc(`_availabilityLocks/${key}`));
        const locks = await Promise.all(lockRefs.map((ref) => tx.get(ref)));
        lockRefs.forEach((ref, index) => tx.set(ref, { revision: (Number(locks[index].data()?.revision) || 0) + 1, updatedAt: Timestamp.now() }));
        if (holding) for (const [itemId, item] of inventoryById) if (deltas.size && [...deltas.values()].some((delta) => delta.itemId === itemId && delta.quantity !== 0)) tx.update(db.doc(`inventory/${itemId}`), { ...(item.hasWheelSizes ? { wheelSizes: item.wheelSizes } : { stock: item.stock }) });
        const now = new Date().toISOString();
        for (const row of oldRows) if (!nextIds.has(String(row.id))) tx.delete(db.doc(`rentals/${row.id}`));
        for (const { ref, data } of nextRows) {
            const before = existingById.get(ref.id);
            const auditLog = Array.isArray(before?.auditLog) ? before.auditLog.slice(-49) : [];
            tx.set(ref, { ...data, updatedAt: now, lastUpdatedBy: uid, auditLog: [...auditLog, { action: 'edit', actorUid: uid, at: now, before: before ? { quantity: before.quantity, date: before.date, pickupTime: before.pickupTime, duration: before.duration, total: before.total } : null, after: { quantity: data.quantity, date: data.date, pickupTime: data.pickupTime, duration: data.duration, total: data.total } }], ...(holding ? { stockDeducted: true } : {}) } as DocumentData);
        }
    });
    return { ok: true };
});

export const provisionAdminUser = onCall(callable(), async (request) => {
    const actor = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Los datos del usuario no son válidos.');
    const uid = cleanString(request.data.uid, 128);
    const role = request.data.role;
    const store = cleanString(request.data.store || 'all', 80);
    if (!uid || !['admin', 'manager', 'mechanic', 'viewer'].includes(String(role))) {
        throw new HttpsError('invalid-argument', 'UID o rol inválido.');
    }
    const authUser = await getAuth().getUser(uid).catch(() => null);
    if (!authUser) throw new HttpsError('not-found', 'No existe la cuenta de autenticación indicada.');
    const actorRef = db.doc(`adminUsers/${actor.uid}`);
    const targetRef = db.doc(`adminUsers/${uid}`);
    const nextActive = request.data.active !== false;
    await db.runTransaction(async (tx) => {
        const [actorSnap, targetSnap, activeAdmins] = await Promise.all([
            tx.get(actorRef), tx.get(targetRef),
            tx.get(db.collection('adminUsers').where('role', '==', 'admin').where('active', '==', true)),
        ]);
        if (!actorSnap.exists || actorSnap.data()?.active !== true || actorSnap.data()?.role !== 'admin') {
            throw new HttpsError('permission-denied', 'Solo un administrador activo puede asignar roles.');
        }
        if (uid === actor.uid && (!nextActive || role !== 'admin')) {
            throw new HttpsError('failed-precondition', 'No puedes desactivar ni degradar tu propia cuenta.');
        }
        const currentTarget = targetSnap.data();
        const removesLastAdmin = currentTarget?.role === 'admin' && currentTarget.active === true
            && (!nextActive || role !== 'admin') && activeAdmins.size <= 1;
        if (removesLastAdmin) throw new HttpsError('failed-precondition', 'Debe quedar al menos un administrador activo.');
        tx.set(targetRef, {
            uid,
            email: authUser.email || '',
            name: cleanString(request.data.name, 120) || authUser.displayName || '',
            role,
            store,
            active: nextActive,
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: actor.uid,
        }, { merge: true });
    });
    return { ok: true };
});

export const createServiceOrder = onCall(callable(), async (request) => {
    const sourceIp = request.rawRequest.ip || 'unknown';
    const key = digest(`service:${sourceIp}`);
    const limitRef = db.doc(`_requestLimits/${key}`);
    const input = request.data;
    if (!exactObject(input)) throw new HttpsError('invalid-argument', 'Solicitud inválida.');
    const fields = {
        customer: cleanString(input.customer, 120),
        phone: cleanString(input.phone, 40),
        bikeType: cleanString(input.bikeType, 120),
        issue: cleanString(input.issue, 1000),
        notes: cleanString(input.notes, 1000),
        estimatedDelivery: cleanString(input.estimatedDelivery, 80),
        costEstimate: 0,
        status: 'Recibido',
    };
    if (Object.values(fields).some((value) => !value) || fields.phone.replace(/\D/g, '').length < 7) {
        throw new HttpsError('invalid-argument', 'Completa los datos requeridos.');
    }
    const id = db.collection('serviceOrders').doc().id;
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(limitRef);
        const minute = Math.floor(Date.now() / 60_000);
        const count = snap.data()?.windowStart === minute ? Number(snap.data()?.count) || 0 : 0;
        if (count >= 3) throw new HttpsError('resource-exhausted', 'Demasiadas solicitudes. Intenta de nuevo más tarde.');
        tx.set(limitRef, { windowStart: minute, count: count + 1, updatedAt: FieldValue.serverTimestamp() });
        tx.create(db.doc(`serviceOrders/${id}`), { id, ...fields, date: new Date().toISOString(), source: 'public-web' });
    });
    return { ok: true, id };
});

const SERVICE_STATUSES = ['Recibido', 'En revisión', 'En reparación', 'Listo', 'Entregado'];

export const createBrizMaintenanceOrder = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Orden de mantenimiento inválida.');
    const roleSnap = await db.doc(`adminUsers/${uid}`).get();
    const role = roleSnap.data();
    if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) {
        throw new HttpsError('permission-denied', 'No tienes permiso para registrar mantenimiento de flota.');
    }
    const input = request.data;
    const itemId = cleanString(input.inventoryItemId, 150);
    const requestedStore = cleanString(input.store, 100);
    const wheelSize = input.wheelSize === undefined ? '' : cleanString(input.wheelSize, 20);
    const entryDate = cleanString(input.maintenanceEntryDate, 10) || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date());
    const quantity = Number(input.quantity);
    const customer = cleanString(input.customer, 120) || 'BRIZ';
    const phone = cleanString(input.phone, 40);
    const bikeType = cleanString(input.bikeType, 120);
    const issue = cleanString(input.issue, 1000);
    const estimatedDelivery = cleanString(input.estimatedDelivery, 20);
    if (!itemId || !requestedStore || !customer || !issue
        || !Number.isInteger(quantity) || quantity < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(estimatedDelivery)
        || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) {
        throw new HttpsError('invalid-argument', 'Completa bicicleta BRIZ, sucursal, cantidad, cliente, problema y fecha estimada.');
    }
    if (entryDate > new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date())) throw new HttpsError('invalid-argument', 'La fecha de ingreso no puede ser futura.');
    if (role.role === 'manager' && role.store !== 'all' && role.store !== requestedStore) {
        throw new HttpsError('permission-denied', 'No tienes permiso para esta sucursal.');
    }
    const id = db.collection('serviceOrders').doc().id;
    const now = new Date().toISOString();
    await db.runTransaction(async (tx) => {
        const itemRef = db.doc(`inventory/${itemId}`);
        const [itemSnap, inventorySnap, comboSnap, activeSnap] = await Promise.all([
            tx.get(itemRef),
            tx.get(db.collection('inventory')),
            tx.get(db.collection('combos')),
            tx.get(db.collection('rentals').where('status', 'in', ACTIVE_STATUSES)),
        ]);
        const item = itemSnap.data() as CatalogItem | undefined;
        if (!itemSnap.exists || !item || item.itemType !== 'bike' || item.active !== true) {
            throw new HttpsError('failed-precondition', 'Selecciona una bicicleta activa del inventario de BRIZ.');
        }
        if (role.role === 'manager' && role.store !== 'all' && item.store !== requestedStore) {
            throw new HttpsError('permission-denied', 'La bicicleta no pertenece a tu sucursal.');
        }
        if (item.store && item.store !== requestedStore) throw new HttpsError('failed-precondition', 'La bicicleta pertenece a otra sucursal.');
        if (item.hasWheelSizes) {
            if (!wheelSize || !item.wheelSizes?.some((wheel) => wheel.size === wheelSize)) {
                throw new HttpsError('invalid-argument', 'Selecciona un aro válido para la bicicleta.');
            }
        } else if (wheelSize) {
            throw new HttpsError('invalid-argument', 'Esta bicicleta no utiliza aro por variante.');
        }
        const lockRef = db.doc(`_availabilityLocks/${resourceKey({ itemId: itemSnap.id, wheelSize: wheelSize || undefined, quantity })}`);
        const lockSnap = await tx.get(lockRef);
        const availableShelf = stockFor(item, wheelSize || undefined);
        if (quantity > availableShelf) throw new HttpsError('failed-precondition', `Solo hay ${availableShelf} unidad(es) disponible(s) para retirar del inventario.`);

        // The capacity formula is shelf stock + units currently held by confirmed rentals.
        // Maintenance removes stock from that capacity once. Refuse it if it would
        // invalidate any still-active reservation window; never cancel reservations here.
        const relevantIntervals: Array<{ start: number; end: number; units: number }> = [];
        let currentlyOut = 0;
        const inventory = inventorySnap.docs.map((snapshot) => ({ id: snapshot.id, ...snapshot.data() } as CatalogItem));
        const combos = comboSnap.docs.map((snapshot) => ({ id: snapshot.id, ...snapshot.data() } as Combo));
        for (const rentalSnap of activeSnap.docs) {
            const row = rentalSnap.data() as RentalLike;
            let matchingUnits = 0;
            for (const demand of rentalDemands(row, inventory, combos)) {
                if (demand.itemId === itemSnap.id && (demand.wheelSize || '') === (wheelSize || '')) matchingUnits += demand.quantity;
            }
            if (!matchingUnits) continue;
            let window: { startMs: number; endMs: number };
            try { window = getRentalWindow(row); } catch { throw new HttpsError('failed-precondition', 'No se puede validar una reserva activa de esta bicicleta.'); }
            if (isHolding(String(row.status))) currentlyOut += matchingUnits;
            if (window.endMs > Date.now()) relevantIntervals.push({ start: window.startMs, end: window.endMs, units: matchingUnits });
        }
        const capacityAfterMaintenance = availableShelf + currentlyOut - quantity;
        const events = relevantIntervals.flatMap(({ start, end, units }) => [{ time: start, delta: units }, { time: end, delta: -units }])
            .sort((left, right) => left.time - right.time || left.delta - right.delta);
        let overlap = 0;
        let peak = 0;
        for (const event of events) { overlap += event.delta; peak = Math.max(peak, overlap); }
        if (peak > capacityAfterMaintenance) {
            throw new HttpsError('failed-precondition', 'El retiro afectaría reservas existentes. No se modificó inventario; revisa las fechas antes de continuar.');
        }

        const updated = alterStock(item, wheelSize || undefined, -quantity);
        const wheelSizes = item.hasWheelSizes && item.wheelSizes
            ? item.wheelSizes.map((wheel) => wheel.size === wheelSize ? { ...wheel, maintenanceStock: (Number(wheel.maintenanceStock) || 0) + quantity } : wheel)
            : undefined;
        const nextMaintenance = (Number(item.maintenanceStock) || 0) + quantity;
        const orderRef = db.doc(`serviceOrders/${id}`);
        tx.update(itemRef, {
            ...(wheelSizes ? { wheelSizes: wheelSizes.map((wheel) => ({ ...wheel, ...(wheel.size === wheelSize ? { stock: updated.wheelSizes?.find((entry) => entry.size === wheelSize)?.stock } : {}) })) } : { stock: updated.stock }),
            maintenanceStock: nextMaintenance,
            availabilityVersion: FieldValue.increment(1),
        });
        tx.set(lockRef, { revision: (Number(lockSnap.data()?.revision) || 0) + 1, updatedAt: Timestamp.now() });
        tx.create(orderRef, {
            id, customer, phone, bikeType: bikeType || item.name, issue,
            notes: cleanString(input.notes, 1000), estimatedDelivery,
            costEstimate: Math.max(0, Number(input.costEstimate) || 0), status: 'Recibido',
            date: `${entryDate}T${now.slice(11)}`, maintenanceEntryDate: entryDate, createdAt: now,
            store: requestedStore, ownership: 'briz', inventoryItemId: itemSnap.id,
            ...(wheelSize ? { wheelSize } : {}), maintenanceQuantity: quantity,
            inventoryReleased: false, maintenanceState: 'in_repair',
            maintenanceAudit: [{ action: 'maintenance_started', actorUid: uid, at: now, quantity, wheelSize: wheelSize || null }],
        });
    });
    return { id };
});

export const updateBrizMaintenanceOrder = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data) || !exactObject(request.data.updates)) throw new HttpsError('invalid-argument', 'Actualización inválida.');
    const id = cleanString(request.data.id, 150);
    const updates = request.data.updates;
    const allowedKeys = new Set(['customer', 'phone', 'bikeType', 'issue', 'notes', 'estimatedDelivery', 'costEstimate', 'status']);
    if (!id || Object.keys(updates).some((key) => !allowedKeys.has(key))) throw new HttpsError('invalid-argument', 'No se pueden editar los datos de inventario desde este formulario.');
    const roleRef = db.doc(`adminUsers/${uid}`);
    const orderRef = db.doc(`serviceOrders/${id}`);
    await db.runTransaction(async (tx) => {
        const [roleSnap, orderSnap] = await Promise.all([tx.get(roleRef), tx.get(orderRef)]);
        const role = roleSnap.data(); const order = orderSnap.data();
        if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) throw new HttpsError('permission-denied', 'No tienes permiso.');
        if (!orderSnap.exists || order?.ownership !== 'briz') throw new HttpsError('not-found', 'Orden BRIZ no encontrada.');
        if (role.role === 'manager' && role.store !== 'all' && order.store !== role.store) throw new HttpsError('permission-denied', 'La orden pertenece a otra sucursal.');
        if (order.inventoryReleased === true && 'status' in updates && updates.status !== order.status
            && !(order.status === 'Listo' && updates.status === 'Entregado')) throw new HttpsError('failed-precondition', 'La orden ya fue reincorporada; solo puede marcarse como entregada.');
        const patch: Record<string, unknown> = {};
        for (const key of ['customer', 'phone', 'bikeType', 'issue', 'notes', 'estimatedDelivery'] as const) if (key in updates) patch[key] = cleanString(updates[key], key === 'issue' || key === 'notes' ? 1000 : 150);
        if ('status' in updates) {
            const status = cleanString(updates.status, 40);
            if (!SERVICE_STATUSES.includes(status)) throw new HttpsError('invalid-argument', 'Estado de taller inválido.');
            if (status === 'Entregado' && order.inventoryReleased !== true) throw new HttpsError('failed-precondition', 'Reintegra primero la bicicleta al inventario disponible.');
            patch.status = status;
            if (order.inventoryReleased !== true) patch.maintenanceState = status === 'Listo' ? 'repair_complete_awaiting_release' : 'in_repair';
        }
        if ('costEstimate' in updates) {
            const amount = Number(updates.costEstimate);
            if (!Number.isFinite(amount) || amount < 0) throw new HttpsError('invalid-argument', 'Importe inválido.');
            patch.costEstimate = amount;
        }
        const updatedAt = new Date().toISOString();
        patch.updatedAt = updatedAt; patch.updatedBy = uid;
        const audit = Array.isArray(order.maintenanceAudit) ? order.maintenanceAudit.slice(-49) : [];
        patch.maintenanceAudit = [...audit, { action: 'order_updated', actorUid: uid, at: updatedAt,
            ...(typeof updates.status === 'string' ? { status: { before: order.status, after: patch.status } } : {}),
            ...(typeof updates.costEstimate !== 'undefined' ? { costEstimate: { before: order.costEstimate ?? null, after: patch.costEstimate } } : {}),
            fields: Object.keys(updates).filter((key) => key !== 'status' && key !== 'costEstimate') }];
        tx.update(orderRef, patch);
    });
    return { ok: true };
});

export const releaseBrizMaintenanceOrder = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Orden inválida.');
    const id = cleanString(request.data.id, 150);
    if (!id) throw new HttpsError('invalid-argument', 'Orden inválida.');
    const roleRef = db.doc(`adminUsers/${uid}`); const orderRef = db.doc(`serviceOrders/${id}`);
    await db.runTransaction(async (tx) => {
        const [roleSnap, orderSnap] = await Promise.all([tx.get(roleRef), tx.get(orderRef)]);
        const role = roleSnap.data(); const order = orderSnap.data();
        if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) throw new HttpsError('permission-denied', 'No tienes permiso.');
        if (!orderSnap.exists || order?.ownership !== 'briz') throw new HttpsError('not-found', 'Orden BRIZ no encontrada.');
        if (role.role === 'manager' && role.store !== 'all' && order.store !== role.store) throw new HttpsError('permission-denied', 'La orden pertenece a otra sucursal.');
        if (order.status !== 'Listo') throw new HttpsError('failed-precondition', 'Marca la reparación como Lista antes de reincorporar la bicicleta.');
        if (order.inventoryReleased === true || order.maintenanceState === 'released') throw new HttpsError('already-exists', 'Esta unidad ya fue reincorporada.');
        const itemRef = db.doc(`inventory/${order.inventoryItemId}`); const itemSnap = await tx.get(itemRef);
        const item = itemSnap.data() as CatalogItem | undefined; const quantity = Number(order.maintenanceQuantity);
        if (!itemSnap.exists || !item || item.itemType !== 'bike' || !Number.isInteger(quantity) || quantity < 1) throw new HttpsError('failed-precondition', 'No se puede reconciliar el inventario de esta orden.');
        const wheelSize = cleanString(order.wheelSize, 20) || undefined;
        if (item.hasWheelSizes && (!wheelSize || !item.wheelSizes?.some((wheel) => wheel.size === wheelSize))) throw new HttpsError('failed-precondition', 'El aro de esta orden ya no existe en el inventario.');
        if ((Number(item.maintenanceStock) || 0) < quantity) throw new HttpsError('failed-precondition', 'El inventario en mantenimiento no coincide con esta orden.');
        const released = alterStock(item, wheelSize, quantity);
        const wheelSizes = item.hasWheelSizes && item.wheelSizes ? item.wheelSizes.map((wheel) => wheel.size === wheelSize
            ? { ...wheel, stock: released.wheelSizes?.find((entry) => entry.size === wheelSize)?.stock, maintenanceStock: Math.max(0, (Number(wheel.maintenanceStock) || 0) - quantity) }
            : wheel) : undefined;
        const at = new Date().toISOString();
        tx.update(itemRef, { ...(wheelSizes ? { wheelSizes } : { stock: released.stock }), maintenanceStock: Math.max(0, (Number(item.maintenanceStock) || 0) - quantity) });
        tx.update(orderRef, { inventoryReleased: true, maintenanceState: 'released', inventoryReleasedAt: at, inventoryReleasedBy: uid,
            maintenanceAudit: [...(Array.isArray(order.maintenanceAudit) ? order.maintenanceAudit : []), { action: 'inventory_released', actorUid: uid, at, quantity, wheelSize: wheelSize || null }] });
    });
    return { ok: true };
});

// Legacy damaged returns can already be counted in maintenanceStock without a
// linked service order. Allow staff to release one such repaired unit, while
// reserving units owned by active BRIZ maintenance orders and making retries
// idempotent.
export const releaseUnlinkedMaintenanceStock = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Reincorporación inválida.');
    const itemId = cleanString(request.data.itemId, 150);
    const wheelSize = cleanString(request.data.wheelSize, 20);
    const operationId = cleanString(request.data.operationId, 100);
    if (!itemId || !operationId || !/^[A-Za-z0-9_-]+$/.test(operationId)) throw new HttpsError('invalid-argument', 'Reincorporación inválida.');
    const roleRef = db.doc(`adminUsers/${uid}`);
    const itemRef = db.doc(`inventory/${itemId}`);
    const operationRef = db.doc(`adminUsers/${uid}/maintenanceReleaseOperations/${operationId}`);
    const auditRef = db.collection('inventoryStockAudits').doc();
    await db.runTransaction(async (tx) => {
        const [roleSnap, itemSnap, operationSnap, ordersSnap] = await Promise.all([
            tx.get(roleRef), tx.get(itemRef), tx.get(operationRef),
            tx.get(db.collection('serviceOrders').where('inventoryItemId', '==', itemId)),
        ]);
        if (operationSnap.exists) return;
        const role = roleSnap.data();
        const item = itemSnap.data() as CatalogItem | undefined;
        if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) throw new HttpsError('permission-denied', 'No tienes permiso para reincorporar inventario.');
        if (!itemSnap.exists || !item || item.itemType !== 'bike') throw new HttpsError('not-found', 'No se encontró la bicicleta.');
        if (role.role === 'manager' && role.store !== 'all' && item.store !== role.store) throw new HttpsError('permission-denied', 'La bicicleta pertenece a otra sucursal.');
        if (item.hasWheelSizes && (!wheelSize || !item.wheelSizes?.some((wheel) => wheel.size === wheelSize))) throw new HttpsError('invalid-argument', 'Selecciona un aro válido.');
        if (!item.hasWheelSizes && wheelSize) throw new HttpsError('invalid-argument', 'Esta bicicleta no tiene stock por aro.');
        let allocated = 0;
        for (const orderSnap of ordersSnap.docs) {
            const order = orderSnap.data();
            if (order.ownership !== 'briz' || order.inventoryReleased === true) continue;
            if (item.hasWheelSizes) {
                if (!order.wheelSize) throw new HttpsError('failed-precondition', 'Hay una orden de mantenimiento sin aro verificable; no se puede liberar stock sin revisar su asignación.');
                if (order.wheelSize === wheelSize) allocated += Math.max(0, Number(order.maintenanceQuantity) || 0);
            } else allocated += Math.max(0, Number(order.maintenanceQuantity) || 0);
        }
        const wheel = item.wheelSizes?.find((entry) => entry.size === wheelSize);
        const maintenanceCount = item.hasWheelSizes ? Number(wheel?.maintenanceStock) || 0 : Number(item.maintenanceStock) || 0;
        if (maintenanceCount - allocated < 1) throw new HttpsError('failed-precondition', 'No hay una unidad reparada sin orden de mantenimiento pendiente para reincorporar.');
        const released = alterStock(item, wheelSize || undefined, 1);
        const wheelSizes = item.hasWheelSizes && item.wheelSizes
            ? item.wheelSizes.map((entry) => entry.size === wheelSize ? { ...entry, stock: released.wheelSizes?.find((next) => next.size === wheelSize)?.stock, maintenanceStock: Math.max(0, (Number(entry.maintenanceStock) || 0) - 1) } : entry)
            : undefined;
        const nextMaintenance = Math.max(0, (Number(item.maintenanceStock) || 0) - 1);
        const before = item.hasWheelSizes ? (item.wheelSizes || []).map(({ size, stock, maintenanceStock: count }) => ({ size, stock, maintenanceStock: Number(count) || 0 })) : { stock: Number(item.stock) || 0, maintenanceStock: Number(item.maintenanceStock) || 0 };
        const after = wheelSizes ? wheelSizes.map(({ size, stock, maintenanceStock: count }) => ({ size, stock, maintenanceStock: Number(count) || 0 })) : { stock: released.stock, maintenanceStock: nextMaintenance };
        tx.update(itemRef, { ...(wheelSizes ? { wheelSizes } : { stock: released.stock }), maintenanceStock: nextMaintenance });
        tx.create(operationRef, { itemId, store: item.store || role.store || 'principal', wheelSize: wheelSize || null, actorUid: uid, createdAt: Timestamp.now() });
        tx.create(auditRef, { itemId, store: item.store || role.store || 'principal', actorUid: uid, action: 'maintenance_release', before, after, createdAt: Timestamp.now() });
    });
    return { ok: true };
});

export const reconcileInventoryMaintenanceDiscrepancy = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    if (!exactObject(request.data)) throw new HttpsError('invalid-argument', 'Conciliación inválida.');
    const itemId = cleanString(request.data.itemId, 150);
    const operationId = cleanString(request.data.operationId, 100);
    const reason = cleanString(request.data.reason, 500);
    const adminConfirmation = request.data.adminConfirmation === true;

    if (!itemId || !operationId || !/^[A-Za-z0-9_-]+$/.test(operationId)) {
        throw new HttpsError('invalid-argument', 'Parámetros de conciliación inválidos.');
    }
    if (!reason || reason.trim().length < 10) {
        throw new HttpsError('invalid-argument', 'El motivo de la conciliación extraordinaria es obligatorio (mínimo 10 caracteres).');
    }
    if (!adminConfirmation) {
        throw new HttpsError('failed-precondition', 'Se requiere confirmación explícita del administrador para conciliar la discrepancia de taller.');
    }

    const roleRef = db.doc(`adminUsers/${uid}`);
    const itemRef = db.doc(`inventory/${itemId}`);
    const operationRef = db.doc(`adminUsers/${uid}/maintenanceReconciliationOperations/${operationId}`);
    const auditRef = db.collection('inventoryStockAudits').doc();

    const result = await db.runTransaction(async (tx) => {
        const [roleSnap, itemSnap, operationSnap, ordersSnap] = await Promise.all([
            tx.get(roleRef),
            tx.get(itemRef),
            tx.get(operationRef),
            tx.get(db.collection('serviceOrders').where('inventoryItemId', '==', itemId)),
        ]);

        if (operationSnap.exists) {
            return { duplicate: true, message: 'Esta operación ya fue ejecutada previamente.' };
        }

        const role = roleSnap.data();
        const item = itemSnap.data() as CatalogItem | undefined;

        if (!roleSnap.exists || role?.active !== true || !['admin', 'manager'].includes(String(role.role))) {
            throw new HttpsError('permission-denied', 'No tienes permiso para conciliar inventario.');
        }
        if (!itemSnap.exists || !item) {
            throw new HttpsError('not-found', 'No se encontró el artículo de inventario.');
        }
        if (role.role === 'manager' && role.store !== 'all' && item.store !== role.store) {
            throw new HttpsError('permission-denied', 'El artículo pertenece a otra sucursal.');
        }

        let activeOrdersTotal = 0;
        const activeOrdersByWheel: Record<string, number> = {};
        for (const orderSnap of ordersSnap.docs) {
            const order = orderSnap.data();
            if (order.ownership !== 'briz' || order.inventoryReleased === true || ['Listo', 'Cancelado'].includes(String(order.status))) {
                continue;
            }
            const qty = Math.max(1, Number(order.quantity || order.maintenanceQuantity) || 1);
            activeOrdersTotal += qty;
            if (order.wheelSize) {
                activeOrdersByWheel[order.wheelSize] = (activeOrdersByWheel[order.wheelSize] || 0) + qty;
            }
        }

        const currentRootMaint = Number(item.maintenanceStock) || 0;
        const before = {
            stock: Number(item.stock) || 0,
            maintenanceStock: currentRootMaint,
            wheelSizes: item.wheelSizes?.map(w => ({ size: w.size, stock: Number(w.stock) || 0, maintenanceStock: Number(w.maintenanceStock) || 0 })),
        };

        const nextWheelSizes = item.hasWheelSizes && item.wheelSizes
            ? item.wheelSizes.map(w => ({
                ...w,
                stock: Number(w.stock) || 0,
                maintenanceStock: activeOrdersByWheel[w.size] || 0,
            }))
            : undefined;

        const nextRootMaintenance = activeOrdersTotal;

        const after = {
            stock: Number(item.stock) || 0,
            maintenanceStock: nextRootMaintenance,
            wheelSizes: nextWheelSizes?.map(w => ({ size: w.size, stock: w.stock, maintenanceStock: w.maintenanceStock })),
        };

        const updateData: Record<string, unknown> = {
            maintenanceStock: nextRootMaintenance,
        };
        if (nextWheelSizes) {
            updateData.wheelSizes = nextWheelSizes;
        }

        tx.update(itemRef, updateData);
        tx.create(operationRef, {
            itemId,
            operationId,
            reason,
            actorUid: uid,
            actorEmail: request.auth?.token?.email || role.email || '',
            before,
            after,
            activeOrdersCount: activeOrdersTotal,
            createdAt: Timestamp.now(),
        });
        tx.create(auditRef, {
            itemId,
            store: item.store || role.store || 'principal',
            actorUid: uid,
            action: 'extraordinary_maintenance_reconciliation',
            reason,
            before,
            after,
            createdAt: Timestamp.now(),
        });

        return {
            duplicate: false,
            before,
            after,
            activeOrdersCount: activeOrdersTotal,
            message: 'Conciliación extraordinaria completada exitosamente.',
        };
    });

    return result;
});

export const sendReservationNotification = onDocumentCreated({
    document: 'telegramOutbox/{outboxId}',
    serviceAccount: 'briz-telegram-runtime@briz-4ef3a.iam.gserviceaccount.com',
    secrets: [TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID],
    retry: false,
}, async (event) => {
    const snapshot = event.data;
    if (!snapshot) return;
    const ref = snapshot.ref;
    const claim = await db.runTransaction(async (tx) => {
        const current = await tx.get(ref);
        if (!current.exists || current.data()?.status === 'sent' || current.data()?.status === 'sending') return false;
        tx.update(ref, { status: 'sending', attemptCount: FieldValue.increment(1), lastAttemptAt: FieldValue.serverTimestamp() });
        return true;
    });
    if (!claim) return;
    let token = '';
    let chatId = '';
    if (process.env.FUNCTIONS_EMULATOR !== 'true') {
        try { token = TELEGRAM_BOT_TOKEN.value(); chatId = TELEGRAM_CHAT_ID.value(); } catch { /* Secret configuration is handled as an outbox state, not a booking failure. */ }
    }
    // `.secret.local` uses this explicit sentinel. Keep Emulator Suite tests
    // completely offline even if the Functions Emulator does not propagate
    // its runtime marker to an Eventarc callback.
    if (!token || !chatId || token === 'emulator-disabled' || chatId === 'emulator-disabled') {
        await ref.update({ status: 'skipped_unconfigured', updatedAt: FieldValue.serverTimestamp() });
        return;
    }
    const data = snapshot.data();
    const payload = data.payload || {};
    const escape = (value: unknown) => String(value || '').replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]!);
    const lines = Array.isArray(payload.items) ? payload.items.map((item: Record<string, unknown>) => {
        const tariff = item.transportQuoteStatus === 'pending_quote'
            ? 'Transporte pendiente de cotización' : `Bs. ${Number(item.total) || 0}`;
        return `• ${Number(item.quantity) || 0}x ${escape(item.name)} — ${tariff}`;
    }).join('\n') : '';
    const location = payload.transportMapsLink ? `\nDirección: ${escape(payload.transportAddress)}\nMapa: ${escape(payload.transportMapsLink)}` : '';
    const message = `🚲 <b>NUEVA RESERVA</b>\nCódigo: <code>${escape(data.reservationCode)}</code>\nCliente: ${escape(payload.customerName)}\nFecha: ${escape(payload.date)} ${escape(payload.pickupTime)}\nDuración: ${escape(payload.duration)}\nTotal: Bs. ${Number(payload.total) || 0}\n${lines}${location}`;
    let response: Response;
    let telegramResult: { ok?: boolean; error_code?: number };
    try {
        response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML', disable_web_page_preview: true }),
        });
        telegramResult = await response.json() as { ok?: boolean; error_code?: number };
    } catch (error) {
        // A network/parse failure may happen after Telegram accepted the message. Never auto-retry
        // that ambiguous delivery, because Telegram does not provide an idempotency key here.
        await ref.update({
            status: 'delivery_unknown',
            lastError: error instanceof Error ? `Delivery could not be verified: ${error.name}` : 'Delivery could not be verified.',
            updatedAt: FieldValue.serverTimestamp(),
        });
        return;
    }
    if (!response.ok || telegramResult.ok !== true) {
        await ref.update({ status: 'failed', lastError: `Telegram rejected the notification (HTTP ${response.status}; ${telegramResult.error_code || 'api-error'})`, updatedAt: FieldValue.serverTimestamp() });
        return;
    }
    await ref.update({ status: 'sent', sentAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), lastError: FieldValue.delete() });
});

// Minimal health endpoint for emulator smoke checks only; it exposes no project data.
export const backendHealth = onRequest({ region: 'us-central1', maxInstances: 2 }, (_request, response) => {
    response.status(200).json({ ok: true, service: 'briz-functions' });
});


export const saveComboComposition = onCall(callable(), async (request) => {
    const { uid } = requireAuth(request);
    const { id, patch, expected, create, acknowledgeUnusual } = request.data || {};
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(id)
        || !exactObject(patch) || !exactObject(expected)
        || Object.keys(patch).some(key => key.includes('.') || ['__proto__', 'constructor', 'prototype'].includes(key))) {
        throw new HttpsError('invalid-argument', 'Edición de combinado inválida.');
    }
    const comboRef = db.doc('combos/' + id);
    const auditRef = db.collection('comboCompositionAudits').doc();
    await db.runTransaction(async tx => {
        const [roleSnap, comboSnap] = await Promise.all([tx.get(db.doc('adminUsers/' + uid)), tx.get(comboRef)]);
        const role = roleSnap.data();
        if (!role?.active || !['admin', 'manager'].includes(role.role)) {
            throw new HttpsError('permission-denied', 'No tienes permiso para editar combinados.');
        }
        if (comboSnap.exists === (create === true)) {
            throw new HttpsError('failed-precondition', 'El combinado cambió. Vuelve a abrir el editor.');
        }
        const current = comboSnap.data() || {};
        const next = { ...current, ...patch };
        if (next.id !== id || (role.role === 'manager' && role.store !== 'all'
            && (next.store !== role.store || (comboSnap.exists && current.store !== role.store)))) {
            throw new HttpsError('permission-denied', 'El combinado pertenece a otra sucursal.');
        }
        const conflicted = Object.keys(patch).some(key =>
            !isDeepStrictEqual(current[key], expected[key]) && !isDeepStrictEqual(current[key], patch[key]));
        if (!create && conflicted) throw new HttpsError('aborted', 'El combinado cambió. Vuelve a abrir el editor.');
        if (!Array.isArray(next.components) || !next.components.length || next.components.length > 100) {
            throw new HttpsError('invalid-argument', 'Agrega componentes válidos al combinado.');
        }
        const ids = new Set<string>();
        for (const part of next.components) {
            if (!exactObject(part) || typeof part.inventoryItemId !== 'string'
                || !/^[A-Za-z0-9_-]{1,150}$/.test(part.inventoryItemId) || ids.has(part.inventoryItemId)
                || typeof part.quantity !== 'number' || !Number.isSafeInteger(part.quantity) || part.quantity < 1
                || typeof part.requiresWheelSize !== 'boolean') {
                throw new HttpsError('invalid-argument', 'Cada componente debe ser único y usar una cantidad entera positiva.');
            }
            ids.add(part.inventoryItemId);
        }
        const items = await tx.getAll(...[...ids].map(itemId => db.doc('inventory/' + itemId)));
        for (const [index, snap] of items.entries()) {
            const item = snap.data() as CatalogItem | undefined;
            const part = next.components[index];
            if (!item?.active || (item.store && item.store !== 'all' && item.store !== next.store)
                || Boolean(item.hasWheelSizes) !== part.requiresWheelSize
                || (item.hasWheelSizes && !item.wheelSizes?.length)) {
                throw new HttpsError('failed-precondition', 'Revisa el producto, la sucursal y los aros de cada componente.');
            }
            const stock = item.hasWheelSizes ? item.wheelSizes!.reduce((sum, wheel) => sum + Number(wheel.stock || 0), 0) : Number(item.stock || 0);
            if ((part.quantity >= 3 || (stock > 1 && part.quantity === stock) || (stock > 0 && part.quantity > stock))
                && acknowledgeUnusual !== true) {
                throw new HttpsError('failed-precondition', 'Confirma expresamente las cantidades inusuales antes de guardar.');
            }
        }
        if (comboSnap.exists && !isDeepStrictEqual(current.components, next.components)) {
            const rentals = await tx.get(db.collection('rentals').where('productId', '==', id));
            const verified: Array<{ ref: FirebaseFirestore.DocumentReference; snapshot: object }> = [];
            for (const row of rentals.docs) {
                if (!ACTIVE_STATUSES.includes(String(row.get('status'))) || row.get('comboDemandSnapshot')) continue;
                const groupId = row.get('availabilityGroupId');
                if (typeof groupId !== 'string' || !groupId) {
                    throw new HttpsError('failed-precondition', 'Una reserva antigua no tiene una proyección verificable.');
                }
                const [group, slots] = await Promise.all([
                    tx.get(db.collection('rentals').where('availabilityGroupId', '==', groupId)),
                    tx.get(db.collection('rentals_busy_slots').where('availabilityGroupId', '==', groupId)),
                ]);
                const active = group.docs.filter(doc => ACTIVE_STATUSES.includes(String(doc.get('status'))));
                if (active.filter(doc => doc.get('productType') === 'combo').length !== 1) {
                    throw new HttpsError('failed-precondition', 'Hay varios combinados históricos en la misma reserva. Se requiere conciliación.');
                }
                const legacyParts = current.components as Combo['components'];
                const legacyItems = await tx.getAll(...legacyParts.map(part => db.doc('inventory/' + part.inventoryItemId)));
                const catalog = legacyItems.map(doc => ({ ...doc.data(), id: doc.id } as CatalogItem));
                const units = rentalLinesDemands([{ ...row.data(), selectedAccessories: [] }], catalog, [{ ...current, id } as Combo]);
                const required = new Set(legacyParts.map(part => part.inventoryItemId));
                const evidenceMatches = units.length === legacyParts.length && units.every(unit => {
                    const item = catalog.find(entry => entry.id === unit.itemId);
                    const selections = row.get('componentSelections');
                    const wheelVerified = !item?.hasWheelSizes || (Array.isArray(selections)
                        && selections.some(selection => selection.inventoryItemId === unit.itemId && selection.wheelSize === unit.wheelSize));
                    return wheelVerified && slots.docs.filter(slot => slot.get('itemId') === unit.itemId).length === 1
                        && slots.docs.some(slot => slot.get('itemId') === unit.itemId && slot.get('quantity') === unit.quantity
                            && (slot.get('wheelSize') || '') === (unit.wheelSize || ''));
                });
                if (!evidenceMatches || active.some(doc => doc.id !== row.id
                    && (required.has(doc.get('productId')) || (doc.get('selectedAccessories') || []).some((accessory: { itemId: string }) => required.has(accessory.itemId))))) {
                    throw new HttpsError('failed-precondition', 'La proyección histórica no permite aislar los componentes. Se requiere conciliación.');
                }
                const snapshot = { version: 1 as const, productId: id, capturedAt: new Date().toISOString(), units, evidence: 'busy-slots', groupId };
                resizeComboDemand(snapshot, Number(row.get('quantity')), Number(row.get('quantity')));
                verified.push({ ref: row.ref, snapshot });
            }
            for (const entry of verified) tx.update(entry.ref, { comboDemandSnapshot: entry.snapshot });
        }
        if (create) tx.create(comboRef, next);
        else tx.update(comboRef, patch);
        tx.create(auditRef, { comboId: id, actorUid: uid, before: current.components || [], after: next.components, at: FieldValue.serverTimestamp() });
    });
    return { ok: true };
});
