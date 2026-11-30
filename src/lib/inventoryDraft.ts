export type InventoryDraft = Record<string, unknown>;

export type WheelSizeDraftConflict = {
  field: 'stock' | 'remove' | 'add' | 'rename' | 'maintenanceStock' | 'name' | string;
  wheelSize: string;
  openedValue: unknown;
  currentValue: unknown;
  attemptedValue: unknown;
};

export class InventoryDraftConflictError extends Error {
  readonly conflicts: WheelSizeDraftConflict[];
  readonly currentItem: InventoryDraft;

  constructor(conflicts: WheelSizeDraftConflict[], currentItem: InventoryDraft) {
    super('El stock cambió mientras editabas este producto. Revisa los valores actuales antes de guardar.');
    this.name = 'InventoryDraftConflictError';
    this.conflicts = conflicts;
    this.currentItem = currentItem;
  }
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stableValue(item)]));
}

function canonicalWheelSizes(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value
    .filter(entry => entry && typeof entry === 'object')
    .map(entry => {
      const wheel = entry as Record<string, unknown>;
      return stableValue({
        ...wheel,
        size: String(wheel.size ?? '').trim(),
        stock: Number(wheel.stock) || 0,
        maintenanceStock: Number(wheel.maintenanceStock) || 0,
      }) as Record<string, unknown>;
    })
    .sort((left, right) => String(left.size).localeCompare(String(right.size)));
}

function sameValue(left: unknown, right: unknown, field?: PropertyKey): boolean {
  const a = field === 'wheelSizes' ? canonicalWheelSizes(left) : stableValue(left);
  const b = field === 'wheelSizes' ? canonicalWheelSizes(right) : stableValue(right);
  return JSON.stringify(a) === JSON.stringify(b);
}

function wheelMap(value: unknown): Map<string, Record<string, unknown>> {
  return new Map(canonicalWheelSizes(value).map(entry => [String(entry.size), entry]));
}

function numberValue(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function validateInventoryWheelDraft(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (!entry || typeof entry !== 'object') return `El aro ${index + 1} no es válido.`;
    const wheel = entry as Record<string, unknown>;
    const size = String(wheel.size ?? '').trim();
    if (!size) return `Selecciona el tamaño del aro ${index + 1}.`;
    if (seen.has(size)) return `El aro ${size} está repetido.`;
    seen.add(size);
    const stock = Number(wheel.stock);
    if (!Number.isInteger(stock) || stock < 0) return `El stock del aro ${size} debe ser un número entero igual o mayor que cero.`;
  }
  return null;
}

/** Merge only explicitly edited wheel sizes and shelf-stock properties into the latest Firestore snapshot. */
export function reconcileInventoryDraftPatch<T extends InventoryDraft>(
  original: T,
  current: T,
  patch: Partial<T>,
): { patch: Partial<T>; conflicts: WheelSizeDraftConflict[]; removedWheelSizes: string[] } {
  const mergedPatch: Partial<T> = {};
  const conflicts: WheelSizeDraftConflict[] = [];
  const removedWheelSizes: string[] = [];

  for (const [rawField, attempted] of Object.entries(patch)) {
    const field = rawField as keyof T;
    if (field === 'id') continue;
    if (field === 'wheelSizes') continue;
    if (!sameValue(original[field], current[field], field)) {
      conflicts.push({ field: rawField, wheelSize: '', openedValue: original[field], currentValue: current[field], attemptedValue: attempted });
      continue;
    }
    mergedPatch[field] = attempted as T[keyof T];
  }

  if (!Object.prototype.hasOwnProperty.call(patch, 'wheelSizes')) return { patch: mergedPatch, conflicts, removedWheelSizes };

  const openedWheels = wheelMap(original.wheelSizes);
  const currentWheels = wheelMap(current.wheelSizes);
  const attemptedWheels = wheelMap(patch.wheelSizes);
  const nextWheels = new Map([...currentWheels].map(([size, wheel]) => [size, { ...wheel }]));

  for (const [size, opened] of openedWheels) {
    const attempted = attemptedWheels.get(size);
    const latest = currentWheels.get(size);
    if (!attempted) {
      if (!latest) continue;
      if (numberValue(latest.stock) !== numberValue(opened.stock)
        || numberValue(latest.maintenanceStock) !== numberValue(opened.maintenanceStock)) {
        conflicts.push({ field: 'remove', wheelSize: size, openedValue: { stock: numberValue(opened.stock), maintenanceStock: numberValue(opened.maintenanceStock) }, currentValue: { stock: numberValue(latest.stock), maintenanceStock: numberValue(latest.maintenanceStock) }, attemptedValue: 'eliminar' });
        continue;
      }
      if (numberValue(latest.stock) > 0 || numberValue(latest.maintenanceStock) > 0) {
        conflicts.push({ field: 'remove', wheelSize: size, openedValue: { stock: numberValue(opened.stock), maintenanceStock: numberValue(opened.maintenanceStock) }, currentValue: { stock: numberValue(latest.stock), maintenanceStock: numberValue(latest.maintenanceStock) }, attemptedValue: 'eliminar aro con unidades' });
        continue;
      }
      nextWheels.delete(size);
      removedWheelSizes.push(size);
      continue;
    }

    if (!latest) {
      const stockChanged = numberValue(attempted.stock) !== numberValue(opened.stock);
      if (stockChanged) conflicts.push({ field: 'remove', wheelSize: size, openedValue: numberValue(opened.stock), currentValue: 'aro eliminado', attemptedValue: numberValue(attempted.stock) });
      continue;
    }

    const attemptedStock = numberValue(attempted.stock);
    const openedStock = numberValue(opened.stock);
    if (attemptedStock !== openedStock) {
      const currentStock = numberValue(latest.stock);
      if (currentStock !== openedStock) {
        conflicts.push({ field: 'stock', wheelSize: size, openedValue: openedStock, currentValue: currentStock, attemptedValue: attemptedStock });
        continue;
      }
      nextWheels.set(size, { ...latest, stock: attemptedStock });
    }
  }

  for (const [size, attempted] of attemptedWheels) {
    if (openedWheels.has(size)) continue;
    if (currentWheels.has(size)) {
      conflicts.push({ field: 'add', wheelSize: size, openedValue: 'aro no existente', currentValue: 'aro agregado en el servidor', attemptedValue: attempted });
      continue;
    }
    nextWheels.set(size, { ...attempted, maintenanceStock: 0 });
  }

  const merged = [...nextWheels.values()].sort((left, right) => String(left.size).localeCompare(String(right.size)));
  const validationError = validateInventoryWheelDraft(merged);
  if (validationError) throw new Error(validationError);
  if (JSON.stringify(merged) !== JSON.stringify(canonicalWheelSizes(current.wheelSizes))) {
    mergedPatch['wheelSizes' as keyof T] = merged as T[keyof T];
  }
  return { patch: mergedPatch, conflicts, removedWheelSizes };
}

