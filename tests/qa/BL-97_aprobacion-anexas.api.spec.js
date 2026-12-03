const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ────────────────────────────────────────────────────────────────────────
 * BL-97 — APROBACIÓN DEL CLIENTE PARA COTIZACIONES ANEXAS  @api
 * (rama feat/bl-97-aprobacion-anexas-api) — escrito NUEVO
 *
 * Con el auto ya aprobado, el trabajo adicional se cotiza como ANEXA a la
 * oficial. Antes la anexa no tenía aprobación propia: "Integrar en definitiva"
 * integraba TODAS las pendientes sin registrar que el cliente las aceptó, y
 * no había forma de registrar un rechazo.
 *
 * Contrato nuevo que este spec fija (decisiones de Enrique, 2-dic):
 *   · La anexa nace EN ESPERA del cliente: se edita, no se integra.
 *   · POST .../quotes/:id/annex-approve  { approvedParts, approvedLabor }
 *       por conceptos; la anexa se queda con lo aprobado, lo rechazado se
 *       guarda aparte y va a Seguimientos. Pasa a APROBADA.
 *   · POST .../quotes/:id/annex-reject
 *       marca la ANEXA (no la orden) como RECHAZADA; nunca se integra.
 *       La OS sigue APROBADA y recibe `hasRejectedAnnex`.
 *   · Una anexa respondida no se vuelve a responder ni se edita (409
 *     ANEXA_RESPONDIDA).
 *   · integrate-definitive integra SOLO las aprobadas; sin ninguna: 400
 *     SIN_ANEXAS_APROBADAS.
 *
 * ROJO ESPERADO sin el cambio: el caso 2 (integrar con la anexa en espera
 * respondía 200 e integraba) y todos los de annex-approve / annex-reject
 * (las rutas no existían: 404).
 *
 * CÓMO CORRE (igual que los demás de qa/):
 *   EMULADORES: emuladores + backend local + `node seed_emulator_user.js`
 *     npx playwright test --project=qa tests/qa/BL-97_aprobacion-anexas.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; ID_WORKSHOP, SEED_EMAIL, SEED_PASSWORD (Dueño).
 * ────────────────────────────────────────────────────────────────────────
 */

const API = process.env.API || "http://localhost:3001/v1";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (modo === "emulador" ? "taller-prueba" : null);
if (!ID_WORKSHOP) {
  throw new Error('Falta ID_WORKSHOP (taller real de refac). Ej: $env:ID_WORKSHOP="05Pf..."');
}
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";

// Únicos por corrida. Teléfono: EXACTAMENTE 10 dígitos (estándar OBS31-08).
const S = `${String(Date.now()).slice(-7)}`;
const HORA = 3600 * 1000;

let entryId;
let oficial;
let anexaA; // el cliente acepta la bomba y rechaza la banda
let anexaB; // el cliente la rechaza completa
let anexaC; // se queda en espera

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
    diagnostic: "Hallazgo durante la reparación", parts, clientBringsParts: false,
  });
  expect(c.status, `costeo: ${JSON.stringify(c.body)}`).toBeLessThan(300);
  const g = await call(request, "post", `/entries/${entryId}/costeos/${bloque(c.data).id}/generate-quote`);
  expect(g.status, `cotización: ${JSON.stringify(g.body)}`).toBeLessThan(300);
  return bloque(g.data).quote;
}
const leer = async (request, quoteId) =>
  bloque((await call(request, "get", `/entries/${entryId}/quotes/${quoteId}`)).data);
const leerOS = async (request) => (await call(request, "get", `/entries/${entryId}`)).data;
const integrar = (request) => call(request, "post", `/entries/${entryId}/quotes/integrate-definitive`);
const descripciones = (q) => (q.parts || []).map((p) => p.description).sort();

