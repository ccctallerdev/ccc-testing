const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-97 — Aprobación del cliente para cotizaciones anexas, por los 6 roles @ui
 * (ramas feat/bl-97-aprobacion-anexas-front + -api) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 * Con el auto ya aprobado, el trabajo adicional se cotiza como ANEXA. Antes
 * no tenía aprobación propia: "Integrar en definitiva" integraba todas las
 * pendientes sin registrar la respuesta del cliente y no se podía rechazar.
 *
 * Regla nueva (Enrique, 2-dic): la anexa pasa por el mismo proceso que la
 * principal. La respuesta se guarda EN LA ANEXA; la orden sigue aprobada.
 *
 * Qué hace cada rol:
 *   Dueño, Administrador, Asesor, Recepción
 *     1. Anexa A en espera: etiqueta "En espera del cliente" y NO hay botón
 *        "Integrar en definitiva". El panel lateral del historial muestra el
 *        estado y el botón "Registrar respuesta del cliente".
 *     2. "Cliente confirmó" por conceptos: acepta la bomba, rechaza la banda.
 *        Queda "Aprobada por el cliente", sin "Editar", y la banda aparece
 *        como no aceptada.
 *     3. Anexa B: "Cliente rechazó" → "Rechazada por el cliente". La orden
 *        sigue APROBADA.
 *     4. Ahora sí aparece "Integrar en definitiva": la definitiva lleva
 *        balatas + bomba; ni la banda ni la anexa rechazada.
 *     5. La tarjeta de la OS muestra "Adicional rechazado".
 *   Compras, Mecánico   la cotización los rebota y nada cambia.
 *
 * Datos: una OS por rol, sembrada por API con la cuenta del Dueño.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell) ──────────────────────────────────
 *   Emuladores + `npm run backend` + front con REACT_APP_USE_EMULATORS=true.
 *   cd ccc-testing
 *   node seed_emulator_user.js ; node seed_roles_emulador.js
 *   npx playwright test --project=qa tests/qa/BL-97_aprobacion-anexas.ui.spec.js
 *
 * ── CONTRA REFAC ─────────────────────────────────────────────────────────
 *   BASE_URL, API, AUTH_REAL=1, SKIP_SEED=1, ID_WORKSHOP, SEED_EMAIL/SEED_PASSWORD
 *   y ROL_<CLAVE>_EMAIL / ROL_<CLAVE>_PASS por rol. Rol sin credenciales =
 *   caso SALTADO, y una corrida con saltados no cuenta como verde.
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   No existen el bloque de respuesta de la anexa ni sus etiquetas, y
 *   "Integrar en definitiva" aparece con la anexa todavía en espera.
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";
const HORA = 3600 * 1000;

const COSTO = 600;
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

const S0 = String(Date.now()).slice(-7);
const datosPorRol = {}; // clave → { entryId, oficialId, anexaA, anexaB, placas }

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

const partida = (description, costo, precio) => ({
  description, count: 1, unitPrice: precio, cost: precio, subtotal: precio, state: true,
  costProveedor: costo, utilidad: 25, supplierId: `SUP-${S0}`, supplierName: "Refaccionaria ACME",
  availability: "AMARILLO",
});

/** Costeo → cotización, con fecha promesa (el editor la exige). */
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

