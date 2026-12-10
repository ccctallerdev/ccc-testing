const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { headersFor, claimsOf } = require("../../qaAuth");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-102 — Al reasignar el mecánico desde Servicios, el mecánico nuevo no ve
 * el auto @ui
 * (rama fix/bl-102-mecanico-reasignado-api, solo back) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Síntoma (9-dic): el Dueño reasigna una orden a otro mecánico desde
 *   Servicios; ese mecánico entra y su Centro de Producción dice "No tienes
 *   autos asignados" y Servicios "0 autos en servicio".
 *
 *   Arreglo (back): el alcance "solo lo suyo" del mecánico acepta los dos
 *   formatos de `assigned_mechanic` (uid a secas del alta y el JSON que guarda
 *   Servicios al reasignar).
 *
 * Datos: UNA orden aprobada (solo mano de obra, sin pedidos pendientes) que
 * nace con el mecánico "de relleno" y se reasigna a la cuenta de Mecánico con
 * el MISMO cuerpo que manda Servicios.jsx.
 *
 * Qué recorre cada rol:
 *   · Mecánico: ve la orden en Producción ("En producción") y en Servicios.
 *     Es el caso del reporte.
 *   · Dueño, Administrador, Asesor, Recepción: la panorámica de Producción
 *     sigue mostrando la orden (la reasignación no la esconde a nadie más).
 *   · Compras: no entra a Producción.
 *
 * Matriz (permissions.config.js): CAN_MOVE_VEHICLE_STAGE → /produccion
 * (Dueño, Administrador, Asesor/Recepción, Mecánico).
 *
 * El rojo→verde del arreglo está en el spec de API (caso 3 en rojo el 9-dic):
 *   tests/qa/BL-102_mecanico-reasignado.api.spec.js
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Emuladores + back local en la rama del fix, front local con
 *   REACT_APP_USE_EMULATORS=true, cuentas de seed_emulator_user.js +
 *   seed_roles_emulador.js.
 *   npx playwright test --project=qa tests/qa/BL-102_mecanico-reasignado.ui.spec.js
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const OTRO_MECANICO = process.env.MECHANIC_ID || "mecanico-prueba";
const HORA = 3600 * 1000;

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", produccion: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", produccion: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", produccion: true, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", produccion: true, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", produccion: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", produccion: true, esElMecanico: true, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S = String(Date.now()).slice(-7);
let os; // { entryId, sheet }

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
const bloque = (d) => (d?.descripcion && typeof d.descripcion === "object" ? d.descripcion : d);

/** Orden aprobada, sin refacciones (sin pedidos que bloqueen), reasignada como lo hace Servicios. */
async function sembrar(request) {
  const mec = ROLES.find((r) => r.esElMecanico);
  const mecHeaders = await headersFor(mec.email, mec.pass);
  const token = String(mecHeaders.Authorization || "").replace(/^Bearer\s+/i, "");
  const mecUid = claimsOf(token).user_id || claimsOf(token).sub;
  expect(mecUid, "uid de la cuenta de mecánico").toBeTruthy();

  // Teléfono: exactamente 10 dígitos, único por corrida (OBS31-08).
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl102 ui ${S}`, email: `bl102ui.${S}@test.com`,
    phone: `51${S}2`, idWorkshop: ID_WORKSHOP, createdBy: OTRO_MECANICO,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `BL102UI${S}000000`.slice(0, 17), codeCar: `B2U-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const entrada = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: OTRO_MECANICO, status: 1, observations: "spec BL-102 UI",
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(entrada, "OS");
  const entryId = idOf(entrada.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-102 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
  expect(hojas.length, "la OS tiene hoja de servicio").toBeGreaterThan(0);
  const cot = await call(request, "post", `/entries/${entryId}/quotes`, {
    diagnostic: "spec BL-102 UI: solo mano de obra",
    labor: [{ description: `Revisión BL102 ${S}`, count: 1, unitPrice: 350, cost: 350, subtotal: 350, state: true }],
    parts: [], status: 2, stage: "COTIZACION", promiseDate: Date.now() + 72 * HORA,
  });
  ok(cot, "cotización");
  ok(await call(request, "put", `/entries/${entryId}/approve-selection`, {
    approvedQuoteId: idOf(bloque(cot.data)), approvedServiceSheetId: idOf(hojas[0]),
  }), "selección oficial");
  ok(await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" }), "aprobar");

  // Reasignación: el mismo cuerpo que manda Servicios.jsx (handleMechanicChange).
  ok(await call(request, "put", `/entries/${entryId}`, {
    assigned_mechanic: JSON.stringify({ type: "registered", id: mecUid }),
    assigned_mechanic_type: "registered",
    assigned_mechanic_id: mecUid,
    assigned_mechanic_name: "",
  }), "reasignar como Servicios");

  const leida = await call(request, "get", `/entries/${entryId}`);
  const sheet = leida.data?.sheet ?? entrada.data?.sheet;
  expect(sheet, "número de OS").toBeTruthy();
  return { entryId, sheet };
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

test.describe("BL-102 — el mecánico reasignado desde Servicios ve su auto, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(120000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    const mec = ROLES.find((r) => r.esElMecanico);
    test.skip(!mec.email || !mec.pass, "Sin credenciales de Mecánico (ROL_MECANICO_EMAIL/PASS)");
    os = await sembrar(request);
    console.log(`BL-102 · OS ${os.sheet} reasignada a la cuenta de mecánico (${os.entryId})`);
  });

  for (const rol of ROLES) {
    test(`BL-102 — ${rol.nombre}`, async ({ page }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(120000);
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      const laOS = page.getByText(new RegExp(`^OS ${os.sheet}$`));

      await entrarComo(page, rol);
      await page.goto("/produccion");

      if (!rol.produccion) {
        await expect(page, `${rol.nombre} no entra a Producción`).not.toHaveURL(/\/produccion/, { timeout: 15000 });
        await foto("sin-produccion");
        return;
      }

      await expect(page.getByText("Centro de Producción")).toBeVisible({ timeout: 30000 });
      if (rol.esElMecanico) {
        // El síntoma: "No tienes autos asignados" con la orden recién reasignada.
        await expect(page.getByRole("button", { name: /En producción \(\d+\)/ })).toBeVisible({ timeout: 30000 });
        await expect(laOS.first(), "el mecánico ve SU orden reasignada").toBeVisible({ timeout: 30000 });
        await expect(page.getByText("No tienes autos asignados")).toHaveCount(0);
        await foto("1-produccion");

        // Y también en Servicios.
        await page.goto("/servicios");
        const buscador = page.getByPlaceholder(/OS o placas/i);
        await expect(buscador).toBeVisible({ timeout: 30000 });
        await buscador.fill(String(os.sheet));
        await buscador.press("Enter");
        await expect(page.getByText(new RegExp(`^OS: ${os.sheet}$`)).first(), "aparece en Servicios").toBeVisible({ timeout: 30000 });
        await foto("2-servicios");
        return;
      }

      // Los demás roles: la panorámica sigue mostrando la orden.
      await expect(laOS.first(), `${rol.nombre} sigue viendo la orden en la panorámica`).toBeVisible({ timeout: 30000 });
      await foto("panoramica");
    });
  }
});
