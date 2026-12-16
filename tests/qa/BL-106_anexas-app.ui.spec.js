const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BL-106 — Al guardar una ANEXA se decide si el cliente ya la ve en su app
 * (rama feat/bl-106-anexas-app-front) — escrito NUEVO, por los 6 roles @ui
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Qué pasaba: el trabajo adicional (cotización anexa, sobre una orden ya
 * aprobada) no llegaba a la app del cliente; el editor de la anexa tenía un
 * solo «Guardar» y el taller registraba la respuesta en la web.
 *
 * Qué cambia en la pantalla:
 *   · El editor de una anexa EN ESPERA ofrece «Guardar borrador» y «Guardar y
 *     mostrar al cliente», igual que la cotización principal (BL-104).
 *   · La vista de la anexa lleva la etiqueta de borrador o de visible, junto
 *     a «Anexa a la oficial vigente» y «En espera del cliente».
 *   · La oficial de la orden aprobada sigue sin etiqueta de visibilidad.
 *
 * Qué hace cada rol:
 *   Dueño, Administrador, Asesor, Recepción   guardan la anexa como borrador
 *       (sin marca), luego mostrándola (marca del servidor) y de vuelta a
 *       borrador; la anexa sigue siendo anexa y conserva su costo de proveedor.
 *   Compras, Mecánico   el editor los rebota y la anexa no cambia.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell) ──────────────────────────────────
 *   Emuladores + `npm run backend` + front con REACT_APP_USE_EMULATORS=true.
 *   cd ccc-testing
 *   node seed_emulator_user.js ; node seed_roles_emulador.js
 *   npx playwright test --project=qa tests/qa/BL-106_anexas-app.ui.spec.js
 *
 * ── CONTRA REFAC ─────────────────────────────────────────────────────────
 *   BASE_URL, API, AUTH_REAL=1, SKIP_SEED=1, ID_WORKSHOP, SEED_EMAIL/SEED_PASSWORD
 *   y ROL_<CLAVE>_EMAIL / ROL_<CLAVE>_PASS por rol. Rol sin credenciales =
 *   caso SALTADO, y una corrida con saltados no cuenta como verde.
 * ═══════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";