test.describe("BL-97 — aprobación del cliente para cotizaciones anexas @api", () => {
  test.describe.configure({ mode: "serial" });

  test("preparación: OS aprobada con su cotización oficial", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-97 ${S}`, email: `bl97.${S}@test.com`, phone: `58${S}7`,
      idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    const auto = await call(request, "post", "/cars", {
      clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
      vin: `BL97API${S}000`.slice(0, 17), codeCar: `B97-${S.slice(-4)}`,
      color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
      assigned_mechanic: MECHANIC_ID, status: 1, observations: "spec BL-97 aprobación de anexas",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    entryId = idOf(os.data);

    const hoja = await call(request, "post", `/entries/${entryId}/service-sheet`, {
      car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
      observations: "Hoja del spec BL-97.", km: 48000, fuel_tank: "1/2",
    });
    expect(hoja.status, JSON.stringify(hoja.body)).toBeLessThan(300);
    const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
    expect(hojas.length).toBeGreaterThan(0);

    oficial = await cotizar(request, [partida("Balatas delanteras", 600, 850)]);
    expect(Boolean(oficial.isAnnex), "con la OS en espera no es anexa").toBe(false);
    const sel = await call(request, "put", `/entries/${entryId}/approve-selection`, {
      approvedQuoteId: oficial.id, approvedServiceSheetId: idOf(hojas[0]),
    });
    expect(sel.status, JSON.stringify(sel.body)).toBeLessThan(300);
    const apr = await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" });
    expect(apr.status, JSON.stringify(apr.body)).toBeLessThan(300);
  });

  test("la anexa nace EN ESPERA del cliente y no se puede integrar sin su respuesta", async ({ request }) => {
    anexaA = await cotizar(request, [
      partida("Bomba de agua", 1200, 1600),
      partida("Banda de distribución", 600, 900),
    ]);
    expect(anexaA.isAnnex).toBe(true);
    expect(anexaA.annexStatus ?? "EN_ESPERA", "sin respuesta todavía").toBe("EN_ESPERA");

    // El síntoma: antes esto respondía 200 e integraba la anexa sin que el
    // cliente la hubiera aceptado.
    const r = await integrar(request);
    expect(r.status, `integrar con la anexa en espera: ${JSON.stringify(r.body)}`).toBe(400);
    expect(codigo(r)).toBe("SIN_ANEXAS_APROBADAS");
    expect((await leerOS(request)).approvedSelection?.quoteId, "la oficial sigue siendo la misma").toBe(oficial.id);
    expect((await leer(request, anexaA.id)).integratedIntoQuoteId, "la anexa no se integró").toBeFalsy();
  });

  test("en espera, la anexa todavía se puede editar", async ({ request }) => {
    const r = await call(request, "put", `/entries/${entryId}/quotes/${anexaA.id}`, {
      promiseDate: Date.now() + 72 * HORA,
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  });

  test("validaciones: la oficial no es anexa, y sin conceptos no hay aprobación", async ({ request }) => {
    const sobreOficial = await call(request, "post", `/entries/${entryId}/quotes/${oficial.id}/annex-approve`, {
      approvedParts: [0], approvedLabor: [],
    });
    expect(sobreOficial.status, JSON.stringify(sobreOficial.body)).toBe(400);
    expect(codigo(sobreOficial)).toBe("NO_ES_ANEXA");

    const sinNada = await call(request, "post", `/entries/${entryId}/quotes/${anexaA.id}/annex-approve`, {
      approvedParts: [], approvedLabor: [],
    });
    expect(sinNada.status, JSON.stringify(sinNada.body)).toBe(400);
    expect(codigo(sinNada)).toBe("SIN_CONCEPTOS");
    expect((await leer(request, anexaA.id)).annexStatus ?? "EN_ESPERA", "nada cambió").toBe("EN_ESPERA");
  });

  test("Cliente confirmó por conceptos: se queda lo aprobado y lo rechazado va a Seguimientos", async ({ request }) => {
    // Acepta la bomba (índice 0), rechaza la banda (índice 1).
    const r = await call(request, "post", `/entries/${entryId}/quotes/${anexaA.id}/annex-approve`, {
      approvedParts: [0], approvedLabor: [],
    });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const resp = bloque(r.data);
    expect(resp.approvedCount).toBe(1);
    expect(resp.rejectedCount).toBe(1);
    expect(resp.followupsCreated, "la banda se va a Seguimientos").toBe(1);

    const a = await leer(request, anexaA.id);
    expect(a.annexStatus).toBe("APROBADA");
    expect(descripciones(a), "la anexa se queda con lo aprobado").toEqual(["Bomba de agua"]);
    expect(Number(a.parts[0].costProveedor), "conserva el costo de proveedor").toBe(1200);
    expect(a.annexRejectedParts.map((p) => p.description), "lo rechazado queda registrado").toEqual(["Banda de distribución"]);
    expect(a.annexRespondedBy?.uid, "quién registró la respuesta").toBeTruthy();
    expect(typeof a.annexRespondedAt, "cuándo").toBe("number");
    expect(a.isAnnex, "sigue siendo anexa hasta integrarse").toBe(true);

    // La respuesta vive en la anexa: la orden y la oficial no se tocan.
    const os = await leerOS(request);
    expect(os.approvalState).toBe("APROBADA");
    expect(os.approvedSelection?.quoteId).toBe(oficial.id);
    expect(descripciones(await leer(request, oficial.id))).toEqual(["Balatas delanteras"]);
  });

  test("una anexa respondida no se responde otra vez ni se edita: 409 ANEXA_RESPONDIDA", async ({ request }) => {
    const intentos = {
      "confirmar otra vez": await call(request, "post", `/entries/${entryId}/quotes/${anexaA.id}/annex-approve`, { approvedParts: [0], approvedLabor: [] }),
      "rechazar después de aprobar": await call(request, "post", `/entries/${entryId}/quotes/${anexaA.id}/annex-reject`),
      "editar": await call(request, "put", `/entries/${entryId}/quotes/${anexaA.id}`, { diagnostic: "cambio después de la respuesta" }),
    };
    for (const [que, r] of Object.entries(intentos)) {
      expect(r.status, `${que}: ${JSON.stringify(r.body)}`).toBe(409);
      expect(codigo(r), que).toBe("ANEXA_RESPONDIDA");
    }
    const a = await leer(request, anexaA.id);
    expect(a.annexStatus).toBe("APROBADA");
    expect(a.diagnostic).not.toBe("cambio después de la respuesta");
  });

  test("Cliente rechazó: se marca la ANEXA, la orden sigue aprobada y en servicio", async ({ request }) => {
    anexaB = await cotizar(request, [partida("Amortiguadores traseros", 1500, 2000)]);
    const antes = await leerOS(request);

    const r = await call(request, "post", `/entries/${entryId}/quotes/${anexaB.id}/annex-reject`);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect(bloque(r.data).rejectedCount).toBe(1);
    expect(bloque(r.data).followupsCreated).toBe(1);

    const b = await leer(request, anexaB.id);
    expect(b.annexStatus).toBe("RECHAZADA");
    expect(descripciones(b), "sus partidas quedan como historia").toEqual(["Amortiguadores traseros"]);
    expect(b.annexRespondedBy?.uid).toBeTruthy();

    const os = await leerOS(request);
    expect(os.approvalState, "la orden NO pasa a No Aprobados").toBe("APROBADA");
    expect(os.statusService ?? null, "ni cambia de etapa").toBe(antes.statusService ?? null);
    expect(os.approvedSelection?.quoteId).toBe(oficial.id);
    expect(os.hasRejectedAnnex, "marca para la tarjeta: Adicional rechazado").toBe(true);

    const editar = await call(request, "put", `/entries/${entryId}/quotes/${anexaB.id}`, { diagnostic: "reabrir" });
    expect(editar.status, "una rechazada no se reabre").toBe(409);
    expect(codigo(editar)).toBe("ANEXA_RESPONDIDA");
  });

  test("Integrar en definitiva lleva SOLO lo aprobado: ni la rechazada ni la que sigue en espera", async ({ request }) => {
    anexaC = await cotizar(request, [partida("Filtro de cabina", 150, 250)]);

    const r = await integrar(request);
    expect(r.status, `integrar: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    const definitivaId = bloque(r.data).definitiveQuoteId;
    const definitiva = await leer(request, definitivaId);

    expect(definitiva.isDefinitive).toBe(true);
    expect(descripciones(definitiva), "oficial + lo aprobado de la anexa A").toEqual(["Balatas delanteras", "Bomba de agua"]);
    expect((await leerOS(request)).approvedSelection?.quoteId, "la definitiva es la nueva oficial").toBe(definitivaId);

    expect((await leer(request, anexaA.id)).integratedIntoQuoteId, "la aprobada quedó integrada").toBe(definitivaId);
    const b = await leer(request, anexaB.id);
    expect(b.integratedIntoQuoteId, "la rechazada nunca se integra").toBeFalsy();
    expect(b.annexStatus).toBe("RECHAZADA");
    const c = await leer(request, anexaC.id);
    expect(c.integratedIntoQuoteId, "la que sigue en espera no se toca").toBeFalsy();
    expect(c.annexStatus ?? "EN_ESPERA").toBe("EN_ESPERA");
  });

  test("después de integrar: la integrada no se edita; la que sigue en espera sí; y no hay nada más que integrar", async ({ request }) => {
    const integrada = await call(request, "put", `/entries/${entryId}/quotes/${anexaA.id}`, { diagnostic: "tocar la integrada" });
    expect(integrada.status).toBe(409);

    const enEspera = await call(request, "put", `/entries/${entryId}/quotes/${anexaC.id}`, {
      promiseDate: Date.now() + 96 * HORA,
    });
    expect(enEspera.status, JSON.stringify(enEspera.body)).toBeLessThan(300);

    const otraVez = await integrar(request);
    expect(otraVez.status, JSON.stringify(otraVez.body)).toBe(400);
    expect(codigo(otraVez)).toBe("SIN_ANEXAS_APROBADAS");
  });

  test("cotización inexistente: 404", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/quotes/no-existe-${S}/annex-reject`);
    expect(r.status).toBe(404);
  });
});
