import { exactAddonDurationRate, exactIndividualRate, usesIndividualDurationRates, type IndividualRentalRates } from './accessoryRentalRates';
export interface CatalogItem {
    id: string;
    itemType?: 'bike' | 'accessory';
    name: string;
    active: boolean;
    availableForRental: boolean;
    availableAsRentalAddon?: boolean;
    availableForSale?: boolean;
    rentalCatalog?: boolean;
    excludeFromRentalAddons?: boolean;
    rentalAddonFree?: boolean;
    hasWheelSizes?: boolean;
    wheelSizes?: Array<{ size: string; stock: number; maintenanceStock?: number }>;
    stock?: number;
    maintenanceStock?: number;
    pricePerHour?: number;
    priceFrom5thHour?: number;
    pricePerDay?: number;
    pricePerWeek?: number;
    pricePerMonth?: number;
    price1Hour?: number;
    price2Hours?: number;
    price3Hours?: number;
    price4Hours?: number;
    price8Hours?: number;
    price24Hours?: number;
    price1Week?: number;
    price1Month?: number;
    addonFlatPrice?: number;
    individualRentalRates?: IndividualRentalRates;
    individualRentalPrice?: number;
    addonPricingMode?: 'flat' | 'hourly' | 'duration';
    category?: string;
    store?: string;
}

export interface Combo {
    id: string;
    name: string;
    category?: string;
    active: boolean;
    availableForRental: boolean;
    components: Array<{ inventoryItemId: string; quantity: number; requiresWheelSize: boolean }>;
    pricePerHour?: number;
    priceFrom5thHour?: number;
    pricePerDay?: number;
    pricePerWeek?: number;
    pricePerMonth?: number;
    price1Hour?: number;
    price2Hours?: number;
    price3Hours?: number;
    price4Hours?: number;
    price8Hours?: number;
    price24Hours?: number;
    price1Week?: number;
    price1Month?: number;
    store?: string;
}

/** Explicit catalog classification wins; legacy inventory without it is inferred conservatively. */
export function isEligibleRentalAddon(item: CatalogItem, combos: Combo[] = []): boolean {
    if (item.active !== true || item.itemType !== 'accessory' || item.excludeFromRentalAddons === true) return false;
    if (item.rentalCatalog !== undefined) return item.rentalCatalog === true;
    if (item.availableForRental === true || item.availableAsRentalAddon === true) return true;
    if (combos.some((combo) => combo.active === true && combo.availableForRental === true
        && combo.components.some((component) => component.inventoryItemId === item.id))) return true;
    return item.availableForSale === false;
}

export function hasConfiguredRentalAddonPrice(item: CatalogItem): boolean {
    if (item.rentalAddonFree === true) return true;
    return [item.addonFlatPrice, item.price1Hour, item.price2Hours, item.price3Hours, item.price4Hours,
        item.price8Hours, item.price24Hours, item.price1Week, item.price1Month, item.pricePerHour,
        item.priceFrom5thHour, item.pricePerDay, item.pricePerWeek, item.pricePerMonth]
        .some((value) => Number.isFinite(Number(value)) && Number(value) > 0);
}

export interface Demand {
    itemId: string;
    wheelSize?: string;
    quantity: number;
}

export interface ComboDemandSnapshot {
    productId: string;
    version: 1;
    capturedAt: string;
    units: Demand[];
}

export interface RentalLike {
    comboDemandSnapshot?: ComboDemandSnapshot;
    productType: 'single' | 'combo';
    productId: string;
    quantity: number;
    selectedWheelSize?: string;
    componentSelections?: Array<{ inventoryItemId: string; wheelSize?: string }>;
    selectedAccessories?: Array<{ itemId: string; quantity: number }>;
    status: string;
    date: string;
    pickupTime?: string;
    endTime?: string;
    duration: string | number;
    startTimestamp?: number;
    endTimestamp?: number;
    freeTimeMode?: boolean;
}

export interface RentalWindow {
    startMs: number;
    endMs: number;
}

