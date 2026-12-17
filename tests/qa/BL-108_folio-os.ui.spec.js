const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BL-108 — El número de OS que muestra el formulario de entrada es el que se
 * guarda (ramas fix/bl-108-folio-os-formulario-*) — escrito NUEVO, 6 roles @ui
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Qué pasaba: la hoja de servicio de una entrada nueva mostraba «órdenes del
 * taller + 1». El servidor numera con un contador que solo avanza, así que en
 * cuanto se borraba una orden el formulario decía un número (174) y la orden
 * se guardaba con otro (175).
 *
 * Decisión: antes de registrar NO se muestra ningún número; el folio aparece
 * cuando la orden ya existe.
 *
 * Qué se prueba:
 *   Dueño, Administrador, Asesor, Recepción
 *       1) la hoja de una entrada nueva dice «Se asigna al registrar» y no
 *          muestra ningún número de OS;
 *       2) al registrar, aparece el folio real de la orden.
 *   Compras, Mecánico
 *       no registran entradas: «Nueva entrada» los rebota.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell) ──────────────────────────────────
 *   Emuladores + `npm run backend` + front con REACT_APP_USE_EMULATORS=true.
 *   cd ccc-testing
 *   node seed_emulator_user.js ; node seed_roles_emulador.js
 *   npx playwright test --project=qa tests/qa/BL-108_folio-os.ui.spec.js
 *
 * ── CONTRA REFAC ─────────────────────────────────────────────────────────
 *   BASE_URL, API, AUTH_REAL=1, SKIP_SEED=1, ID_WORKSHOP, SEED_EMAIL/SEED_PASSWORD
 *   y ROL_<CLAVE>_EMAIL / ROL_<CLAVE>_PASS por rol. Rol sin credenciales =
 *   caso SALTADO, y una corrida con saltados no cuenta como verde.
 *   Gasta folios de OS del taller (una orden por rol que registra).
 * ═══════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});
const DUENO = {
  nombre: "Dueño", clave: "DUENO", registra: true,
  email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
  pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined),
};
const ROLES = [
  DUENO,
  { nombre: "Administrador", clave: "ADMINISTRADOR", registra: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", registra: true, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", registra: true, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", registra: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", registra: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S0 = String(Date.now()).slice(-7);
const datosPorRol = {}; // clave → { carId, placas }
const ordenesCreadas = []; // ids, para borrarlas al final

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

async function ordenActivaDe(request, carId) {
  const r = await call(request, "get", `/entries/active-by-car/${carId}?idWorkshop=${encodeURIComponent(ID_WORKSHOP)}`);
  return r.data?.active ?? null;
}

/** Cliente + auto propios del caso (sin orden: la registra la pantalla). */
async function sembrar(request, i) {
  // Teléfono: exactamente 10 dígitos, único por caso y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl108 ui ${S}`, email: `bl108ui.${S}@test.com`,
    phone: `57${S}8`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  // POST /clients crea SOLO el cliente. La lista de «Nueva entrada» sale de las
  // afiliaciones (colección tokens): sin este paso el cliente no aparece.
  ok(await call(request, "post", "/tokens", { idWorkshop: ID_WORKSHOP, idClient: idOf(cliente.data) }), "afiliación al taller");
  const placas = `B8U-${S.slice(-4)}`;
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2021,
    vin: `BL108UI${S}000000`.slice(0, 17), codeCar: placas,
    color: "Blanco", fuel: "Gasolina", transmition: "Manual", km: 42000,
  });
  ok(auto, "auto");
  return { clientId: idOf(cliente.data), carId: idOf(auto.data), placas };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

const folioEnPantalla = (page) => page.getByTestId("os-folio");
const folioPendiente = (page) => page.getByTestId("os-folio-pendiente");

test.describe.configure({ mode: "default" });

test.describe("BL-108 — el número de OS del formulario es el que se guarda, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(240000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, i++);
  });

  test.afterAll(async ({ request }) => {
    for (const id of ordenesCreadas) await call(request, "delete", `/entries/${id}`).catch(() => {});
  });

  for (const rol of ROLES) {
    test(`BL-108 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(180000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      await entrarComo(page, rol);
      await page.goto("/elegir-vehiculo");

      if (!rol.registra) {
        // Sin permiso de registrar entradas: no se quedan en «Nueva entrada».
        await expect(page, `${rol.nombre} no debe quedarse en Nueva entrada`).not.toHaveURL(/\/elegir-vehiculo/, { timeout: 30000 });
        await foto("rebote-nueva-entrada");
        expect(await ordenActivaDe(request, d.carId), "no se registró ninguna orden").toBeNull();
        return;
      }

      // Elegir el auto del caso.
      await page.getByPlaceholder(/nombre, email, tel[eé]fono o placas/i).fill(d.placas);
      await page.getByRole("button", { name: /buscar/i }).click();
      await expect(page.getByText(d.placas).first()).toBeVisible({ timeout: 30000 });
      await page.locator('input[type="radio"]').first().check();
      await page.getByRole("button", { name: /^continuar$/i }).click();
      await expect(page).toHaveURL(/\/registrar-vehiculo/, { timeout: 30000 });

      // Paso 1 — mecánico y motivo.
      const mecInput = page.locator('input[id^="react-select"][id$="-input"]').first();
      await mecInput.click({ force: true });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.locator("#car-issue-desc").fill(`spec BL-108 UI ${rol.nombre}`);
      await page.getByRole("button", { name: /^siguiente$/i }).click();

      // 1) EL CASO: antes de registrar no hay número de OS en la hoja.
      await expect(folioPendiente(page), "la hoja debe avisar que el folio se asigna al registrar")
        .toHaveText(/se asigna al registrar/i, { timeout: 30000 });
      await expect(folioEnPantalla(page), "no debe haber ningún número de OS antes de registrar").toHaveCount(0);
      await foto("1-hoja-sin-folio");

      // 2) Registrar: aparece el folio real de la orden.
      await page.locator("#selectAll").check();
      const tank = page.locator('[data-entry-sheet-field="fuel_tank"]');
      await tank.getByText("1/2", { exact: true }).click();
      await page.getByRole("button", { name: /servicios preventivos/i }).click();
      await page
        .locator("label", { has: page.locator('input[type="checkbox"]') })
        .filter({ hasText: /servicio de frenos/i })
        .first()
        .click();
      await page.getByPlaceholder(/describa los aspectos generales/i).fill("spec BL-108 UI.");
      await page.getByRole("button", { name: /^registrar entrada$/i }).click();

      await expect
        .poll(async () => (await ordenActivaDe(request, d.carId))?.sheet ?? null, {
          message: "la orden no se registró", timeout: 30000,
        })
        .not.toBeNull();
      const activa = await ordenActivaDe(request, d.carId);
      ordenesCreadas.push(activa.id);
      await expect(folioEnPantalla(page), "tras registrar, la pantalla muestra el folio real")
        .toHaveValue(String(activa.sheet), { timeout: 30000 });
      await expect(folioPendiente(page), "ya registrada, el aviso de pendiente desaparece").toHaveCount(0);
      await foto("2-registrada-folio-real");
    });
  }
});
