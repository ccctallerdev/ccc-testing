const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-103 — EL BACK ACEPTABA EDITAR LA COTIZACIÓN OFICIAL YA APROBADA  @api
 * (rama fix/bl-103-candado-oficial-aprobada-api) — escrito NUEVO
 *
 * Síntoma (detectado el 2-dic al programar BL-95): la pantalla no deja editar
 * la cotización oficial una vez aprobada por el cliente, pero el servidor sí:
 * `PUT /entries/:id/quotes/:quoteId` solo tenía el candado de las anexas con
 * respuesta (BL-97). Armando la petición a mano se podían cambiar precios y
 * partidas de lo que el cliente ya aceptó. `DELETE` tampoco tenía candado.
 *
 * Regla (OBS28-08): la cotización aprobada nunca cambia; lo adicional se
 * cotiza como anexa.
 *
 * Contrato que este spec fija:
 *   · Congeladas (409, sin tocar el documento):
 *       - la oficial vigente de una OS APROBADA → COTIZACION_APROBADA
 *         (incluye la definitiva);
 *       - la oficial anterior que ya se integró en una definitiva
 *         → COTIZACION_INTEGRADA.
 *     Aplica a editar (PUT) y a borrar (DELETE).
 *       - una anexa con respuesta del cliente o ya integrada tampoco se
 *         borra (editar ya lo impedía BL-97).
 *   · Siguen editables:
 *       - cualquier cotización con la OS todavía EN ESPERA, aunque ya esté
 *         elegida como oficial (selección sin aprobar);
 *       - una anexa en espera del cliente;
 *       - una cotización candidata (ni oficial ni anexa) de una OS aprobada.
 *   · Registrar un anticipo sobre la oficial aprobada sigue funcionando: va
 *     por su propia ruta y no es "editar la cotización".
 *
 * ESTE SPEC NACE EN ROJO (casos 4, 5 y 8).
 *
 * CÓMO CORRE:
 *   EMULADORES: emuladores + backend local + `node seed_emulator_user.js`
 *     npx playwright test --project=qa tests/qa/BL-103_candado-oficial-aprobada.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; ID_WORKSHOP, SEED_EMAIL, SEED_PASSWORD (Dueño).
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
const HORA = 3600 * 1000;
const PRECIO = 850;
const PRECIO_TRAMPA = 1; // el precio que alguien intentaría poner a mano

let entryId;
let hojaId;
let oficial;
let anexa;
let definitivaId;