export function parseDurationHours(duration: string | number): number {
    if (typeof duration === 'number') return Math.max(1, duration);
    const value = duration.toLowerCase().trim();
    const count = Math.max(1, Number(value.match(/\d+/)?.[0] || 1));
    if (value.includes('month') || value.includes('mes')) return count * 720;
    if (value.includes('week') || value.includes('semana')) return count * 168;
    if (value.includes('medio día') || value.includes('medio dia') || value.includes('half day')) return 4;
    if (value.includes('24 hora') || value.includes('24 hour') || value.includes('full day') || value.includes('día completo') || value.includes('dia completo')) return 24;
    if (value.includes('day') || value.includes('día') || value.includes('dia')) return count * 24;
    return count;
}

export function calculatePrice(pricing: CatalogItem | Combo | undefined, duration: string, quantity: number): number {
    if (!pricing || !Number.isInteger(quantity) || quantity < 1) return 0;
    const pHr = Math.max(0, Number(pricing.pricePerHour || 0));
    const pFrom5th = Math.max(0, Number(pricing.priceFrom5thHour || 0));
    const pDay = Math.max(0, Number(pricing.pricePerDay || 0));
    const pWeek = Math.max(0, Number(pricing.price1Week || pricing.pricePerWeek || 0));
    const pMonth = Math.max(0, Number(pricing.price1Month || pricing.pricePerMonth || 0));
    const p1 = Math.max(0, Number(pricing.price1Hour || 0)) || pHr;
    const p2 = Math.max(0, Number(pricing.price2Hours || 0)) || 2 * pHr;
    const p3 = Math.max(0, Number(pricing.price3Hours || 0)) || 3 * pHr;
    const p4 = Math.max(0, Number(pricing.price4Hours || 0)) || 4 * pHr;
    const p24 = Math.max(0, Number(pricing.price24Hours || 0)) || pDay || p4 + 4 * pFrom5th || p1 * 5;
    const p8 = Math.max(0, Number(pricing.price8Hours || 0)) || p24;
    const normalized = duration.toLowerCase().trim();
    const count = Math.max(1, Number(normalized.match(/\d+/)?.[0] || 1));
    let unit = 0;
    if (normalized.includes('month') || normalized.includes('mes')) unit = (pMonth || p24 * 30) * count;
    else if (normalized.includes('week') || normalized.includes('semana')) unit = (pWeek || p24 * 7) * count;
    else if (normalized.includes('24 hora') || normalized.includes('24 hour') || normalized.includes('full day') || normalized.includes('día completo') || normalized.includes('dia completo')) unit = p24;
    else if (normalized.includes('medio día') || normalized.includes('medio dia') || normalized.includes('half day')) unit = p4;
    else if (normalized.includes('day') || normalized.includes('día') || normalized.includes('dia')) unit = count === 7 && pWeek ? pWeek : count === 30 && pMonth ? pMonth : p24 * count;
    else if (count === 1) unit = p1;
    else if (count === 2) unit = p2;
    else if (count === 3) unit = p3;
    else if (count === 4) unit = p4;
    else if (count === 8) unit = p8;
    else if (count <= 24) unit = p24;
    else unit = p24 * Math.ceil(count / 24);
    return Number.isFinite(unit) && unit >= 0 ? unit * quantity : 0;
}

export const DEFAULT_INDIVIDUAL_ACCESSORY_PRICE = 20;

export interface AccessoryPricingContext {
    modality?: 'individual' | 'addon';
    isUrbanBike?: boolean;
    comboHasBasket?: boolean;
}

export function isAccessoryDurationAllowedForIndividual(duration: string | number): boolean {
    const d = (typeof duration === 'number' ? `${duration} horas` : duration || '').toLowerCase().trim();
    if (!d) return true;
    if (d.includes('mes') || d.includes('month') || d.includes('semana') || d.includes('week')) {
        return false;
    }
    const hours = parseDurationHours(duration);
    return hours <= 24;
}

