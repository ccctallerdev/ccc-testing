const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * OBS28-08 — HISTORIAL DE COSTEOS  @api
 *
 * Lo que reportó Roberto (28-oct, ampliado el 11-nov): "No hay historial de
 * costeo". El Costeo debe seguir consultable después de generar la
 * cotización, y debe poderse sacar una cotización nueva partiendo de los
 * proveedores originales.
 *
 * Causa (lectura de código, 1-dic): el costeo ERA una cotización con
 * `stage: "COSTEO"`; al ponerle precios el editor guardaba sobre el MISMO
 * documento con `stage: "COTIZACION"`, así que el costeo dejaba de existir.
 *
 * Contrato nuevo que este spec fija (decisiones de Enrique, 1-dic):
 *   · El costeo es un documento propio de la OS: /entries/:id/costeos
 *   · BORRADOR  → se corrige en sitio (no crea renglón en el historial).
 *   · USADO     → ya generó cotización; queda congelado (409 COSTEO_USADO).
 *   · Costeo nuevo: en blanco o "a partir de" uno anterior (copia líneas).
 *   · Generar cotización crea una cotización NUEVA; nunca modifica una
 *     cotización existente.
 *
 * ESTE SPEC NACE EN ROJO: las rutas /costeos todavía no existen.
 *
 * CÓMO CORRE (igual que los demás de qa/):
 *   EMULADORES: emuladores + backend local + `node seed_emulator_user.js`
 *     npx playwright test --project=qa tests/qa/OBS28-08_historial-costeos.api.spec.js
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
const S = `${String(Date.now()).slice(-7)}`;
const TELEFONO = `55${S}0`;
const VIN = `OB28VIN${S}000`.slice(0, 17);

const COSTO = 600;
const COSTO_CORREGIDO = 640;
const PRECIO = 850;
const PRECIO_ASESOR = 990;
const PROVEEDOR = `SUP-${S}`;

let entryId;
let costeo1;
let costeo2;
let quote1;

