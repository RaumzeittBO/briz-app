import assert from 'node:assert/strict';
import { distributeGroupedDiscount, splitBikeRentalLine } from '../functions/src/groupedRentalLines';

for (const quantity of [1, 2, 3, 5]) {
    const bikes = splitBikeRentalLine({ quantity, total: 39.99, productId: 'urban', selectedWheelSize: '27' });
    assert.equal(bikes.length, quantity);
    assert.equal(bikes.reduce((cents, line) => cents + Math.round(line.total * 100), 0), 3999);
    bikes.forEach((line, index) => {
        assert.equal(line.quantity, 1);
        assert.equal(line.productId, 'urban');
        assert.equal(line.selectedWheelSize, '27');
        assert.equal(line.unitNumber, quantity === 1 ? undefined : index + 1);
    });
}
console.log('PASS individually addressable rental lines preserve model, rim and exact cents');

const discounted = distributeGroupedDiscount([{ total: 0.05 }, { total: 0.05 }, { total: 0.05 }], 0.14);
assert.equal(discounted.reduce((sum, line) => sum + Math.round(line.total * 100), 0), 14);
