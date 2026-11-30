import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createInventoryDraftPatch, findInventoryDraftConflicts, getInventoryContentFieldsToClear, reconcileInventoryDraftPatch, rebaseInventoryDraftAfterConflict, validateInventoryWheelDraft } from '../src/lib/inventoryDraft';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const projectId = 'demo-briz-inventory-protection';
const app = initializeApp({ projectId }, `inventory-protection-${Date.now()}`);
const db = getFirestore(app);
const itemRef = db.collection('_inventoryDraftProtectionTests').doc(`draft-${Date.now()}`);
const shopItemRef = db.collection('_inventoryDraftProtectionTests').doc(`shop-draft-${Date.now()}`);
const comboRef = db.collection('_inventoryDraftProtectionTests').doc(`combo-draft-${Date.now()}`);
const wheelsRef = db.collection('_inventoryDraftProtectionTests').doc(`wheel-draft-${Date.now()}`);

try {
  const original = {
    id: 'fictional-bike',
    name: 'Bicicleta ficticia',
    description: 'Descripción inicial',
    imageUrl: 'inventory/fictitious-photo.jpg',
    stock: 4,
    pricePerDay: 75,
  };
  await itemRef.set(original);

  const editorA = { ...original, description: 'Descripción editada en A' };
  const editorB = { ...original, stock: 3 };
  await itemRef.update(createInventoryDraftPatch(original, editorA));
  const afterEditorA = (await itemRef.get()).data() || {};
  const editorBPatch = createInventoryDraftPatch(original, editorB);
  assert.deepEqual(findInventoryDraftConflicts(original, afterEditorA, editorBPatch), [], 'an unrelated remote field edit must not conflict');
  await itemRef.update(editorBPatch);

  const final = (await itemRef.get()).data();
  assert.equal(final?.description, 'Descripción editada en A', 'stale editor B must not revert editor A');
  assert.equal(final?.stock, 3, 'the explicit stock edit from editor B must still save');
  assert.equal(final?.imageUrl, original.imageUrl, 'unchanged image references must remain untouched');
  assert.equal(final?.pricePerDay, original.pricePerDay, 'unchanged price must remain untouched');
  assert.deepEqual(createInventoryDraftPatch(original, original), {}, 'unchanged forms should produce no write fields');

  const editorC = { ...original, description: 'Cambio local' };
  const remoteEdit = { ...original, description: 'Cambio remoto' };
  assert.deepEqual(
    findInventoryDraftConflicts(original, remoteEdit, createInventoryDraftPatch(original, editorC)),
    ['description'],
    'the same field changed remotely must be reported as a conflict',
  );
  assert.deepEqual(getInventoryContentFieldsToClear(original, { ...original, imageUrl: '', description: '' }), ['imageUrl', 'description']);
  assert.deepEqual(
    getInventoryContentFieldsToClear({ ...original, nameEn: 'Fictional bike' }, { ...original, nameEn: '' }),
    ['nameEn'],
    'clearing an existing English name requires explicit confirmation too',
  );

  const shopOriginal = {
    id: 'fictional-shop-bike',
    description: 'Descripción inicial de tienda',
    details: 'Detalles intactos',
    imageUrl: 'inventory/old-fictitious-photo.jpg',
    additionalImageUrls: ['inventory/old-gallery-photo.jpg'],
    stock: 6,
    salePrice: 120,
    pricePerDay: 45,
  };
  await shopItemRef.set(shopOriginal);

  // Inventory saves a new description and photo after the Shop editor took its snapshot.
  const inventoryEdit = {
    ...shopOriginal,
    description: 'Descripción actualizada desde Inventario',
    imageUrl: 'inventory/new-fictitious-photo.jpg',
    additionalImageUrls: ['inventory/new-gallery-photo.jpg'],
  };
  await shopItemRef.update(createInventoryDraftPatch(shopOriginal, inventoryEdit));

  // The stale Shop editor changes only its price and submits the original snapshot for conflict checks.
  const shopEdit = { ...shopOriginal, salePrice: 135 };
  const shopPatch = createInventoryDraftPatch(shopOriginal, shopEdit);
  assert.deepEqual(Object.keys(shopPatch), ['salePrice'], 'Shop must send only the explicitly changed price');
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(shopItemRef);
    assert.ok(snapshot.exists, 'the product must still exist');
    const current = snapshot.data() || {};
    assert.deepEqual(findInventoryDraftConflicts(shopOriginal, current, shopPatch), [], 'independent Inventory photo/description changes must not block a Shop price edit');
    transaction.update(shopItemRef, shopPatch);
  });
  const afterShopEdit = (await shopItemRef.get()).data();
  assert.deepEqual(afterShopEdit, { ...inventoryEdit, salePrice: 135 }, 'price save must preserve the newer photo, description, gallery, details, stock, and other prices');

  const translationEdit = { ...afterShopEdit, nameEn: 'Fictional bicycle' };
  const translationPatch = createInventoryDraftPatch(afterShopEdit || {}, translationEdit || {});
  assert.deepEqual(Object.keys(translationPatch), ['nameEn'], 'English translation edit only updates its own field');
  await shopItemRef.update(translationPatch);
  const afterTranslation = (await shopItemRef.get()).data();
  assert.equal(afterTranslation?.nameEn, 'Fictional bicycle');
  assert.equal(afterTranslation?.description, 'Descripción actualizada desde Inventario', 'saving English must preserve the Spanish source description');
  assert.equal(afterTranslation?.descriptionEn, undefined, 'editing a name translation must not invent or overwrite another translation');
  assert.equal(afterTranslation?.imageUrl, 'inventory/new-fictitious-photo.jpg');

  const combo = { ...original, components: [{ inventoryItemId: 'old-bike', quantity: 1 }] };
  await comboRef.set(combo);
  const relink = { components: [{ inventoryItemId: 'replacement-bike', quantity: 1 }] };
  await comboRef.update({ components: [{ inventoryItemId: 'old-bike', quantity: 2 }] });
  await db.runTransaction(async transaction => {
    const current = (await transaction.get(comboRef)).data() || {};
    assert.deepEqual(findInventoryDraftConflicts({ components: combo.components }, current, relink), ['components']);
    const tariffPatch = createInventoryDraftPatch(combo, { ...combo, pricePerDay: 90 });
    assert.deepEqual(findInventoryDraftConflicts(combo, current, tariffPatch), []);
    transaction.update(comboRef, tariffPatch);
  });
  assert.deepEqual((await comboRef.get()).data(), {
    ...combo, components: [{ inventoryItemId: 'old-bike', quantity: 2 }], pricePerDay: 90,
  });

  const wheelOpening = {
    id: 'fictional-montain-bike', name: 'Montañera ficticia', pricePerDay: 90, hasWheelSizes: true,
    wheelSizes: [{ size: '26', stock: 5, maintenanceStock: 0 }, { size: '29', stock: 4, maintenanceStock: 0 }],
  };
  await wheelsRef.set(wheelOpening);

  // A maintenance function changes aro 26 and its maintenance count while the editor changes only aro 29.
  const aro29Edit = { ...wheelOpening, wheelSizes: [{ ...wheelOpening.wheelSizes[0] }, { size: '29', stock: 7, maintenanceStock: 0 }] };
  const aro29Patch = createInventoryDraftPatch(wheelOpening, aro29Edit);
  await wheelsRef.update({ wheelSizes: [{ size: '26', stock: 4, maintenanceStock: 1 }, { size: '29', stock: 4, maintenanceStock: 0 }] });
  const afterAro26Function = (await wheelsRef.get()).data() || {};
  await db.runTransaction(async transaction => {
    const current = (await transaction.get(wheelsRef)).data() || {};
    const merge = reconcileInventoryDraftPatch(wheelOpening, current, aro29Patch);
    assert.deepEqual(merge.conflicts, [], 'editing aro 29 must not conflict with a stock and maintenance change on aro 26');
    transaction.update(wheelsRef, merge.patch);
  });
  const mergedWheels = (await wheelsRef.get()).data()?.wheelSizes;
  assert.deepEqual(mergedWheels, [
    { size: '26', stock: 4, maintenanceStock: 1 },
    { size: '29', stock: 7, maintenanceStock: 0 },
  ], 'the write keeps aro 26 movement and applies only the intentional aro 29 change');

  // A change to the same aro/shelf quantity is a real conflict and never overwrites either value.
  const secondBase = (await wheelsRef.get()).data() || {};
  const secondDraft = { ...secondBase, wheelSizes: [{ ...mergedWheels[0] }, { ...mergedWheels[1], stock: 9 }] };
  const secondPatch = createInventoryDraftPatch(secondBase, secondDraft);
  await wheelsRef.update({ wheelSizes: [{ ...mergedWheels[0] }, { ...mergedWheels[1], stock: 8, maintenanceStock: 2 }] });
  const sameAroCurrent = (await wheelsRef.get()).data() || {};
  const sameAro = reconcileInventoryDraftPatch(secondBase, sameAroCurrent, secondPatch);
  assert.deepEqual(sameAro.conflicts, [{ field: 'stock', wheelSize: '29', openedValue: 7, currentValue: 8, attemptedValue: 9 }]);
  const sameAroPersisted = (await wheelsRef.get()).data()?.wheelSizes as Array<Record<string, unknown>>;
  assert.equal(sameAroPersisted.find(wheel => wheel.size === '29')?.stock, 8, 'same-aro conflict leaves current shelf stock untouched');
  assert.equal(sameAroPersisted.find(wheel => wheel.size === '29')?.maintenanceStock, 2, 'same-aro conflict keeps Functions maintenanceStock');
  const manuallyAdjustedServer = {
    ...sameAroCurrent,
    wheelSizes: (sameAroCurrent.wheelSizes as Array<Record<string, unknown>>).map(wheel => wheel.size === '29' ? { ...wheel, stock: 12 } : wheel),
  };
  const rebasedAfterManualResolution = rebaseInventoryDraftAfterConflict(secondBase, secondDraft, manuallyAdjustedServer, sameAro.conflicts);
  assert.equal((rebasedAfterManualResolution.wheelSizes as Array<Record<string, unknown>>).find(wheel => wheel.size === '29')?.stock, 12,
    'rebasing a manually adjusted conflict never replaces the audited server result with the old attempted value');

  // A real Firestore transaction can commit a safe edit to aro 26 while reporting the conflicting aro 29.
  const mixedEdit = {
    ...sameAroCurrent,
    wheelSizes: [
      { ...(sameAroCurrent.wheelSizes as Array<Record<string, unknown>>).find(wheel => wheel.size === '26')!, stock: 6 },
      { ...(sameAroCurrent.wheelSizes as Array<Record<string, unknown>>).find(wheel => wheel.size === '29')!, stock: 10 },
    ],
  };
  const mixedPatch = createInventoryDraftPatch(sameAroCurrent, mixedEdit);
  await wheelsRef.update({ wheelSizes: [
    ...(sameAroCurrent.wheelSizes as Array<Record<string, unknown>>).map(wheel => wheel.size === '29' ? { ...wheel, stock: 9 } : wheel),
  ] });
  await db.runTransaction(async transaction => {
    const current = (await transaction.get(wheelsRef)).data() || {};
    const reconciliation = reconcileInventoryDraftPatch(sameAroCurrent, current, mixedPatch);
    assert.equal(reconciliation.conflicts.length, 1);
    transaction.update(wheelsRef, reconciliation.patch);
  });
  const afterMixedEdit = (await wheelsRef.get()).data()?.wheelSizes as Array<Record<string, unknown>>;
  assert.equal(afterMixedEdit.find(wheel => wheel.size === '26')?.stock, 6, 'non-conflicting aro 26 edit commits despite aro 29 conflict');
  assert.equal(afterMixedEdit.find(wheel => wheel.size === '29')?.stock, 9, 'conflicting aro 29 value remains the server value');

  // Aro order and object-key normalization do not create artificial draft changes.
  const reordered = { ...sameAroCurrent, wheelSizes: [...(sameAroCurrent.wheelSizes as Array<Record<string, unknown>>)].reverse() };
  assert.deepEqual(createInventoryDraftPatch(sameAroCurrent, reordered), {}, 'wheelSizes order is not a semantic change');
  const keyReordered = {
    ...sameAroCurrent,
    wheelSizes: (sameAroCurrent.wheelSizes as Array<Record<string, unknown>>).map(wheel => ({ maintenanceStock: wheel.maintenanceStock, stock: wheel.stock, size: wheel.size })),
  };
  assert.deepEqual(createInventoryDraftPatch(sameAroCurrent, keyReordered), {}, 'wheel entry key order is not a semantic change');
  assert.deepEqual(validateInventoryWheelDraft([{ size: '29', stock: 2 }, { size: '26', stock: 0 }]), null);
  assert.match(validateInventoryWheelDraft([{ size: '29', stock: -1 }]) || '', /entero igual o mayor/i);

  // Adding an unused aro is merged; an aro added by another editor conflicts, and a populated aro cannot be removed.
  const addAroDraft = { ...sameAroCurrent, wheelSizes: [...(sameAroCurrent.wheelSizes as Array<Record<string, unknown>>), { size: '27', stock: 0 }] };
  const addAroPatch = createInventoryDraftPatch(sameAroCurrent, addAroDraft);
  assert.equal(reconcileInventoryDraftPatch(sameAroCurrent, sameAroCurrent, addAroPatch).conflicts.length, 0);
  const collidingAro = { ...sameAroCurrent, wheelSizes: [...(sameAroCurrent.wheelSizes as Array<Record<string, unknown>>), { size: '27', stock: 2 }] };
  assert.equal(reconcileInventoryDraftPatch(sameAroCurrent, collidingAro, addAroPatch).conflicts[0]?.field, 'add');
  const removeAro = { ...wheelOpening, wheelSizes: [wheelOpening.wheelSizes[1]] };
  const removePatch = createInventoryDraftPatch(wheelOpening, removeAro);
  assert.equal(reconcileInventoryDraftPatch(wheelOpening, wheelOpening, removePatch).conflicts[0]?.field, 'remove');

  const nonStockOnly = createInventoryDraftPatch(wheelOpening, { ...wheelOpening, name: 'Nombre nuevo', pricePerDay: 90 });
  assert.deepEqual(Object.keys(nonStockOnly), ['name'], 'metadata-only saves never send or overwrite wheelSizes');

  // Two independent transactions start from the same Emulator snapshot and commit concurrently.
  const raceBaseline = (await wheelsRef.get()).data() || {};
  const raceBaselineWheels = raceBaseline.wheelSizes as Array<Record<string, unknown>>;
  const raceUserDraft = {
    ...raceBaseline,
    wheelSizes: raceBaselineWheels.map(wheel => wheel.size === '29' ? { ...wheel, stock: Number(wheel.stock) + 1 } : wheel),
  };
  const raceUserPatch = createInventoryDraftPatch(raceBaseline, raceUserDraft);
  let entered = 0;
  let releaseReaders: () => void = () => {};
  const bothRead = new Promise<void>(resolve => { releaseReaders = resolve; });
  const coordinateFirstAttempts = async () => {
    entered += 1;
    if (entered === 2) releaseReaders();
    if (entered <= 2) await bothRead;
  };
  const functionLikeStockMove = db.runTransaction(async transaction => {
    const snapshot = await transaction.get(wheelsRef);
    await coordinateFirstAttempts();
    const current = snapshot.data() || {};
    const wheelSizes = (current.wheelSizes as Array<Record<string, unknown>>).map(wheel => wheel.size === '26'
      ? { ...wheel, stock: Number(wheel.stock) + 1, maintenanceStock: Number(wheel.maintenanceStock) + 1 }
      : wheel);
    transaction.update(wheelsRef, { wheelSizes });
  });
  const staleEditorSave = db.runTransaction(async transaction => {
    const snapshot = await transaction.get(wheelsRef);
    await coordinateFirstAttempts();
    const reconciliation = reconcileInventoryDraftPatch(raceBaseline, snapshot.data() || {}, raceUserPatch);
    assert.deepEqual(reconciliation.conflicts, [], 'a concurrent move on aro 26 does not conflict with an aro 29 edit');
    transaction.update(wheelsRef, reconciliation.patch);
  });
  await Promise.all([functionLikeStockMove, staleEditorSave]);
  const raceFinalWheels = (await wheelsRef.get()).data()?.wheelSizes as Array<Record<string, unknown>>;
  assert.equal(raceFinalWheels.find(wheel => wheel.size === '26')?.stock,
    Number(raceBaselineWheels.find(wheel => wheel.size === '26')?.stock) + 1,
    'concurrent Function-like aro 26 stock adjustment is preserved');
  assert.equal(raceFinalWheels.find(wheel => wheel.size === '26')?.maintenanceStock,
    Number(raceBaselineWheels.find(wheel => wheel.size === '26')?.maintenanceStock) + 1,
    'concurrent Function-like maintenance count is preserved');
  assert.equal(raceFinalWheels.find(wheel => wheel.size === '29')?.stock,
    Number(raceBaselineWheels.find(wheel => wheel.size === '29')?.stock) + 1,
    'the concurrent user edit on aro 29 is also preserved');

  console.log('PASS stale inventory and combo drafts preserve concurrent edits');
} finally {
  await comboRef.delete();
  await wheelsRef.delete();
  await shopItemRef.delete();
  await itemRef.delete();
  await deleteApp(app);
}
