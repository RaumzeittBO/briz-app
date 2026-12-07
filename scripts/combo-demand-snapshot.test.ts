import assert from 'node:assert/strict';
import { rentalDemands, type Combo, type RentalLike } from '../functions/src/domain';
import { getRentalInventoryDemands } from '../src/lib/rentalAvailability';

const original = {
    id: 'combo_fixture',
    components: [{ inventoryItemId: 'chair', quantity: 6, requiresWheelSize: false }],
} as Combo;
const revised = {
    ...original,
    components: [{ ...original.components[0], quantity: 1 }],
};
const inventory = [{ id: 'chair' }];
const rental = { productType: 'combo', productId: original.id, quantity: 1 } as RentalLike & { productType: 'combo' };
const committed = rentalDemands(rental, inventory as never, [original]);
const frozen = {
    ...rental,
    comboDemandSnapshot: { version: 1 as const, productId: original.id, capturedAt: '2026-12-07T12:00:00Z', units: committed },
};
assert.deepEqual(rentalDemands(frozen, inventory as never, [revised]), [{ itemId: 'chair', quantity: 6 }]);
assert.deepEqual(rentalDemands(frozen, inventory as never, []), committed);
assert.deepEqual(rentalDemands(rental, inventory as never, [revised]), [{ itemId: 'chair', quantity: 1 }]);
assert.deepEqual(getRentalInventoryDemands(frozen, [], []), committed);
console.log('PASS snapshot survives catalog edits in web and Functions');
