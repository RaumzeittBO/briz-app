/** Split one priced line into individually addressable bikes without changing its total. */
export function splitBikeRentalLine<T extends { quantity: number; total: number }>(
    line: T,
): Array<T & { unitNumber?: number }> {
    if (line.quantity === 1) return [line];
    const cents = Math.round(line.total * 100);
    const base = Math.floor(cents / line.quantity);
    const remainder = cents % line.quantity;
    return Array.from({ length: line.quantity }, (_, index) => ({
        ...line,
        quantity: 1,
        total: (base + (index < remainder ? 1 : 0)) / 100,
        unitNumber: index + 1,
    }));
}