export function calculateIndividualAccessoryPrice(item: CatalogItem, duration: string, quantity: number): number {
    if (!Number.isInteger(quantity) || quantity < 1) return 0;
    if (!isAccessoryDurationAllowedForIndividual(duration)) {
        throw new Error('El alquiler individual de accesorios no admite modalidad semanal ni mensual (máximo 24 horas).');
    }
    if (usesIndividualDurationRates(item)) {
        const configuredRate = exactIndividualRate(item, parseDurationHours(duration));
        if (configuredRate === null) throw new Error('Tarifa individual pendiente de configurar para esta duración.');
        return configuredRate * quantity;
    }
    const rate = typeof item.individualRentalPrice === 'number' && item.individualRentalPrice > 0
        ? item.individualRentalPrice
        : DEFAULT_INDIVIDUAL_ACCESSORY_PRICE;
    return rate * quantity;
}

export function accessoryUnitPrice(item: CatalogItem, duration: string, context?: AccessoryPricingContext): number {
    if (item.rentalAddonFree === true) return 0;

    const isBasket = Boolean(
        item.id?.includes('canasta') ||
        item.category?.toLowerCase().includes('canasta') ||
        item.name?.toLowerCase().includes('canasta')
    );

    // Basket deduplication: if combo already has basket, don't charge addon basket twice
    if (isBasket && context?.comboHasBasket) {
        return 0;
    }

    // Special rate for basket with urban bike: Bs 5/hour
    if (isBasket && context?.isUrbanBike) {
        const hours = Math.min(24, Math.max(1, parseDurationHours(duration)));
        const hourlyRate = typeof item.pricePerHour === 'number' && item.pricePerHour > 0 ? item.pricePerHour : 5;
        return hourlyRate * hours;
    }

    if (item.addonPricingMode === 'duration') {
        const rate = exactAddonDurationRate(item, parseDurationHours(duration));
        if (rate === null) throw new Error('Tarifa de complemento pendiente de configurar.');
        return rate;
    }
    if (item.addonPricingMode === 'hourly') {
        if (usesIndividualDurationRates(item) && !(typeof item.pricePerHour === 'number' && Number.isFinite(item.pricePerHour) && item.pricePerHour > 0)) {
            throw new Error('Tarifa por hora del complemento pendiente de configurar.');
        }
        const hours = parseDurationHours(duration);
        const hourlyRate = typeof item.pricePerHour === 'number' && item.pricePerHour > 0
            ? item.pricePerHour
            : (typeof item.addonFlatPrice === 'number' && item.addonFlatPrice > 0 ? item.addonFlatPrice : 5);
        return hourlyRate * Math.max(1, hours);
    }

    if (typeof item.addonFlatPrice === 'number' && item.addonFlatPrice > 0) return item.addonFlatPrice;
    if (usesIndividualDurationRates(item) && item.addonPricingMode === 'flat') throw new Error('Tarifa fija del complemento pendiente de configurar.');

    const hasExplicitTier = [item.price1Hour, item.price2Hours, item.price3Hours, item.price4Hours,
        item.price8Hours, item.price24Hours, item.price1Week, item.price1Month]
        .some(value => typeof value === 'number' && value > 0);
    if (hasExplicitTier) {
        const configuredPrice = calculatePrice(item, duration, 1);
        if (configuredPrice > 0) return configuredPrice;
    }

    // Default known supplements
    if (item.id === 'acc_casco_adulto' || item.id === 'acc_casco_nino' || item.id === 'acc_portacelular' || item.id === 'acc_linterna_bocina' || item.id === 'acc_candado_seguridad') {
        return 10;
    }
    if (isBasket) {
        const hours = Math.min(24, Math.max(1, parseDurationHours(duration)));
        return 5 * hours;
    }

    if (!hasConfiguredRentalAddonPrice(item)) throw new Error('Este accesorio necesita una tarifa de alquiler o estar marcado expresamente como gratuito.');
    const price = calculatePrice(item, duration, 1);
    if (price <= 0) throw new Error('Configura una tarifa para la duración seleccionada o marca el accesorio como gratuito.');
    return price;
}

export function calculateAccessoryAddonPrice(item: CatalogItem, duration: string, quantity: number, context?: AccessoryPricingContext): number {
    if (!Number.isInteger(quantity) || quantity < 1) return 0;
    const unit = accessoryUnitPrice(item, duration, context);
    return unit * quantity;
}

