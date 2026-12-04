export function normalizedPhoneIdentity(value: unknown): string {
    const raw = String(value || '').trim();
    const digits = raw.replace(/\D/g, '');
    if (raw.startsWith('+')) return digits;
    if (raw.startsWith('00')) return digits.slice(2);
    return digits.length === 8 ? `591${digits}` : digits;
}
