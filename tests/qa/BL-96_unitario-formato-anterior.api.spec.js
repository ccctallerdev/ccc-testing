const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { headersFor } = require("../../qaAuth");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-96 — COTIZACIONES CON FORMATO ANTERIOR: PRECIO UNITARIO  @api
 * (rama fix/bl-96-unitario-formato-anterior-api) — escrito NUEVO
 *
 * Síntoma (2-dic): en cotizaciones anteriores a BL-15 el Asesor ve el precio
 * unitario en $0.00 y el Dueño lo ve dividido entre la cantidad.
 *
 * Causa: esas partidas solo guardan `cost` (que en una cotización es el precio
 * unitario AL CLIENTE). El sanitizador trata `cost` como costo de proveedor y
 * se lo quita al Asesor; sin `unitPrice`, al Asesor no le llega ningún
 * unitario. Además el POST todavía ACEPTABA partidas solo con `cost` y las
 * guardaba así (los seeds las creaban): el formato anterior seguía naciendo.
 *
 * Contrato que este spec fija:
 *   1. POST /entries/:id/quotes con partidas que traen SOLO `cost` → se
 *      guardan con `unitPrice` (canónico) y `cost` como espejo.
 *   2. El Asesor lee esa cotización con `unitPrice` y `subtotal`; `cost` y
 *      `costProveedor` no le viajan.
 *   3. Una cotización de formato anterior YA guardada (sembrada directo en
 *      Firestore, como las de refac) sigue leyéndose: al Dueño le llega
 *      `cost`; al Asesor le llegan `count` y `subtotal`, que es de donde el
 *      front deduce el unitario mientras no pase el backfill.
 *   4. Un borrador de costeo (sin precios) no recibe un `unitPrice` inventado.
 *
 * El rojo→verde de las reglas está en los unitarios:
 *   ccc-backend/functions: npm run test:bl-96:unit   (5 en rojo antes del fix)
 *   ccc-frontend: src/handle/BL-96_unitario-formato-anterior.test.js (6 en rojo)
 *
 * CÓMO CORRE:
 *   EMULADORES: emuladores + backend local (rama del fix) + seed_emulator_user.js
 *   + seed_roles_emulador.js
 *     npx playwright test --project=qa tests/qa/BL-96_unitario-formato-anterior.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; ID_WORKSHOP, SEED_EMAIL/SEED_PASSWORD (Dueño),
 *     ROL_ASESOR_EMAIL/ROL_ASESOR_PASS.
 * ─────────────────────────────────────────────────────────────────────────
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
if (!ID_WORKSHOP) {
  throw new Error('Falta ID_WORKSHOP (taller real de refac). Ej: $env:ID_WORKSHOP="05Pf..."');
}
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";
const ASESOR_EMAIL = process.env.ROL_ASESOR_EMAIL || (EMU ? "asesor@ccc.test" : undefined);
const ASESOR_PASS = process.env.ROL_ASESOR_PASS || (EMU ? "prueba123" : undefined);

// Únicos por corrida. Teléfono: EXACTAMENTE 10 dígitos (estándar OBS31-08).
const S = String(Date.now()).slice(-7);

// Los números del caso real de refac (OS #15): 2 discos a $2,400 = $4,800.
const REFACCION = { description: `Discos de freno delanteros ${S}`, count: 2, cost: 2400, subtotal: 4800, state: true };
const MANO_OBRA = { description: `Cambio de bujías ${S}`, count: 0.5, cost: 250, subtotal: 125, state: true };

let entryId;
let quotePost; // creada por la API (debe nacer canónica)
let quoteVieja; // sembrada directo en Firestore (formato anterior real)

