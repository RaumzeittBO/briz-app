import assert from 'node:assert/strict';
import { getAvailableStockForInterval } from '../src/lib/rentalAvailability';
import type { InventoryItem, Rental } from '../src/context/StoreContext';

const inventory = [{ id: 'bike', name: 'Fixture', itemType: 'bike', active: true, stock: 0 }] as InventoryItem[];
const openSlot = { id: 'public-slot', productType: 'single', productId: 'bike', quantity: 1, status: 'delivered',
  date: '2026-12-10', pickupTime: '09:00', duration: '24 horas', freeTimeMode: true,
  startTimestamp: Date.parse('2026-12-10T13:00:00Z'), endTimestamp: Number.MAX_SAFE_INTEGER } as Rental;
assert.equal(getAvailableStockForInterval({ inventory, combos: [], rentals: [openSlot], itemId: 'bike', date: '2100-01-01', pickupTime: '10:00', duration: '1 hora' }), 0);
console.log('PASS open public slot blocks future inventory until server closes it');
