import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const port = 5190;
const baseUrl = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['../../node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: process.cwd(), env: { ...process.env, VITE_USE_FIREBASE_EMULATOR: 'true' }, stdio: 'ignore', windowsHide: true,
});

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Vite exited early with code ${server.exitCode}`);
    try { if ((await fetch(`${baseUrl}/admin/shop`, { signal: AbortSignal.timeout(1000) })).ok) return; } catch { /* wait */ }
    await delay(500);
  }
  throw new Error('Vite did not become ready within 30 seconds');
}

await waitForServer();
await mkdir('test-results', { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [320, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    page.on('pageerror', error => console.error(`Browser error at ${width}px: ${error.message}`));
    await page.goto(`${baseUrl}/admin/shop`, { waitUntil: 'commit', timeout: 15_000 });
    await page.locator('input[type="email"]').fill('admin-visual@example.test');
    await page.locator('input[type="password"]').fill('BrizEmulator#123');
    await page.getByRole('button', { name: 'Entrar al Sistema' }).click();
    const row = page.getByRole('row').filter({ hasText: 'Bicicleta demo para tienda' });
    await row.waitFor({ state: 'visible' });
    await row.getByRole('button').first().click();
    await page.getByText('Editar Producto de Tienda', { exact: true }).waitFor({ state: 'visible' });
    const triggers = page.getByRole('combobox', { name: /^Aro fila/ });
    assert.equal(await triggers.count(), 5, 'all configured rim sizes remain available in the editor');
    for (let i = 0; i < 5; i += 1) {
      const trigger = triggers.nth(i);
      const value = ['12', '16', '20', '26', '29'][i];
      assert.equal((await trigger.innerText()).trim(), value, `Aro ${value} is legible before editing stock at ${width}px`);
      const box = await trigger.boundingBox();
      assert.ok(box && box.width >= Math.min(120, width * 0.42), `rim selector ${value} has adequate width at ${width}px`);
      await page.screenshot({ path: `test-results/admin-wheel-stock-${width}-before-${value}.png`, fullPage: false });
      await page.getByRole('spinbutton', { name: `Stock aro ${value}` }).fill(String(20 + i));
      assert.equal((await trigger.innerText()).trim(), value, `editing quantity preserves rim ${value} at ${width}px`);
      await page.screenshot({ path: `test-results/admin-wheel-stock-${width}-after-${value}.png`, fullPage: false });
    }
    await context.close();
    console.log(`PASS visible rim selection before and after stock edit at ${width}px`);

    const rentalContext = await browser.newContext({ viewport: { width, height: 844 } });
    const rentalPage = await rentalContext.newPage();
    rentalPage.setDefaultTimeout(90_000);
    rentalPage.on('pageerror', error => console.error(`Rental page browser error at ${width}px: ${error.message}`));
    await rentalPage.goto(`${baseUrl}/admin/rentals`, { waitUntil: 'commit', timeout: 15_000 });
    await rentalPage.locator('input[type="email"]').fill('admin-visual@example.test');
    await rentalPage.locator('input[type="password"]').fill('BrizEmulator#123');
    await rentalPage.getByRole('button', { name: 'Entrar al Sistema' }).click();
    await rentalPage.waitForTimeout(5000);
    const rentalText = await rentalPage.locator('body').innerText();
    if (!rentalText.includes('BRIZ-2026-9920')) console.log(`Rental fixture not visible at ${width}px: ${rentalText.slice(0, 1800)}`);
    await rentalPage.getByRole('button', { name: 'Completar cliente' }).waitFor({ state: 'visible', timeout: 15_000 });
    await rentalPage.getByRole('button', { name: 'Completar cliente' }).click();
    let customerDialog = rentalPage.getByRole('dialog').last();
    await customerDialog.getByRole('heading', { name: /Completar cliente/ }).waitFor({ state: 'visible' });
    await customerDialog.getByRole('button', { name: 'Seleccionar cliente de la lista' }).click();
    const pickerDialog = rentalPage.getByRole('dialog').last();
    await pickerDialog.getByRole('heading', { name: 'Seleccionar cliente de la lista' }).waitFor({ state: 'visible' });
    for (const [tab, fixture] of [
      ['Clientes web', 'Cliente Web Visual'],
      ['Registrados en tienda', 'Cliente Tienda Visual'],
      ['Origen no determinado', 'Cliente Origen Desconocido'],
    ]) {
      await pickerDialog.getByRole('tab', { name: tab }).click();
      await pickerDialog.getByRole('option', { name: new RegExp(fixture) }).waitFor({ state: 'visible' });
    }
    await rentalPage.screenshot({ path: `test-results/admin-customer-picker-${width}.png`, fullPage: false });
    await pickerDialog.getByRole('button', { name: 'Cancelar' }).click();
    customerDialog = rentalPage.getByRole('dialog').last();
    await customerDialog.getByRole('button', { name: 'Crear ficha' }).click();
    for (const label of ['Nombre completo del cliente', 'Teléfono del cliente', 'CI del cliente', 'Correo del cliente', 'Nacionalidad del cliente', 'Departamento del cliente']) {
      await customerDialog.getByLabel(label).waitFor({ state: 'visible' });
    }
    const contrast = await customerDialog.getByLabel('Nombre completo del cliente').evaluate(element => {
      const style = getComputedStyle(element);
      return { color: style.color, background: style.backgroundColor };
    });
    assert.ok(contrast.color === 'rgb(2, 6, 23)' || contrast.color.startsWith('oklch(0.129'), `customer form input text has strong dark-on-white contrast (${contrast.color})`);
    assert.equal(contrast.background, 'rgb(255, 255, 255)', 'customer form input background is white');
    await rentalPage.screenshot({ path: `test-results/admin-complete-customer-${width}.png`, fullPage: false });
    await rentalContext.close();
    console.log(`PASS legible customer picker and completion form at ${width}px`);
  }
} finally {
  await browser.close();
  server.kill();
}
