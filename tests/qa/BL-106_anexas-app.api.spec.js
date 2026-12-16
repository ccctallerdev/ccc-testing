const { test, expect } = require("@playwright/test");
const { db, auth, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { signIn, forget } = require("../../qaAuth");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-106 — EL CLIENTE AUTORIZA O RECHAZA LAS ANEXAS DESDE LA APP  @api
 * (rama feat/bl-106-anexas-app-api) — escrito NUEVO
 *
 * Con la orden ya aprobada, el trabajo adicional se cotiza como ANEXA
 * (BL-97). Hasta ahora el cliente no la veía en la app: el taller registraba
 * su respuesta en la web. Ahora la app la ofrece y el cliente responde.
 *
 * Contrato que este spec fija:
 *   · /v1/app/entries/check-approval/:carId, con la orden aprobada, agrega
 *     `pendingAnnexes` (cuántas) y `pendingAnnexIds` (primero la que se mostró
 *     antes). Solo cuentan las anexas EN ESPERA que el taller guardó para
 *     mostrar al cliente (marca de BL-104).
 *   · POST /v1/app/entries/:id/quotes/:quoteId/annex-approve
 *       { approvedParts, approvedLabor } — por conceptos; mismo efecto que el
 *       "Cliente confirmó" del taller.
 *   · POST /v1/app/entries/:id/quotes/:quoteId/annex-reject
 *   · Las dos verifican que la orden sea del cliente en sesión (403), que la
 *     anexa esté mostrada (404 si es borrador) y que no esté respondida (409).
 *   · Las rutas del taller (/v1/entries/…/annex-*) siguen funcionando igual.
 *   · check-approval mira la orden que está en el taller: una orden anterior
 *     aprobada y ya entregada no tapa a la actual.
 *
 * ESTE SPEC NACE EN ROJO: antes del cambio las rutas /v1/app/…/annex-* no
 * existían (404) y check-approval no traía `pendingAnnexes`.
 *
 * CÓMO CORRE:
 *   EMULADORES: emuladores + backend local + `node seed_emulator_user.js`
 *     npx playwright test --project=qa tests/qa/BL-106_anexas-app.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; API, ID_WORKSHOP, SEED_EMAIL, SEED_PASSWORD (Dueño).
 *     Crea dos cuentas CLIENTE de prueba (@test.com) y una orden simulada, y
 *     las borra al final.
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
const CLIENTE_EMAIL = `bl106.${S}@test.com`;
const INTRUSO_EMAIL = `bl106.intruso.${S}@test.com`;
const PASSWORD = `Bl106-${S}!`;

let entryId;
let carId;
let clienteId;
let clienteUid;
let intrusoUid;
let tokenCliente;
let tokenIntruso;
let oficial;
let a1; // dos refacciones: el cliente aprueba una
let a2; // el cliente la rechaza
let a3; // la responde el taller
let ordenSimuladaId; // orden anterior aprobada y entregada, escrita directo en la base

async function conToken(request, method, path, headers, body) {
  const res = await request[method](`${API}${path}`, { headers, ...(body ? { data: body } : {}) });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
/** Llamada firmada por el taller (usuario semilla / Dueño). */
const call = async (request, method, path, body) => conToken(request, method, path, await authHeaders(), body);
/** Llamada firmada por la cuenta CLIENTE dueña de la orden (lo que hace la app). */
const comoCliente = (request, method, path, body) =>
  conToken(request, method, path, { Authorization: `Bearer ${tokenCliente}` }, body);
const comoIntruso = (request, method, path, body) =>
  conToken(request, method, path, { Authorization: `Bearer ${tokenIntruso}` }, body);

const idOf = (d) => d?.id ?? d?.entryId ?? d?._id ?? d;
const bloque = (d) => (d?.descripcion && typeof d.descripcion === "object" ? d.descripcion : d);
const codigo = (r) => r.body?.errors?.[0]?.message;

const partida = (description, costo, precio) => ({
  description, count: 1, unitPrice: precio, cost: precio, subtotal: precio, state: true,
  costProveedor: costo, utilidad: 25, supplierId: `SUP-${S}`, supplierName: "Refaccionaria ACME",
  availability: "AMARILLO",
});

/** Costeo → cotización. Con la orden aprobada nace ANEXA y SIN mostrar. */
async function cotizarDesdeCosteo(request, parts) {
  const c = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "spec BL-106", parts, clientBringsParts: false,
  });
  expect(c.status, `costeo: ${JSON.stringify(c.body)}`).toBeLessThan(300);
  const g = await call(request, "post", `/entries/${entryId}/costeos/${bloque(c.data).id}/generate-quote`);
  expect(g.status, `cotización: ${JSON.stringify(g.body)}`).toBeLessThan(300);
  return bloque(g.data).quote;
}
const cotEnBase = async (quoteId) =>
  (await db().collection("entries").doc(entryId).collection("quotes").doc(String(quoteId)).get()).data();