export function parseDateTime(date: string, time: string): number {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
        throw new Error('Fecha u hora inválida.');
    }
    const timestamp = Date.parse(`${date}T${time}:00-04:00`);
    if (!Number.isFinite(timestamp)) throw new Error('Fecha u hora inválida.');
    return timestamp;
}

export function getRentalWindow(rental: RentalLike): RentalWindow {
    if (typeof rental.startTimestamp === 'number' && typeof rental.endTimestamp === 'number') {
        return { startMs: rental.startTimestamp, endMs: rental.endTimestamp };
    }
    const startMs = parseDateTime(rental.date, rental.pickupTime || '09:00');
    let endMs = startMs + parseDurationHours(rental.duration) * 3_600_000;
    if (rental.endTime && parseDurationHours(rental.duration) < 24) {
        const candidate = parseDateTime(rental.date, rental.endTime);
        if (candidate > startMs) endMs = candidate;
    }
    return { startMs, endMs };
}

export function findComboComponentItem(
    componentId: string,
    inventory: CatalogItem[],
    targetStore?: string
): { item?: CatalogItem; isAliasMatch: boolean; storeMismatch?: boolean; mismatchedStore?: string } {
    const exact = inventory.find(i => i.id === componentId);
    if (exact) {
        if (targetStore && exact.store && targetStore !== 'all' && exact.store !== 'all' && exact.store !== targetStore) {
            return { item: exact, isAliasMatch: false, storeMismatch: true, mismatchedStore: exact.store };
        }
        return { item: exact, isAliasMatch: false };
    }

    const lowerId = componentId.toLowerCase();
    const expectedType: 'bike' | 'accessory' | undefined = lowerId.startsWith('bike_')
        ? 'bike'
        : lowerId.startsWith('acc_')
            ? 'accessory'
            : undefined;

    const norm = lowerId.replace(/^(bike_|acc_|inv_)/, '').replace(/_/g, ' ').trim();
    if (norm && norm.length >= 3) {
        // 1. Try exact normalized name match (respecting expected type if known)
        const exactMatches = inventory.filter(i => {
            if (!i.active) return false;
            if (expectedType && i.itemType && i.itemType !== expectedType) return false;
            return i.name.toLowerCase().trim() === norm;
        });
        if (exactMatches.length === 1) {
            const candidate = exactMatches[0];
            if (targetStore && candidate.store && targetStore !== 'all' && candidate.store !== 'all' && candidate.store !== targetStore) {
                return { item: candidate, isAliasMatch: true, storeMismatch: true, mismatchedStore: candidate.store };
            }
            return { item: candidate, isAliasMatch: true };
        }

        // 2. Try substring match, but strictly reject generic words and ambiguous multiple matches
        const genericWords = new Set(['bike', 'bici', 'bicicleta', 'acc', 'accesorio', 'combo', 'item']);
        if (!genericWords.has(norm)) {
            const partialMatches = inventory.filter(i => {
                if (!i.active) return false;
                if (expectedType && i.itemType && i.itemType !== expectedType) return false;
                return i.name.toLowerCase().includes(norm);
            });
            // Strictly require exactly 1 unique match to prevent ambiguous substitutions
            if (partialMatches.length === 1) {
                const candidate = partialMatches[0];
                if (targetStore && candidate.store && targetStore !== 'all' && candidate.store !== 'all' && candidate.store !== targetStore) {
                    return { item: candidate, isAliasMatch: true, storeMismatch: true, mismatchedStore: candidate.store };
                }
                return { item: candidate, isAliasMatch: true };
            }
        }
    }
    return { item: undefined, isAliasMatch: false };
}

