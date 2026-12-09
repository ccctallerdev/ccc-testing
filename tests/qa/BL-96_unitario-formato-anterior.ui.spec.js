const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-96 — Cotizaciones con formato anterior: precio unitario @ui
 * (rama fix/bl-96-unitario-formato-anterior-front) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Síntoma (2-dic): al abrir una cotización anterior a BL-15, el Asesor veía
 *   la columna "Unit." en $0.00 y el Dueño la veía dividida entre la cantidad
 *   (2 discos a $2,400 salían con unitario $1,200.00). Mismo dato en el PDF.
 *
 *   Arreglo (front): `getUnit` toma `cost` como unitario, sin dividir, y si el
 *   rol no recibe ningún precio lo deduce de subtotal ÷ cantidad.
 *
 * Cada rol abre SU propia cotización de formato anterior, sembrada directo en
 * Firestore (por API ya no se puede crear: el POST la guarda canónica). NO se
 * corre el backfill: el spec prueba que la pantalla se ve bien aun sin él.
 *
 * Matriz (permissions.config.js, CAN_CREATE_QUOTE → /cotizacion-vista):
 *   Dueño, Administrador, Asesor y Recepción (claim normalizado a "advisor")
 *   entran; Compras y Mecánico no.
 *
 * El rojo→verde está en el jest del front:
 *   ccc-frontend/src/handle/BL-96_unitario-formato-anterior.test.js
 *   (6 de 10 en rojo antes del arreglo; 13/13 con los casos del editor).
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Emuladores + back local, front local con REACT_APP_USE_EMULATORS=true (en
 *   la rama del fix), cuentas de seed_emulator_user.js + seed_roles_emulador.js.
 *   npx playwright test --project=qa tests/qa/BL-96_unitario-formato-anterior.ui.spec.js
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", entra: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", entra: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", entra: true, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", entra: true, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", entra: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", entra: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S0 = String(Date.now()).slice(-7);

async function call(request, method, path, body) {
  const res = await request[method](`${API}${path}`, {
    headers: await authHeaders(),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d;
const ok = (r, msg) => expect(r.status, `${msg}: ${JSON.stringify(r.body)}`).toBeLessThan(300);

/** OS con hoja y diagnóstico + una cotización de FORMATO ANTERIOR (solo `cost`). */
async function sembrar(request, rol, i) {
  // Teléfono: exactamente 10 dígitos, único por rol y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl96 ui ${S}`, email: `bl96ui.${S}@test.com`,
    phone: `55${S}9`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `B96UI${S}00000000`.slice(0, 17), codeCar: `B9U-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-96 UI ${rol.clave}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-96 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  ok(await call(request, "post", `/entries/${entryId}/diagnostics`, {
    idMechanic: MECHANIC_ID,
    generalObservations: "spec BL-96 UI",
    findings: [{
      id: "f-rojo", system: "Frenos", component: "Discos delanteros",
      finding: "Discos rayados.", severity: "ROJO", recommendation: "Reemplazar",
      commercialDescription: "Sus discos están rayados.", consequence: "Frenado deficiente.",
    }],
  }), "diagnóstico");

  // Formato anterior: partidas con `cost` (unitario) y SIN `unitPrice`.
  const refaccion = `Discos de freno BL96 ${S}`;
  const manoObra = `Cambio de bujías BL96 ${S}`;
  const ref = db().collection("entries").doc(entryId).collection("quotes").doc();
  await ref.set({
    diagnostic: "spec BL-96: cotización de formato anterior",
    parts: [{ description: refaccion, count: 2, cost: 2400, subtotal: 4800, state: true }],
    labor: [{ description: manoObra, count: 0.5, cost: 250, subtotal: 125, state: true }],
    status: 2, stage: "COTIZACION", quoteNumber: 1,
    createdAt: Date.now(), updatedAt: Date.now(),
  });
  return { entryId, quoteId: ref.id, refaccion, manoObra };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

test.describe.configure({ mode: "default" });

test.describe("BL-96 — precio unitario en cotización de formato anterior, por roles @ui", () => {
  ROLES.forEach((rol, i) => {
    test(`BL-96 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(120000);
      if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
      const foto = async (nombre) =>
        testInfo.attach(nombre, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      const d = await sembrar(request, rol, i);
      const ruta = `/cotizacion-vista/${d.entryId}?quoteId=${d.quoteId}`;
      // Para las pruebas manuales: la misma cotización queda en el emulador.
      console.log(`BL-96 · ${rol.nombre}: ${ruta}`);

      await entrarComo(page, rol);
      await page.goto(ruta);

      if (!rol.entra) {
        // Sin "Crear/enviar cotización": la vista no es alcanzable ni por URL directa.
        await expect(page).not.toHaveURL(/\/cotizacion-vista\//, { timeout: 15000 });
        await expect(page.getByText(d.refaccion)).toHaveCount(0);
        await foto(`${rol.clave}-sin-acceso`);
        return;
      }

      const filaRefaccion = page.locator("tr", { hasText: d.refaccion });
      const filaManoObra = page.locator("tr", { hasText: d.manoObra });
      await expect(filaRefaccion).toBeVisible({ timeout: 30000 });

      // Refacción: 2 × $2,400 = $4,800. Ni dividido ($1,200) ni en ceros.
      await expect(filaRefaccion, "unitario de la refacción").toContainText("$2,400.00");
      await expect(filaRefaccion, "subtotal de la refacción").toContainText("$4,800.00");
      await expect(filaRefaccion, "no se divide entre la cantidad").not.toContainText("$1,200.00");
      await expect(filaRefaccion, "no queda en ceros").not.toContainText("$0.00");

      // Mano de obra: 0.5 × $250 = $125.
      await expect(filaManoObra, "unitario de la mano de obra").toContainText("$250.00");
      await expect(filaManoObra, "subtotal de la mano de obra").toContainText("$125.00");
      await expect(filaManoObra, "no queda en ceros").not.toContainText("$0.00");

      await foto(`${rol.clave}-cotizacion-formato-anterior`);
    });
  });
});
