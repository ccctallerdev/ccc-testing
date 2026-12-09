const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-94 — TRABAJO ADICIONAL: LAS REFACCIONES DE LA ANEXA LLEGAN A
 * ABASTECIMIENTO  @api
 * (rama fix/bl-94-anexas-abastecimiento-api) — escrito NUEVO
 *
 * Síntoma (2-dic, al probar OBS28-09): sobre una OS aprobada se cotiza un
 * trabajo adicional (anexa), el cliente lo acepta y se integra en la
 * definitiva; las refacciones de la anexa NO aparecen en Abastecimiento ni
 * comprometen inventario: había que pedirlas a mano.
 *
 * Causa (lectura de código): `integrate-definitive` llama a
 * `applyApprovedSelection` con `skipReservation: true` para no comprometer
 * dos veces lo de la oficial, pero eso se salta TAMBIÉN la reserva, el cálculo
 * de faltantes y las órdenes de las partidas nuevas.
 *
 * Contrato que este spec fija (decisiones de Enrique, 9-dic):
 *   · Las refacciones de la anexa se piden AL INTEGRAR en la definitiva (no
 *     al registrar "Cliente confirmó").
 *   · Al integrar: lo que hay en existencia se compromete y queda como orden
 *     de INVENTARIO; lo que falta y lo de texto libre nace como orden de
 *     compra por proveedor, con el costo de proveedor del costeo.
 *   · Lo de la oficial no se vuelve a pedir ni a comprometer.
 *   · El auto NO retrocede de etapa por el pedido nuevo.
 *   · Si la OS ya está EN REPARACIÓN (el almacén ya se descontó), lo que la
 *     anexa toma de existencia se descuenta en ese momento y no queda
 *     comprometido.
 *   · Integrar dos veces no duplica nada.
 *
 * ESTE SPEC NACE EN ROJO (casos 3, 4 y 6).
 *
 * CÓMO CORRE (igual que los demás de qa/):
 *   EMULADORES: emuladores + backend local + `node seed_emulator_user.js`
 *     npx playwright test --project=qa tests/qa/BL-94_anexas-abastecimiento.api.spec.js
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
const PROVEEDOR = `SUP-${S}`;

const BALATAS = `Balatas delanteras ${S}`; // oficial, texto libre
const BOMBA = `Bomba de agua ${S}`; // anexa, texto libre
const FILTRO = `Filtro de aceite ${S}`; // anexa, inventario: piden 3, hay 1
const ANTICONGELANTE = `Anticongelante ${S}`; // anexa, inventario: piden 1, hay 5

let entryId;
let oficial;
let invFiltro;
let invAnticongelante;
let anexa1;
let anexa2;
let ordenesTrasAprobar;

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

const partida = (description, count, costo, precio, extra = {}) => ({
  description, count, unitPrice: precio, cost: precio, subtotal: count * precio, state: true,
  costProveedor: costo, utilidad: 25, supplierId: PROVEEDOR, supplierName: "Refaccionaria ACME",
  availability: "AMARILLO", ...extra,
});

/** Costeo → cotización (con la OS aprobada nace anexa). */
async function cotizar(request, parts) {
  const c = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "Hallazgo durante la reparación", parts, clientBringsParts: false,
  });
  expect(c.status, `costeo: ${JSON.stringify(c.body)}`).toBeLessThan(300);
  const g = await call(request, "post", `/entries/${entryId}/costeos/${bloque(c.data).id}/generate-quote`);
  expect(g.status, `cotización: ${JSON.stringify(g.body)}`).toBeLessThan(300);
  return bloque(g.data).quote;
}
const leerOS = async (request) => (await call(request, "get", `/entries/${entryId}`)).data;
const leerCotizacion = async (quoteId) =>
  (await db().collection("entries").doc(entryId).collection("quotes").doc(String(quoteId)).get()).data();
const integrar = (request) => call(request, "post", `/entries/${entryId}/quotes/integrate-definitive`);
const aprobarAnexa = (request, quoteId, approvedParts) =>
  call(request, "post", `/entries/${entryId}/quotes/${quoteId}/annex-approve`, { approvedParts, approvedLabor: [] });

/** Órdenes vivas de la OS, leídas directo de Firestore. */
async function ordenes() {
  const snap = await db().collection("purchase_orders").where("entryId", "==", entryId).get();
  return snap.docs.map((d) => d.data()).filter((o) => !o.isDeleted && o.status !== "CANCELLED");
}
/** Cantidad total pedida de una descripción, por origen. */
const pedido = (lista, description, origin) =>
  lista.filter((o) => o.origin === origin)
    .flatMap((o) => o.items || [])
    .filter((i) => i.description === description)
    .reduce((s, i) => s + (Number(i.qty) || 0), 0);
