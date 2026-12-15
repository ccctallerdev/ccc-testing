const { test, expect } = require("@playwright/test");
const { db, auth, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { signIn, forget } = require("../../qaAuth");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-104 — LA APP OFRECÍA A AUTORIZAR UNA COTIZACIÓN SIN TERMINAR  @api
 * (rama fix/bl-104-cotizacion-lista-cliente-api) — escrito NUEVO
 *
 * Síntoma (detectado el 15-dic al revisar la app contra el back de costeos):
 * desde OBS28-08, "Generar cotización" crea una cotización en etapa
 * COTIZACION a partir del costeo, sin mano de obra y antes de que el Asesor
 * la termine. La app ofrecía a autorizar cualquier cotización en esa etapa,
 * así que el cliente veía "Cotización por autorizar" en ese instante y podía
 * aprobarla a medias (eso la vuelve oficial y dispara el abastecimiento).
 * Con varias candidatas, además, se ofrecía la más nueva y no la que el
 * taller quería enviar. Y tras rechazar, se volvía a ofrecer la misma.
 *
 * Regla (Dev, 15-dic-2026): al guardar, el Asesor decide si es BORRADOR o
 * si se MUESTRA AL CLIENTE. Solo la que lleva la marca se ofrece en la app.
 *
 * Contrato que este spec fija:
 *   · `clientReady: true` en POST/PUT de la cotización sella `clientReadyAt`
 *     (hora del servidor) y `clientReadyBy`; `false` quita la marca; sin la
 *     clave no se toca. `clientReady` nunca se guarda tal cual.
 *   · /app/entries/check-approval solo ofrece una cotización marcada, la
 *     mostrada más recientemente; nunca una anexa.
 *   · /app/entries/:id/quotes y /quotes/:quoteId no entregan borradores
 *     (404 en el detalle, como si no existieran).
 *   · La cuenta CLIENTE que intenta aprobar un borrador recibe 409
 *     COTIZACION_NO_ENVIADA y la orden no cambia.
 *   · Al rechazar, la cotización rechazada deja de ofrecerse (se compara
 *     contra `rejectedDate`, que el servidor ya sellaba) y solo vuelve a
 *     haber pendiente con una mostrada después del rechazo.
 *
 * ESTE SPEC NACE EN ROJO (casos 2, 3, 5, 6, 8 y 9).
 *
 * CÓMO CORRE:
 *   EMULADORES: emuladores + backend local + `node seed_emulator_user.js`
 *     npx playwright test --project=qa tests/qa/BL-104_cotizacion-lista-cliente.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; API, ID_WORKSHOP, SEED_EMAIL, SEED_PASSWORD (Dueño).
 *     Crea una cuenta CLIENTE de prueba (correo @test.com) y la borra al final.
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
const CLIENTE_EMAIL = `bl104.${S}@test.com`;
const CLIENTE_PASSWORD = `Bl104-${S}!`;
const PRECIO = 850;
const MANO_DE_OBRA = 1200;

let entryId;
let carId;
let clienteUid;
let tokenCliente;
let q1; // generada desde el costeo
let q2; // candidata más nueva, sin marca
let q3; // capturada a mano y mostrada al crear
let q4; // la que el taller muestra después del rechazo

/** Llamada firmada por el taller (usuario semilla / Dueño). */
async function call(request, method, path, body) {
  const res = await request[method](`${API}${path}`, {
    headers: await authHeaders(),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
/** Llamada firmada por la cuenta CLIENTE (lo que hace la app). */
async function comoCliente(request, method, path, body) {
  const res = await request[method](`${API}${path}`, {
    headers: { Authorization: `Bearer ${tokenCliente}` },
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
const manoDeObra = (description, precio) => ({
  description, count: 1, unitPrice: precio, cost: precio, subtotal: precio, state: true,
});

/** Costeo → cotización (nace SIN marca: es lo que el Asesor todavía va a terminar). */
async function cotizarDesdeCosteo(request, parts) {
  const c = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "spec BL-104", parts, clientBringsParts: false,
  });
  expect(c.status, `costeo: ${JSON.stringify(c.body)}`).toBeLessThan(300);
  const g = await call(request, "post", `/entries/${entryId}/costeos/${bloque(c.data).id}/generate-quote`);
  expect(g.status, `cotización: ${JSON.stringify(g.body)}`).toBeLessThan(300);
  return bloque(g.data).quote;
}
/** El documento tal como está en la base (sin sanitizador de por medio). */
const cotEnBase = async (quoteId) =>
  (await db().collection("entries").doc(entryId).collection("quotes").doc(String(quoteId)).get()).data();
const osEnBase = async () => (await db().collection("entries").doc(entryId).get()).data();
const guardar = (request, quoteId, body) => call(request, "put", `/entries/${entryId}/quotes/${quoteId}`, body);

/** Lo que la app pregunta en el home: ¿hay cotización por autorizar? */
const pendiente = async (request) => {
  const r = await comoCliente(request, "get", `/app/entries/check-approval/${carId}`);
  expect(r.status, `check-approval: ${JSON.stringify(r.body)}`).toBe(200);
  return bloque(r.data);
};
const idsVisibles = async (request) => {
  const r = await comoCliente(request, "get", `/app/entries/${entryId}/quotes`);
  expect(r.status, `lista de la app: ${JSON.stringify(r.body)}`).toBe(200);
  return (bloque(r.data)?.quotes || []).map((q) => q.id);
};
const detalle = (request, quoteId) => comoCliente(request, "get", `/app/entries/${entryId}/quotes/${quoteId}`);
const todas = (q) => ({
  approvedParts: (q.parts || []).map((_, i) => i),
  approvedLabor: (q.labor || []).map((_, i) => i),
});

test.describe("BL-104 — la app solo ofrece la cotización que el taller mostró @api", () => {
  test.describe.configure({ mode: "serial" });

  test.afterAll(async () => {
    // La cuenta CLIENTE es de un solo uso: no dejarla viva (sobre todo en refac).
    if (clienteUid) await auth().deleteUser(clienteUid).catch(() => {});
  });

  test("1. preparación: OS en espera con hoja + cuenta CLIENTE dueña del auto", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-104 ${S}`, email: CLIENTE_EMAIL, phone: `51${S}4`,
      idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    const auto = await call(request, "post", "/cars", {
      clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2021,
      vin: `BL104AP${S}000`.slice(0, 17), codeCar: `B04-${S.slice(-4)}`,
      color: "Rojo", fuel: "Gasolina", transmition: "Manual", km: 51000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
    carId = idOf(auto.data);
    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId,
      assigned_mechanic: MECHANIC_ID, status: 1, observations: "spec BL-104 cotización lista para el cliente",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    entryId = idOf(os.data);
    const hoja = await call(request, "post", `/entries/${entryId}/service-sheet`, {
      car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
      observations: "Hoja del spec BL-104.", km: 51000, fuel_tank: "1/2",
    });
    expect(hoja.status, JSON.stringify(hoja.body)).toBeLessThan(300);

    // Cuenta de la app: rol CLIENTE firmado + correo verificado. El back la
    // liga sola al cliente por el correo en su primera llamada a /v1/app.
    const cuenta = await auth().createUser({
      email: CLIENTE_EMAIL, password: CLIENTE_PASSWORD, emailVerified: true,
      displayName: `Cliente BL-104 ${S}`,
    });
    clienteUid = cuenta.uid;
    await auth().setCustomUserClaims(clienteUid, { role: "CLIENTE" });
    forget(CLIENTE_EMAIL);
    tokenCliente = await signIn(CLIENTE_EMAIL, CLIENTE_PASSWORD);

    const autos = await comoCliente(request, "get", "/app/cars");
    expect(autos.status, `la cuenta CLIENTE debe entrar a /app: ${JSON.stringify(autos.body)}`).toBe(200);
    const lista = bloque(autos.data)?.cars || bloque(autos.data) || [];
    expect(lista.map((c) => c.id), "el auto del spec debe ser de la cuenta").toContain(carId);
  });

  test("2. EL CASO: la cotización recién generada desde el costeo NO se ofrece en la app", async ({ request }) => {
    q1 = await cotizarDesdeCosteo(request, [partida("Balatas delanteras", 600, PRECIO)]);
    const doc = await cotEnBase(q1.id);
    expect(doc.stage, "nace en etapa COTIZACION (por eso antes se ofrecía)").toBe("COTIZACION");
    expect(doc.clientReadyAt ?? null, "nace sin marca: es un borrador").toBeNull();

    const p = await pendiente(request);
    expect(p.pendingApproval, "el home de la app no debe ofrecer nada por autorizar").toBe(false);
    expect(p.pendingQuoteId ?? null).toBeNull();
    expect(await idsVisibles(request), "el borrador no se lista al cliente").not.toContain(q1.id);
    expect((await detalle(request, q1.id)).status, "ni se sirve por id").toBe(404);
  });

  test("3. la cuenta CLIENTE no puede aprobar un borrador armando la petición a mano", async ({ request }) => {
    const r = await comoCliente(request, "post", `/entries/${entryId}/quotes/${q1.id}/approve-concepts`, todas(q1));
    expect(r.status, `aprobar un borrador: ${JSON.stringify(r.body)}`).toBe(409);
    expect(codigo(r)).toBe("COTIZACION_NO_ENVIADA");
    expect((await osEnBase()).approvalState, "la orden sigue en espera").toBe("EN ESPERA");
  });

  test("4. el Asesor guarda para MOSTRAR AL CLIENTE: ahora sí aparece", async ({ request }) => {
    const antes = Date.now();
    const r = await guardar(request, q1.id, {
      labor: [manoDeObra("Cambio de balatas", MANO_DE_OBRA)],
      clientReady: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);

    const doc = await cotEnBase(q1.id);
    expect(typeof doc.clientReadyAt, "la marca es la hora del servidor").toBe("number");
    expect(doc.clientReadyAt).toBeGreaterThanOrEqual(antes - 5000);
    expect(doc.clientReadyBy?.uid || "", "queda quién la mostró").not.toBe("");
    expect("clientReady" in doc, "`clientReady` no se guarda tal cual").toBe(false);
    expect(Number(doc.parts[0].costProveedor), "el guardado no perdió el costo de proveedor").toBe(600);

    const p = await pendiente(request);
    expect(p.pendingApproval).toBe(true);
    expect(p.pendingQuoteId).toBe(q1.id);
    expect(await idsVisibles(request)).toContain(q1.id);
    const d = await detalle(request, q1.id);
    expect(d.status).toBe(200);
    const texto = JSON.stringify(d.body);
    expect(texto.includes("costProveedor") || texto.includes("utilidad"), "al cliente no le llegan costos").toBe(false);
  });

  test("5. un guardado normal (sin la clave) no quita la marca; guardar como borrador sí", async ({ request }) => {
    const normal = await guardar(request, q1.id, { promiseDate: Date.now() + 72 * 3600 * 1000 });
    expect(normal.status, JSON.stringify(normal.body)).toBeLessThan(300);
    expect((await pendiente(request)).pendingQuoteId, "sigue ofrecida").toBe(q1.id);

    const borrador = await guardar(request, q1.id, { clientReady: false });
    expect(borrador.status, JSON.stringify(borrador.body)).toBeLessThan(300);
    expect((await cotEnBase(q1.id)).clientReadyAt ?? null, "la marca se quitó").toBeNull();
    expect((await pendiente(request)).pendingApproval, "ya no se ofrece").toBe(false);
    expect((await detalle(request, q1.id)).status, "vuelve a ser invisible para el cliente").toBe(404);
  });

  test("6. una candidata MÁS NUEVA sin marca no le gana a la que el taller mostró", async ({ request }) => {
    const mostrar = await guardar(request, q1.id, { clientReady: true });
    expect(mostrar.status, JSON.stringify(mostrar.body)).toBeLessThan(300);
    q2 = await cotizarDesdeCosteo(request, [partida("Discos delanteros", 900, 1400)]);

    const p = await pendiente(request);
    expect(p.pendingQuoteId, "antes se ofrecía la más reciente por fecha de creación").toBe(q1.id);
    const visibles = await idsVisibles(request);
    expect(visibles).toContain(q1.id);
    expect(visibles).not.toContain(q2.id);
  });

  test("7. una cotización capturada a mano puede nacer ya mostrada, y gana por ser la última mostrada", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/quotes`, {
      diagnostic: "spec BL-104 capturada a mano",
      labor: [manoDeObra("Rectificado de discos", 700)],
      parts: [partida("Balatas cerámicas", 800, 1100)],
      status: 2, stage: "COTIZACION", clientReady: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    q3 = bloque(r.data);
    const doc = await cotEnBase(q3.id);
    expect(typeof doc.clientReadyAt).toBe("number");
    expect("clientReady" in doc).toBe(false);
    expect((await pendiente(request)).pendingQuoteId).toBe(q3.id);
  });

  test("8. el cliente rechaza desde la app: queda la fecha y la misma cotización ya no se ofrece", async ({ request }) => {
    const r = await comoCliente(request, "put", `/entries/${entryId}`, { approvalState: "NO APROBADA" });
    expect(r.status, `rechazo desde la app: ${JSON.stringify(r.body)}`).toBeLessThan(300);

    const os = await osEnBase();
    expect(os.approvalState).toBe("NO APROBADA");
    // El servidor sella la fecha del rechazo (ms). Contra ella se decide si
    // una cotización se mostró antes o después.
    const rechazo = typeof os.rejectedDate === "number" ? os.rejectedDate : Date.parse(os.rejectedDate || "");
    expect(Number.isFinite(rechazo) && rechazo > 0, `rejectedDate sellada por el servidor (llegó ${JSON.stringify(os.rejectedDate)})`).toBe(true);
    expect(rechazo, "el rechazo es posterior a la cotización que se había mostrado").toBeGreaterThan((await cotEnBase(q3.id)).clientReadyAt);

    const p = await pendiente(request);
    expect(p.pendingApproval, "antes se volvía a ofrecer la cotización recién rechazada").toBe(false);
  });

  test("9. tras el rechazo el taller muestra otra: se ofrece esa y el cliente la aprueba", async ({ request }) => {
    q4 = await cotizarDesdeCosteo(request, [partida("Balatas económicas", 400, 600)]);
    expect((await pendiente(request)).pendingApproval, "generada pero sin mostrar: todavía nada").toBe(false);

    const mostrar = await guardar(request, q4.id, {
      labor: [manoDeObra("Cambio de balatas", 900)], clientReady: true,
    });
    expect(mostrar.status, JSON.stringify(mostrar.body)).toBeLessThan(300);
    expect((await pendiente(request)).pendingQuoteId).toBe(q4.id);

    const actual = await cotEnBase(q4.id);
    const apr = await comoCliente(request, "post", `/entries/${entryId}/quotes/${q4.id}/approve-concepts`, todas(actual));
    expect(apr.status, `aprobar la mostrada: ${JSON.stringify(apr.body)}`).toBeLessThan(300);

    const os = await osEnBase();
    expect(os.approvalState).toBe("APROBADA");
    expect(String(os.approvedSelection?.quoteId || "")).toBe(q4.id);
    const p = await pendiente(request);
    expect(p.approved, "el home pasa a 'aprobada'").toBe(true);
    expect(await idsVisibles(request), "la oficial se sigue viendo").toContain(q4.id);
  });

  test("10. con la orden aprobada, una anexa sin mostrar no llega al cliente", async ({ request }) => {
    const anexa = await cotizarDesdeCosteo(request, [partida("Líquido de frenos", 150, 260)]);
    expect((await cotEnBase(anexa.id)).isAnnex, "con la OS aprobada nace anexa").toBe(true);
    expect(await idsVisibles(request)).not.toContain(anexa.id);
    expect((await detalle(request, anexa.id)).status).toBe(404);
    const p = await pendiente(request);
    expect(p.approved).toBe(true);
    expect(p.pendingApproval ?? false, "las anexas no se autorizan desde la app (ticket aparte)").toBe(false);
  });
});
