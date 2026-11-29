# Handoff Técnico: Gemini -> Codex (BRIZ Observaciones Ale 2026-11-29)

- **Rama de trabajo**: `gemini/briz-observaciones-20261129`
- **Worktree**: `C:\PROYECTOS PACHAX\ProjectBriz\.worktrees\gemini-observaciones-20261129`
- **SHA base (`origin/main`)**: `626ed5e` (`Merge pull request #20 from RaumzeittBO/codex/briz-tiempo-libre-fase1`)
- **Último commit válido**: `626ed5e` (inicio de trabajo)

## Objetivo completo
1. **Fase 1**: Corregir contraste y legibilidad en el panel administrativo (botón «Finalizar uso» en Tiempo Libre, controles de stock por aro en «Editar Producto de Tienda», selects, inputs, botones oscuros con texto oscuro, etiquetas pequeñas y responsividad móvil/desktop) manteniendo la identidad amarilla/blanca/negra de BRIZ.
2. **Fase 2**: Añadir flechas izquierda y derecha en los carruseles horizontales de `RentalsPage.tsx` y `ShopPage.tsx` (ocultar/desactivar en extremos, sin duplicar botones, accesible por teclado, táctil en móvil, sin desbordamiento horizontal).
3. **Fase 3**: Hacer editables desde Administración → Configuración los enlaces de Google Maps (URL exacta del local), Facebook, Instagram, TikTok y WhatsApp (reutilizando campo existente), con validación de URL, preservación de otros campos, permisos administrativos, lectura en `Footer.tsx` y pruebas en Emulator.
4. **Fase 4**: Investigar Tiempo Libre (`FreeTimePage.tsx`, `AdminRentalsPage.tsx`, `functions/src/freeTime.ts`) y documentar el diagnóstico concreto para integrarlo dentro de Nuevo Alquiler sin modificar Functions monetarias reales.
5. **Fase 5**: Build web, tests dirigidos, verificación de persistencia en Emulator y revisión visual en desktop y Android pequeño.
6. **Fase 6**: Mantener este documento actualizado tras cada bloque y crear commits pequeños y descriptivos.

## Cambios terminados
- Creación de worktree aislado `.worktrees/gemini-observaciones-20261129` desde `origin/main` (`626ed5e`) preservando intactos los cambios locales previos en el repositorio principal.
- **Fase 1 (Contraste y legibilidad admin)** (`672a289`):
  - Causa raíz detectada en `src/index.css`: `.admin-light-theme main [class*="text-white"]` forzaba `color: #203253 !important` incluso sobre botones/badges sólidos oscuros o semánticos (`bg-stone-900`, `bg-red-500`, etc.) y no cubría `bg-black/35` ni `bg-black/45`, además de dejar `<option className="bg-brand-charcoal">` con fondos oscuros en selects nativos.
  - Corregido en `src/index.css`, `src/pages/admin/AdminShopPage.tsx`, `src/pages/admin/InventoryPage.tsx` y `src/pages/admin/FreeTimePage.tsx`.
- **Fase 2 (Flechas izquierda/derecha en carruseles públicos)** (`46cea6d`):
  - Creado componente y hook reutilizable `src/components/common/CarouselArrows.tsx` (`useCarouselNavigation` + `CarouselArrows`) integrado en `RentalsPage.tsx` y `ShopPage.tsx`.
- **Fase 3 (Redes sociales y Google Maps editables)**:
  - Ampliado `PublicBusinessConfig` en `src/lib/businessConfig.ts` con `mapsUrl`, `facebookUrl`, `instagramUrl` y `tiktokUrl`, manteniendo como valores iniciales los enlaces actualmente funcionales en el sitio (`https://maps.app.goo.gl/tgqw7ZK51Y68Q7L7A?g_st=iwb`, Facebook, Instagram y TikTok de BRIZ).
  - Añadidas utilidades `isValidPublicHttpUrl` y `safeExternalUrl`, y actualizado `businessMapUrl(address, mapsUrl?)` para priorizar la URL exacta de Google Maps del local cuando es válida y mantener compatibilidad con llamadas anteriores.
  - Actualizado `src/lib/publicBusinessSettings.ts` y `firestore.rules` (reglas `settings/public_business` y `audit`, manteniendo compatibilidad hacia atrás con documentos existentes que aún no tienen los 4 campos nuevos y respetando permiso exclusivo de `isAdmin()`).
  - Actualizado `src/pages/admin/SettingsPage.tsx` para editar URLs de Maps, Facebook, Instagram y TikTok reutilizando el campo `whatsapp` existente, validando URLs antes de guardar, conservando estado base si falla y enviando solo los campos modificados (sin sobrescribir horarios, tarifas ni contacto).
  - Actualizado `src/components/layout/Footer.tsx`, `src/pages/public/ContactPage.tsx` y `src/components/rentals/RentalCheckoutWizard.tsx` para leer los enlaces configurados con `rel="noopener noreferrer"` y `safeExternalUrl`.

## Archivos modificados
- `docs/HANDOFF_GEMINI_BRIZ_20261129.md`
- `src/index.css`
- `src/pages/admin/AdminShopPage.tsx`
- `src/pages/admin/InventoryPage.tsx`
- `src/pages/admin/FreeTimePage.tsx`
- `src/components/common/CarouselArrows.tsx`
- `src/pages/public/RentalsPage.tsx`
- `src/pages/public/ShopPage.tsx`
- `src/lib/businessConfig.ts`
- `src/lib/publicBusinessSettings.ts`
- `firestore.rules`
- `src/pages/admin/SettingsPage.tsx`
- `src/components/layout/Footer.tsx`
- `src/pages/public/ContactPage.tsx`
- `src/components/rentals/RentalCheckoutWizard.tsx`
- `scripts/public-business-config.test.ts`
- `scripts/firebase-rules.test.ts`

## Pruebas ejecutadas y resultados
- `npm --prefix ".worktrees/gemini-observaciones-20261129" exec -- tsc -b --noEmit` (Fases 1 y 2): **PASS** (exit code 0).
- `npm --prefix ".worktrees/gemini-observaciones-20261129" run test:public-business-config`: **PASS**.
- `npm --prefix ".worktrees/gemini-observaciones-20261129" run test:rules` (Firebase Firestore + Storage Emulator, incluyendo persistencia parcial de `mapsUrl`/redes sin sobrescribir horarios ni teléfono y bloqueo a no-admin): **PASS**.

## Cambios pendientes
- Fase 4: Diagnóstico técnico de Tiempo Libre y su integración en Nuevo Alquiler.
- Fase 5: Build web completo y verificación visual (desktop y Android pequeño si el navegador está disponible).

## Errores o bloqueos
- Ninguno hasta el momento.

## Riesgos conocidos
- Existen cambios locales sin commitear en `C:\PROYECTOS PACHAX\ProjectBriz` (rama `codex/briz-bilingual-ui`) y otros worktrees activos; se aislaron usando un worktree independiente para no interferir.

## Siguiente paso exacto para Codex
- En curso por Gemini: iniciando Fase 1 (auditoría de contraste y legibilidad en componentes administrativos).