async function call(request, method, path, body, headers) {
  const res = await request[method](`${API}${path}`, {
    headers: headers || (await authHeaders()),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d?._id ?? d;
const bloque = (d) => (d?.descripcion && typeof d.descripcion === "object" ? d.descripcion : d);
const leer = async (request, quoteId, headers) => {
  const r = await call(request, "get", `/entries/${entryId}/quotes/${quoteId}`, null, headers);
  expect(r.status, `GET cotización: ${JSON.stringify(r.body)}`).toBe(200);
  const q = bloque(r.data);
  return q?.quote ?? q;
};

test.describe("BL-96 — precio unitario en cotizaciones de formato anterior @api", () => {
  test.describe.configure({ mode: "serial" });

  test("preparación: OS nueva", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-96 ${S}`, email: `bl96.${S}@test.com`, phone: `55${S}6`,
      idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    const auto = await call(request, "post", "/cars", {
      clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
      vin: `BL96VIN${S}000`.slice(0, 17), codeCar: `B96-${S.slice(-4)}`,
      color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
      assigned_mechanic: MECHANIC_ID, status: 1, observations: "spec BL-96 API",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    entryId = idOf(os.data);
    expect(entryId).toBeTruthy();
  });

  test("POST con partidas que traen SOLO `cost` → se guardan con `unitPrice`", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/quotes`, {
      diagnostic: "spec BL-96: cuerpo con formato anterior",
      parts: [REFACCION], labor: [MANO_OBRA], status: 2, stage: "COTIZACION",
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    quotePost = idOf(bloque(r.data));
    expect(quotePost, `id de la cotización: ${JSON.stringify(r.body)}`).toBeTruthy();

    // Lo persistido, leído directo de Firestore (sin sanitizador de por medio).
    const doc = (await db().collection("entries").doc(entryId).collection("quotes").doc(String(quotePost)).get()).data();
    expect(Number(doc.parts[0].unitPrice), "refacción: unitPrice escrito").toBe(2400);
    expect(Number(doc.parts[0].cost), "refacción: cost queda como espejo").toBe(2400);
    expect(Number(doc.parts[0].subtotal), "refacción: el subtotal no cambia").toBe(4800);
    expect(Number(doc.labor[0].unitPrice), "mano de obra: unitPrice escrito").toBe(250);
    expect(Number(doc.labor[0].subtotal), "mano de obra: el subtotal no cambia").toBe(125);

    const dueno = await leer(request, quotePost);
    expect(Number(dueno.parts[0].unitPrice), "el Dueño lee el unitario sin dividir").toBe(2400);
  });

  test("el Asesor lee esa cotización con unitario; `cost` no le viaja", async ({ request }) => {
    test.skip(!ASESOR_EMAIL || !ASESOR_PASS, "Sin credenciales de Asesor (ROL_ASESOR_EMAIL/ROL_ASESOR_PASS)");
    const asesor = await leer(request, quotePost, await headersFor(ASESOR_EMAIL, ASESOR_PASS));
    expect(Number(asesor.parts[0].unitPrice), "el Asesor ve $2,400, no $0.00").toBe(2400);
    expect(Number(asesor.parts[0].subtotal)).toBe(4800);
    expect(Number(asesor.labor[0].unitPrice)).toBe(250);
    expect(asesor.parts[0].cost, "`cost` sigue censurado para el Asesor").toBeUndefined();
    expect(asesor.parts[0].costProveedor, "y el costo de proveedor también").toBeUndefined();
  });

  test("cotización de formato anterior ya guardada: al Asesor le llegan cantidad y subtotal", async ({ request }) => {
    // Así están las 34 cotizaciones viejas de refac: partidas con `cost` y sin `unitPrice`.
    const ref = db().collection("entries").doc(entryId).collection("quotes").doc();
    await ref.set({
      diagnostic: "spec BL-96: formato anterior sembrado directo",
      parts: [REFACCION], labor: [MANO_OBRA],
      status: 2, stage: "COTIZACION", quoteNumber: 90,
      createdAt: Date.now(), updatedAt: Date.now(),
    });
    quoteVieja = ref.id;

    const dueno = await leer(request, quoteVieja);
    expect(dueno.parts[0].unitPrice, "sigue en formato anterior (sin backfill)").toBeUndefined();
    expect(Number(dueno.parts[0].cost), "al Dueño le llega `cost`, que es el unitario").toBe(2400);
    expect(Number(dueno.parts[0].subtotal)).toBe(4800);

    test.skip(!ASESOR_EMAIL || !ASESOR_PASS, "Sin credenciales de Asesor (ROL_ASESOR_EMAIL/ROL_ASESOR_PASS)");
    const asesor = await leer(request, quoteVieja, await headersFor(ASESOR_EMAIL, ASESOR_PASS));
    expect(asesor.parts[0].cost, "al Asesor NO le llega `cost`").toBeUndefined();
    expect(Number(asesor.parts[0].count), "sí le llega la cantidad").toBe(2);
    expect(Number(asesor.parts[0].subtotal), "y el subtotal: de ahí sale el unitario en pantalla").toBe(4800);
    expect(Number(asesor.labor[0].subtotal)).toBe(125);
  });

  test("borrador de costeo (sin precios): no se inventa `unitPrice`", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/quotes`, {
      diagnostic: "spec BL-96: borrador sin precios",
      parts: [{ description: `Balatas ${S}`, count: 2, cost: "", subtotal: 0 }],
      labor: [{ description: `Cambio de balatas ${S}`, count: 1, cost: "", subtotal: 0 }],
      status: 2, stage: "COSTEO",
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const id = idOf(bloque(r.data));
    const doc = (await db().collection("entries").doc(entryId).collection("quotes").doc(String(id)).get()).data();
    expect(doc.parts[0].unitPrice, "refacción sin precio: sin unitPrice").toBeUndefined();
    expect(doc.labor[0].unitPrice, "mano de obra sin precio: sin unitPrice").toBeUndefined();
  });
});
