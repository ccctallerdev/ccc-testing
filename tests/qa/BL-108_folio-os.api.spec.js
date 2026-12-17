const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-108 — EL FORMULARIO DE ENTRADA MOSTRABA UN NÚMERO DE OS DISTINTO AL
 * QUE SE GUARDABA  @api   (rama fix/bl-108-folio-os-formulario-front) — NUEVO
 *
 * Visto en QA el 17-dic-2026: el formulario decía «OS: 174» y la orden quedó
 * como 175. El formulario contaba las órdenes del taller y sumaba 1; el
 * servidor numera con un contador que solo avanza. Se desfasan en cuanto se
 * borra una orden.
 *
 * Decisión: el formulario ya NO muestra número antes de registrar; muestra el
 * folio real cuando la orden existe. El arreglo es solo de pantalla. Este spec
 * fija el contrato del servidor en el que ese arreglo se apoya (NO cambia con
 * BL-108; si alguno de estos casos se pone rojo, la pantalla volvería a mentir):
 *   · POST /v1/entries devuelve la orden con su folio en `sheet`.
 *   · El folio lo asigna el servidor: ignora el `sheet` que mande el formulario.
 *   · Los folios son consecutivos y borrar una orden no libera el suyo.
 *   · «órdenes + 1» NO es el siguiente folio después de un borrado.
 *
 * CÓMO CORRE:
 *   EMULADORES: emuladores + backend local + `node seed_emulator_user.js`
 *     npx playwright test --project=qa tests/qa/BL-108_folio-os.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; API, ID_WORKSHOP, SEED_EMAIL, SEED_PASSWORD (Dueño).
 *     Crea un cliente de prueba (@test.com), un auto y dos órdenes; borra las
 *     órdenes al final. Los números de OS que usa NO se recuperan (así
 *     funciona el contador): en refac gasta dos folios por corrida.
 * ─────────────────────────────────────────────────────────────────────────
 */

const API = process.env.API || "http://localhost:3001/v1";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (modo === "emulador" ? "taller-prueba" : null);
if (!ID_WORKSHOP) {
  throw new Error('Falta ID_WORKSHOP (taller real de refac). Ej: $env:ID_WORKSHOP="05Pf..."');
}
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";

// Únicos por corrida. Teléfono: EXACTAMENTE 10 dígitos (estándar OBS31-08).
const S = String(Date.now()).slice(-7);

let clienteId;
let carId;
let primera; // orden que se registra y luego se borra
let segunda; // orden que se registra después del borrado

async function call(request, method, path, body) {
  const res = await request[method](`${API}${path}`, {
    headers: await authHeaders(),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d?._id ?? d;

async function totalDeOrdenes(request) {
  const r = await call(request, "get", `/entries?idWorkshop=${encodeURIComponent(ID_WORKSHOP)}&limit=1&page=1`);
  expect(r.status, `lista de órdenes: ${JSON.stringify(r.body)}`).toBe(200);
  return r.data?.totalDocs ?? r.body?.totalDocs ?? null;
}
async function registrarOrden(request, nota, extra = {}) {
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: clienteId, carId,
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-108 ${nota}`,
    registerDate: Date.now(), approvalState: "EN ESPERA", ...extra,
  });
  expect(os.status, `orden (${nota}): ${JSON.stringify(os.body)}`).toBeLessThan(300);
  return { id: idOf(os.data), sheet: os.data?.sheet };
}

test.describe("BL-108 — el número de OS del formulario es el que se guarda @api", () => {
  test.describe.configure({ mode: "serial" });

  test.afterAll(async ({ request }) => {
    // Órdenes de un solo uso: no dejarlas vivas (sobre todo en refac).
    for (const o of [primera, segunda]) {
      if (o?.id) await call(request, "delete", `/entries/${o.id}`).catch(() => {});
    }
  });

  test("1. preparación: cliente y auto de prueba", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-108 ${S}`, email: `bl108.${S}@test.com`, phone: `53${S}8`,
      idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    clienteId = idOf(cliente.data);
    const auto = await call(request, "post", "/cars", {
      clientId: clienteId, brand: "Nissan", model: "Versa", year: 2021,
      vin: `BL108AP${S}000`.slice(0, 17), codeCar: `B08-${S.slice(-4)}`,
      color: "Blanco", fuel: "Gasolina", transmition: "Manual", km: 42000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
    carId = idOf(auto.data);
  });

  test("2. la orden creada trae su folio, y el servidor ignora el que mande el formulario", async ({ request }) => {
    // 999999 hace de «número que mostraba el formulario».
    primera = await registrarOrden(request, "primera", { sheet: "999999" });
    expect(typeof primera.sheet, `la respuesta trae el folio: ${JSON.stringify(primera)}`).toBe("string");
    expect(primera.sheet, "el folio es un número asignado por el servidor").toMatch(/^[0-9]+$/);
    expect(primera.sheet, "no es el número que mandó el formulario").not.toBe("999999");
    const leida = await call(request, "get", `/entries/${primera.id}`);
    expect(leida.status, JSON.stringify(leida.body)).toBe(200);
    expect(String((leida.data?.entry ?? leida.data)?.sheet), "GET /entries/:id trae el mismo folio").toBe(primera.sheet);
  });

  test("3. EL CASO: tras borrar una orden, «órdenes + 1» ya no es el siguiente folio", async ({ request }) => {
    const borrada = await call(request, "delete", `/entries/${primera.id}`);
    expect(borrada.status, `borrar: ${JSON.stringify(borrada.body)}`).toBeLessThan(300);
    const cuenta = await totalDeOrdenes(request); // lo que usaba el formulario
    primera.id = null; // ya está borrada

    segunda = await registrarOrden(request, "segunda");
    expect(Number(segunda.sheet), "folios consecutivos: el siguiente al de la orden borrada").toBe(Number(primera.sheet) + 1);
    expect(segunda.sheet, "el folio de la orden borrada no se reutiliza").not.toBe(primera.sheet);
    if (cuenta !== null) {
      expect(Number(segunda.sheet), "el número que habría mostrado el formulario (órdenes + 1) NO es el folio real")
        .not.toBe(cuenta + 1);
    }
  });
});