async function call(request, method, path, body) {
  const res = await request[method](`${API}${path}`, {
    headers: await authHeaders(),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d?._id ?? d;
const bloque = (d) => (d?.descripcion && typeof d.descripcion === "object" ? d.descripcion : d);
const codigo = (r) => r.body?.errors?.[0]?.message;

const partida = (description, costo, precio) => ({
  description, count: 1, unitPrice: precio, cost: precio, subtotal: precio, state: true,
  costProveedor: costo, utilidad: 25, supplierId: `SUP-${S}`, supplierName: "Refaccionaria ACME",
  availability: "AMARILLO",
});

/** Costeo → cotización (con la OS aprobada nace anexa). */
async function cotizar(request, parts) {
  const c = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "spec BL-103", parts, clientBringsParts: false,
  });
  expect(c.status, `costeo: ${JSON.stringify(c.body)}`).toBeLessThan(300);
  const g = await call(request, "post", `/entries/${entryId}/costeos/${bloque(c.data).id}/generate-quote`);
  expect(g.status, `cotización: ${JSON.stringify(g.body)}`).toBeLessThan(300);
  return bloque(g.data).quote;
}
/** El documento tal como está en la base (sin sanitizador de por medio). */
const enBase = async (quoteId) =>
  (await db().collection("entries").doc(entryId).collection("quotes").doc(String(quoteId)).get()).data();
const editar = (request, quoteId, body) => call(request, "put", `/entries/${entryId}/quotes/${quoteId}`, body);
const borrar = (request, quoteId) => call(request, "delete", `/entries/${entryId}/quotes/${quoteId}`);
/** El intento de cambiarle el precio a mano. */
const cambiarPrecio = (request, quoteId, description) =>
  editar(request, quoteId, { parts: [{ description, count: 1, unitPrice: PRECIO_TRAMPA, cost: PRECIO_TRAMPA, subtotal: PRECIO_TRAMPA }] });

test.describe("BL-103 — candado del back sobre la cotización oficial aprobada @api", () => {
  test.describe.configure({ mode: "serial" });

  test("1. preparación: OS con hoja y cotización, todavía EN ESPERA", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-103 ${S}`, email: `bl103.${S}@test.com`, phone: `50${S}3`,
      idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    const auto = await call(request, "post", "/cars", {
      clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
      vin: `BL103AP${S}000`.slice(0, 17), codeCar: `B03-${S.slice(-4)}`,
      color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
      assigned_mechanic: MECHANIC_ID, status: 1, observations: "spec BL-103 candado de la oficial",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    entryId = idOf(os.data);
    const hoja = await call(request, "post", `/entries/${entryId}/service-sheet`, {
      car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
      observations: "Hoja del spec BL-103.", km: 48000, fuel_tank: "1/2",
    });
    expect(hoja.status, JSON.stringify(hoja.body)).toBeLessThan(300);
    const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
    hojaId = idOf(hojas[0]);
    expect(hojaId).toBeTruthy();
    oficial = await cotizar(request, [partida("Balatas delanteras", 600, PRECIO)]);
  });

  test("2. control: con la OS en espera la cotización se edita", async ({ request }) => {
    const r = await editar(request, oficial.id, { promiseDate: Date.now() + 72 * HORA });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  });

  test("3. control: elegida como oficial pero SIN aprobar, todavía se edita", async ({ request }) => {
    const sel = await call(request, "put", `/entries/${entryId}/approve-selection`, {
      approvedQuoteId: oficial.id, approvedServiceSheetId: hojaId,
    });
    expect(sel.status, JSON.stringify(sel.body)).toBeLessThan(300);
    const r = await editar(request, oficial.id, { promiseDate: Date.now() + 96 * HORA });
    expect(r.status, `selección sin aprobar: ${JSON.stringify(r.body)}`).toBeLessThan(300);
  });

  test("4. EL CASO: aprobada por el cliente, la oficial ya no se puede editar", async ({ request }) => {
    const apr = await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" });
    expect(apr.status, JSON.stringify(apr.body)).toBeLessThan(300);

    const r = await cambiarPrecio(request, oficial.id, "Balatas delanteras");
    expect(r.status, `editar la oficial aprobada: ${JSON.stringify(r.body)}`).toBe(409);
    expect(codigo(r)).toBe("COTIZACION_APROBADA");
    const doc = await enBase(oficial.id);
    expect(Number(doc.parts[0].unitPrice), "el precio aprobado no cambió").toBe(PRECIO);
    expect(Number(doc.parts[0].costProveedor), "ni se perdió el costo de proveedor").toBe(600);

    // Tampoco un cambio "chico".
    const fecha = await editar(request, oficial.id, { promiseDate: Date.now() + 200 * HORA });
    expect(fecha.status, "ni la fecha promesa").toBe(409);
  });

  test("5. la oficial aprobada tampoco se puede borrar", async ({ request }) => {
    const r = await borrar(request, oficial.id);
    expect(r.status, `borrar la oficial aprobada: ${JSON.stringify(r.body)}`).toBe(409);
    expect(codigo(r)).toBe("COTIZACION_APROBADA");
    expect(Boolean((await enBase(oficial.id)).isDeleted), "sigue viva").toBe(false);
  });

  test("6. control: el anticipo sobre la oficial aprobada sigue entrando por su ruta", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/quotes/${oficial.id}/advances`, { amount: 100, note: "spec BL-103" });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect(Number((await enBase(oficial.id)).advance), "anticipo registrado").toBe(100);
  });

  test("7. control: una anexa en espera y una candidata sí se editan con la OS aprobada", async ({ request }) => {
    anexa = await cotizar(request, [partida("Bomba de agua", 1200, 1600)]);
    expect(anexa.isAnnex).toBe(true);
    const a = await editar(request, anexa.id, { promiseDate: Date.now() + 72 * HORA });
    expect(a.status, `anexa en espera: ${JSON.stringify(a.body)}`).toBeLessThan(300);

    // Candidata: creada directo, ni oficial ni anexa.
    const c = await call(request, "post", `/entries/${entryId}/quotes`, {
      diagnostic: "spec BL-103: candidata", labor: [],
      parts: [{ description: "Limpiaparabrisas", count: 1, unitPrice: 200, cost: 200, subtotal: 200 }],
      status: 2, stage: "COTIZACION",
    });
    expect(c.status, JSON.stringify(c.body)).toBeLessThan(300);
    const candidataId = idOf(bloque(c.data));
    const e = await editar(request, candidataId, { promiseDate: Date.now() + 72 * HORA });
    expect(e.status, `candidata: ${JSON.stringify(e.body)}`).toBeLessThan(300);
  });

  test("8. tras integrar: ni la definitiva ni la oficial anterior se pueden editar o borrar", async ({ request }) => {
    const ap = await call(request, "post", `/entries/${entryId}/quotes/${anexa.id}/annex-approve`, { approvedParts: [0], approvedLabor: [] });
    expect(ap.status, JSON.stringify(ap.body)).toBeLessThan(300);
    const int = await call(request, "post", `/entries/${entryId}/quotes/integrate-definitive`);
    expect(int.status, JSON.stringify(int.body)).toBeLessThan(300);
    definitivaId = bloque(int.data).definitiveQuoteId;
    expect(definitivaId).toBeTruthy();

    const def = await cambiarPrecio(request, definitivaId, "Balatas delanteras");
    expect(def.status, `editar la definitiva: ${JSON.stringify(def.body)}`).toBe(409);
    expect(codigo(def)).toBe("COTIZACION_APROBADA");
    expect((await enBase(definitivaId)).parts.length, "la definitiva conserva sus dos refacciones").toBe(2);

    const vieja = await cambiarPrecio(request, oficial.id, "Balatas delanteras");
    expect(vieja.status, `editar la oficial anterior: ${JSON.stringify(vieja.body)}`).toBe(409);
    expect(codigo(vieja)).toBe("COTIZACION_INTEGRADA");
    expect(Number((await enBase(oficial.id)).parts[0].unitPrice), "queda como el cliente la aprobó").toBe(PRECIO);

    expect((await borrar(request, definitivaId)).status, "borrar la definitiva").toBe(409);
    expect((await borrar(request, oficial.id)).status, "borrar la oficial anterior").toBe(409);
    expect(Boolean((await enBase(definitivaId)).isDeleted)).toBe(false);
    expect(Boolean((await enBase(oficial.id)).isDeleted)).toBe(false);

    // La anexa ya integrada: de solo consulta también para borrar.
    const anexaBorrar = await borrar(request, anexa.id);
    expect(anexaBorrar.status, `borrar la anexa integrada: ${JSON.stringify(anexaBorrar.body)}`).toBe(409);
    expect(Boolean((await enBase(anexa.id)).isDeleted)).toBe(false);
  });
});
