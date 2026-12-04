import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const projectId = 'demo-briz-security';
const port = 5191;
const baseUrl = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['../../node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: process.cwd(), env: { ...process.env, VITE_USE_FIREBASE_EMULATOR: 'true' }, stdio: 'ignore', windowsHide: true,
});
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const app = initializeApp({ projectId }, `wheelstock-conflict-visual-${Date.now()}`);
const db = getFirestore(app);

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Vite exited early with code ${server.exitCode}`);
    try { if ((await fetch(`${baseUrl}/admin/inventory`, { signal: AbortSignal.timeout(1000) })).ok) return; } catch { /* wait */ }
    await delay(500);
  }
  throw new Error('Vite did not become ready within 30 seconds');
}

const shopItemRef = db.doc('inventory/visual-shop-bike');
const inventoryItemRef = db.doc('inventory/visual-bike-26');
async function setWheel(itemRef, size, values) {
  await db.runTransaction(async tx => {
    const snapshot = await tx.get(itemRef);
    const item = snapshot.data();
    tx.update(itemRef, { wheelSizes: item.wheelSizes.map(wheel => wheel.size === size ? { ...wheel, ...values } : wheel) });
  });
}

async function signIn(page, path, width) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 1, isMobile: width <= 390 });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => { throw error; });
  page.on('dialog', dialog => { console.error(`Browser dialog: ${dialog.message()}`); void dialog.dismiss(); });
  await page.goto(`${baseUrl}${path}`, { waitUntil: 'commit' });
  await page.locator('input[type="email"]').fill('admin-visual@example.test');
  await page.locator('input[type="password"]').fill('BrizEmulator#123');
  await page.getByRole('button', { name: 'Entrar al Sistema' }).click();
  return { context, page };
}

async function openEditor(page, area, itemName) {
  if (area === 'shop') {
    const row = page.getByRole('row').filter({ hasText: itemName });
    await row.waitFor({ state: 'visible' });
    await row.getByRole('button', { name: `Editar ${itemName}` }).click();
    await page.getByText('Editar Producto de Tienda', { exact: true }).waitFor({ state: 'visible' });
  } else {
    await page.getByText(itemName, { exact: true }).first().waitFor({ state: 'visible' });
    await page.getByRole('button', { name: `Editar ${itemName}` }).click();
    await page.getByRole('heading', { name: 'Editar Bicicleta' }).waitFor({ state: 'visible' });
  }
}

async function editStock(page, area, size, value) {
  await page.getByRole('spinbutton', { name: `Stock aro ${size}` }).fill(String(value));
  await page.getByRole('button', { name: area === 'shop' ? 'Guardar Producto' : 'Guardar', exact: true }).click();
}

await waitForServer();
await mkdir('test-results', { recursive: true });
  await db.runTransaction(async tx => {
    const snapshot = await tx.get(inventoryItemRef);
    const data = snapshot.data();
    if (!data.wheelSizes.some(wheel => wheel.size === '29')) tx.update(inventoryItemRef, { wheelSizes: [...data.wheelSizes, { size: '29', stock: 3, maintenanceStock: 0 }] });
  });
const browser = await chromium.launch({ headless: true });
try {
  const dualBike = db.doc('inventory/visual-dual-bike');
  const dualAccessory = db.doc('inventory/acc_remolque_mascotas');
  const dualCombo = db.doc('combos/visual-dual-combo');
  await Promise.all([
    dualBike.set({ id: dualBike.id, name: 'Urbana ficticia', active: true, itemType: 'bike', availableForRental: true, hasWheelSizes: true, wheelSizes: [{ size: '26', stock: 5 }, { size: '27', stock: 2 }] }),
    dualAccessory.set({ id: dualAccessory.id, name: 'Remolque ficticio', itemType: 'accessory', active: true, availableForRental: true, rentalCatalog: true, stock: 3, individualRentalRates: { 1: 22 }, addonPricingMode: 'duration', price1Hour: 12 }),
    dualCombo.set({ id: dualCombo.id, name: 'Combinado por aro ficticio', active: true, availableForRental: true, components: [{ inventoryItemId: dualBike.id, quantity: 1, requiresWheelSize: true }, { inventoryItemId: dualAccessory.id, quantity: 1, requiresWheelSize: false }] }),
  ]);
  for (const width of [390, 1280]) {
    const { context, page } = await signIn(null, '/admin/inventory', width);
    await page.getByRole('tab', { name: /Combinados/ }).click();
    const comboCard = page.getByText('Combinado por aro ficticio', { exact: true }).locator('xpath=ancestor::div[.//button[contains(.,"Gestionar stock")]][1]');
    await comboCard.getByRole('button', { name: 'Gestionar stock' }).click();
    const capacity = page.getByRole('list', { name: 'Capacidad por aro' });
    await capacity.getByText(/Aro 26: 3/).waitFor();
    await capacity.getByText(/Aro 27: 2/).waitFor();
    await page.getByLabel('Fecha', { exact: true }).fill('2099-06-01');
    await capacity.getByText(/Aro 26: 3/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
    await page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).last().click();
    await page.getByRole('tab', { name: /Accesorios/ }).click();
    await page.getByRole('button', { name: 'Editar Remolque ficticio' }).click();
    assert.equal(await page.getByRole('checkbox', { name: 'Habilitar alquiler individual' }).getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByRole('checkbox', { name: 'Habilitar como complemento' }).getAttribute('aria-checked'), 'true');
    await page.getByText('1 h · Bs', { exact: true }).waitFor();
    await page.screenshot({ path: `test-results/dual-accessory-editor-${width}.png`, fullPage: true });
    await context.close();
  }
  assert.equal((await dualAccessory.get()).get('stock'), 3);
  console.log('PASS Playwright dual rental editor and wheel capacity at mobile and desktop widths');
  for (const [area, path] of [['inventory', '/admin/inventory'], ['shop', '/admin/shop']]) {
   for (const width of [320, 1280]) {
    const itemRef = area === 'shop' ? shopItemRef : inventoryItemRef;
    const itemName = area === 'shop' ? 'Bicicleta demo para tienda' : 'Bicicleta visual aro 26';
    const { context, page } = await signIn(null, path, width);
    await openEditor(page, area, itemName);
    const auditCountBefore = (await db.collection('inventoryStockAudits').where('itemId', '==', itemRef.id).get()).size;

    // A concurrent Function-like update changes a different rim and maintenanceStock.
    await page.getByRole('spinbutton', { name: 'Stock aro 29' }).fill('7');
    await setWheel(itemRef, '26', { stock: 3, maintenanceStock: 1 });
    await page.getByRole('button', { name: area === 'shop' ? 'Guardar Producto' : 'Guardar', exact: true }).click();
    await page.waitForTimeout(1500);
    const editorTitle = page.getByText(area === 'shop' ? 'Editar Producto de Tienda' : 'Editar Bicicleta', { exact: true });
    if (await editorTitle.isVisible()) throw new Error(`${area} save did not close its editor. Visible text: ${(await page.locator('body').innerText()).slice(-2500)}`);
    const merged = (await itemRef.get()).data().wheelSizes;
    assert.equal(merged.find(wheel => wheel.size === '26').stock, 3, `${area}: keep the remote stock change on aro 26`);
    assert.equal(merged.find(wheel => wheel.size === '26').maintenanceStock, 1, `${area}: preserve maintenance count on aro 26`);
    assert.equal(merged.find(wheel => wheel.size === '29').stock, 7, `${area}: save the independent edit on aro 29`);
    const audits = await db.collection('inventoryStockAudits').where('itemId', '==', itemRef.id).get();
    assert.equal(audits.size, auditCountBefore + 1, `${area}: successful shelf edit writes one audit record`);
    assert.ok(Array.isArray(audits.docs[0].get('before.wheelSizes')), `${area}: audit before contains an object with wheelSizes`);
    assert.ok(Array.isArray(audits.docs[0].get('after.wheelSizes')), `${area}: audit after contains an object with wheelSizes`);

    await openEditor(page, area, itemName);
    await page.getByRole('spinbutton', { name: 'Stock aro 29' }).fill('9');
    await setWheel(itemRef, '29', { stock: 8 });
    await page.getByRole('button', { name: area === 'shop' ? 'Guardar Producto' : 'Guardar', exact: true }).click();
    const dialog = page.getByRole('dialog').last();
    await dialog.getByRole('heading', { name: 'El stock cambió mientras editabas este producto.' }).waitFor({ state: 'visible' });
    for (const value of ['7', '8', '9']) await dialog.getByText(value, { exact: true }).waitFor({ state: 'visible' });
    await page.screenshot({ path: `test-results/admin-wheelstock-conflict-${area}-${width}.png`, fullPage: false });
    await dialog.getByRole('button', { name: 'Actualizar con valores del servidor' }).click();
    await dialog.getByRole('heading', { name: 'El stock cambió mientras editabas este producto.' }).waitFor({ state: 'hidden' });
    const persisted = (await itemRef.get()).data().wheelSizes;
    assert.equal(persisted.find(wheel => wheel.size === '29').stock, 8, `${area}: conflict resolution keeps server value`);
    assert.equal(persisted.find(wheel => wheel.size === '26').maintenanceStock, 1, `${area}: conflict resolution keeps maintenance movement`);
    assert.equal((await db.collection('inventoryStockAudits').where('itemId', '==', itemRef.id).get()).size, auditCountBefore + 1, `${area}: unresolved same-rim conflict does not create a false stock audit`);
    console.log(`PASS ${area} non-conflicting merge and same-rim conflict at ${width}px`);
    await context.close();
   }
  }
  await browser.close();
} finally {
  server.kill();
  await app.delete();
}
