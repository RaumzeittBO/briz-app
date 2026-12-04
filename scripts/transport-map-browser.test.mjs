import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const entry = '/transport-map-test.js';
const source = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import Picker from '/src/components/rentals/DeliveryMapPicker.tsx';
import { LanguageProvider } from '/src/context/LanguageContext.tsx';
const h = React.createElement;
createRoot(document.getElementById('root')).render(h(LanguageProvider, null, h(Picker, {
  onLocationSelected: (address, point) => window.selection = {address, point},
  onLocationInvalidated: () => window.selection = null,
})));
`;
const vite = await createServer({ server: { host: '127.0.0.1', port: 23987, strictPort: true }, plugins: [{
  name: 'briz-map-test',
  resolveId(id) { if (id === entry) return entry; },
  load(id) { if (id === entry) return source; },
  transform(code, id) {
    if (id.endsWith('/DeliveryMapPicker.tsx')) return code.replace('import.meta.env.VITE_GOOGLE_MAPS_API_KEY', "'synthetic-key'");
  },
}] });
await vite.listen();
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error.message));
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()); });
  await page.addInitScript(() => {
    class Map {
      setCenter() {}
      setZoom() {}
      addListener(event, listener) { if (event === 'click') window.pick = listener; }
    }
    class Marker {
      setPosition() {}
      addListener() {}
    }
    class Geocoder { geocode(_options, callback) { window.resolveAddress = callback; } }
    class Autocomplete { addListener() {} }
    window.google = { maps: { Map, Marker, Polygon: class {}, Geocoder, places: { Autocomplete }, LatLngBounds: class {}, Animation: { DROP: 1 } } };
    Object.defineProperty(navigator, 'geolocation', { value: {
      getCurrentPosition(_success, failure) { failure({ code: 1, message: 'Synthetic permission denial' }); },
    } });
  });
  await page.route('http://127.0.0.1:23987/__transport_test', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>t=>t; window.__vite_plugin_react_preamble_installed__=true; import("/transport-map-test.js")</script>' }));
  await page.goto('http://127.0.0.1:23987/__transport_test');
  await page.waitForFunction(() => typeof window.pick === 'function', null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.selection), undefined);
  const click = () => page.evaluate(() => window.pick({ latLng: { lat: () => -17.38, lng: () => -66.15 } }));
  const resolve = () => page.evaluate(() => window.resolveAddress([{ formatted_address: 'Dirección ficticia' }], 'OK'));
  await click();
  await resolve();
  await page.waitForFunction(() => window.selection?.point?.lat === -17.38);
  const input = page.getByPlaceholder(/dirección de envío|delivery address/i);
  await input.fill('Otra dirección ficticia');
  assert.equal(await page.evaluate(() => window.selection), null);
  await click();
  await input.fill('Se cambió mientras esperaba el geocodificador');
  await resolve();
  assert.equal(await page.evaluate(() => window.selection), null);
  await click();
  await resolve();
  await page.waitForFunction(() => window.selection?.point?.lng === -66.15);
  page.once('dialog', dialog => dialog.accept());
  await page.getByTitle(/obtener mi ubicación actual|use my current location/i).click();
  assert.equal(await page.evaluate(() => window.selection), null);
  console.log('PASS Playwright: default point unconfirmed, typing invalidates marker, stale geocoding ignored, explicit reselect accepted, denied geolocation leaves no selection');
} finally {
  await browser?.close();
  await vite.close();
}
