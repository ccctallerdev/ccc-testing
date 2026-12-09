const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-94 — Trabajo adicional: las refacciones de la anexa llegan a
 * Abastecimiento @ui
 * (rama fix/bl-94-anexas-abastecimiento-api, solo back) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Síntoma (2-dic): se cotiza un trabajo adicional sobre una OS aprobada, el
 *   cliente lo acepta y se integra en la definitiva; la refacción de la anexa
 *   NO aparecía en Abastecimiento: había que pedirla a mano.
 *
 *   Arreglo (back): al "Integrar en definitiva" las refacciones de la anexa se
 *   reservan y nacen como orden de la OS en Abastecimiento.
 *
 * Qué recorre cada rol (cada uno con SU propia OS):
 *   · Dueño, Administrador: integran por pantalla y ven la orden en Abastecimiento.
 *   · Asesor, Recepción: integran por pantalla (la orden se comprueba en la
 *     base); NO entran a Abastecimiento.
 *   · Compras: no entra a la cotización (se integra por API) y SÍ ve la orden
 *     en Abastecimiento, que es donde le toca trabajarla.
 *   · Mecánico: no entra a ninguna de las dos pantallas.
 *
 * Matriz (permissions.config.js): CAN_CREATE_QUOTE → /cotizacion-vista;
 * CAN_GENERATE_PURCHASE_ORDER → /abastecimiento.
 *
 * El rojo→verde del arreglo está en el spec de API (caso 3 en rojo el 9-dic):
 *   tests/qa/BL-94_anexas-abastecimiento.api.spec.js
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Emuladores + back local en la rama del fix, front local con
 *   REACT_APP_USE_EMULATORS=true, cuentas de seed_emulator_user.js +
 *   seed_roles_emulador.js.
 *   npx playwright test --project=qa tests/qa/BL-94_anexas-abastecimiento.ui.spec.js
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";
const HORA = 3600 * 1000;

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", cotiza: true, abastece: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", cotiza: true, abastece: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", cotiza: true, abastece: false, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", cotiza: true, abastece: false, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", cotiza: false, abastece: true, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", cotiza: false, abastece: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S0 = String(Date.now()).slice(-7);
const datosPorRol = {}; // clave → { entryId, anexaId, bomba }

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

const partida = (description, costo, precio, S) => ({
  description, count: 1, unitPrice: precio, cost: precio, subtotal: precio, state: true,
  costProveedor: costo, utilidad: 25, supplierId: `SUP-${S}`, supplierName: "Refaccionaria ACME",
  availability: "AMARILLO",
});

async function cotizarDesdeCosteo(request, entryId, parts) {
  const costeo = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "ROJO · Frenos: Sus frenos están al límite.", parts, clientBringsParts: false,
  });
  ok(costeo, "costeo");
  const gen = await call(request, "post", `/entries/${entryId}/costeos/${bloque(costeo.data).id}/generate-quote`);
  ok(gen, "cotización desde el costeo");
  const quote = bloque(gen.data).quote;
  ok(await call(request, "put", `/entries/${entryId}/quotes/${quote.id}`, {
    promiseDate: Date.now() + 72 * HORA,
  }), "fecha promesa");
  return quote;
}

/** OS aprobada con su oficial y UNA anexa ya aceptada por el cliente (lista para integrar). */
async function sembrar(request, rol, i) {
  // Teléfono: exactamente 10 dígitos, único por rol y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const bomba = `Bomba de agua BL94 ${S}`;
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl94 ui ${S}`, email: `bl94ui.${S}@test.com`,
    phone: `53${S}4`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `BL94UI${S}0000000`.slice(0, 17), codeCar: `B4U-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-94 UI ${rol.clave}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-94 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
  expect(hojas.length, "la OS tiene hoja de servicio").toBeGreaterThan(0);

  const oficial = await cotizarDesdeCosteo(request, entryId, [partida(`Balatas BL94 ${S}`, 600, 850, S)]);
  ok(await call(request, "put", `/entries/${entryId}/approve-selection`, {
    approvedQuoteId: oficial.id, approvedServiceSheetId: idOf(hojas[0]),
  }), "selección oficial");
  ok(await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" }), "aprobar");

  const anexa = await cotizarDesdeCosteo(request, entryId, [partida(bomba, 1200, 1600, S)]);
  expect(anexa.isAnnex, "con la OS aprobada la cotización nace anexa").toBe(true);
  ok(await call(request, "post", `/entries/${entryId}/quotes/${anexa.id}/annex-approve`, {
    approvedParts: [0], approvedLabor: [],
  }), "Cliente confirmó la anexa");
  return { entryId, anexaId: anexa.id, bomba, sheet: os.data?.sheet };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

/** Piezas de esa descripción pedidas a proveedor para la OS (leído de la base). */
async function pedidoEnBase(d) {
  const snap = await db().collection("purchase_orders").where("entryId", "==", d.entryId).get();
  return snap.docs.map((x) => x.data())
    .filter((o) => !o.isDeleted && o.status !== "CANCELLED" && o.origin === "SUPPLIER")
    .flatMap((o) => o.items || [])
    .filter((i) => i.description === d.bomba)
    .reduce((s, i) => s + (Number(i.qty) || 0), 0);
}

test.describe.configure({ mode: "default" });

test.describe("BL-94 — las refacciones de la anexa llegan a Abastecimiento, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(240000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, rol, i++);
  });

  for (const rol of ROLES) {
    test(`BL-94 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(150000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      expect(await pedidoEnBase(d), "antes de integrar la bomba no está pedida").toBe(0);
      await entrarComo(page, rol);

      // ── 1. Integrar en definitiva ──
      await page.goto(`/cotizacion-vista/${d.entryId}?quoteId=${d.anexaId}`);
      if (rol.cotiza) {
        const integrar = page.getByRole("button", { name: /integrar en definitiva/i });
        await expect(integrar).toBeVisible({ timeout: 30000 });
        await integrar.click();
        await expect(page.getByText(/Cotización definitiva/).first()).toBeVisible({ timeout: 30000 });
        await foto("1-definitiva");
      } else {
        // Sin permiso de cotizar: la vista lo rebota; integra el Dueño por API.
        await expect(page, `${rol.nombre} no debe quedarse en la cotización`).not.toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
        ok(await call(request, "post", `/entries/${d.entryId}/quotes/integrate-definitive`), "integrar por API");
      }

      // ── 2. La refacción de la anexa quedó pedida para la OS ──
      await expect.poll(() => pedidoEnBase(d), { message: "la bomba de la anexa nace pedida", timeout: 15000 }).toBe(1);

      // ── 3. Abastecimiento ──
      await page.goto("/abastecimiento");
      if (!rol.abastece) {
        await expect(page, `${rol.nombre} no entra a Abastecimiento`).not.toHaveURL(/\/abastecimiento/, { timeout: 15000 });
        await foto("3-sin-abastecimiento");
        return;
      }
      const tarjeta = page.locator("div.rounded-xl.border.bg-white.p-4").filter({ hasText: d.bomba });
      await expect(tarjeta, `${rol.nombre}: la orden de la anexa debe verse en Abastecimiento`).toBeVisible({ timeout: 20000 });
      await expect(tarjeta.first(), "es una orden por pedir, no una ya recibida").toContainText(/hacer pedido|en espera/i);
      await foto("3-abastecimiento");
      console.log(`BL-94 · ${rol.nombre}: OS ${d.sheet ?? "?"} · ${d.bomba}`);
    });
  }
});