/** OS aprobada con su oficial y DOS anexas en espera (A: dos partidas; B: una). */
async function sembrar(request, rol, i) {
  // Teléfono: exactamente 10 dígitos, único por rol y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const placas = `B97-${S.slice(-4)}`;
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl97 ui ${S}`, email: `bl97ui.${S}@test.com`,
    phone: `59${S}7`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `BL97UI${S}0000000`.slice(0, 17), codeCar: placas,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-97 UI ${rol.clave}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-97 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
  expect(hojas.length, "la OS tiene hoja de servicio").toBeGreaterThan(0);

  const oficial = await cotizarDesdeCosteo(request, entryId, [partida("Balatas delanteras", COSTO, PRECIO)]);
  ok(await call(request, "put", `/entries/${entryId}/approve-selection`, {
    approvedQuoteId: oficial.id, approvedServiceSheetId: idOf(hojas[0]),
  }), "selección oficial");
  ok(await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" }), "aprobar");

  const anexaA = await cotizarDesdeCosteo(request, entryId, [
    partida("Bomba de agua", 1200, 1600),
    partida("Banda de distribución", 600, 900),
  ]);
  const anexaB = await cotizarDesdeCosteo(request, entryId, [partida("Amortiguadores traseros", 1500, 2000)]);
  expect(anexaA.isAnnex && anexaB.isAnnex, "con la OS aprobada las cotizaciones nacen anexas").toBe(true);
  return { entryId, oficialId: oficial.id, anexaA: anexaA.id, anexaB: anexaB.id, placas };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

const leer = async (request, d, quoteId) =>
  bloque((await call(request, "get", `/entries/${d.entryId}/quotes/${quoteId}`)).data);
const leerOS = async (request, d) => (await call(request, "get", `/entries/${d.entryId}`)).data;
const integrarBtn = (page) => page.getByRole("button", { name: /integrar en definitiva/i });

test.describe.configure({ mode: "default" });

test.describe("BL-97 — aprobación del cliente para cotizaciones anexas, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(240000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, rol, i++);
  });

  for (const rol of ROLES) {
    test(`BL-97 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(150000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      const vista = (quoteId) => `/cotizacion-vista/${d.entryId}?quoteId=${quoteId}`;
      const estado = page.getByTestId("anexa-estado");

      await entrarComo(page, rol);
      await page.goto(vista(d.anexaA));

      if (!rol.cotiza) {
        // Sin permiso de cotizar: la vista los rebota y nada cambia.
        await expect(page, `${rol.nombre} no debe quedarse en la cotización`).not.toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
        await foto("rebote");
        expect((await leer(request, d, d.anexaA)).annexStatus ?? "EN_ESPERA", "la anexa sigue en espera").toBe("EN_ESPERA");
        return;
      }

      // 1) En espera: etiqueta, bloque de respuesta y SIN "Integrar".
      await expect(estado).toHaveText(/en espera del cliente/i, { timeout: 30000 });
      await expect(page.getByTestId("anexa-respuesta")).toBeVisible();
      await expect(page.getByText(/Historial de cotizaciones de esta OS/i)).toBeVisible();
      await expect(integrarBtn(page), "sin anexas aprobadas no se ofrece integrar").toHaveCount(0);
      await foto("1-anexa-en-espera");

      // 1b) El panel lateral del historial también dice el estado y lleva
      //     directo a registrar la respuesta (antes: solo "Ver en página").
      await page.getByRole("button", { name: /En espera del cliente/ }).first().click();
      await expect(page.getByTestId("panel-anexa-estado")).toContainText(/en espera del cliente/i, { timeout: 15000 });
      await foto("1b-panel-lateral");
      await page.getByTestId("panel-responder-anexa").click();
      await expect(page.getByTestId("anexa-respuesta")).toBeVisible({ timeout: 30000 });
      // El panel pudo abrir la otra anexa: se vuelve a la A para seguir.
      await page.goto(vista(d.anexaA));
      await expect(estado).toHaveText(/en espera del cliente/i, { timeout: 30000 });

      // 2) Cliente confirmó por conceptos: acepta la bomba, rechaza la banda.
      await page.getByTestId("anexa-confirmar").click();
      const modal = page.getByRole("dialog").filter({ hasText: /qué conceptos aprobó el cliente/i });
      await expect(modal).toBeVisible({ timeout: 15000 });
      await modal.locator("label").filter({ hasText: "Banda de distribución" }).getByRole("checkbox").uncheck();
      await foto("2-modal-conceptos");
      await modal.getByRole("button", { name: /confirmar aprobaci[oó]n/i }).click();

      await expect(estado).toHaveText(/aprobada por el cliente/i, { timeout: 30000 });
      await expect(page.getByTestId("anexa-respuesta"), "ya respondida: sin botones de respuesta").toHaveCount(0);
      await expect(page.getByTestId("anexa-no-aceptados")).toContainText("Banda de distribución");
      await expect(page.getByRole("button", { name: /^Editar$/ }), "una anexa aprobada ya no se edita").toHaveCount(0);
      await foto("3-anexa-aprobada");
      const a = await leer(request, d, d.anexaA);
      expect(a.annexStatus).toBe("APROBADA");
      expect(a.parts.map((p) => p.description)).toEqual(["Bomba de agua"]);

      // 3) Anexa B: el cliente la rechaza. La orden sigue aprobada.
      await page.goto(vista(d.anexaB));
      await expect(estado).toHaveText(/en espera del cliente/i, { timeout: 30000 });
      await page.getByTestId("anexa-rechazar").click();
      await page.getByRole("button", { name: /s[ií], registrar rechazo/i }).click();
      await expect(estado).toHaveText(/rechazada por el cliente/i, { timeout: 30000 });
      await expect(page.getByTestId("anexa-rechazada")).toBeVisible();
      await expect(page.getByRole("button", { name: /^Editar$/ }), "una rechazada no se reabre").toHaveCount(0);
      await foto("4-anexa-rechazada");
      expect((await leer(request, d, d.anexaB)).annexStatus).toBe("RECHAZADA");
      const os = await leerOS(request, d);
      expect(os.approvalState, "la orden NO pasa a No Aprobados").toBe("APROBADA");
      expect(os.hasRejectedAnnex).toBe(true);

      // 4) Ahora sí se ofrece integrar, y la definitiva lleva solo lo aprobado.
      await page.goto(vista(d.anexaA));
      await expect(integrarBtn(page)).toBeVisible({ timeout: 30000 });
      await integrarBtn(page).click();
      await expect(page.getByText(/Cotización definitiva/).first()).toBeVisible({ timeout: 30000 });
      await foto("5-definitiva");
      const definitivaId = (await leerOS(request, d)).approvedSelection?.quoteId;
      expect(definitivaId, "la definitiva es la nueva oficial").not.toBe(d.oficialId);
      const definitiva = await leer(request, d, definitivaId);
      expect(definitiva.parts.map((p) => p.description).sort(), "oficial + lo aprobado; sin la banda ni la anexa rechazada")
        .toEqual(["Balatas delanteras", "Bomba de agua"]);
      expect((await leer(request, d, d.anexaB)).integratedIntoQuoteId, "la rechazada no se integra").toBeFalsy();

      // 5) La tarjeta de la OS lleva la marca "Adicional rechazado".
      await page.goto("/registro");
      await page.getByRole("button", { name: /^Aprobados$/ }).click();
      await page.getByPlaceholder(/No\. OS, placas, cliente o tel[eé]fono/i).fill(d.placas);
      await page.getByRole("button", { name: /^Buscar$/ }).click();
      await expect(page.getByTestId("adicional-rechazado").first()).toBeVisible({ timeout: 30000 });
      await foto("6-tarjeta-adicional-rechazado");
    });
  }
});
