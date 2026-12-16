const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { headersFor } = require("../../qaAuth");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-103 — Candado del back sobre la cotización oficial aprobada @ui
 * (ramas fix/bl-103-candado-oficial-aprobada-api y -front) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 *   La pantalla ya impedía editar la cotización oficial aprobada; el
 *   servidor no. Este spec comprueba, POR ROL, las dos mitades:
 *
 *   1. Pantalla (no cambia con este arreglo): quien puede cotizar (Dueño,
 *      Administrador, Asesor, Recepción) abre el editor de la oficial
 *      aprobada y ve el aviso "Cotización oficial aprobada", sin formulario.
 *      Compras y Mecánico no entran al editor.
 *   2. Servidor (lo nuevo): con el token de CADA rol, el intento directo de
 *      editar (PUT) o borrar (DELETE) la oficial aprobada responde 409 y la
 *      cotización queda igual. Ningún rol la puede cambiar "por fuera".
 *
 *   3. Pantalla (lo nuevo del front): el editor de la oficial ANTERIOR ya
 *      integrada en una definitiva abría el formulario por dirección directa
 *      y fallaba al guardar. Ahora muestra "Cotización de solo consulta".
 *
 * Datos: UNA orden aprobada y UNA orden con definitiva, compartidas; todos los intentos son rechazados,
 * así que no cambia entre un rol y otro.
 *
 * Matriz (permissions.config.js): CAN_CREATE_QUOTE → /cotizacion-editar.
 *
 * El rojo→verde del arreglo está en el spec de API (caso 4 en rojo el 9-dic):
 *   tests/qa/BL-103_candado-oficial-aprobada.api.spec.js
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Emuladores + back local en la rama del fix, front local con
 *   REACT_APP_USE_EMULATORS=true, cuentas de seed_emulator_user.js +
 *   seed_roles_emulador.js.
 *   npx playwright test --project=qa tests/qa/BL-103_candado-oficial-aprobada.ui.spec.js
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";
const HORA = 3600 * 1000;
const PRECIO = 850;

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", cotiza: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", cotiza: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", cotiza: true, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", cotiza: true, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", cotiza: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", cotiza: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S = String(Date.now()).slice(-7);
let os; // { entryId, quoteId }
let integrada; // { entryId, quoteId (oficial anterior), definitivaId }