const inventario = async (id) => (await db().collection("inventory").doc(String(id)).get()).data();

async function crearInventario(request, name, stock) {
  const r = await call(request, "post", "/inventory", {
    idWorkshop: ID_WORKSHOP, name, sku: `B94-${name.slice(0, 3).toUpperCase()}-${S}`,
    category: "Motor", brand: "OEM", unit: "pieza", cost: 90, price: 150, stock, minStock: 0,
  });
  expect(r.status, `inventario: ${JSON.stringify(r.body)}`).toBeLessThan(300);
  return idOf(r.data);
}

test.describe("BL-94 — las refacciones de la anexa llegan a Abastecimiento @api", () => {
  test.describe.configure({ mode: "serial" });

  test("1. preparación: OS aprobada; lo de la oficial ya está pedido", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-94 ${S}`, email: `bl94.${S}@test.com`, phone: `54${S}4`,
      idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    const auto = await call(request, "post", "/cars", {
      clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
      vin: `BL94API${S}000`.slice(0, 17), codeCar: `B94-${S.slice(-4)}`,
      color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
      assigned_mechanic: MECHANIC_ID, status: 1, observations: "spec BL-94 anexas y abastecimiento",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    entryId = idOf(os.data);

    const hoja = await call(request, "post", `/entries/${entryId}/service-sheet`, {
      car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
      observations: "Hoja del spec BL-94.", km: 48000, fuel_tank: "1/2",
    });
    expect(hoja.status, JSON.stringify(hoja.body)).toBeLessThan(300);
    const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
    expect(hojas.length).toBeGreaterThan(0);

    invFiltro = await crearInventario(request, FILTRO, 1);
    invAnticongelante = await crearInventario(request, ANTICONGELANTE, 5);

    oficial = await cotizar(request, [partida(BALATAS, 1, 600, 850)]);
    const sel = await call(request, "put", `/entries/${entryId}/approve-selection`, {
      approvedQuoteId: oficial.id, approvedServiceSheetId: idOf(hojas[0]),
    });
    expect(sel.status, JSON.stringify(sel.body)).toBeLessThan(300);
    const apr = await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" });
    expect(apr.status, JSON.stringify(apr.body)).toBeLessThan(300);

    ordenesTrasAprobar = await ordenes();
    expect(pedido(ordenesTrasAprobar, BALATAS, "SUPPLIER"), "las balatas de la oficial nacen pedidas").toBe(1);
  });

  test("2. el cliente confirma la anexa: todavía no se pide nada (se pide al integrar)", async ({ request }) => {
    anexa1 = await cotizar(request, [
      partida(BOMBA, 1, 1200, 1600),
      partida(FILTRO, 3, 90, 150, { inventoryId: invFiltro }),
      partida(ANTICONGELANTE, 1, 90, 150, { inventoryId: invAnticongelante }),
    ]);
    expect(anexa1.isAnnex).toBe(true);
    const r = await aprobarAnexa(request, anexa1.id, [0, 1, 2]);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);

    expect((await ordenes()).length, "sin órdenes nuevas").toBe(ordenesTrasAprobar.length);
    expect(Number((await inventario(invFiltro)).committed) || 0, "sin comprometer").toBe(0);
  });

  test("3. integrar: lo de la anexa nace pedido y comprometido; lo de la oficial no se repite", async ({ request }) => {
    const antes = await leerOS(request);
    const r = await integrar(request);
    expect(r.status, `integrar: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    const definitivaId = bloque(r.data).definitiveQuoteId;

    const lista = await ordenes();
    // Texto libre: se compra completo, con el costo de proveedor del costeo.
    expect(pedido(lista, BOMBA, "SUPPLIER"), "la bomba (texto libre) nace pedida").toBe(1);
    const itemBomba = lista.flatMap((o) => o.items || []).find((i) => i.description === BOMBA);
    expect(Number(itemBomba?.unitCost), "con el costo de proveedor, no el precio al cliente").toBe(1200);
    // Inventario con faltante: piden 3, hay 1 → se compran 2.
    expect(pedido(lista, FILTRO, "SUPPLIER"), "del filtro se pide solo el faltante").toBe(2);
    // Inventario suficiente: no se compra; queda la constancia de INVENTARIO.
    expect(pedido(lista, ANTICONGELANTE, "SUPPLIER"), "el anticongelante no se compra").toBe(0);
    expect(pedido(lista, ANTICONGELANTE, "INVENTORY"), "sale de existencia propia").toBe(1);
    // Lo de la oficial NO se duplica.
    expect(pedido(lista, BALATAS, "SUPPLIER"), "las balatas no se vuelven a pedir").toBe(1);
    // Las órdenes nuevas quedan ligadas a la OS (aparecen en Abastecimiento).
    const nuevas = lista.filter((o) => !ordenesTrasAprobar.some((v) => v.id === o.id));
    expect(nuevas.length, "hay órdenes nuevas para la OS").toBeGreaterThan(0);
    expect(nuevas.every((o) => o.entryId === entryId && o.idWorkshop === ID_WORKSHOP)).toBe(true);

    // Inventario comprometido por lo que pide la anexa.
    expect(Number((await inventario(invFiltro)).committed), "filtro: 3 comprometidos").toBe(3);
    expect(Number((await inventario(invAnticongelante)).committed), "anticongelante: 1 comprometido").toBe(1);
    expect(Number((await inventario(invAnticongelante)).stock), "el físico no baja al integrar").toBe(5);

    // La OS lista lo que falta comprar: lo de antes más lo de la anexa.
    const os = await leerOS(request);
    const faltantes = (os.procurement || []).map((p) => p.description);
    expect(os.needsProcurement).toBe(true);
    expect(faltantes).toEqual(expect.arrayContaining([BALATAS, BOMBA, FILTRO]));
    expect(os.approvedSelection?.quoteId, "la definitiva es la oficial vigente").toBe(definitivaId);
    expect(os.approvalState, "la OS sigue aprobada").toBe(antes.approvalState);

    // Marcas de idempotencia.
    expect((await leerCotizacion(anexa1.id)).reserved, "la anexa queda marcada como abastecida").toBe(true);
    expect((await leerCotizacion(definitivaId)).reserved, "y la definitiva también").toBe(true);
  });

  test("4. integrar otra vez sin anexas nuevas: no duplica órdenes ni compromete de más", async ({ request }) => {
    const antes = await ordenes();
    const r = await integrar(request);
    expect(r.status, JSON.stringify(r.body)).toBe(400);
    expect(codigo(r)).toBe("SIN_ANEXAS_APROBADAS");
    expect((await ordenes()).length).toBe(antes.length);
    expect(Number((await inventario(invFiltro)).committed)).toBe(3);
  });

  test("5. la OS entra a REPARACIÓN: se descuenta el almacén (comportamiento de siempre)", async ({ request }) => {
    const r = await call(request, "put", `/entries/${entryId}`, { statusService: "EN REPARACION" });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const anti = await inventario(invAnticongelante);
    expect(Number(anti.stock), "anticongelante: 5 − 1").toBe(4);
    expect(Number(anti.committed) || 0, "y ya no queda comprometido").toBe(0);
  });

  test("6. segunda anexa con la OS ya en REPARACIÓN: el auto no se mueve y lo de existencia se descuenta de una vez", async ({ request }) => {
    anexa2 = await cotizar(request, [partida(ANTICONGELANTE, 2, 90, 150, { inventoryId: invAnticongelante })]);
    expect(anexa2.isAnnex).toBe(true);
    expect((await aprobarAnexa(request, anexa2.id, [0])).status).toBeLessThan(300);

    const antes = await ordenes();
    const r = await integrar(request);
    expect(r.status, `integrar: ${JSON.stringify(r.body)}`).toBeLessThan(300);

    const os = await leerOS(request);
    expect(os.statusService, "el auto no cambia de etapa").toBe("EN REPARACION");

    const lista = await ordenes();
    expect(pedido(lista, ANTICONGELANTE, "INVENTORY") - pedido(antes, ANTICONGELANTE, "INVENTORY"),
      "constancia de las 2 piezas de existencia").toBe(2);
    expect(pedido(lista, ANTICONGELANTE, "SUPPLIER"), "no se compra: había existencia").toBe(0);

    const anti = await inventario(invAnticongelante);
    expect(Number(anti.stock), "anticongelante: 4 − 2 (el almacén ya se había descontado)").toBe(2);
    expect(Number(anti.committed) || 0, "sin quedar comprometido para siempre").toBe(0);
  });
});