const HORA = 3600 * 1000;

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const DUENO = {
  nombre: "Dueño", clave: "DUENO", cotiza: true,
  email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
  pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined),
};
const ROLES = [
  DUENO,
  { nombre: "Administrador", clave: "ADMINISTRADOR", cotiza: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", cotiza: true, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", cotiza: true, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", cotiza: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", cotiza: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S0 = String(Date.now()).slice(-7);
const datosPorRol = {}; // clave → { entryId, quoteId }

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

/** OS aprobada con su oficial y una ANEXA recién generada (en espera, sin marca). */
async function sembrar(request, etiqueta, i) {
  // Teléfono: exactamente 10 dígitos, único por caso y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl106 ui ${S}`, email: `bl106ui.${S}@test.com`,
    phone: `58${S}6`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2021,
    vin: `BL106UI${S}000000`.slice(0, 17), codeCar: `B6U-${S.slice(-4)}`,
    color: "Blanco", fuel: "Gasolina", transmition: "Manual", km: 61000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-106 UI ${etiqueta}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-106 UI", km: 61000, fuel_tank: "1/2",
  }), "hoja");
  const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
  expect(hojas.length, "la OS tiene hoja de servicio").toBeGreaterThan(0);

  const oficial = await cotizarDesdeCosteo(request, entryId, [partida("Balatas delanteras", 600, 850)]);
  ok(await call(request, "put", `/entries/${entryId}/approve-selection`, {
    approvedQuoteId: oficial.id, approvedServiceSheetId: idOf(hojas[0]),
  }), "selección oficial");
  ok(await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" }), "aprobar");

  const anexa = await cotizarDesdeCosteo(request, entryId, [partida("Disco de freno (adicional)", 500, 625)]);
  expect(anexa.isAnnex, "con la OS aprobada la cotización nace anexa").toBe(true);
  return { entryId, oficialId: oficial.id, quoteId: anexa.id };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

const leerCotizacion = async (request, d) =>
  bloque((await call(request, "get", `/entries/${d.entryId}/quotes/${d.quoteId}`)).data);
const marca = async (request, d) => (await leerCotizacion(request, d)).clientReadyAt ?? null;

const btnBorrador = (page) => page.getByRole("button", { name: /^guardar borrador$/i });
const btnMostrar = (page) => page.getByRole("button", { name: /^guardar y mostrar al cliente$/i });
const etiqueta = (page) => page.getByTestId("cliente-visibilidad");

test.describe.configure({ mode: "default" });

test.describe("BL-106 — anexa: borrador o mostrar al cliente, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(240000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, rol.clave, i++);
  });

  for (const rol of ROLES) {
    test(`BL-106 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(150000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      const editor = `/cotizacion-editar/${d.entryId}?quoteId=${d.quoteId}`;

      expect(await marca(request, d), "anexa recién generada: sin marca").toBeNull();

      await entrarComo(page, rol);
      await page.goto(editor);

      if (!rol.cotiza) {
        // Sin permiso de cotizar: el editor los rebota y nada cambia.
        await expect(page, `${rol.nombre} no debe quedarse en el editor`).not.toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
        await foto("rebote-editor");
        expect(await marca(request, d), "la anexa sigue sin mostrarse al cliente").toBeNull();
        return;
      }

      // 1) El editor de la anexa pregunta: dos botones y el texto de ayuda.
      await expect(btnBorrador(page), "falta «Guardar borrador» en la anexa").toBeVisible({ timeout: 30000 });
      await expect(btnMostrar(page), "falta «Guardar y mostrar al cliente» en la anexa").toBeVisible();
      await expect(page.getByRole("button", { name: /^guardar$/i }), "ya no hay un «Guardar» a secas").toHaveCount(0);
      await foto("1-editor-anexa-dos-botones");

      // 2) Guardar BORRADOR: sin marca; la vista dice anexa + borrador.
      await btnBorrador(page).click();
      await expect(page, "la anexa no se guardó (¿«Información incompleta»?)").toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
      await expect(etiqueta(page)).toHaveAttribute("data-estado", "BORRADOR", { timeout: 30000 });
      await expect(page.getByText(/anexa a la oficial vigente/i).first(), "sigue marcada como anexa").toBeVisible();
      expect(await marca(request, d), "guardar borrador no marca").toBeNull();
      await foto("2-vista-anexa-borrador");

      // 3) Guardar y MOSTRAR AL CLIENTE: marca del servidor y etiqueta de visible.
      const antes = Date.now();
      await page.goto(editor);
      await expect(btnMostrar(page)).toBeVisible({ timeout: 30000 });
      await btnMostrar(page).click();
      await expect(page).toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
      await expect(etiqueta(page)).toHaveAttribute("data-estado", "VISIBLE", { timeout: 30000 });
      const guardada = await leerCotizacion(request, d);
      expect(typeof guardada.clientReadyAt, "la marca es la hora del servidor").toBe("number");
      expect(guardada.clientReadyAt).toBeGreaterThanOrEqual(antes - 60000);
      expect(guardada.isAnnex, "sigue siendo anexa").toBe(true);
      expect(guardada.annexToQuoteId).toBe(d.oficialId);
      await foto("3-vista-anexa-visible");

      // 4) De vuelta a BORRADOR: la marca se quita.
      await page.goto(editor);
      await expect(btnBorrador(page)).toBeVisible({ timeout: 30000 });
      await btnBorrador(page).click();
      await expect(page).toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
      await expect(etiqueta(page)).toHaveAttribute("data-estado", "BORRADOR", { timeout: 30000 });
      expect(await marca(request, d), "volver a borrador quita la marca").toBeNull();

      // 5) Control: la oficial de la orden aprobada no lleva etiqueta de visibilidad.
      await page.goto(`/cotizacion-vista/${d.entryId}?quoteId=${d.oficialId}`);
      await expect(page.getByText(/total de la cotizaci[oó]n/i).first()).toBeVisible({ timeout: 30000 });
      await expect(etiqueta(page), "la oficial aprobada no lleva etiqueta de borrador/visible").toHaveCount(0);
      await foto("5-oficial-sin-etiqueta");
    });
  }
});