/** Return only fields explicitly changed from the snapshot the editor opened. */
export function createInventoryDraftPatch<T extends InventoryDraft>(
  original: T,
  draft: T,
): Partial<T> {
  const patch: Partial<T> = {};

  for (const [key, value] of Object.entries(draft) as Array<[keyof T, T[keyof T]]>) {
    if (key === 'id' || sameValue(original[key], value, key)) continue;
    patch[key] = value;
  }

  return patch;
}

export function findInventoryDraftConflicts<T extends InventoryDraft>(
  original: T,
  current: T,
  patch: Partial<T>,
): Array<keyof T> {
  return (Object.keys(patch) as Array<keyof T>).filter(key =>
    !sameValue(original[key], current[key], key),
  );
}

/** Rebase safe local edits over the latest snapshot; conflicting wheel values use the server value. */
export function rebaseInventoryDraftAfterConflict<T extends InventoryDraft>(
  original: T,
  draft: T,
  current: T,
  conflicts: WheelSizeDraftConflict[],
): T {
  const localPatch = createInventoryDraftPatch(original, draft);
  const conflictFields = new Set(conflicts.filter(conflict => !conflict.wheelSize).map(conflict => conflict.field));
  const rebased = { ...current } as T;
  for (const [field, value] of Object.entries(localPatch) as Array<[keyof T, T[keyof T]]>) {
    if (field !== 'wheelSizes' && !conflictFields.has(String(field))) rebased[field] = value;
  }

  const originalWheelSizes = original['wheelSizes' as keyof T];
  const draftWheelSizes = draft['wheelSizes' as keyof T];
  const currentWheelSizes = current['wheelSizes' as keyof T];
  if (Array.isArray(originalWheelSizes) && Array.isArray(draftWheelSizes) && Array.isArray(currentWheelSizes)) {
    const opened = wheelMap(originalWheelSizes);
    const attempted = wheelMap(draftWheelSizes);
    const latest = wheelMap(currentWheelSizes);
    const next = new Map([...latest].map(([size, wheel]) => [size, { ...wheel }]));
    const blocked = new Set(conflicts.filter(conflict => conflict.wheelSize).map(conflict => conflict.wheelSize));
    for (const [size, baseWheel] of opened) {
      if (blocked.has(size)) continue;
      const localWheel = attempted.get(size);
      const currentWheel = latest.get(size);
      if (!localWheel) next.delete(size);
      else if (currentWheel && numberValue(localWheel.stock) !== numberValue(baseWheel.stock)) next.set(size, { ...currentWheel, stock: numberValue(localWheel.stock) });
    }
    for (const [size, wheel] of attempted) if (!opened.has(size) && !blocked.has(size) && !latest.has(size)) next.set(size, { ...wheel, maintenanceStock: 0 });
    rebased['wheelSizes' as keyof T] = [...next.values()].sort((left, right) => String(left.size).localeCompare(String(right.size))) as T[keyof T];
  }
  return rebased;
}

export function getInventoryContentFieldsToClear(
  original: InventoryDraft,
  draft: InventoryDraft,
): string[] {
  const protectedFields = [
    'imageUrl',
    'additionalImageUrls',
    'nameEn',
    'description',
    'details',
    'descriptionEn',
    'detailsEn',
  ];

  return protectedFields.filter(key => {
    const before = original[key];
    const after = draft[key];
    const hadContent = Array.isArray(before)
      ? before.some(value => typeof value === 'string' && value.trim() !== '')
      : typeof before === 'string' && before.trim() !== '';
    const isEmpty = Array.isArray(after)
      ? after.every(value => typeof value !== 'string' || value.trim() === '')
      : typeof after !== 'string' || after.trim() === '';
    return hadContent && isEmpty && !sameValue(before, after);
  });
}
