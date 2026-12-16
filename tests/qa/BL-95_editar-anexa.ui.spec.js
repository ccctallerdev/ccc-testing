const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-95 — Una cotización ANEXA no se podía editar desde su vista
 * (rama fix/bl-95-editar-anexa-front) — escrito NUEVO, por los 6 roles @ui
 * ════════════════════════════════════════════════════════════════════════
 *
 * Con el auto ya aprobado, un trabajo adicional se cotiza como ANEXA a la
 * oficial. La vista solo ofrecía "Editar" con la OS en espera, así que a la
 * anexa no se le podía poner mano de obra ni ajustar precio antes de
 * integrarla (el editor solo abría recién generada o por dirección directa).
 *
 * Regla nueva: en una OS aprobada y no entregada, la anexa PENDIENTE de
 * integrar se puede editar. La oficial sigue en solo consulta.
 * El rojo sin navegador está en ccc-frontend:
 *   src/pages/entry/quote/quoteEditable.test.js
 *
 * Qué hace cada rol:
 *   Dueño, Administrador, Asesor, Recepción   abren la anexa, ven "Editar",
 *       le capturan mano de obra y guardan; la anexa sigue siendo anexa y la
 *       oficial no cambia ni ofrece "Editar".
 *   Compras, Mecánico   la vista de cotización los rebota.
 *
 * Datos: una OS por rol, sembrada por API con la cuenta del Dueño: hoja,
 * costeo → cotización oficial aprobada, y un segundo costeo → cotización anexa.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell) ──────────────────────────────────
 *   Emuladores + `npm run backend` + front con REACT_APP_USE_EMULATORS=true.
 *   cd ccc-testing
 *   node seed_emulator_user.js ; node seed_roles_emulador.js
 *   npx playwright test --project=qa tests/qa/BL-95_editar-anexa.ui.spec.js
 *
 * ── CONTRA REFAC ─────────────────────────────────────────────────────────
 *   BASE_URL, API, AUTH_REAL=1, SKIP_SEED=1, ID_WORKSHOP, SEED_EMAIL/SEED_PASSWORD
 *   y ROL_<CLAVE>_EMAIL / ROL_<CLAVE>_PASS por rol. Rol sin credenciales =
 *   caso SALTADO, y una corrida con saltados no cuenta como verde.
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
const datosPorRol = {}; // clave → { entryId, oficialId, anexaId }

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

/** OS aprobada con su cotización oficial y una ANEXA pendiente de integrar. */
async function sembrar(request, rol, i) {
  // Teléfono: exactamente 10 dígitos, único por rol y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl95 ui ${S}`, email: `bl95ui.${S}@test.com`,
    phone: `57${S}5`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `BL95UI${S}0000000`.slice(0, 17), codeCar: `B95-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-95 UI ${rol.clave}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-95 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  const hojas = bloque((await call(request, "get", `/entries/${entryId}/service-sheet?limit=10`)).data)?.serviceSheets || [];
  expect(hojas.length, "la OS tiene hoja de servicio").toBeGreaterThan(0);

  const oficial = await cotizarDesdeCosteo(request, entryId, [partida("Balatas delanteras", COSTO, PRECIO)]);
  ok(await call(request, "put", `/entries/${entryId}/approve-selection`, {
    approvedQuoteId: oficial.id, approvedServiceSheetId: idOf(hojas[0]),
  }), "selección oficial");
  ok(await call(request, "put", `/entries/${entryId}`, { approvalState: "APROBADA" }), "aprobar");

  const anexa = await cotizarDesdeCosteo(request, entryId, [partida("Disco de freno (adicional)", 500, 625)]);
  expect(anexa.isAnnex, "con la OS aprobada la cotización nace anexa").toBe(true);
  return { entryId, oficialId: oficial.id, anexaId: anexa.id };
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

const botonEditar = (page) => page.getByRole("button", { name: /^Editar$/ });

test.describe.configure({ mode: "default" });

test.describe("BL-95 — la cotización anexa se puede editar desde su vista, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(180000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, rol, i++);
  });

  for (const rol of ROLES) {
    test(`BL-95 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(120000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      const vista = (quoteId) => `/cotizacion-vista/${d.entryId}?quoteId=${quoteId}`;

      await entrarComo(page, rol);
      await page.goto(vista(d.anexaId));

      if (!rol.cotiza) {
        // Sin permiso de cotizar: la vista los rebota y nada cambia.
        await expect(page, `${rol.nombre} no debe quedarse en la cotización`).not.toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
        await foto("rebote");
        expect((await leer(request, d, d.anexaId)).labor || [], "la anexa no cambió").toHaveLength(0);
        return;
      }

      // 1) La anexa pendiente ofrece "Editar" (antes no aparecía: BL-95).
      await expect(page.getByText(/Anexa a la oficial vigente/i).first()).toBeVisible({ timeout: 30000 });
      await expect(botonEditar(page), "BL-95: la anexa pendiente debe poder editarse").toBeVisible({ timeout: 15000 });
      await foto("1-anexa-con-editar");

      // 2) Se le captura la mano de obra y se guarda.
      await botonEditar(page).click();
      await expect(page).toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
      const sinCotizar = page.getByRole("checkbox", { name: /sin cotizar/i }).first();
      await expect(sinCotizar).toBeVisible({ timeout: 20000 });
      if (await sinCotizar.isChecked()) await sinCotizar.uncheck();
      const filaManoObra = page.locator("div.grid").filter({ has: page.getByPlaceholder(/Ej\. Cambio de aceite/i) }).last();
      await filaManoObra.locator("input").nth(0).fill("Cambio de disco");
      await filaManoObra.locator("input").nth(1).fill("1");
      await filaManoObra.locator("input").nth(2).fill("300");
      await foto("2-mano-de-obra");
      // BL-106: la anexa en espera ahora ofrece "Guardar borrador" / "Guardar y mostrar al cliente".
      await page.getByRole("button", { name: /^guardar( borrador)?$/i }).first().click();
      await expect(page, "la anexa no se guardó (¿«Información incompleta»?)").toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });

      // 3) Quedó guardada, sigue siendo anexa y conserva el costo del costeo.
      const anexa = await leer(request, d, d.anexaId);
      expect(anexa.labor, "la mano de obra quedó guardada").toHaveLength(1);
      expect(Number(anexa.labor[0].unitPrice)).toBe(300);
      expect(anexa.isAnnex, "sigue siendo anexa").toBe(true);
      expect(anexa.annexToQuoteId).toBe(d.oficialId);
      expect(Number(anexa.parts[0].costProveedor), "el costo de proveedor no se pierde").toBe(500);
      await expect(page.getByText(/\$\s*925\.00/).first(), "total de la anexa: 625 + 300").toBeVisible({ timeout: 20000 });
      await foto("3-anexa-guardada");

      // 4) La oficial aprobada NO ofrece "Editar" y no cambió.
      await page.goto(vista(d.oficialId));
      await expect(page.getByText(/Balatas delanteras/).first()).toBeVisible({ timeout: 30000 });
      await expect(botonEditar(page), "la oficial aprobada sigue en solo consulta").toHaveCount(0);
      await foto("4-oficial-sin-editar");
      const oficial = await leer(request, d, d.oficialId);
      expect(oficial.labor || [], "la oficial no cambió").toHaveLength(0);
      expect(Number(oficial.parts[0].unitPrice)).toBe(PRECIO);
    });
  }
});