const osEnBase = async () => (await db().collection("entries").doc(entryId).get()).data();
const mostrar = async (request, quoteId) => {
  const r = await call(request, "put", `/entries/${entryId}/quotes/${quoteId}`, { clientReady: true });
  expect(r.status, `mostrar al cliente: ${JSON.stringify(r.body)}`).toBeLessThan(300);
};
const aprobacion = async (request) => {
  const r = await comoCliente(request, "get", `/app/entries/check-approval/${carId}`);
  expect(r.status, `check-approval: ${JSON.stringify(r.body)}`).toBe(200);
  return bloque(r.data);
};
const anexaApp = (quien, request, quoteId, accion, body) =>
  quien(request, "post", `/app/entries/${entryId}/quotes/${quoteId}/annex-${accion}`, body);

async function crearCuentaCliente(email) {
  const cuenta = await auth().createUser({ email, password: PASSWORD, emailVerified: true });
  await auth().setCustomUserClaims(cuenta.uid, { role: "CLIENTE" });
  forget(email);
  return { uid: cuenta.uid, token: await signIn(email, PASSWORD) };
}

test.describe("BL-106 — el cliente responde las anexas desde la app @api", () => {
  test.describe.configure({ mode: "serial" });

  test.afterAll(async () => {
    // Cuentas y orden simulada de un solo uso: no dejarlas vivas (sobre todo en refac).
    if (clienteUid) await auth().deleteUser(clienteUid).catch(() => {});
    if (intrusoUid) await auth().deleteUser(intrusoUid).catch(() => {});
    if (ordenSimuladaId) await db().collection("entries").doc(ordenSimuladaId).delete().catch(() => {});
  });

  test("1. preparación: orden APROBADA por el cliente desde la app", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-106 ${S}`, email: CLIENTE_EMAIL, phone: `52${S}6`,
      idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    clienteId = idOf(cliente.data);
    const auto = await call(request, "post", "/cars", {
      clientId: clienteId, brand: "Nissan", model: "Versa", year: 2021,
      vin: `BL106AP${S}000`.slice(0, 17), codeCar: `B06-${S.slice(-4)}`,
      color: "Blanco", fuel: "Gasolina", transmition: "Manual", km: 61000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
    carId = idOf(auto.data);
    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId: clienteId, carId,
      assigned_mechanic: MECHANIC_ID, status: 1, observations: "spec BL-106 anexas desde la app",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    entryId = idOf(os.data);
    const hoja = await call(request, "post", `/entries/${entryId}/service-sheet`, {
      car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
      observations: "Hoja del spec BL-106.", km: 61000, fuel_tank: "1/2",
    });
    expect(hoja.status, JSON.stringify(hoja.body)).toBeLessThan(300);

    ({ uid: clienteUid, token: tokenCliente } = await crearCuentaCliente(CLIENTE_EMAIL));
    ({ uid: intrusoUid, token: tokenIntruso } = await crearCuentaCliente(INTRUSO_EMAIL));

    // Cotización principal: se muestra y el cliente la aprueba completa.
    oficial = await cotizarDesdeCosteo(request, [partida("Balatas delanteras", 600, 850)]);
    await mostrar(request, oficial.id);
    const apr = await comoCliente(request, "post", `/entries/${entryId}/quotes/${oficial.id}/approve-concepts`, {
      approvedParts: [0], approvedLabor: [],
    });
    expect(apr.status, `aprobar la principal: ${JSON.stringify(apr.body)}`).toBeLessThan(300);
    expect((await osEnBase()).approvalState).toBe("APROBADA");

    const p = await aprobacion(request);
    expect(p.approved).toBe(true);
    expect(p.entryId).toBe(entryId);
    expect(p.pendingAnnexes, "sin anexas todavía").toBe(0);
    expect(p.pendingAnnexIds).toEqual([]);
  });

  test("2. una anexa recién generada (borrador) no llega al cliente", async ({ request }) => {
    a1 = await cotizarDesdeCosteo(request, [
      partida("Discos delanteros", 900, 1400),
      partida("Líquido de frenos", 150, 260),
    ]);
    const doc = await cotEnBase(a1.id);
    expect(doc.isAnnex, "con la orden aprobada nace anexa").toBe(true);
    expect(doc.clientReadyAt ?? null, "nace sin mostrar").toBeNull();

    expect((await aprobacion(request)).pendingAnnexes).toBe(0);
    const r = await anexaApp(comoCliente, request, a1.id, "approve", { approvedParts: [0, 1], approvedLabor: [] });
    expect(r.status, `responder un borrador: ${JSON.stringify(r.body)}`).toBe(404);
    expect((await cotEnBase(a1.id)).annexStatus ?? null, "la anexa no cambió").toBeNull();
  });

  test("3. el taller la muestra: la app la ofrece", async ({ request }) => {
    await mostrar(request, a1.id);
    const p = await aprobacion(request);
    expect(p.approved, "la orden sigue aprobada").toBe(true);
    expect(p.pendingAnnexes).toBe(1);
    expect(p.pendingAnnexIds).toEqual([a1.id]);

    const d = await comoCliente(request, "get", `/app/entries/${entryId}/quotes/${a1.id}`);
    expect(d.status).toBe(200);
    const texto = JSON.stringify(d.body);
    expect(texto.includes("costProveedor") || texto.includes("utilidad"), "al cliente no le llegan costos").toBe(false);
  });

  test("4. otra cuenta de cliente no puede responder una anexa ajena", async ({ request }) => {
    const r = await anexaApp(comoIntruso, request, a1.id, "approve", { approvedParts: [0, 1], approvedLabor: [] });
    expect(r.status, `intruso: ${JSON.stringify(r.body)}`).toBe(403);
    const rr = await anexaApp(comoIntruso, request, a1.id, "reject");
    expect(rr.status).toBe(403);
    expect((await cotEnBase(a1.id)).annexStatus ?? null, "la anexa no cambió").toBeNull();
  });

  test("5. EL CASO: el cliente autoriza la anexa por conceptos desde la app", async ({ request }) => {
    const sinNada = await anexaApp(comoCliente, request, a1.id, "approve", { approvedParts: [], approvedLabor: [] });
    expect(sinNada.status, "sin conceptos no se aprueba").toBe(400);
    expect(codigo(sinNada)).toBe("SIN_CONCEPTOS");

    const r = await anexaApp(comoCliente, request, a1.id, "approve", { approvedParts: [0], approvedLabor: [] });
    expect(r.status, `autorizar la anexa: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    expect(bloque(r.data).approvedCount).toBe(1);
    expect(bloque(r.data).rejectedCount).toBe(1);

    const doc = await cotEnBase(a1.id);
    expect(doc.annexStatus).toBe("APROBADA");
    expect(doc.parts.map((x) => x.description), "se queda con lo aprobado").toEqual(["Discos delanteros"]);
    expect(doc.annexRejectedParts.map((x) => x.description), "lo rechazado se guarda aparte").toEqual(["Líquido de frenos"]);
    expect(Number(doc.parts[0].costProveedor), "no se pierde el costo de proveedor").toBe(900);
    expect(doc.annexRespondedBy?.uid, "queda quién respondió: la cuenta del cliente").toBe(clienteUid);

    const os = await osEnBase();
    expect(os.approvalState, "la orden sigue aprobada").toBe("APROBADA");
    expect(String(os.approvedSelection?.quoteId), "la oficial no cambia").toBe(oficial.id);
    expect((await aprobacion(request)).pendingAnnexes, "ya no queda pendiente").toBe(0);

    const otraVez = await anexaApp(comoCliente, request, a1.id, "reject");
    expect(otraVez.status, "una anexa respondida no se vuelve a responder").toBe(409);
    expect(codigo(otraVez)).toBe("ANEXA_RESPONDIDA");
  });

  test("6. varias anexas mostradas: salen todas, primero la que se mostró antes", async ({ request }) => {
    a2 = await cotizarDesdeCosteo(request, [partida("Amortiguadores", 2000, 2900)]);
    a3 = await cotizarDesdeCosteo(request, [partida("Bujías", 300, 520)]);
    // Se muestran al revés de como se crearon: manda el orden en que se mostraron.
    await mostrar(request, a3.id);
    await new Promise((ok) => setTimeout(ok, 20));
    await mostrar(request, a2.id);

    const p = await aprobacion(request);
    expect(p.pendingAnnexes).toBe(2);
    expect(p.pendingAnnexIds).toEqual([a3.id, a2.id]);
  });

  test("7. el cliente rechaza una anexa desde la app: la orden sigue aprobada", async ({ request }) => {
    const r = await anexaApp(comoCliente, request, a2.id, "reject");
    expect(r.status, `rechazar la anexa: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    expect(bloque(r.data).rejectedCount).toBe(1);

    expect((await cotEnBase(a2.id)).annexStatus).toBe("RECHAZADA");
    const os = await osEnBase();
    expect(os.approvalState).toBe("APROBADA");
    expect(os.hasRejectedAnnex, "marca de la tarjeta en la web").toBe(true);
    expect((await aprobacion(request)).pendingAnnexIds).toEqual([a3.id]);
  });

  test("8. el taller sigue pudiendo registrar la respuesta desde la web (misma lógica)", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/quotes/${a3.id}/annex-approve`, {
      approvedParts: [0], approvedLabor: [],
    });
    expect(r.status, `ruta del taller: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    expect((await cotEnBase(a3.id)).annexStatus).toBe("APROBADA");
    expect((await aprobacion(request)).pendingAnnexes).toBe(0);

    const tarde = await anexaApp(comoCliente, request, a3.id, "approve", { approvedParts: [0], approvedLabor: [] });
    expect(tarde.status, "si el taller ya la registró, la app no la vuelve a responder").toBe(409);
    expect(codigo(tarde)).toBe("ANEXA_RESPONDIDA");
  });

  test("9. las rutas de anexa no sirven para la cotización oficial", async ({ request }) => {
    const r = await anexaApp(comoCliente, request, oficial.id, "reject");
    expect(r.status, `rechazar la oficial como si fuera anexa: ${JSON.stringify(r.body)}`).toBe(400);
    expect(codigo(r)).toBe("NO_ES_ANEXA");
    expect((await osEnBase()).approvalState).toBe("APROBADA");
  });

  test("10. una orden anterior aprobada y ya entregada no tapa a la actual", async ({ request }) => {
    // Orden vieja del mismo auto, escrita directo en la base (se borra al final).
    const vieja = await db().collection("entries").add({
      carId: String(carId), clientId: String(clienteId), idWorkshop: ID_WORKSHOP, isDeleted: false,
      approvalState: "APROBADA", statusService: "ENTREGADO", createdAt: Date.now() - 90 * 24 * 3600 * 1000,
      observations: "spec BL-106 orden anterior simulada",
    });
    ordenSimuladaId = vieja.id;

    const anexa = await cotizarDesdeCosteo(request, [partida("Filtro de aire", 120, 240)]);
    await mostrar(request, anexa.id);
    const p = await aprobacion(request);
    expect(p.entryId, "la app debe mirar la orden que está en el taller").toBe(entryId);
    expect(p.pendingAnnexIds).toEqual([anexa.id]);
  });
});