async function call(request, method, path, body) {
  const res = await request[method](`${API}${path}`, {
    headers: await authHeaders(),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d?._id ?? d;
/** Algunas rutas envuelven el resultado en `descripcion`; se pela si viene así. */
const bloque = (d) => (d?.descripcion && typeof d.descripcion === "object" ? d.descripcion : d);

async function listarCosteos(request) {
  const r = await call(request, "get", `/entries/${entryId}/costeos`);
  expect(r.status, `GET /costeos: ${JSON.stringify(r.body)}`).toBe(200);
  return bloque(r.data)?.costeos || [];
}
async function listarCotizaciones(request) {
  const r = await call(request, "get", `/entries/${entryId}/quotes?limit=50`);
  return bloque(r.data)?.quotes || [];
}

const lineaCosteo = (costoProveedor) => ({
  description: "Balatas delanteras",
  count: 2,
  unitPrice: PRECIO,
  cost: PRECIO,
  subtotal: 2 * PRECIO,
  state: true,
  costProveedor: costoProveedor,
  utilidad: 41.67,
  supplierId: PROVEEDOR,
  supplierName: "Refaccionaria ACME",
  availability: "VERDE",
});
const cuerpoCosteo = (costoProveedor) => ({
  diagnostic: "ROJO · Frenos: balatas al límite",
  parts: [lineaCosteo(costoProveedor)],
  clientBringsParts: false,
});

test.describe("OBS28-08 — historial de costeos @api", () => {
  test.describe.configure({ mode: "serial" });

  test("preparación: una OS nueva no tiene costeos", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente OBS28-08 ${S}`,
      email: `obs2808.${S}@test.com`,
      phone: TELEFONO,
      idWorkshop: ID_WORKSHOP,
      createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    const clientId = idOf(cliente.data);

    const auto = await call(request, "post", "/cars", {
      clientId, brand: "Nissan", model: "Versa", year: 2020,
      vin: VIN, codeCar: `OB-${S.slice(-5)}`,
      color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);

    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId, carId: idOf(auto.data),
      assigned_mechanic: MECHANIC_ID, status: 1,
      observations: "spec OBS28-08 historial de costeos",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    entryId = idOf(os.data);

    expect(await listarCosteos(request), "el historial de una OS nueva está vacío").toHaveLength(0);
  });

  test("crear un costeo: nace en BORRADOR, con número, autor y fecha", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/costeos`, cuerpoCosteo(COSTO));
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    costeo1 = bloque(r.data);

    expect(costeo1.id, "el costeo tiene id propio").toBeTruthy();
    expect(costeo1.status).toBe("BORRADOR");
    expect(costeo1.number, "primer costeo de la OS").toBe(1);
    expect(costeo1.createdBy?.uid, "autor: quién lo hizo").toBeTruthy();
    expect(typeof costeo1.createdAt, "fecha: cuándo se hizo").toBe("number");
    expect(costeo1.parts[0].lineId, "el backend sella un id estable por línea").toBeTruthy();

    // El costeo NO es una cotización: la OS sigue sin cotizaciones.
    expect(await listarCotizaciones(request), "crear un costeo no crea cotización").toHaveLength(0);

    const os = await call(request, "get", `/entries/${entryId}`);
    expect(os.data?.hasCosteo, "el chip de Costeo de la tarjeta sigue pintándose").toBe(true);
  });

  test("un BORRADOR se corrige en sitio: no agrega renglón al historial", async ({ request }) => {
    const r = await call(request, "put", `/entries/${entryId}/costeos/${costeo1.id}`, cuerpoCosteo(COSTO_CORREGIDO));
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);

    const historial = await listarCosteos(request);
    expect(historial, "corregir un borrador no crea otro costeo").toHaveLength(1);
    expect(Number(historial[0].parts[0].costProveedor)).toBe(COSTO_CORREGIDO);
    expect(historial[0].status).toBe("BORRADOR");
  });

  test("generar cotización crea una cotización NUEVA con proveedor y costo, y el costeo queda USADO", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/costeos/${costeo1.id}/generate-quote`);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const salida = bloque(r.data);
    quote1 = salida.quote;

    expect(quote1?.id, "devuelve la cotización creada").toBeTruthy();
    expect(quote1.costeoId, "la cotización recuerda de qué costeo salió").toBe(costeo1.id);
    expect(quote1.stage).toBe("COTIZACION");
    // La orden de compra se arma desde la cotización aprobada: debe traer su copia.
    expect(Number(quote1.parts[0].costProveedor)).toBe(COSTO_CORREGIDO);
    expect(quote1.parts[0].supplierId).toBe(PROVEEDOR);

    expect(await listarCotizaciones(request)).toHaveLength(1);

    const c = bloque((await call(request, "get", `/entries/${entryId}/costeos/${costeo1.id}`)).data);
    expect(c.status).toBe("USADO");
    expect(c.quoteId, "el historial dice en qué cotización se usó").toBe(quote1.id);
  });

  test("el costeo SIGUE consultable después de cotizar, aunque el Asesor edite la cotización", async ({ request }) => {
    // Lo que hace el editor de cotización: manda las líneas con precio y stage COTIZACION.
    const partes = quote1.parts.map((p) => ({
      lineId: p.lineId,
      description: p.description,
      count: p.count,
      unitPrice: PRECIO_ASESOR,
      cost: PRECIO_ASESOR,
      subtotal: p.count * PRECIO_ASESOR,
      state: true,
    }));
    const put = await call(request, "put", `/entries/${entryId}/quotes/${quote1.id}`, {
      diagnostic: quote1.diagnostic ?? "",
      labor: [{ description: "Cambio de balatas", count: 1, unitPrice: 400, cost: 400, subtotal: 400, state: true }],
      parts: partes,
      status: 2,
      clientBringsParts: false,
      stage: "COTIZACION",
    });
    expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);

    // El síntoma original: tras cotizar, el costeo "desaparecía".
    const historial = await listarCosteos(request);
    expect(historial, "el costeo no se pierde al generar la cotización").toHaveLength(1);
    const c = historial[0];
    expect(c.id).toBe(costeo1.id);
    expect(Number(c.parts[0].costProveedor), "conserva el costo original").toBe(COSTO_CORREGIDO);
    expect(c.parts[0].supplierId, "conserva el proveedor original").toBe(PROVEEDOR);
    expect(Number(c.parts[0].unitPrice), "editar la cotización no toca el costeo").toBe(PRECIO);
  });

  test("un costeo USADO queda congelado: editarlo responde 409 COSTEO_USADO", async ({ request }) => {
    const r = await call(request, "put", `/entries/${entryId}/costeos/${costeo1.id}`, cuerpoCosteo(1));
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(JSON.stringify(r.body)).toContain("COSTEO_USADO");

    const c = bloque((await call(request, "get", `/entries/${entryId}/costeos/${costeo1.id}`)).data);
    expect(Number(c.parts[0].costProveedor), "el intento no cambió nada").toBe(COSTO_CORREGIDO);
  });

  test("no se puede generar dos cotizaciones del mismo costeo", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/costeos/${costeo1.id}/generate-quote`);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(await listarCotizaciones(request)).toHaveLength(1);
  });

  test("costeo nuevo 'a partir de' uno anterior: copia líneas y proveedores, y el historial tiene 2 renglones", async ({ request }) => {
    const r = await call(request, "post", `/entries/${entryId}/costeos`, { fromCosteoId: costeo1.id });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    costeo2 = bloque(r.data);

    expect(costeo2.id).not.toBe(costeo1.id);
    expect(costeo2.number).toBe(2);
    expect(costeo2.status).toBe("BORRADOR");
    expect(costeo2.fromCosteoId).toBe(costeo1.id);
    expect(costeo2.parts[0].supplierId, "parte de los proveedores originales").toBe(PROVEEDOR);
    expect(Number(costeo2.parts[0].costProveedor)).toBe(COSTO_CORREGIDO);

    const historial = await listarCosteos(request);
    expect(historial).toHaveLength(2);
    expect(historial.map((c) => c.number).sort(), "numeración por OS").toEqual([1, 2]);
    expect(historial.find((c) => c.id === costeo1.id).status, "el anterior sigue como estaba").toBe("USADO");
  });

  test("la cotización del costeo nuevo es OTRA cotización: la primera no cambia", async ({ request }) => {
    const antes = bloque((await call(request, "get", `/entries/${entryId}/quotes/${quote1.id}`)).data);

    const r = await call(request, "post", `/entries/${entryId}/costeos/${costeo2.id}/generate-quote`);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const quote2 = bloque(r.data).quote;

    expect(quote2.id, "es un documento distinto").not.toBe(quote1.id);
    expect(quote2.costeoId).toBe(costeo2.id);
    expect(await listarCotizaciones(request)).toHaveLength(2);

    const despues = bloque((await call(request, "get", `/entries/${entryId}/quotes/${quote1.id}`)).data);
    expect(Number(despues.parts[0].unitPrice), "la primera cotización conserva su precio").toBe(PRECIO_ASESOR);
    expect(despues.updatedAt, "la primera cotización no se reescribió").toBe(antes.updatedAt);
  });

  test("un costeo de otra OS no se puede leer por esta ruta: 404", async ({ request }) => {
    const r = await call(request, "get", `/entries/${entryId}/costeos/no-existe-${S}`);
    expect(r.status).toBe(404);
  });

  // Q11 — expediente cerrado. Caso que salió en la prueba manual H (2-dic): con
  // el auto ENTREGADO el historial se sigue consultando, pero nada se escribe,
  // y el rechazo trae un código estable para que la pantalla explique el motivo.
  test("auto ENTREGADO: el historial se consulta, pero crear, corregir o generar responde 409 OS_ENTREGADA", async ({ request }) => {
    // Un borrador vivo antes de entregar, para probar también que no se corrige.
    const nuevo = await call(request, "post", `/entries/${entryId}/costeos`, { fromCosteoId: costeo2.id });
    expect(nuevo.status, JSON.stringify(nuevo.body)).toBeLessThan(300);
    const costeo3 = bloque(nuevo.data);

    // El backend no deja entregar una OS sin diagnóstico registrado.
    const dx = await call(request, "post", `/entries/${entryId}/diagnostics`, {
      idMechanic: MECHANIC_ID,
      generalObservations: "Diagnóstico para poder entregar (spec OBS28-08).",
      findings: [
        { id: `ob28-${S}`, system: "Frenos", component: "Balatas", finding: "Al límite.", severity: "ROJO", recommendation: "Cambio inmediato." },
      ],
    });
    expect(dx.status, `diagnóstico: ${JSON.stringify(dx.body)}`).toBeLessThan(300);

    for (const statusService of ["EN REPARACION", "ENTREGADO"]) {
      const r = await call(request, "put", `/entries/${entryId}`, { statusService });
      expect(r.status, `pasar la OS a ${statusService}: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    }

    // Consultar sigue permitido: lista y detalle.
    const historial = await listarCosteos(request);
    expect(historial, "el historial sigue completo").toHaveLength(3);
    const detalle = await call(request, "get", `/entries/${entryId}/costeos/${costeo1.id}`);
    expect(detalle.status).toBe(200);
    expect(bloque(detalle.data).parts[0].supplierId, "se siguen viendo los proveedores").toBe(PROVEEDOR);

    const codigo = (r) => r.body?.errors?.[0]?.message;
    const intentos = {
      "crear en blanco": await call(request, "post", `/entries/${entryId}/costeos`, cuerpoCosteo(COSTO)),
      "crear a partir de otro": await call(request, "post", `/entries/${entryId}/costeos`, { fromCosteoId: costeo1.id }),
      "corregir el borrador": await call(request, "put", `/entries/${entryId}/costeos/${costeo3.id}`, cuerpoCosteo(COSTO)),
      "generar cotización": await call(request, "post", `/entries/${entryId}/costeos/${costeo3.id}/generate-quote`),
    };
    for (const [que, r] of Object.entries(intentos)) {
      expect(r.status, `${que}: ${JSON.stringify(r.body)}`).toBe(409);
      expect(codigo(r), `${que}: código estable`).toBe("OS_ENTREGADA");
    }

    // Nada se escribió.
    const despues = await listarCosteos(request);
    expect(despues).toHaveLength(3);
    expect(despues.find((c) => c.id === costeo3.id).status, "el borrador no cambió").toBe("BORRADOR");
    expect(Number(despues.find((c) => c.id === costeo3.id).parts[0].costProveedor)).toBe(COSTO_CORREGIDO);
    expect(await listarCotizaciones(request), "no nació ninguna cotización").toHaveLength(2);
    console.log(`OBS28-08 · OS entregada con 3 costeos para revisar en pantalla: /costeo/${entryId}`);
  });
});

/**
 * Trabajo adicional con la OS ya APROBADA (salió al probar OBS28-09, 2-dic).
 * Sobre una OS aprobada, una cotización nueva debe nacer ANEXA a la oficial
 * (Q31) para poder integrarse en la definitiva. La que se genera desde un
 * costeo nacía suelta: ni oficial ni anexa, sin forma de autorizarla.
 * OS propia: no depende del bloque de arriba.
 */
test.describe("OBS28-08 — costeo sobre una OS ya aprobada: la cotización nace anexa @api", () => {
  test.describe.configure({ mode: "serial" });

  let osAprobada;
  let oficial;
  let anexa;

  const generar = async (request, cuerpo) => {
    const c = await call(request, "post", `/entries/${osAprobada}/costeos`, cuerpo);
    expect(c.status, `crear costeo: ${JSON.stringify(c.body)}`).toBeLessThan(300);
    const g = await call(request, "post", `/entries/${osAprobada}/costeos/${bloque(c.data).id}/generate-quote`);
    expect(g.status, `generar cotización: ${JSON.stringify(g.body)}`).toBeLessThan(300);
    return bloque(g.data).quote;
  };
  const leerCotizacion = async (request, quoteId) =>
    bloque((await call(request, "get", `/entries/${osAprobada}/quotes/${quoteId}`)).data);

  test("preparación: OS con hoja de servicio, cotización desde costeo (no anexa) y aprobada", async ({ request }) => {
    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente OBS28-08 anexa ${S}`,
      email: `obs2808.anexa.${S}@test.com`,
      phone: `55${S}1`,
      idWorkshop: ID_WORKSHOP,
      createdBy: MECHANIC_ID,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    const clientId = idOf(cliente.data);

    const auto = await call(request, "post", "/cars", {
      clientId, brand: "Nissan", model: "Versa", year: 2020,
      vin: `OB28ANX${S}000`.slice(0, 17), codeCar: `OA-${S.slice(-5)}`,
      color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
    });
    expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);

    const os = await call(request, "post", "/entries", {
      idWorkshop: ID_WORKSHOP, clientId, carId: idOf(auto.data),
      assigned_mechanic: MECHANIC_ID, status: 1,
      observations: "spec OBS28-08 cotización anexa desde costeo",
      registerDate: Date.now(), approvalState: "EN ESPERA",
    });
    expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
    osAprobada = idOf(os.data);

    const hoja = await call(request, "post", `/entries/${osAprobada}/service-sheet`, {
      car_items: ["Documentos", "Llave"], checks: ["Servicio de Frenos"], isCheckAll: false,
      observations: "Hoja del spec OBS28-08.", km: 48000, fuel_tank: "1/2",
    });
    expect(hoja.status, JSON.stringify(hoja.body)).toBeLessThan(300);
    const hojas = bloque((await call(request, "get", `/entries/${osAprobada}/service-sheet?limit=10`)).data)?.serviceSheets || [];
    expect(hojas.length, "la OS tiene hoja de servicio").toBeGreaterThan(0);

    // Con la OS todavía EN ESPERA la cotización del costeo nace normal.
    oficial = await generar(request, cuerpoCosteo(COSTO));
    expect(Boolean(oficial.isAnnex), "OS sin aprobar: no es anexa").toBe(false);

    const sel = await call(request, "put", `/entries/${osAprobada}/approve-selection`, {
      approvedQuoteId: oficial.id,
      approvedServiceSheetId: idOf(hojas[0]),
    });
    expect(sel.status, `selección oficial: ${JSON.stringify(sel.body)}`).toBeLessThan(300);
    const apr = await call(request, "put", `/entries/${osAprobada}`, { approvalState: "APROBADA" });
    expect(apr.status, `aprobar: ${JSON.stringify(apr.body)}`).toBeLessThan(300);
  });

  test("con la OS aprobada, la cotización de un costeo nuevo nace ANEXA a la oficial", async ({ request }) => {
    anexa = await generar(request, {
      diagnostic: "Hallazgo durante la reparación: amortiguador trasero",
      parts: [{ ...lineaCosteo(800), description: "Amortiguador trasero" }],
      clientBringsParts: false,
    });

    expect(anexa.id, "es otra cotización").not.toBe(oficial.id);
    expect(anexa.isAnnex, "nace anexa").toBe(true);
    expect(anexa.annexToQuoteId, "apunta a la oficial vigente").toBe(oficial.id);

    const guardada = await leerCotizacion(request, anexa.id);
    expect(guardada.isAnnex, "queda guardada como anexa").toBe(true);
    expect(guardada.annexToQuoteId).toBe(oficial.id);
    expect(guardada.costeoId, "recuerda de qué costeo salió").toBeTruthy();

    const intacta = await leerCotizacion(request, oficial.id);
    expect(intacta.parts, "la oficial no cambia").toHaveLength(1);
    expect(Boolean(intacta.isAnnex)).toBe(false);
  });

  test("la anexa se integra en la definitiva, que pasa a ser la oficial", async ({ request }) => {
    // BL-97: una anexa solo se integra si el cliente la aprobó.
    const visto = await call(request, "post", `/entries/${osAprobada}/quotes/${anexa.id}/annex-approve`, {
      approvedParts: [0], approvedLabor: [],
    });
    expect(visto.status, `aprobar la anexa: ${JSON.stringify(visto.body)}`).toBeLessThan(300);

    const r = await call(request, "post", `/entries/${osAprobada}/quotes/integrate-definitive`);
    expect(r.status, `integrar: ${JSON.stringify(r.body)}`).toBeLessThan(300);
    const definitivaId = bloque(r.data).definitiveQuoteId;
    expect(definitivaId).toBeTruthy();

    const definitiva = await leerCotizacion(request, definitivaId);
    expect(definitiva.isDefinitive).toBe(true);
    expect(definitiva.parts.map((p) => p.description).sort(), "lleva lo original y lo adicional")
      .toEqual(["Amortiguador trasero", "Balatas delanteras"]);
    expect(Number(definitiva.parts.find((p) => p.description === "Amortiguador trasero").costProveedor),
      "conserva el costo de proveedor del adicional").toBe(800);

    const integrada = await leerCotizacion(request, anexa.id);
    expect(integrada.integratedIntoQuoteId, "la anexa queda marcada como integrada").toBe(definitivaId);

    const os = await call(request, "get", `/entries/${osAprobada}`);
    expect(os.data?.approvedSelection?.quoteId, "la definitiva es la nueva oficial").toBe(definitivaId);
  });
});