export function resizeComboDemand(snapshot: ComboDemandSnapshot, previousQuantity: number, quantity: number): Demand[] {
    if (snapshot.version !== 1 || !Array.isArray(snapshot.units) || !snapshot.units.length
        || !Number.isSafeInteger(previousQuantity) || previousQuantity < 1
        || !Number.isSafeInteger(quantity) || quantity < 1) {
        throw new Error('La composición registrada del combinado requiere revisión.');
    }
    const componentIds = new Set<string>();
    return snapshot.units.map(unit => {
        const perCombo = unit.quantity / previousQuantity;
        const total = perCombo * quantity;
        if (typeof unit.itemId !== 'string' || !unit.itemId || componentIds.has(unit.itemId)
            || !Number.isSafeInteger(perCombo) || perCombo < 1 || !Number.isSafeInteger(total)
            || (unit.wheelSize !== undefined && (typeof unit.wheelSize !== 'string' || !unit.wheelSize))) {
            throw new Error('La composición registrada del combinado requiere revisión.');
        }
        componentIds.add(unit.itemId);
        return { ...unit, quantity: total };
    });
}

export function rentalDemands(rental: Pick<RentalLike, 'productType' | 'productId' | 'quantity' | 'selectedWheelSize' | 'componentSelections' | 'selectedAccessories' | 'comboDemandSnapshot'>, inventory: CatalogItem[], combos: Combo[]): Demand[] {
    if (typeof rental.productId !== 'string' || !rental.productId || rental.productId.startsWith('srv_')) return [];
    const qty = Math.floor(Number(rental.quantity));
    if (!Number.isFinite(qty) || qty <= 0) return [];
    const result: Demand[] = [];
    if (rental.productType === 'single') {
        const item = inventory.find(candidate => candidate.id === rental.productId);
        const wheelSize = item?.hasWheelSizes ? rental.selectedWheelSize || item.wheelSizes?.[0]?.size : undefined;
        result.push({ itemId: rental.productId, ...(wheelSize ? { wheelSize } : {}), quantity: qty });
    } else if (rental.comboDemandSnapshot) {
        if (rental.comboDemandSnapshot.productId !== rental.productId) {
            throw new Error('El combinado no coincide con la composición registrada.');
        }
        result.push(...resizeComboDemand(rental.comboDemandSnapshot, qty, qty));
    } else {
        const combo = combos.find(candidate => candidate.id === rental.productId);
        if (!combo) return [];
        for (const component of combo.components) {
            const { item, storeMismatch } = findComboComponentItem(component.inventoryItemId, inventory, combo.store);
            if (!item || storeMismatch) continue;
            const selected = rental.componentSelections?.find(candidate => candidate.inventoryItemId === component.inventoryItemId)?.wheelSize;
            const wheelSize = item.hasWheelSizes
                ? selected || (combo.components.length === 1 ? rental.selectedWheelSize : undefined) || item.wheelSizes?.[0]?.size
                : undefined;
            result.push({ itemId: item.id, ...(wheelSize ? { wheelSize } : {}), quantity: component.quantity * qty });
        }
    }
    for (const accessory of rental.selectedAccessories || []) {
        if (accessory.quantity > 0) result.push({ itemId: accessory.itemId, quantity: accessory.quantity });
    }
    return aggregateDemands(result);
}

export function aggregateDemands(demands: Demand[]): Demand[] {
    const aggregated = new Map<string, Demand>();
    for (const demand of demands) {
        const key = `${demand.itemId}:${demand.wheelSize || ''}`;
        const prior = aggregated.get(key);
        if (prior) prior.quantity += demand.quantity;
        else aggregated.set(key, { ...demand });
    }
    return [...aggregated.values()];
}

export function isHolding(status: string): boolean {
    return ['confirmed', 'Confirmado', 'delivered', 'Entregado'].includes(status);
}

export function isBlocking(status: string): boolean {
    return isHolding(status) || ['pending', 'Pendiente'].includes(status);
}

export function isInsideDeliveryZone(lat: number, lng: number): boolean {
    return Number.isFinite(lat) && Number.isFinite(lng)
        && lat >= -17.413 && lat <= -17.345
        && lng >= -66.182 && lng <= -66.071;
}

export function shippingFee(bikes: number): number {
    if (bikes <= 0) return 0;
    if (bikes === 1) return 30;
    if (bikes === 2) return 45;
    if (bikes === 3) return 55;
    if (bikes === 4) return 65;
    return 65 + (bikes - 4) * 10;
}
