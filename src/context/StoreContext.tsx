import type { IndividualRentalRates } from '../../functions/src/accessoryRentalRates';
import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
    collection,
    doc,
    setDoc,
    updateDoc,
    deleteDoc,
    getDoc,
    getDocs,
    onSnapshot,
    query,
    orderBy,
    where,
    writeBatch,
    runTransaction,
    serverTimestamp,
} from 'firebase/firestore';
import {
    browserLocalPersistence,
    browserSessionPersistence,
    EmailAuthProvider,
    createUserWithEmailAndPassword,
    onAuthStateChanged,
    reauthenticateWithCredential,
    reload,
    sendPasswordResetEmail,
    setPersistence,
    signInWithEmailAndPassword,
    signOut,
    verifyBeforeUpdateEmail,
} from 'firebase/auth';
import { auth, db, storage } from '../lib/firebase';
import { saveComboComposition, runAdminRentalAction, updateRentalGroup, recordRentalPaymentMovement as recordRentalPaymentBackend, type RecordRentalPaymentMovementInput } from '../lib/backend';
import type { RentalPaymentMovement } from '../lib/rentalReportMoney';
import { ref as storageRef, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { cyclingRoutes as DEFAULT_ROUTES, type CyclingRoute } from '../data/mockData';
import {
    RENTAL_SEED_CATEGORIES,
} from '../data/rentalSeedData';
import { SHOP_SEED_CATEGORIES } from '../data/shopSeedData';
import { DEFAULT_PUBLIC_BUSINESS_CONFIG, mergePublicBusinessConfig, type PublicBusinessConfig, type PublicBusinessConfigUpdate } from '../lib/businessConfig';
import { savePublicBusinessConfig } from '../lib/publicBusinessSettings';
import { addInventoryCategory } from '../lib/inventoryCategories';
import { beginCustomerRegistration, sendCustomerVerificationEmail as sendCustomerVerificationEmailBackend, createCustomerProfile as createCustomerProfileBackend, completeCustomerProfile as completeCustomerProfileBackend, getMyRentals as getMyRentalsBackend, getAdminCustomers as getAdminCustomersBackend, createRentalGroup as createRentalGroupBackend, createServiceOrder as createServiceOrderBackend, createBrizMaintenanceOrder, updateBrizMaintenanceOrder, releaseBrizMaintenanceOrder, releaseUnlinkedMaintenanceStock as releaseUnlinkedMaintenanceStockBackend, reconcileInventoryMaintenanceDiscrepancy as reconcileInventoryMaintenanceDiscrepancyBackend, adjustInventoryStock as adjustInventoryStockBackend, type CustomerRecoveryFiles, type PublicCustomerProfile, type ReservationGroupInput } from '../lib/backend';
import { calculateProductRentalPrice } from '../lib/rentalPricing';
import { InventoryDraftConflictError, findInventoryDraftConflicts, reconcileInventoryDraftPatch, type WheelSizeDraftConflict } from '../lib/inventoryDraft';

const CUSTOMER_VERIFICATION_EMAIL_KEY = 'briz_customer_verification_email';

function customerVerificationActionSettings() {
    // ActionCodeSettings.url is the safe continuation destination. Firebase's
    // email-template action URL separately selects the published custom handler.
    return { url: new URL('/rentals', window.location.origin).toString() };
}

import {
    getAvailableStockForInterval as calcItemStockForInterval,
    getComboAvailabilityForInterval as calcComboAvailForInterval,
    getComboAvailabilityDiagnostics,
    findComboComponentItem,
    getRentalInventoryDemands,
    isRentalActiveOrPending,
    type ComboAvailabilityReport,
} from '../lib/rentalAvailability';

export type { CyclingRoute };

// ===========================
// TYPES
// ===========================

export interface WheelSizeEntry {
    size: string;
    stock: number;
    maintenanceStock?: number;
}

export interface InventoryItem {
    id: string;
    itemType: 'bike' | 'accessory';
    name: string;
    nameEn?: string;
    category?: string;
    store?: string;
    description: string;
    descriptionEn?: string;
    details?: string;
    detailsEn?: string;
    imageUrl: string;
    active: boolean;

    availableForRental: boolean;
    /** Legacy opt-in retained for older catalog documents. */
    availableAsRentalAddon?: boolean;
    /** Explicit membership in the rental inventory; absent legacy values are inferred safely. */
    rentalCatalog?: boolean;
    excludeFromRentalAddons?: boolean;
    rentalAddonFree?: boolean;
    availableForSale: boolean;

    // Bikes with wheel sizes
    hasWheelSizes: boolean;
    wheelSizes?: WheelSizeEntry[];

    // Accessories with simple stock
    stock?: number;
    maintenanceStock?: number;

    // Pricing
    pricePerHour: number;
    priceFrom5thHour: number;
    pricePerDay: number;
    pricePerWeek: number;
    pricePerMonth: number;
    salePrice?: number;
    addonFlatPrice?: number;
    individualRentalRates?: IndividualRentalRates;
    individualRentalPrice?: number;
    addonPricingMode?: 'flat' | 'hourly' | 'duration';

    // Pricing tiers
    price1Hour?: number;
    price2Hours?: number;
    price3Hours?: number;
    price4Hours?: number;
    price8Hours?: number;
    price24Hours?: number;
    price1Week?: number;
    price1Month?: number;
    additionalImageUrls?: string[];
}

export interface ComboComponent {
    inventoryItemId: string;
    quantity: number;
    requiresWheelSize: boolean;
}

export interface ComboProduct {
    id: string;
    name: string;
    nameEn?: string;
    category?: string;
    secondaryCategories?: string[];
    store?: string;
    description: string;
    descriptionEn?: string;
    details?: string;
    detailsEn?: string;
    imageUrl: string;
    active: boolean;
    availableForRental: boolean;
    availableForSale: boolean;

    components: ComboComponent[];

    pricePerHour: number;
    priceFrom5thHour: number;
    pricePerDay: number;
    pricePerWeek: number;
    pricePerMonth: number;
    salePrice?: number;

    // Pricing tiers
    price1Hour?: number;
    price2Hours?: number;
    price3Hours?: number;
    price4Hours?: number;
    price8Hours?: number;
    price24Hours?: number;
    price1Week?: number;
    price1Month?: number;
    additionalImageUrls?: string[];
}

export interface RentalSettings {
    bankName: string;
    accountNumber: string;
    accountOwner: string;
    ownerCI: string;
    qrCodeUrl: string;
}

export interface ComponentSelection {
    inventoryItemId: string;
    wheelSize?: string;
}

export interface Rental {
    id: string;
    reservationCode: string;
    customerName: string;
    customerId?: string;
    customerPending?: boolean;
    freeTimeStartedAt?: string;
    freeTimePricing?: Record<string, unknown>;
    documentCustodyType?: 'physical' | 'digital' | 'pending' | 'fisico' | 'pendiente' | 'exception';
    documentCustodyStatus?: 'held' | 'verified' | 'pending' | 'returned' | 'exception';
    documentCustodyNote?: string;
    rentalPrivateDocumentId?: string;
    rentalPrivateDocumentDeleted?: boolean;
    groupUnitNumber?: number;
    customerPhone: string;
    customerCI: string;
    customerEmail?: string;
    customerAddress?: string;
    autofotoUrl?: string;
    documentoUrl?: string;
    documentoReversoUrl?: string;
    missingPrivateFiles?: Array<'autofoto' | 'documento' | 'documentoReverso'>;

    productType: 'single' | 'combo';
    productId: string;
    productName: string;
    productNameSnapshot?: string;

    selectedWheelSize?: string;
    comboDemandSnapshot?: import('../../functions/src/domain').ComboDemandSnapshot;
    componentSelections?: ComponentSelection[];

    quantity: number;
    duration: string;
    date: string;
    pickupTime: string;
    endTime?: string;
    total: number;
    amountPaid?: number;
    /** Payment timestamp recorded at the time of payment; absent on legacy records. */
    paidAt?: string;
    lateFee?: number;
    extensionFee?: number;
    paymentMethod: string;
    paymentStatus: 'unpaid' | 'pending_review' | 'paid';
    notes: string;

    status:
        | 'pending'
        | 'confirmed'
        | 'delivered'
        | 'cancelled'
        | 'expired'
        | 'returned'
        | 'Pendiente'
        | 'Confirmado'
        | 'Entregado'
        | 'Cancelado'
        | 'Devuelto';
    createdAt: string;
    updatedAt: string;
    deliveredAt?: string;
    returnedAt?: string;
    freeTimeMode?: boolean;
    freeTimeState?: 'active' | 'closed';
    startTimestamp?: number;
    endTimestamp?: number;
    freeTimeElapsedMilliseconds?: number;
    freeTimeElapsedSeconds?: number;
    freeTimeElapsedMinutes?: number;
    damagedOnReturn?: boolean;
    returnConditionNotes?: string;
    lastUpdatedBy?: string;
    paymentProofUrl?: string;

    createdDate?: string;

    mapsLink?: string;
    deliveryService?: boolean;
    pickupService?: boolean;
    source?: 'web' | 'manual';
    store?: string;
}

export interface SaleItem {
    id?: string;
    name: string;
    price: number;
    quantity: number;
    wheelSize?: string;
    wheelSizeAllocations?: Array<{ size: string; quantity: number }>;
    image?: string;
}

export interface Sale {
    id: string;
    customerName: string;
    customerPhone: string;
    customerCI: string;
    items: SaleItem[];
    total: number;
    status: 'Pendiente' | 'Completado' | 'Cancelado';
    paymentMethod: string;
    notes?: string;
    source?: string;
    store?: string;
    date: string;
}

export interface Customer {
    id: string;
    name: string;
    phone: string;
    ci: string;
    rentalsCount: number;
    purchasesCount: number;
    firstVisit: string;
    lastVisit: string;
    notes: string;

    // New customer fields
    email?: string;
    password?: string;
    nacionalidad?: string;
    departamento?: string;
    comoNosConociste?: string;
    autofotoUrl?: string;
    documentoUrl?: string;
    documentoReversoUrl?: string;
    missingPrivateFiles?: Array<'autofoto' | 'documento' | 'documentoReverso'>;
    privateFilesNeedReview?: Array<'autofoto' | 'documento' | 'documentoReverso'>;
    store?: string;
    registrationSource?: 'web' | 'manual';
    profileStatus?: 'complete' | 'incomplete';
    authUid?: string;
}

export interface ServiceOrder {
    id: string;
    customer: string;
    phone: string;
    bikeType: string;
    issue: string;
    status: 'Recibido' | 'En revisión' | 'En reparación' | 'Listo' | 'Entregado' | 'En revisiÃ³n' | 'En reparaciÃ³n';
    estimatedDelivery: string;
    costEstimate: number;
    notes: string;
    bikeImageUrl?: string;
    date: string;
    store?: string;
    ownership?: 'briz' | 'customer';
    inventoryItemId?: string;
    maintenanceEntryDate?: string;
    wheelSize?: string;
    maintenanceQuantity?: number;
    quantity?: number;
    inventoryReleased?: boolean;
    maintenanceState?: string;
}

export interface EventSubcategory {
    name: string;
    images: string[];
}

export interface EventItem {
    id: string;
    name: string;
    nameEn?: string;
    description: string;
    descriptionEn?: string;
    subcategories: EventSubcategory[];
    subcategoryNamesEn?: string[];
    price?: number;
    images?: string[];
}

export interface ReturnRentalOptions {
    damagedUnits?: number;
    conditionNotes?: string;
    lateFee?: number;
    actor?: string;
}

export interface AdminNavigationLink {
    key: string;
    label: string;
    href: string;
    icon: string;
}

const LOCAL_ROUTES_KEY = 'briz_local_routes';

function mergeRoutes(remoteRoutes: CyclingRoute[], localRoutes: CyclingRoute[]) {
    const byId = new Map<string, CyclingRoute>();
    remoteRoutes.forEach(route => byId.set(route.id, route));
    localRoutes.forEach(route => byId.set(route.id, route));
    return Array.from(byId.values());
}

interface StoreContextType {
    adminStoreScope: string;
    inventory: InventoryItem[];
    combos: ComboProduct[];
    rentals: Rental[];
    rentalPaymentMovements: RentalPaymentMovement[];
    sales: Sale[];
    customers: Customer[];
    serviceOrders: ServiceOrder[];
    routes: CyclingRoute[];
    events: EventItem[];
    bikeCategories: string[];
    accessoryCategories: string[];
    shopCategories: string[];
    categoryTranslations: Record<string, string>;
    updateCategoryTranslation: (category: string, englishTranslation: string) => Promise<void>;
    isLoaded: boolean;
    rentalSettings: RentalSettings;
    rentalSettingsLoaded: boolean;
    rentalSettingsLoadError: string | null;
    updateRentalSettings: (updates: Partial<RentalSettings>, qrFile: File | null) => Promise<RentalSettings>;
    publicBusinessConfig: PublicBusinessConfig;
    updatePublicBusinessConfig: (updates: PublicBusinessConfigUpdate) => Promise<void>;

    // Routes CRUD
    addRoute: (route: CyclingRoute) => Promise<void>;
    updateRoute: (id: string, updates: Partial<CyclingRoute>) => Promise<void>;
    deleteRoute: (id: string) => Promise<void>;

    // Events CRUD
    addEvent: (event: EventItem) => Promise<void>;
    updateEvent: (id: string, updates: Partial<EventItem>) => Promise<void>;
    deleteEvent: (id: string) => Promise<void>;

    // Bike Categories CRUD
    addBikeCategory: (category: string) => Promise<void>;
    addAccessoryCategory: (category: string) => Promise<void>;
    deleteBikeCategory: (category: string) => Promise<void>;
    updateBikeCategory: (oldCategory: string, newCategory: string) => Promise<void>;
    reorderBikeCategories: (categories: string[]) => Promise<void>;

    // Shop Categories CRUD
    addShopCategory: (category: string) => Promise<void>;
    deleteShopCategory: (category: string) => Promise<void>;
    updateShopCategory: (oldCategory: string, newCategory: string) => Promise<void>;
    reorderShopCategories: (categories: string[]) => Promise<void>;

    // Inventory CRUD
    addInventoryItem: (item: InventoryItem) => Promise<void>;
    updateInventoryItem: (id: string, item: Partial<InventoryItem>, expected?: Partial<InventoryItem>) => Promise<void>;
    getInventoryItem: (id: string) => Promise<InventoryItem | null>;
    adjustInventoryStock: (id: string, delta: number, wheelSize?: string) => Promise<void>;
    deleteInventoryItem: (id: string) => Promise<void>;

    // Combo CRUD
    addCombo: (combo: ComboProduct, acknowledgeUnusual?: boolean) => Promise<void>;
    updateCombo: (id: string, combo: Partial<ComboProduct>, expected?: Partial<ComboProduct>, acknowledgeUnusual?: boolean) => Promise<void>;
    deleteCombo: (id: string) => Promise<void>;

    // Rental CRUD & Group Atomic Operations
    confirmRental: (id: string, actor?: string) => Promise<boolean>;
    confirmRentalGroup: (ids: string[], actor?: string) => Promise<{ ok: boolean; error?: string }>;
    deliverRentalGroup: (ids: string[], actor?: string) => Promise<void>;
    cancelRental: (id: string, actor?: string) => Promise<void>;
    cancelRentalGroup: (ids: string[], actor?: string) => Promise<void>;
    returnRental: (id: string, actor?: string, options?: ReturnRentalOptions) => Promise<void>;
    returnRentalGroup: (ids: string[], actor?: string, options?: ReturnRentalOptions) => Promise<void>;
    deleteRental: (id: string) => Promise<void>;
    deleteRentalGroup: (ids: string[]) => Promise<void>;
    updateRental: (id: string, updates: Partial<Rental>, actor?: string) => Promise<void>;
    recordRentalPaymentMovement: (input: RecordRentalPaymentMovementInput) => Promise<{ movementId: string; duplicate: boolean }>;
    markRentalExpired: (id: string, actor?: string) => Promise<void>;

    // Sale CRUD
    addSale: (s: Omit<Sale, 'id' | 'date' | 'status'>) => Promise<void>;
    updateSaleStatus: (id: string, status: Sale['status']) => Promise<void>;
    deleteSale: (id: string) => Promise<void>;

    // Customer CRUD
    addOrUpdateCustomer: (c: { name: string; phone: string; ci: string }, isPurchase: boolean) => Promise<void>;
    updateCustomer: (id: string, c: Partial<Customer>) => Promise<void>;
    deleteCustomer: (id: string) => Promise<void>;
    verifyCustomerRecovery: (email: string) => Promise<boolean>;
    getMyRentalHistory: () => Promise<Rental[]>;
    createRentalGroup: (input: ReservationGroupInput) => Promise<{ reservationCode: string; rentalIds: string[]; total: number; duplicate: boolean }>;

    // Service Order CRUD
    addServiceOrder: (so: Omit<ServiceOrder, 'id' | 'date'>) => Promise<void>;
    updateServiceOrder: (id: string, so: Partial<ServiceOrder>) => Promise<void>;
    releaseMaintenanceOrder: (id: string) => Promise<void>;
    releaseUnlinkedMaintenanceUnit: (itemId: string, wheelSize: string | undefined, operationId: string) => Promise<void>;
    reconcileMaintenanceDiscrepancy: (itemId: string, reason: string, adminConfirmation: boolean, operationId?: string) => Promise<any>;
    deleteServiceOrder: (id: string) => Promise<void>;

    // Helpers
    getItemStock: (itemId: string, wheelSize?: string) => number;
    getComboAvailability: (comboId: string, wheelSize?: string) => number;
    getComboAvailabilityReport: (
        comboId: string,
        wheelSize?: string,
        date?: string,
        pickupTime?: string,
        duration?: string | number
    ) => ComboAvailabilityReport;
    getAvailableStockForInterval: (
        itemId: string,
        wheelSize?: string,
        date?: string,
        pickupTime?: string,
        duration?: string | number,
        excludeReservationCode?: string,
        includePendingReservations?: boolean
    ) => number;
    getComboAvailabilityForInterval: (
        comboId: string,
        wheelSize?: string,
        date?: string,
        pickupTime?: string,
        duration?: string | number,
        excludeReservationCode?: string,
        includePendingReservations?: boolean
    ) => number;
    calculatePrice: (productType: 'single' | 'combo', productId: string, duration: string, quantity: number) => number;

    resetAllData: () => Promise<void>;

    // Customer Authentication state & methods
    currentCustomer: Customer | null;
    loginCustomer: (email: string, password: string, remember: boolean) => Promise<Customer | null>;
    resendCustomerVerification: (email: string, password?: string, language?: 'es' | 'en') => Promise<'sent' | 'verified'>;
    refreshCustomerVerification: () => Promise<Customer | null>;
    changeCustomerVerificationEmail: (newEmail: string, password: string) => Promise<void>;
    completeCustomerProfile: (fields: { name?: string; phone?: string; ci?: string; privateFiles?: CustomerRecoveryFiles }) => Promise<Customer>;
    registerCustomer: (
        customerData: Omit<Customer, 'id' | 'rentalsCount' | 'purchasesCount' | 'firstVisit' | 'lastVisit' | 'notes'>,
        selfieBlob: Blob | null,
        docFileAnverso: File | null,
        docFileReverso: File | null,
        remember: boolean,
        language?: 'es' | 'en'
    ) => Promise<{ customer: Customer; verificationSent: boolean }>;
    logoutCustomer: () => void;
    adminNavigationLinks: AdminNavigationLink[];
    updateAdminNavigationLinks: (links: AdminNavigationLink[]) => Promise<void>;
}

// Context is exported alongside its provider because non-component consumers use it directly.
// eslint-disable-next-line react-refresh/only-export-components
export const StoreContext = createContext<StoreContextType | null>(null);

function customerFromPublicProfile(profile: {
    id: string; email: string; name: string; phone: string; ci: string;
    nacionalidad?: string; departamento?: string; comoNosConociste?: string;
    rentalsCount?: number; purchasesCount?: number;
    missingPrivateFiles?: PublicCustomerProfile['missingPrivateFiles'];
    privateFilesNeedReview?: PublicCustomerProfile['privateFilesNeedReview'];
}): Customer {
    return {
        id: profile.id, email: profile.email, name: profile.name, phone: profile.phone, ci: profile.ci,
        nacionalidad: profile.nacionalidad, departamento: profile.departamento,
        comoNosConociste: profile.comoNosConociste,
        missingPrivateFiles: profile.missingPrivateFiles || [],
        privateFilesNeedReview: profile.privateFilesNeedReview || [],
        rentalsCount: Number(profile.rentalsCount) || 0,
        purchasesCount: Number(profile.purchasesCount) || 0,
        firstVisit: '', lastVisit: '', notes: '',
    };
}

function fileExtension(file: File): string {
    const extension = file.name.split('.').pop()?.toLowerCase() || (file.type === 'application/pdf' ? 'pdf' : 'jpg');
    return /^[a-z0-9]{1,8}$/.test(extension) ? extension : 'jpg';
}

// eslint-disable-next-line react-refresh/only-export-components
export const useStore = () => {
    const context = useContext(StoreContext);
    if (!context) throw new Error('useStore must be used within StoreProvider');
    return context;
};

// ===========================
// DEFAULT SEED DATA
// ===========================

// eslint-disable-next-line react-refresh/only-export-components
export const DEFAULT_ADMIN_LINKS: AdminNavigationLink[] = [
    { key: 'dashboard', label: 'Dashboard', href: '/admin', icon: 'LayoutDashboard' },
    { key: 'rentals', label: 'Alquileres', href: '/admin/rentals', icon: 'Bike' },
    { key: 'shop', label: 'Tienda', href: '/admin/shop', icon: 'ShoppingBag' },
    { key: 'events', label: 'Eventos', href: '/admin/events', icon: 'Calendar' },
    { key: 'inventory', label: 'Inventario', href: '/admin/inventory', icon: 'Package' },
    { key: 'sales', label: 'Ventas', href: '/admin/sales', icon: 'ShoppingCart' },
    { key: 'service', label: 'Servicio', href: '/admin/service', icon: 'Wrench' },
    { key: 'customers', label: 'Clientes', href: '/admin/customers', icon: 'Users' },
    { key: 'routes', label: 'Ciclotours', href: '/admin/routes', icon: 'MapPinned' },
    { key: 'community', label: 'Comunidad', href: '/admin/community', icon: 'MessagesSquare' },
    { key: 'reports', label: 'Reportes', href: '/admin/reports', icon: 'BarChart3' },
    { key: 'settings', label: 'Configuración', href: '/admin/settings', icon: 'Settings' },
    { key: 'artworks', label: 'Imágenes y Artes', href: '/admin/artes', icon: 'Image' }
];

export const StoreProvider = ({ children }: { children: React.ReactNode }) => {
    const [inventory, setInventory] = useState<InventoryItem[]>([]);
    const [combos, setCombos] = useState<ComboProduct[]>([]);
    const [rentals, setRentals] = useState<Rental[]>([]);
    const [rentalPaymentMovements, setRentalPaymentMovements] = useState<RentalPaymentMovement[]>([]);
    const [sales, setSales] = useState<Sale[]>([]);
    const [customers, setCustomers] = useState<Customer[]>([]);
    const [serviceOrders, setServiceOrders] = useState<ServiceOrder[]>([]);
    const [routes, setRoutes] = useState<CyclingRoute[]>([]);
    const [events, setEvents] = useState<EventItem[]>([]);
    const [localRoutes, setLocalRoutes] = useState<CyclingRoute[]>(() => safeJSON<CyclingRoute[]>(LOCAL_ROUTES_KEY, []));
    const [bikeCategories, setBikeCategories] = useState<string[]>([]);
    const [accessoryCategories, setAccessoryCategories] = useState<string[]>([]);
    const [shopCategories, setShopCategories] = useState<string[]>([]);
    const [categoryTranslations, setCategoryTranslations] = useState<Record<string, string>>({});
    const [adminNavigationLinks, setAdminNavigationLinks] = useState<AdminNavigationLink[]>([]);
    const [isLoaded, setIsLoaded] = useState(false);
    const [isAdminSession, setIsAdminSession] = useState(false);
    const [adminStoreScope, setAdminStoreScope] = useState<string>('all');

    const [rentalSettings, setRentalSettings] = useState<RentalSettings>({
        bankName: 'Banco Nacional de Bolivia (BNB)',
        accountNumber: '3501818797',
        accountOwner: 'Litzy Jhoselyn Gutierrez Jarillo',
        ownerCI: '9399367 CB',
        qrCodeUrl: '/images/qr_pago.png'
    });
    const [rentalSettingsLoaded, setRentalSettingsLoaded] = useState(false);
    const [rentalSettingsLoadError, setRentalSettingsLoadError] = useState<string | null>(null);
    const [publicBusinessConfig, setPublicBusinessConfig] = useState<PublicBusinessConfig>(DEFAULT_PUBLIC_BUSINESS_CONFIG);

    // Customer Session state
    const [currentCustomer, setCurrentCustomer] = useState<Customer | null>(null);

    // Only active, explicitly registered staff can subscribe to private collections.
    useEffect(() => {
        const unsubAuth = onAuthStateChanged(auth, async (fbUser) => {
            setIsAdminSession(false);
            setAdminStoreScope('all');
            setCurrentCustomer(null);
            localStorage.removeItem('briz_logged_customer');
            if (!fbUser) return;
            try {
                const adminSnapshot = await getDoc(doc(db, 'adminUsers', fbUser.uid));
                const adminData = adminSnapshot.exists() ? adminSnapshot.data() : null;
                const allowedRole = ['admin', 'manager', 'mechanic', 'viewer'].includes(String(adminData?.role));
                if (adminData?.active === true && allowedRole) {
                    setIsAdminSession(true);
                    setAdminStoreScope(String(adminData.store || 'all'));
                }
            } catch {
                // Customer accounts are not allowed to read admin authorization records.
            }
            if (fbUser.emailVerified) {
                try {
                    const profileSnap = await getDoc(doc(db, 'customerProfiles', fbUser.uid));
                    if (profileSnap.exists()) {
                        const profile = profileSnap.data();
                        setCurrentCustomer({
                            id: fbUser.uid,
                            name: String(profile.name || ''),
                            phone: String(profile.phone || ''),
                            ci: String(profile.ci || ''),
                            email: String(profile.email || fbUser.email || ''),
                            missingPrivateFiles: Array.isArray(profile.missingPrivateFiles)
                                ? profile.missingPrivateFiles.filter((kind: unknown): kind is 'autofoto' | 'documento' | 'documentoReverso' => ['autofoto', 'documento', 'documentoReverso'].includes(String(kind)))
                                : [],
                            privateFilesNeedReview: Array.isArray(profile.privateFilesNeedReview)
                                ? profile.privateFilesNeedReview.filter((kind: unknown): kind is 'autofoto' | 'documento' | 'documentoReverso' => ['autofoto', 'documento', 'documentoReverso'].includes(String(kind)))
                                : [],
                            nacionalidad: String(profile.nacionalidad || ''),
                            departamento: String(profile.departamento || ''),
                            comoNosConociste: String(profile.comoNosConociste || ''),
                            rentalsCount: Number(profile.rentalsCount) || 0,
                            purchasesCount: Number(profile.purchasesCount) || 0,
                            firstVisit: '',
                            lastVisit: '',
                            notes: '',
                        });
                    }
                } catch {
                    // A verified account with an incomplete registration remains signed in without a profile.
                }
            }
        });
        return unsubAuth;
    }, []);

    useEffect(() => {
        const refreshLocalRoutes = () => {
            setLocalRoutes(safeJSON<CyclingRoute[]>(LOCAL_ROUTES_KEY, []));
        };
        const handleStorage = (event: StorageEvent) => {
            if (event.key === LOCAL_ROUTES_KEY) refreshLocalRoutes();
        };
        window.addEventListener('storage', handleStorage);
        window.addEventListener('briz_local_routes_updated', refreshLocalRoutes);
        return () => {
            window.removeEventListener('storage', handleStorage);
            window.removeEventListener('briz_local_routes_updated', refreshLocalRoutes);
        };
    }, []);

    // ---- Real-time Sync (Public Catalog & Settings) ----
    useEffect(() => {
        const unsubInv = onSnapshot(query(collection(db, 'inventory')), (snap) => {
            setInventory(snap.docs.map(d => ({ ...d.data() } as InventoryItem)));
        });
        const unsubCombos = onSnapshot(query(collection(db, 'combos')), (snap) => {
            setCombos(snap.docs.map(d => ({ ...d.data() } as ComboProduct)));
        });
        const unsubSettings = onSnapshot(doc(db, 'settings', 'rental_settings'), { includeMetadataChanges: true }, (snap) => {
            setRentalSettingsLoaded(!snap.metadata.fromCache);
            if (snap.metadata.fromCache) return;
            setRentalSettingsLoadError(null);
            if (snap.exists()) {
                const remoteSettings = snap.data() as RentalSettings;
                setRentalSettings(remoteSettings);
            }
        }, (error) => {
            console.error('Error fetching rental settings:', error);
            setRentalSettingsLoaded(false);
            setRentalSettingsLoadError('No se pudo cargar la configuración de pagos desde Firebase.');
        });
        const unsubBusiness = onSnapshot(doc(db, 'settings', 'public_business'), (snap) => {
            if (snap.exists()) setPublicBusinessConfig(mergePublicBusinessConfig(snap.data() as Partial<PublicBusinessConfig>));
        }, (error) => {
            console.error('Error fetching public business settings:', error);
        });
        const unsubRoutes = onSnapshot(query(collection(db, 'routes')), (snap) => {
            setRoutes(snap.empty ? DEFAULT_ROUTES : snap.docs.map(d => ({ ...d.data() } as CyclingRoute)));
        }, (error) => {
            console.error('Error fetching routes:', error);
        });
        const unsubBikeCats = onSnapshot(doc(db, 'settings', 'bike_categories'), (snap) => {
            if (snap.exists()) {
                setBikeCategories(snap.data().categories || []);
                const savedTranslations = snap.data().translations;
                if (savedTranslations && typeof savedTranslations === 'object' && !Array.isArray(savedTranslations)) {
                    setCategoryTranslations(current => ({ ...current, ...savedTranslations }));
                }
            } else {
                const defaults = RENTAL_SEED_CATEGORIES;
                setDoc(doc(db, 'settings', 'bike_categories'), { categories: defaults }, { merge: true }).catch(() => undefined);
                setBikeCategories(defaults);
            }
        }, (error) => {
            console.error('Error fetching bike categories:', error);
        });

        const unsubShopCats = onSnapshot(doc(db, 'settings', 'shop_categories'), (snap) => {
            if (snap.exists()) {
                const cats = snap.data().categories;
                setShopCategories(Array.isArray(cats) ? cats : []);
                const savedTranslations = snap.data().translations;
                if (savedTranslations && typeof savedTranslations === 'object' && !Array.isArray(savedTranslations)) {
                    setCategoryTranslations(current => ({ ...current, ...savedTranslations }));
                }
            } else {
                const defaults = SHOP_SEED_CATEGORIES;
                setDoc(doc(db, 'settings', 'shop_categories'), { categories: defaults }, { merge: true }).catch(() => undefined);
                setShopCategories(defaults);
            }
        }, (error) => {
            console.error('Error fetching shop categories:', error);
        });

        const unsubAccessoryCats = onSnapshot(doc(db, 'settings', 'accessory_categories'), (snap) => {
            setAccessoryCategories(snap.exists() && Array.isArray(snap.data().categories) ? snap.data().categories : []);
            const savedTranslations = snap.data()?.translations;
            if (savedTranslations && typeof savedTranslations === 'object' && !Array.isArray(savedTranslations)) {
                setCategoryTranslations(current => ({ ...current, ...savedTranslations }));
            }
        }, (error) => console.error('Error fetching accessory categories:', error));

        const unsubAdminNav = onSnapshot(doc(db, 'settings', 'admin_navigation'), (snap) => {
            if (snap.exists()) {
                setAdminNavigationLinks(snap.data().links || DEFAULT_ADMIN_LINKS);
            } else {
                setDoc(doc(db, 'settings', 'admin_navigation'), { links: DEFAULT_ADMIN_LINKS }).catch(() => undefined);
                setAdminNavigationLinks(DEFAULT_ADMIN_LINKS);
            }
        }, (error) => {
            console.error('Error fetching admin navigation links:', error);
        });

        const unsubEvents = onSnapshot(query(collection(db, 'events')), (snap) => {
            setEvents(snap.docs.map(d => ({ ...d.data() } as EventItem)));
        }, (error) => {
            console.error('Error fetching events:', error);
        });

        setIsLoaded(true);
        return () => {
            unsubInv();
            unsubCombos();
            unsubSettings();
            unsubBusiness();
            unsubRoutes();
            unsubBikeCats();
            unsubShopCats();
            unsubAccessoryCats();
            unsubAdminNav();
            unsubEvents();
        };
    }, []);

    // ---- Real-time Sync (public sanitized slots and scoped admin collections) ----
    useEffect(() => {
        const rentalsRef = collection(db, 'rentals');
        const publicSlotsRef = collection(db, 'rentals_busy_slots');
        const rentalQuery = isAdminSession
            ? (adminStoreScope === 'all'
                ? query(rentalsRef, orderBy('createdDate', 'desc'))
                : query(rentalsRef, where('store', '==', adminStoreScope), orderBy('createdDate', 'desc')))
            : null;
        const unsubRentals = onSnapshot(
            rentalQuery || publicSlotsRef,
            (snap) => {
                if (isAdminSession) {
                    setRentals(snap.docs.map(d => ({ ...d.data(), id: d.id } as Rental)));
                    return;
                }
                const publicRentals = snap.docs.map((d) => {
                    const slot = d.data();
                    // Open-ended slots use MAX_SAFE_INTEGER, outside Date's range.
                    // Clamp only the displayed date; keep the original end timestamp
                    // so availability remains blocked until the server closes it.
                    const dateLimit = 8_639_999_000_000_000;
                    const rawStart = Number(slot.startMs);
                    const rawEnd = Number(slot.endMs);
                    const startMs = Number.isFinite(rawStart) && Math.abs(rawStart) <= dateLimit ? rawStart : 0;
                    const endMs = slot.openEnded === true ? Number.MAX_SAFE_INTEGER
                        : Number.isFinite(rawEnd) && rawEnd > startMs ? rawEnd : Number.MAX_SAFE_INTEGER;
                    const start = new Date(startMs);
                    const end = new Date(Math.max(-dateLimit, Math.min(dateLimit, endMs)));
                    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(start);
                    const timeParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/La_Paz', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(start);
                    const endParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/La_Paz', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(end);
                    const pickupTime = `${timeParts.find(p => p.type === 'hour')?.value || '00'}:${timeParts.find(p => p.type === 'minute')?.value || '00'}`;
                    const endTime = `${endParts.find(p => p.type === 'hour')?.value || '00'}:${endParts.find(p => p.type === 'minute')?.value || '00'}`;
                    const durationHours = Math.max(1, Math.round((endMs - startMs) / 3_600_000));
                    const item = inventory.find(candidate => candidate.id === slot.itemId);
                    return {
                        id: d.id,
                        reservationCode: `public_${d.id}`,
                        customerName: 'Reservado', customerPhone: '', customerCI: '',
                        productType: 'single' as const,
                        productId: String(slot.itemId || ''),
                        productName: item?.name || 'Reservado',
                        quantity: Number(slot.quantity) || 0,
                        selectedWheelSize: String(slot.wheelSize || ''),
                        duration: `${durationHours} horas`, date, pickupTime, endTime,
                        startTimestamp: startMs, endTimestamp: endMs,
                        freeTimeMode: slot.openEnded === true || endMs > dateLimit,
                        total: 0, paymentMethod: '', paymentStatus: 'unpaid' as const,
                        notes: '', status: String(slot.status || 'pending') as Rental['status'],
                        createdAt: '', updatedAt: '',
                    } as Rental;
                });
                setRentals(publicRentals);
            },
            () => setRentals([])
        );

        let unsubPaymentMovements: (() => void) | undefined;
        if (isAdminSession) {
            const movementQuery = adminStoreScope === 'all'
                ? query(collection(db, 'rentalPaymentMovements'))
                : query(collection(db, 'rentalPaymentMovements'), where('store', '==', adminStoreScope));
            unsubPaymentMovements = onSnapshot(
                movementQuery,
                (snap) => setRentalPaymentMovements(snap.docs.map(d => ({ ...d.data(), id: d.id }) as RentalPaymentMovement)),
                (err) => { console.error('Error fetching rental payment movements:', err); setRentalPaymentMovements([]); }
            );
        } else {
            setRentalPaymentMovements([]);
        }

        let unsubSales: (() => void) | undefined;
        let customerLoadCancelled = false;
        let unsubSO: (() => void) | undefined;

        if (isAdminSession) {
            const salesQuery = adminStoreScope === 'all'
                ? query(collection(db, 'sales'), orderBy('date', 'desc'))
                : query(collection(db, 'sales'), where('store', '==', adminStoreScope), orderBy('date', 'desc'));
            const serviceOrdersQuery = adminStoreScope === 'all'
                ? query(collection(db, 'serviceOrders'), orderBy('date', 'desc'))
                : query(collection(db, 'serviceOrders'), where('store', '==', adminStoreScope), orderBy('date', 'desc'));
            unsubSales = onSnapshot(
                salesQuery,
                (snap) => setSales(snap.docs.map(d => ({ ...d.data() } as Sale))),
                (err) => console.error('Error fetching sales:', err)
            );
            getAdminCustomersBackend()
                .then((records) => { if (!customerLoadCancelled) setCustomers(records as unknown as Customer[]); })
                .catch((err) => console.error('Error fetching sanitized customers:', err));
            unsubSO = onSnapshot(
                serviceOrdersQuery,
                (snap) => setServiceOrders(snap.docs.map(d => ({ ...d.data() } as ServiceOrder))),
                (err) => console.error('Error fetching service orders:', err)
            );
        } else {
            setSales([]);
            setCustomers([]);
            setServiceOrders([]);
        }

        return () => {
            unsubRentals();
            if (unsubPaymentMovements) unsubPaymentMovements();
            if (unsubSales) unsubSales();
            customerLoadCancelled = true;
            if (unsubSO) unsubSO();
        };
    }, [isAdminSession, adminStoreScope, inventory]);

    // ---- Legacy localStorage data detection (never auto-write to Firestore) ----
    useEffect(() => {
        if (!isLoaded || localStorage.getItem('briz_migrated_v1') === 'true') return;
        const hasLegacyInventory = safeJSON<InventoryItem[]>('briz_inventory', []).length > 0;
        if (hasLegacyInventory) {
            console.warn('Se encontraron datos locales antiguos de inventario; no se sincronizaron automáticamente. Requieren conciliación y migración autorizada.');
        }
    }, [isLoaded]);

    const generateId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    // STOCK HELPERS
    const getItemStock = (itemId: string, wheelSize?: string): number => {
        const item = inventory.find(i => i.id === itemId);
        if (!item) return 0;
        if (item.hasWheelSizes && item.wheelSizes) {
            if (!wheelSize) return item.wheelSizes.reduce((sum, ws) => sum + Math.max(0, ws.stock || 0), 0);
            return Math.max(0, item.wheelSizes.find(w => w.size === wheelSize)?.stock ?? 0);
        }
        return Math.max(0, item.stock ?? 0);
    };

    const getComboAvailability = (comboId: string, wheelSize?: string): number => {
        const combo = combos.find(c => c.id === comboId);
        if (!combo || combo.components.length === 0) return 0;
        let minAvail = Infinity;
        for (const comp of combo.components) {
            const { item } = findComboComponentItem(comp.inventoryItemId, inventory);
            if (!item || !item.active) return 0;
            const ws = (comp.requiresWheelSize || item.hasWheelSizes) ? wheelSize : undefined;
            const itemStock = getItemStock(item.id, ws);
            const possible = Math.floor(itemStock / Math.max(1, comp.quantity));
            minAvail = Math.min(minAvail, possible);
        }
        return minAvail === Infinity ? 0 : Math.max(0, minAvail);
    };

    const getComboAvailabilityReport = (
        comboId: string,
        wheelSize?: string,
        date?: string,
        pickupTime?: string,
        duration?: string | number
    ): ComboAvailabilityReport => {
        return getComboAvailabilityDiagnostics({
            inventory,
            combos,
            rentals,
            comboId,
            wheelSize,
            date,
            pickupTime,
            duration,
            includePendingReservations: true,
        });
    };

    const getAvailableStockForInterval = (
        itemId: string,
        wheelSize?: string,
        date?: string,
        pickupTime?: string,
        duration?: string | number,
        excludeReservationCode?: string,
    includePendingReservations: boolean = true
    ): number => {
        return calcItemStockForInterval({
            inventory,
            combos,
            rentals,
            itemId,
            wheelSize,
            date,
            pickupTime,
            duration,
            excludeReservationCode,
            includePendingReservations
        });
    };

    const getComboAvailabilityForInterval = (
        comboId: string,
        wheelSize?: string,
        date?: string,
        pickupTime?: string,
        duration?: string | number,
        excludeReservationCode?: string,
        includePendingReservations: boolean = true
    ): number => {
        return calcComboAvailForInterval({
            inventory,
            combos,
            rentals,
            comboId,
            wheelSize,
            date,
            pickupTime,
            duration,
            excludeReservationCode,
            includePendingReservations
        });
    };

    // CENTRALIZED PRICE CALCULATOR
    const calculatePrice = (productType: 'single' | 'combo', productId: string, duration: string, quantity: number): number => {
        const pricing = productType === 'single'
            ? inventory.find(i => i.id === productId)
            : combos.find(c => c.id === productId);
        return calculateProductRentalPrice(pricing, duration, quantity);
    };

    // Customer passwords are handled only by Firebase Authentication.
    const loginCustomer = async (email: string, password: string, remember: boolean): Promise<Customer | null> => {
        await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
        const credential = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
        await reload(credential.user);
        await credential.user.getIdToken(true);
        if (!credential.user.emailVerified) {
            await signOut(auth);
            const error = new Error('Este correo todavía no está verificado. Solicita un nuevo enlace y confírmalo antes de iniciar sesión.') as Error & { code: string };
            error.code = 'auth/email-not-verified';
            throw error;
        }
        const profile = await createCustomerProfileBackend();
        const customer = customerFromPublicProfile(profile);
        setCurrentCustomer(customer);
        return customer;
    };

    const resendCustomerVerification = async (email: string, password?: string, language: 'es' | 'en' = 'es'): Promise<'sent' | 'verified'> => {
        const cleanEmail = email.trim().toLowerCase();
        const existingUser = auth.currentUser;
        const ownsCurrentSession = Boolean(existingUser && existingUser.email?.toLowerCase() === cleanEmail);
        let user = ownsCurrentSession ? existingUser : null;
        if (!user) {
            if (!password) throw new Error('Inicia sesión para reenviar el enlace de verificación.');
            await setPersistence(auth, browserSessionPersistence);
            user = (await signInWithEmailAndPassword(auth, cleanEmail, password)).user;
        }
        try {
            await reload(user);
            await user.getIdToken(true);
            if (user.emailVerified) return 'verified';
            return await sendCustomerVerificationEmailBackend(language);
        } finally {
            if (!ownsCurrentSession) await signOut(auth);
        }
    };

    const refreshCustomerVerification = async (): Promise<Customer | null> => {
        const user = auth.currentUser;
        if (!user) return null;
        await reload(user);
        await user.getIdToken(true);
        if (!user.emailVerified) return null;
        const profile = await createCustomerProfileBackend();
        const customer = customerFromPublicProfile(profile);
        setCurrentCustomer(customer);
        localStorage.removeItem(CUSTOMER_VERIFICATION_EMAIL_KEY);
        return customer;
    };

    const changeCustomerVerificationEmail = async (newEmail: string, password: string): Promise<void> => {
        const user = auth.currentUser;
        const cleanEmail = newEmail.trim().toLowerCase();
        if (!user?.email || !cleanEmail || cleanEmail === user.email.toLowerCase()) {
            throw new Error('Ingresa una dirección de correo diferente.');
        }
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
        await verifyBeforeUpdateEmail(user, cleanEmail, customerVerificationActionSettings());
        localStorage.setItem(CUSTOMER_VERIFICATION_EMAIL_KEY, cleanEmail);
    };

    const completeCustomerProfile = async (fields: { name?: string; phone?: string; ci?: string; privateFiles?: CustomerRecoveryFiles }): Promise<Customer> => {
        const user = auth.currentUser;
        if (!user?.emailVerified) throw new Error('Confirma tu correo antes de completar el perfil.');
        const privateFiles: Partial<Record<'autofoto' | 'documento' | 'documentoReverso', string>> = {};
        const uploadedPaths: string[] = [];
        const { privateFiles: requestedFiles, ...profileFields } = fields;
        try {
            for (const [kind, file] of Object.entries(requestedFiles || {}) as Array<[keyof CustomerRecoveryFiles, File | undefined]>) {
                if (!file) continue;
                const category = kind === 'autofoto' ? 'image' : 'document';
                if (file.size <= 0 || file.size >= 10 * 1024 * 1024 || !(file.type.startsWith('image/') || category === 'document' && file.type === 'application/pdf')) {
                    throw new Error('Cada archivo debe ser una imagen o PDF válido de menos de 10 MB.');
                }
                const extension = fileExtension(file);
                const path = `customerUploads/${user.uid}/recovery-${kind}-${crypto.randomUUID()}.${extension}`;
                await uploadBytes(storageRef(storage, path), file, { contentType: file.type });
                uploadedPaths.push(path);
                privateFiles[kind] = path;
            }
            const profile = await completeCustomerProfileBackend({ ...profileFields, ...(Object.keys(privateFiles).length ? { privateFiles } : {}) });
            const customer = customerFromPublicProfile(profile);
            setCurrentCustomer(customer);
            return customer;
        } catch (error) {
            await Promise.all(uploadedPaths.map(path => deleteObject(storageRef(storage, path)).catch(() => undefined)));
            throw error;
        }
    };

    const verifyCustomerRecovery = async (email: string): Promise<boolean> => {
        const cleanEmail = email.toLowerCase().trim();
        if (!cleanEmail) return false;
        // Firebase applies abuse controls and does not reveal whether an address has an account.
        await sendPasswordResetEmail(auth, cleanEmail, customerVerificationActionSettings()).catch(() => undefined);
        return true;
    };

    const registerCustomer = async (
        customerData: Omit<Customer, 'id' | 'rentalsCount' | 'purchasesCount' | 'firstVisit' | 'lastVisit' | 'notes'>,
        selfieBlob: Blob | null,
        docFileAnverso: File | null,
        docFileReverso: File | null,
        remember: boolean,
        language: 'es' | 'en' = 'es'
    ): Promise<{ customer: Customer; verificationSent: boolean }> => {
        const cleanEmail = customerData.email?.trim().toLowerCase() || '';
        if (!cleanEmail || !customerData.password) throw new Error('El correo y la contraseña son obligatorios.');
        if (!selfieBlob || !docFileAnverso || !docFileReverso) throw new Error('Adjunta la foto y ambos lados del documento.');
        const id = `cust_pending_${Date.now()}`;
        let authCreated = false;
        let registrationDataSaved = false;
        try {
            await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
            const credential = await createUserWithEmailAndPassword(auth, cleanEmail, customerData.password);
            authCreated = true;
            const uid = credential.user.uid;
            const files = [
                { name: 'selfie.jpg', blob: selfieBlob, contentType: selfieBlob.type || 'image/jpeg' },
                { name: `document-front.${fileExtension(docFileAnverso)}`, blob: docFileAnverso, contentType: docFileAnverso.type || 'application/octet-stream' },
                { name: `document-back.${fileExtension(docFileReverso)}`, blob: docFileReverso, contentType: docFileReverso.type || 'application/octet-stream' },
            ];
            const privatePaths: Record<string, string> = {};
            for (const file of files) {
                const path = `customerUploads/${uid}/${file.name}`;
                await uploadBytes(storageRef(storage, path), file.blob, { contentType: file.contentType });
                if (file.name === 'selfie.jpg') privatePaths.autofotoPath = path;
                else if (file.name.startsWith('document-front.')) privatePaths.documentoPath = path;
                else privatePaths.documentoReversoPath = path;
            }
            await beginCustomerRegistration({
                name: customerData.name,
                phone: customerData.phone,
                ci: customerData.ci,
                nacionalidad: customerData.nacionalidad || '',
                departamento: customerData.departamento || '',
                comoNosConociste: customerData.comoNosConociste || '',
                ...privatePaths,
            });
            registrationDataSaved = true;
            let verificationSent = true;
            try {
                await sendCustomerVerificationEmailBackend(language);
            } catch {
                verificationSent = false;
            }
            setCurrentCustomer(null);
            const customer = {
                id,
                name: customerData.name,
                phone: customerData.phone,
                ci: customerData.ci,
                email: cleanEmail,
                rentalsCount: 0, purchasesCount: 0, firstVisit: '', lastVisit: '', notes: '',
            };
            localStorage.setItem(CUSTOMER_VERIFICATION_EMAIL_KEY, cleanEmail);
            return { customer, verificationSent };
        } catch (error) {
            if (authCreated && !registrationDataSaved && auth.currentUser) await signOut(auth).catch(() => undefined);
            throw error;
        }
    };

    const logoutCustomer = async () => {
        await signOut(auth);
        setCurrentCustomer(null);
        localStorage.removeItem('briz_logged_customer');
    };

    const customerUid = currentCustomer?.id;
    const getMyRentalHistory = useCallback(async (): Promise<Rental[]> => {
        if (!customerUid) return [];
        const history = await getMyRentalsBackend();
        return history as unknown as Rental[];
    }, [customerUid]);

    const createRentalGroup = (input: ReservationGroupInput) => createRentalGroupBackend(input);

    // CRUD ACTIONS
    const addInventoryItem = async (item: InventoryItem) => {
        await setDoc(doc(db, 'inventory', item.id), item);
    };
    const updateInventoryItem = async (id: string, updates: Partial<InventoryItem>, expected?: Partial<InventoryItem>) => {
        const itemRef = doc(db, 'inventory', id);
        const auditRef = doc(collection(db, 'inventoryStockAudits'));
        const requestedWheelSizes = Array.isArray(updates.wheelSizes) ? updates.wheelSizes : undefined;
        const openedSizeSet = new Set((expected?.wheelSizes || []).map(wheel => wheel.size));
        const nextSizeSet = new Set((requestedWheelSizes || []).map(wheel => wheel.size));
        const removalSizes = expected?.hasWheelSizes && requestedWheelSizes
            ? [...openedSizeSet].filter(size => !nextSizeSet.has(size))
            : expected?.hasWheelSizes && updates.hasWheelSizes === false
                ? [...openedSizeSet]
                : [];
        const removalLocks: Array<{ size: string; ref: ReturnType<typeof doc>; revision: number }> = [];
        if (removalSizes.length > 0) {
            const preliminary = await getDoc(itemRef);
            if (!preliminary.exists()) throw new Error('El producto ya no existe en el inventario.');
            const preliminaryItem = preliminary.data() as InventoryItem;
            const store = String(preliminaryItem.store || (adminStoreScope === 'all' ? '' : adminStoreScope));
            if (!store) throw new Error('No se pudo verificar la sucursal del producto para eliminar aros con seguridad.');
            const lockReferences = await Promise.all(removalSizes.map(async (wheelSize) => {
                const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${id}\0${wheelSize}`));
                const lockId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
                return { size: wheelSize, ref: doc(db, '_availabilityLocks', lockId) };
            }));
            const [lockSnapshots, rentalSnapshot, busySlotSnapshot] = await Promise.all([
                Promise.all(lockReferences.map(reference => getDoc(reference.ref))),
                getDocs(query(collection(db, 'rentals'), where('store', '==', store))),
                getDocs(query(collection(db, 'rentals_busy_slots'), where('itemId', '==', id))),
            ]);
            lockReferences.forEach((reference, index) => removalLocks.push({
                ...reference,
                revision: Number(lockSnapshots[index].data()?.revision) || 0,
            }));
            const currentInventory = [...inventory.filter(item => item.id !== id), { ...preliminaryItem, id }];
            const activeRental = rentalSnapshot.docs.find(snapshot => {
                const data = snapshot.data();
                if (!isRentalActiveOrPending(String(data.status || ''))) return false;
                const rental = {
                    productType: data.productType === 'combo' ? 'combo' as const : 'single' as const,
                    productId: String(data.productId || ''),
                    quantity: Number(data.quantity) || 0,
                    ...(typeof data.selectedWheelSize === 'string' ? { selectedWheelSize: data.selectedWheelSize } : {}),
                    comboDemandSnapshot: data.comboDemandSnapshot,
                    ...(Array.isArray(data.componentSelections) ? { componentSelections: data.componentSelections } : {}),
                };
                return getRentalInventoryDemands(rental, currentInventory, combos)
                    .some(demand => demand.itemId === id && removalSizes.includes(String(demand.wheelSize || '')));
            });
            if (activeRental) {
                const rentalData = activeRental.data();
                const wheelSize = getRentalInventoryDemands({
                    productType: rentalData.productType === 'combo' ? 'combo' : 'single',
                    productId: String(rentalData.productId || ''), quantity: Number(rentalData.quantity) || 0,
                    ...(typeof rentalData.selectedWheelSize === 'string' ? { selectedWheelSize: rentalData.selectedWheelSize } : {}),
                    comboDemandSnapshot: rentalData.comboDemandSnapshot,
                    ...(Array.isArray(rentalData.componentSelections) ? { componentSelections: rentalData.componentSelections } : {}),
                }, currentInventory, combos).find(demand => demand.itemId === id && removalSizes.includes(String(demand.wheelSize || '')))?.wheelSize;
                throw new Error(`No puedes eliminar el aro ${wheelSize || ''}: tiene una reserva o alquiler activo (${String(rentalData.reservationCode || activeRental.id)}).`);
            }
            const activeSlot = busySlotSnapshot.docs.find(slot => removalSizes.includes(String(slot.get('wheelSize') || ''))
                && ['pending', 'Pendiente', 'confirmed', 'Confirmado', 'delivered', 'Entregado'].includes(String(slot.get('status') || '')));
            if (activeSlot) throw new Error(`No puedes eliminar el aro ${String(activeSlot.get('wheelSize'))}: todavía tiene un turno de alquiler activo.`);
        }
        const transactionResult = await runTransaction(db, async (transaction) => {
            const snapshot = await transaction.get(itemRef);
            if (!snapshot.exists()) throw new Error('El producto ya no existe en el inventario.');
            const current = snapshot.data() as InventoryItem;
            const removalLockSnapshots = await Promise.all(removalLocks.map(lock => transaction.get(lock.ref)));
            const changedLock = removalLocks.find((lock, index) => (Number(removalLockSnapshots[index].data()?.revision) || 0) !== lock.revision);
            if (changedLock) throw new InventoryDraftConflictError([
                { field: 'remove', wheelSize: changedLock.size, openedValue: 'sin cambio de reserva', currentValue: 'la actividad de alquiler cambió', attemptedValue: 'eliminar aro' },
            ], current as unknown as Record<string, unknown>);
            let patch: Partial<InventoryItem> = { ...updates };
            let removedWheelSizes: string[] = [];
            let conflicts: WheelSizeDraftConflict[] = [];
            if (expected) {
                const reconciliation = reconcileInventoryDraftPatch(expected, current, patch);
                conflicts = reconciliation.conflicts;
                patch = reconciliation.patch as Partial<InventoryItem>;
                removedWheelSizes = reconciliation.removedWheelSizes;
            }
            const disablesWheelStock = current.hasWheelSizes && patch.hasWheelSizes === false;
            const removedResources = disablesWheelStock
                ? (current.wheelSizes || []).map(wheel => wheel.size)
                : removedWheelSizes;
            if (removedResources.length > 0 || disablesWheelStock) {
                const hasUnits = (current.wheelSizes || []).some(wheel => removedResources.includes(wheel.size)
                    && (Number(wheel.stock) > 0 || Number(wheel.maintenanceStock) > 0));
                if (hasUnits) throw new Error('No puedes eliminar un aro que todavía tiene unidades disponibles o en mantenimiento.');
            }
            // Maintenance counts can only move through the workshop callables.
            delete patch.maintenanceStock;
            if (patch.wheelSizes) {
                const validationError = patch.wheelSizes.some(wheel => !Number.isInteger(Number(wheel.stock)) || Number(wheel.stock) < 0)
                    ? 'El stock de cada aro debe ser un número entero igual o mayor que cero.' : '';
                if (validationError) throw new Error(validationError);
                // Reconciliation already starts from the latest server array; reassert protected counts here.
                patch.wheelSizes = patch.wheelSizes.map(wheel => {
                    const existing = current.wheelSizes?.find(entry => entry.size === wheel.size);
                    return { ...wheel, ...(existing?.maintenanceStock !== undefined ? { maintenanceStock: existing.maintenanceStock } : { maintenanceStock: 0 }) };
                });
            }
            const nextItem = { ...current, ...patch };
            const nextWheels = (patch.wheelSizes || []).map(({ size, stock }) => ({ size, stock })).sort((a, b) => a.size.localeCompare(b.size));
            const currentWheels = (current.wheelSizes || []).map(({ size, stock }) => ({ size, stock })).sort((a, b) => a.size.localeCompare(b.size));
            const stockChanged = (patch.stock !== undefined && Number(patch.stock) !== Number(current.stock))
                || Boolean(patch.wheelSizes && JSON.stringify(nextWheels) !== JSON.stringify(currentWheels));
            if (Object.keys(patch).length > 0) transaction.update(itemRef, patch);
            if (stockChanged) transaction.set(auditRef, {
                itemId: id,
                store: patch.store || current.store || (adminStoreScope === 'all' ? 'principal' : adminStoreScope),
                actorUid: auth.currentUser?.uid || '',
                action: 'stock_adjustment',
                before: current.hasWheelSizes
                    ? { wheelSizes: (current.wheelSizes || []).map(({ size, stock, maintenanceStock }) => ({ size, stock, maintenanceStock: Number(maintenanceStock) || 0 })) }
                    : { stock: Number(current.stock) || 0, maintenanceStock: Number(current.maintenanceStock) || 0 },
                after: nextItem.hasWheelSizes
                    ? { wheelSizes: (nextItem.wheelSizes || []).map(({ size, stock, maintenanceStock }) => ({ size, stock, maintenanceStock: Number(maintenanceStock) || 0 })) }
                    : { stock: Number(nextItem.stock) || 0, maintenanceStock: Number(current.maintenanceStock) || 0 },
                createdAt: serverTimestamp(),
            });
            return {
                conflicts,
                currentItem: { ...current, ...patch } as unknown as Record<string, unknown>,
            };
        });
        if (transactionResult.conflicts.length > 0) {
            throw new InventoryDraftConflictError(transactionResult.conflicts, transactionResult.currentItem);
        }
    };
    const getInventoryItem = async (id: string): Promise<InventoryItem | null> => {
        const snapshot = await getDoc(doc(db, 'inventory', id));
        return snapshot.exists() ? ({ id: snapshot.id, ...snapshot.data() } as InventoryItem) : null;
    };
    const adjustInventoryStock = (id: string, delta: number, wheelSize?: string) => adjustInventoryStockBackend(id, delta, wheelSize);
    const deleteInventoryItem = async (id: string) => {
        await deleteDoc(doc(db, 'inventory', id));
    };

    const addEvent = async (event: EventItem) => {
        await setDoc(doc(db, 'events', event.id), event);
    };
    const updateEvent = async (id: string, updates: Partial<EventItem>) => {
        await updateDoc(doc(db, 'events', id), updates);
    };
    const deleteEvent = async (id: string) => {
        await deleteDoc(doc(db, 'events', id));
    };

    const saveLocalRoutes = (updater: (current: CyclingRoute[]) => CyclingRoute[]) => {
        setLocalRoutes(current => {
            const next = updater(current);
            localStorage.setItem(LOCAL_ROUTES_KEY, JSON.stringify(next));
            window.setTimeout(() => window.dispatchEvent(new Event('briz_local_routes_updated')), 0);
            return next;
        });
    };

    const addRoute = async (route: CyclingRoute) => {
        try {
            await setDoc(doc(db, 'routes', route.id), route);
            saveLocalRoutes(current => current.filter(r => r.id !== route.id));
        } catch (error) {
            console.warn('Firestore routes write failed; saving route locally:', error);
            saveLocalRoutes(current => [...current.filter(r => r.id !== route.id), route]);
        }
    };
    const updateRoute = async (id: string, updates: Partial<CyclingRoute>) => {
        const existing = mergeRoutes(routes, localRoutes).find(route => route.id === id);
        try {
            await updateDoc(doc(db, 'routes', id), updates);
            saveLocalRoutes(current => current.filter(r => r.id !== id));
        } catch (error) {
            console.warn('Firestore routes update failed; saving route locally:', error);
            if (existing) {
                saveLocalRoutes(current => [
                    ...current.filter(r => r.id !== id),
                    { ...existing, ...updates, id }
                ]);
            }
        }
    };
    const deleteRoute = async (id: string) => {
        try {
            await deleteDoc(doc(db, 'routes', id));
        } catch (error) {
            console.warn('Firestore routes delete failed; deleting local fallback only:', error);
        }
        saveLocalRoutes(current => current.filter(r => r.id !== id));
    };

    const addBikeCategory = async (cat: string) => {
        const trimmed = await addInventoryCategory(db, 'bike_categories', cat);
        setBikeCategories(current => current.some(value => value.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase()) ? current : [...current, trimmed]);
    };
    const addAccessoryCategory = async (cat: string) => {
        const trimmed = await addInventoryCategory(db, 'accessory_categories', cat);
        setAccessoryCategories(current => current.some(value => value.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase()) ? current : [...current, trimmed]);
    };
    const renameCategoryTranslation = async (oldCategory: string, newCategory: string) => {
        const ref = doc(db, 'settings', 'bike_categories');
        let next: Record<string, string> = {};
        await runTransaction(db, async transaction => {
            const snapshot = await transaction.get(ref);
            const saved = snapshot.exists() ? snapshot.data().translations : {};
            const translations = saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } as Record<string, string> : {};
            if (translations[oldCategory] && !translations[newCategory]) translations[newCategory] = translations[oldCategory];
            delete translations[oldCategory];
            next = translations;
            transaction.set(ref, { translations }, { merge: true });
        });
        setCategoryTranslations(next);
    };
    const deleteBikeCategory = async (cat: string) => {
        const updated = bikeCategories.filter(c => c !== cat);
        await setDoc(doc(db, 'settings', 'bike_categories'), { categories: updated }, { merge: true });
    };
    const updateBikeCategory = async (oldCat: string, newCat: string) => {
        const trimmedOld = oldCat.trim();
        const trimmedNew = newCat.trim();
        if (!trimmedNew || trimmedOld === trimmedNew) return;

        const updated = bikeCategories.map(c => c === trimmedOld ? trimmedNew : c);
        await setDoc(doc(db, 'settings', 'bike_categories'), { categories: updated }, { merge: true });
        await renameCategoryTranslation(trimmedOld, trimmedNew);

        const itemsToUpdate = inventory.filter(i => i.category === trimmedOld);
        for (const item of itemsToUpdate) {
            await updateInventoryItem(item.id, { category: trimmedNew });
        }

        const combosToUpdate = combos.filter(c => c.category === trimmedOld);
        for (const combo of combosToUpdate) {
            await updateCombo(combo.id, { category: trimmedNew });
        }
    };
    const reorderBikeCategories = async (nextCategories: string[]) => {
        await setDoc(doc(db, 'settings', 'bike_categories'), { categories: nextCategories }, { merge: true });
        setBikeCategories(nextCategories);
    };

    const addShopCategory = async (cat: string) => {
        const trimmed = await addInventoryCategory(db, 'shop_categories', cat);
        setShopCategories(current => current.some(value => value.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase()) ? current : [...current, trimmed]);
    };
    const deleteShopCategory = async (cat: string) => {
        const updated = shopCategories.filter(c => c !== cat);
        await setDoc(doc(db, 'settings', 'shop_categories'), { categories: updated }, { merge: true });
        setShopCategories(updated);
    };
    const updateShopCategory = async (oldCat: string, newCat: string) => {
        const trimmedOld = oldCat.trim();
        const trimmedNew = newCat.trim();
        if (!trimmedNew || trimmedOld === trimmedNew) return;

        const updated = shopCategories.map(c => c === trimmedOld ? trimmedNew : c);
        await setDoc(doc(db, 'settings', 'shop_categories'), { categories: updated }, { merge: true });
        await renameCategoryTranslation(trimmedOld, trimmedNew);
        setShopCategories(updated);

        const itemsToUpdate = inventory.filter(i => i.category === trimmedOld);
        for (const item of itemsToUpdate) {
            await updateInventoryItem(item.id, { category: trimmedNew });
        }

        const combosToUpdate = combos.filter(c => c.category === trimmedOld);
        for (const combo of combosToUpdate) {
            await updateCombo(combo.id, { category: trimmedNew });
        }
    };
    const reorderShopCategories = async (nextCategories: string[]) => {
        await setDoc(doc(db, 'settings', 'shop_categories'), { categories: nextCategories }, { merge: true });
        setShopCategories(nextCategories);
    };

    const updateCategoryTranslation = async (category: string, englishTranslation: string) => {
        const key = category.trim();
        if (!key) return;
        const value = englishTranslation.trim();
        const translationRef = doc(db, 'settings', 'bike_categories');
        await runTransaction(db, async transaction => {
            const snapshot = await transaction.get(translationRef);
            const saved = snapshot.exists() ? snapshot.data().translations : {};
            const categories = saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {};
            if (value) categories[key] = value;
            else delete categories[key];
            transaction.set(translationRef, { translations: categories }, { merge: true });
        });
        setCategoryTranslations(current => value
            ? { ...current, [key]: value }
            : Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)));
    };

    const addCombo = async (combo: ComboProduct, acknowledgeUnusual = false) => {
        await saveComboComposition({ id: combo.id, patch: combo, expected: {}, create: true, acknowledgeUnusual });
    };
    const updateCombo = async (id: string, updates: Partial<ComboProduct>, expected?: Partial<ComboProduct>, acknowledgeUnusual = false) => {
        if (['components', 'active', 'availableForRental', 'store'].some(key => Object.hasOwn(updates, key))) {
            await saveComboComposition({ id, patch: updates, expected: expected || {}, acknowledgeUnusual });
            return;
        }
        const comboRef = doc(db, 'combos', id);
        await runTransaction(db, async transaction => {
            const snapshot = await transaction.get(comboRef);
            if (!snapshot.exists()) throw new Error('El combinado ya no existe.');
            if (expected) {
                const conflicts = findInventoryDraftConflicts(expected, snapshot.data() as ComboProduct, updates);
                if (conflicts.length > 0) {
                    throw new Error(`Este combinado cambió mientras lo editabas (${conflicts.join(', ')}). Cierra el editor, vuelve a abrirlo y revisa los cambios.`);
                }
            }
            transaction.update(comboRef, updates);
        });
    };
    const deleteCombo = async (id: string) => {
        const existing = combos.find(combo => combo.id === id);
        if (!existing) throw new Error('El combinado ya no existe.');
        await updateCombo(id, { active: false, availableForRental: false, availableForSale: false }, existing);
    };

    /** Server callable validates role, interval and inventory and commits group-wide confirmation. */
    const confirmRentalGroup = async (ids: string[], _actor?: string): Promise<{ ok: boolean; error?: string }> => {
        void _actor;
        try { await runAdminRentalAction('confirm', ids); return { ok: true }; }
        catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Error al confirmar el grupo.' }; }
    };
    const confirmRental = async (id: string, actor?: string): Promise<boolean> => {
        const res = await confirmRentalGroup([id], actor);
        return res.ok;
    };

    const deliverRentalGroup = async (ids: string[], _actor?: string) => {
        void _actor;
        await runAdminRentalAction('deliver', ids);
    };
    /**
     * Atomic helper to restore stock and transition status for a group of rentals
     * (used by both cancelRentalGroup and returnRentalGroup).
     */
    const restoreStockAndTransitionGroup = async (
        ids: string[], targetStatus: 'cancelled' | 'returned', _actor?: string, returnOptions?: ReturnRentalOptions
    ) => {
        void _actor;
        await runAdminRentalAction(targetStatus === 'cancelled' ? 'cancel' : 'return', ids, {
            damagedUnits: returnOptions?.damagedUnits || 0,
            conditionNotes: returnOptions?.conditionNotes,
        });
    };
    const cancelRentalGroup = async (ids: string[], actor?: string) => {
        await restoreStockAndTransitionGroup(ids, 'cancelled', actor);
    };

    const cancelRental = async (id: string, actor?: string) => {
        await restoreStockAndTransitionGroup([id], 'cancelled', actor);
    };

    const returnRentalGroup = async (ids: string[], actor?: string, options?: ReturnRentalOptions) => {
        await restoreStockAndTransitionGroup(ids, 'returned', actor, options);
    };

    const returnRental = async (id: string, actor?: string, options?: ReturnRentalOptions) => {
        await restoreStockAndTransitionGroup([id], 'returned', actor, options);
    };

    const recordRentalPaymentMovement = (input: RecordRentalPaymentMovementInput) => recordRentalPaymentBackend(input);
    const updateRental = async (id: string, updates: Partial<Rental>, _actor?: string) => {
        void _actor;
        const current = rentals.find((rental) => rental.id === id);
        if (!current) throw new Error('No se encontró el alquiler que deseas editar.');
        const groupCode = current.reservationCode || current.id;
        const group = rentals.filter((rental) => (rental.reservationCode || rental.id) === groupCode);
        await updateRentalGroup({
            reservationCode: groupCode,
            rentalIds: group.map((rental) => rental.id),
            date: updates.date || current.date,
            pickupTime: updates.pickupTime || current.pickupTime || '09:00',
            duration: updates.duration ? String(updates.duration) : String(current.duration),
            deliveryService: updates.deliveryService ?? Boolean(current.deliveryService),
            pickupService: updates.pickupService ?? Boolean(current.pickupService),
            mapsLink: updates.mapsLink ?? current.mapsLink ?? '',
            notes: updates.notes ?? current.notes ?? '',
            items: group.map((rental) => ({
                id: rental.id, productId: rental.id === id ? updates.productId || rental.productId : rental.productId,
                productType: rental.id === id ? updates.productType || rental.productType || 'single' : rental.productType || 'single',
                quantity: rental.id === id ? updates.quantity ?? rental.quantity : rental.quantity,
                selectedWheelSize: rental.id === id ? updates.selectedWheelSize ?? rental.selectedWheelSize : rental.selectedWheelSize,
            })),
        });
    };
    const markRentalExpired = async (id: string, _actor?: string) => {
        void _actor;
        await runAdminRentalAction('expire', [id]);
    };
    const deleteRentalGroup = async (ids: string[]) => {
        await runAdminRentalAction('cancel', ids);
    };

    const deleteRental = async (id: string) => {
        await runAdminRentalAction('cancel', [id]);
    };
    const addSale = async (s: Omit<Sale, 'id' | 'date' | 'status'>) => {
        const id = generateId('sale');
        await setDoc(doc(db, 'sales', id), { ...s, id, status: 'Pendiente', date: new Date().toISOString() });
    };
    const updateSaleStatus = async (id: string, status: Sale['status']) => {
        await updateDoc(doc(db, 'sales', id), { status });
    };
    const deleteSale = async (id: string) => {
        await deleteDoc(doc(db, 'sales', id));
    };

    const addOrUpdateCustomer = async (c: { name: string; phone: string; ci: string }, isPurchase: boolean) => {
        const cleanCi = (c.ci || '').trim();
        const cleanPhone = (c.phone || '').trim();
        const existing = customers.find(cust => (cleanCi && cust.ci === cleanCi) || (cleanPhone && cust.phone === cleanPhone));

        if (existing) {
            const updates = {
                name: c.name || existing.name,
                phone: c.phone || existing.phone,
                ci: c.ci || existing.ci,
                profileStatus: (c.ci || existing.ci) ? 'complete' as const : 'incomplete' as const,
                purchasesCount: (existing.purchasesCount || 0) + (isPurchase ? 1 : 0),
                rentalsCount: (existing.rentalsCount || 0) + (!isPurchase ? 1 : 0),
                lastVisit: new Date().toISOString()
            };
            await updateDoc(doc(db, 'customers', existing.id), updates);
            setCustomers((current) => current.map((customer) => customer.id === existing!.id ? { ...customer, ...updates } : customer));
        } else {
            const id = generateId('cust');
            const newCustomer: Customer = {
                id,
                ...c,
                ...(isAdminSession ? { registrationSource: 'manual' as const, profileStatus: c.ci.trim() ? 'complete' as const : 'incomplete' as const } : {}),
                rentalsCount: isPurchase ? 0 : 1,
                purchasesCount: isPurchase ? 1 : 0,
                firstVisit: new Date().toISOString(),
                lastVisit: new Date().toISOString(),
                notes: '',
                ...(isAdminSession && adminStoreScope !== 'all' ? { store: adminStoreScope } : {}),
            };
            await setDoc(doc(db, 'customers', id), newCustomer);
            setCustomers((current) => [...current, newCustomer]);
        }
    };

    const updateCustomer = async (id: string, c: Partial<Customer>) => {
        if ('password' in c) throw new Error('Las contraseñas se actualizan desde Firebase Authentication.');
        const updates = { ...c, ...(c.ci !== undefined ? { profileStatus: c.ci.trim() ? 'complete' as const : 'incomplete' as const } : {}) };
        await updateDoc(doc(db, 'customers', id), updates);
        setCustomers((current) => current.map((customer) => customer.id === id ? { ...customer, ...updates } : customer));
    };

    const deleteCustomer = async (id: string) => {
        await deleteDoc(doc(db, 'customers', id));
        setCustomers((current) => current.filter((customer) => customer.id !== id));
    };

    const addServiceOrder = async (so: Omit<ServiceOrder, 'id' | 'date'>) => {
        if (isAdminSession) {
            if (so.ownership === 'briz') {
                await createBrizMaintenanceOrder({ ...so, quantity: so.quantity || 1, store: so.store || adminStoreScope });
                return;
            }
            const id = generateId('so');
            await setDoc(doc(db, 'serviceOrders', id), {
                ...so,
                ...(adminStoreScope !== 'all' ? { store: adminStoreScope } : {}),
                id,
                date: new Date().toISOString(),
            });
            return;
        }
        await createServiceOrderBackend(so);
    };
    const updateServiceOrder = async (id: string, so: Partial<ServiceOrder>) => {
        if (serviceOrders.find(order => order.id === id)?.ownership === 'briz') {
            await updateBrizMaintenanceOrder(id, so as unknown as Record<string, unknown>);
            return;
        }
        await updateDoc(doc(db, 'serviceOrders', id), so);
    };
    const deleteServiceOrder = async (id: string) => {
        if (serviceOrders.find(order => order.id === id)?.ownership === 'briz') throw new Error('Las órdenes de mantenimiento de flota no se pueden eliminar para conservar su auditoría.');
        await deleteDoc(doc(db, 'serviceOrders', id));
    };
    const releaseMaintenanceOrder = (id: string) => releaseBrizMaintenanceOrder(id);
    const releaseUnlinkedMaintenanceUnit = (itemId: string, wheelSize: string | undefined, operationId: string) => releaseUnlinkedMaintenanceStockBackend({ itemId, wheelSize, operationId });
    const reconcileMaintenanceDiscrepancy = (itemId: string, reason: string, adminConfirmation: boolean, operationId: string = crypto.randomUUID()) =>
        reconcileInventoryMaintenanceDiscrepancyBackend({ itemId, reason, adminConfirmation, operationId });

    const updateAdminNavigationLinks = async (links: AdminNavigationLink[]) => {
        await setDoc(doc(db, 'settings', 'admin_navigation'), { links });
    };

    const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> => {
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
        });
        try {
            return await Promise.race([promise, timeout]);
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
        }
    };

    const updateRentalSettings = async (updates: Partial<RentalSettings>, qrFile: File | null): Promise<RentalSettings> => {
        let qrCodeUrl: string | undefined;
        if (qrFile) {
            if (!['image/png', 'image/jpeg', 'image/webp'].includes(qrFile.type)) throw new Error('El QR debe ser una imagen JPG, PNG o WebP.');
            if (qrFile.size <= 0 || qrFile.size > 3 * 1024 * 1024) throw new Error('El QR debe pesar como máximo 3 MB.');
            const fileExt = qrFile.type === 'image/png' ? 'png' : qrFile.type === 'image/webp' ? 'webp' : 'jpg';
            const pathRef = storageRef(storage, `settings/payment-qr-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${fileExt}`);
            const result = await withTimeout(uploadBytes(pathRef, qrFile, { contentType: qrFile.type }), 20000, 'La subida del QR tardó demasiado.');
            qrCodeUrl = await withTimeout(getDownloadURL(result.ref), 10000, 'No se pudo obtener el enlace del QR.');
        }
        const patch = { ...updates, ...(qrCodeUrl ? { qrCodeUrl } : {}) };
        try {
            await withTimeout(setDoc(doc(db, 'settings', 'rental_settings'), patch, { merge: true }), 12000, 'La configuración tardó demasiado en guardarse.');
            const current = { ...rentalSettings, ...patch };
            setRentalSettings(existing => ({ ...existing, ...patch }));
            return current;
        } catch (error) {
            console.error('Firestore rental settings save failed:', error);
            throw new Error('No se guardaron los cambios. El QR anterior y la configuración existente se mantienen; verifica permisos y conexión.');
        }
    };

    const updatePublicBusinessConfig = async (updates: PublicBusinessConfigUpdate) => {
        const actorUid = auth.currentUser?.uid;
        if (!actorUid) throw new Error('Tu sesión expiró. Inicia sesión nuevamente.');
        await savePublicBusinessConfig(db, actorUid, updates);
    };

    const resetAllData = async () => {
        const batch = writeBatch(db);
        // Rental history is intentionally excluded from browser-side bulk deletion.
        sales.forEach(s => batch.delete(doc(db, 'sales', s.id)));
        customers.forEach(c => batch.delete(doc(db, 'customers', c.id)));
        serviceOrders.forEach(s => batch.delete(doc(db, 'serviceOrders', s.id)));
        await batch.commit();
    };

    const mergedRoutes = mergeRoutes(routes, localRoutes);

    const value: StoreContextType = {
        adminStoreScope,
        inventory, combos, rentals, rentalPaymentMovements, sales, customers, serviceOrders, isLoaded,
        rentalSettings, rentalSettingsLoaded, rentalSettingsLoadError, updateRentalSettings, publicBusinessConfig, updatePublicBusinessConfig,
        addInventoryItem, updateInventoryItem, getInventoryItem, deleteInventoryItem, adjustInventoryStock,
        addCombo, updateCombo, deleteCombo,
        confirmRental, confirmRentalGroup, deliverRentalGroup,
        cancelRental, cancelRentalGroup, returnRental, returnRentalGroup,
        deleteRental, deleteRentalGroup,
        updateRental, recordRentalPaymentMovement, markRentalExpired,
        addSale, updateSaleStatus, deleteSale,
        addOrUpdateCustomer, updateCustomer, deleteCustomer, verifyCustomerRecovery,
        addServiceOrder, updateServiceOrder, deleteServiceOrder, releaseMaintenanceOrder, releaseUnlinkedMaintenanceUnit, reconcileMaintenanceDiscrepancy,
        getItemStock, getComboAvailability, getComboAvailabilityReport,
        getAvailableStockForInterval, getComboAvailabilityForInterval,
        calculatePrice, resetAllData,
        currentCustomer, loginCustomer, resendCustomerVerification, refreshCustomerVerification, changeCustomerVerificationEmail, completeCustomerProfile, registerCustomer, logoutCustomer, getMyRentalHistory, createRentalGroup,
        routes: mergedRoutes, addRoute, updateRoute, deleteRoute,
        events, addEvent, updateEvent, deleteEvent,
        bikeCategories, addBikeCategory, accessoryCategories, addAccessoryCategory, deleteBikeCategory, updateBikeCategory, reorderBikeCategories,
        shopCategories, addShopCategory, deleteShopCategory, updateShopCategory, reorderShopCategories,
        categoryTranslations, updateCategoryTranslation,
        adminNavigationLinks, updateAdminNavigationLinks
    };

    return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
};

function safeJSON<T>(key: string, fallback: T): T {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
}
