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


/** Distribute a group discount without losing a cent to per-line rounding. */
export function distributeGroupedDiscount<T extends { total: number }>(lines: T[], discountedTotal: number): T[] {
    const originalCents = lines.reduce((sum, line) => sum + Math.round(line.total * 100), 0);
    const targetCents = Math.round(discountedTotal * 100);
    if (!originalCents) return lines;
    let originalAllocated = 0;
    let allocated = 0;
    return lines.map(line => {
        originalAllocated += Math.round(line.total * 100);
        const cumulative = Math.round(originalAllocated * targetCents / originalCents);
        const total = (cumulative - allocated) / 100;
        allocated = cumulative;
        return { ...line, total };
    });
}