async function call(request, method, path, body, headers) {
  const res = await request[method](`${API}${path}`, {
    headers: headers || (await authHeaders()),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d;
const ok = (r, msg) => expect(r.status, `${msg}: ${JSON.stringify(r.body)}`).toBeLessThan(300);
const bloque = (d) => (d?.descripcion && typeof d.descripcion === "object" ? d.descripcion : d);
const enBase = async () =>
  (await db().collection("entries").doc(os.entryId).collection("quotes").doc(String(os.quoteId)).get()).data();

/** Orden APROBADA con su cotización oficial (una refacción a $850). */
async function sembrar(request, n = 3) {
  // Teléfono: exactamente 10 dígitos, único por corrida (OBS31-08).
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl103 ui ${S} ${n}`, email: `bl103ui.${S}.${n}@test.com`,
    phone: `57${S}${n}`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `BL103U${n}${S}000000`.slice(0, 17), codeCar: `B3${n}-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const entrada = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: "spec BL-103 UI",
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(entrada, "OS");
  const entryId = idOf(entrada.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-103 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
  expect(hojas.length, "la OS tiene hoja de servicio").toBeGreaterThan(0);
  const cot = await call(request, "post", `/entries/${entryId}/quotes`, {
    diagnostic: "spec BL-103 UI",
    labor: [],
    parts: [{ description: `Balatas BL103 ${S}`, count: 1, unitPrice: PRECIO, cost: PRECIO, subtotal: PRECIO, state: true }],
    status: 2, stage: "COTIZACION", promiseDate: Date.now() + 72 * HORA,
  });
  ok(cot, "cotización");
  const quoteId = idOf(bloque(cot.data));
  ok(await call(request, "put", `/entries/${entryId}/approve-selection`, {
    approvedQuoteId: quoteId, approvedServiceSheetId: idOf(hojas[0]),
  }), "selección oficial");
  ok(await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" }), "aprobar");
  return { entryId, quoteId };
}

/** Orden con definitiva: oficial + anexa aprobada por el cliente, integradas. */
async function sembrarIntegrada(request) {
  const base = await sembrar(request, 4);
  const c = await call(request, "post", `/entries/${base.entryId}/costeos`, {
    diagnostic: "spec BL-103 UI: anexa", clientBringsParts: false,
    parts: [{
      description: `Bomba BL103 ${S}`, count: 1, cost: 1600, unitPrice: 1600, subtotal: 1600, state: true,
      costProveedor: 1200, utilidad: 25, supplierId: `SUP-${S}`, supplierName: "Refaccionaria ACME",
      availability: "AMARILLO",
    }],
  });
  ok(c, "costeo de la anexa");
  const g = await call(request, "post", `/entries/${base.entryId}/costeos/${bloque(c.data).id}/generate-quote`);
  ok(g, "anexa");
  const anexaId = idOf(bloque(g.data).quote);
  ok(await call(request, "post", `/entries/${base.entryId}/quotes/${anexaId}/annex-approve`, { approvedParts: [0], approvedLabor: [] }), "el cliente aprueba la anexa");
  const int = await call(request, "post", `/entries/${base.entryId}/quotes/integrate-definitive`);
  ok(int, "integrar");
  const entrada = (await db().collection("entries").doc(base.entryId).get()).data();
  const definitivaId = String(entrada.approvedSelection.quoteId);
  expect(definitivaId, "la definitiva es la nueva oficial").not.toBe(String(base.quoteId));
  return { ...base, definitivaId };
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

test.describe("BL-103 — nadie edita ni borra la oficial aprobada, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(120000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    os = await sembrar(request);
    integrada = await sembrarIntegrada(request);
    console.log(`BL-103 · orden aprobada de prueba: /cotizacion-vista/${os.entryId}?quoteId=${os.quoteId}`);
    console.log(`BL-103 · orden con definitiva (oficial anterior): /cotizacion-editar/${integrada.entryId}?quoteId=${integrada.quoteId}`);
  });

  for (const rol of ROLES) {
    test(`BL-103 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(120000);
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      // ── 1. Pantalla: el editor de la oficial aprobada ──
      await entrarComo(page, rol);
      await page.goto(`/cotizacion-editar/${os.entryId}?quoteId=${os.quoteId}`);
      if (rol.cotiza) {
        await expect(page.getByRole("heading", { name: "Cotización oficial aprobada" })).toBeVisible({ timeout: 30000 });
        await expect(page.getByRole("button", { name: /^Guardar( borrador| y mostrar al cliente)?$/ }), "sin formulario para guardar").toHaveCount(0);
        await foto("1-editor-bloqueado");
      } else {
        await expect(page, `${rol.nombre} no entra al editor`).not.toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
        await foto("1-sin-editor");
      }

      // ── 2. Servidor: el intento directo con el token de ESTE rol ──
      const propios = await headersFor(rol.email, rol.pass);
      const editar = await call(request, "put", `/entries/${os.entryId}/quotes/${os.quoteId}`, {
        parts: [{ description: "Balatas", count: 1, unitPrice: 1, cost: 1, subtotal: 1 }],
      }, propios);
      expect(editar.status, `${rol.nombre} intenta editar por fuera: ${JSON.stringify(editar.body)}`).toBe(409);
      expect(editar.body?.errors?.[0]?.message).toBe("COTIZACION_APROBADA");

      const borrar = await call(request, "delete", `/entries/${os.entryId}/quotes/${os.quoteId}`, null, propios);
      expect(borrar.status, `${rol.nombre} intenta borrar por fuera: ${JSON.stringify(borrar.body)}`).toBe(409);

      const doc = await enBase();
      expect(Number(doc.parts[0].unitPrice), "el precio aprobado sigue igual").toBe(PRECIO);
      expect(Boolean(doc.isDeleted), "y la cotización sigue viva").toBe(false);

      // ── 3. Pantalla: el editor de la oficial ANTERIOR ya integrada ──
      await page.goto(`/cotizacion-editar/${integrada.entryId}?quoteId=${integrada.quoteId}`);
      if (rol.cotiza) {
        await expect(page.getByRole("heading", { name: "Cotización de solo consulta" })).toBeVisible({ timeout: 30000 });
        await expect(page.getByRole("button", { name: /^Guardar( borrador| y mostrar al cliente)?$/ }), "sin formulario para guardar").toHaveCount(0);
        await foto("3-integrada-solo-consulta");
      } else {
        await expect(page, `${rol.nombre} no entra al editor`).not.toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
      }
    });
  }
});
