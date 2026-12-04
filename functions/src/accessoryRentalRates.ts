export const individualAccessoryDurations = [1, 2, 3, 4, 8, 24] as const;
export type IndividualRentalRates = Partial<Record<(typeof individualAccessoryDurations)[number], number>>;

type RateSource = { id?: string; individualRentalRates?: IndividualRentalRates };

export function usesIndividualDurationRates(item: RateSource): boolean {
    return item.id === 'acc_remolque_mascotas' || item.individualRentalRates !== undefined;
}

export function exactIndividualRate(item: RateSource, hours: number): number | null {
    const value = item.individualRentalRates?.[hours as keyof IndividualRentalRates];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export const addonDurationFields = {
    1: 'price1Hour', 2: 'price2Hours', 3: 'price3Hours', 4: 'price4Hours', 8: 'price8Hours', 24: 'price24Hours',
    168: 'price1Week', 720: 'price1Month',
} as const;

export function exactAddonDurationRate(item: Partial<Record<(typeof addonDurationFields)[keyof typeof addonDurationFields], number>>, hours: number): number | null {
    const field = addonDurationFields[hours as keyof typeof addonDurationFields];
    const value = field && item[field];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
