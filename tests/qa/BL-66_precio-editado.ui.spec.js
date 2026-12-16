const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-66 — El precio unitario editado de una partida existente no se guardaba
 * (rama feat/obs28-08-historial-costeos-front) — escrito NUEVO, por los 6 roles @ui
 * ════════════════════════════════════════════════════════════════════════
 *
 * Qué pasaba: en el editor de cotización, cambiar el "Precio unitario" de una
 * partida que YA existía y guardar dejaba el precio viejo (con el subtotal
 * nuevo). Con OBS28-08 es el caso normal: el precio llega del Costeo y quien
 * cotiza lo ajusta.
 *
 * Causa: el renglón del formulario conservaba el `unitPrice` con el que llegó
 * y el formulario solo edita `cost`; al guardar ganaba `unitPrice`.
 * El rojo que lo reproduce sin navegador está en ccc-frontend:
 *   src/handle/BL-66_precio-editado.test.js (3 de 6 fallaban antes del arreglo).
 *
 * Qué hace cada rol:
 *   Dueño, Administrador, Asesor, Recepción   abren el editor, cambian el
 *       precio de 850 a 990, guardan, y el precio queda en 990 (en la base y
 *       al reabrir), con subtotal 1,980 y el costo de proveedor intacto.
 *   Compras, Mecánico   el editor los rebota y la cotización no cambia.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell) ──────────────────────────────────
 *   Emuladores + `npm run backend` + front con REACT_APP_USE_EMULATORS=true.
 *   cd ccc-testing
 *   node seed_emulator_user.js ; node seed_roles_emulador.js
 *   npx playwright test --project=qa tests/qa/BL-66_precio-editado.ui.spec.js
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
const PRECIO_NUEVO = 990;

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

/** OS con una cotización que ya trae su partida con precio (salida de un costeo). */
async function sembrar(request, rol, i) {
  // Teléfono: exactamente 10 dígitos, único por rol y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl66 ui ${S}`, email: `bl66ui.${S}@test.com`,
    phone: `56${S}6`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `BL66UI${S}0000000`.slice(0, 17), codeCar: `B66-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-66 UI ${rol.clave}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-66 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  const costeo = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "ROJO · Frenos: Sus frenos están al límite.",
    parts: [{
      description: "Balatas delanteras", count: 2, unitPrice: PRECIO, cost: PRECIO, subtotal: 2 * PRECIO,
      state: true, costProveedor: COSTO, utilidad: 41.67, supplierId: `SUP-${S0}`,
      supplierName: "Refaccionaria ACME", availability: "AMARILLO",
    }],
    clientBringsParts: false,
  });
  ok(costeo, "costeo");
  const gen = await call(request, "post", `/entries/${entryId}/costeos/${bloque(costeo.data).id}/generate-quote`);
  ok(gen, "cotización desde el costeo");
  const quoteId = bloque(gen.data).quote.id;
  // El editor exige fecha promesa; la pone el Dueño por API para no depender de la UI.
  ok(await call(request, "put", `/entries/${entryId}/quotes/${quoteId}`, {
    promiseDate: Date.now() + 72 * HORA,
  }), "fecha promesa");
  return { entryId, quoteId };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

/** Renglón de refacción del editor (se ancla por su placeholder). */
const filaRefaccion = (page) =>
  page.locator("div.grid").filter({ has: page.getByPlaceholder(/Ej\. Filtro de aceite OEM/i) }).last();

const leerPartida = async (request, d) =>
  bloque((await call(request, "get", `/entries/${d.entryId}/quotes/${d.quoteId}`)).data).parts[0];

test.describe.configure({ mode: "default" });

test.describe("BL-66 — el precio unitario editado se guarda, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(120000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, rol, i++);
  });

  for (const rol of ROLES) {
    test(`BL-66 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(120000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      await entrarComo(page, rol);
      const editor = `/cotizacion-editar/${d.entryId}?quoteId=${d.quoteId}`;
      await page.goto(editor);

      if (!rol.cotiza) {
        // Sin permiso de cotizar: el editor los rebota y nada cambia.
        await expect(page, `${rol.nombre} no debe quedarse en el editor`).not.toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
        await foto("rebote-editor");
        expect(Number((await leerPartida(request, d)).unitPrice), "la cotización no cambió").toBe(PRECIO);
        return;
      }

      // 1) La partida llega con el precio del costeo.
      const precio = filaRefaccion(page).locator("input").nth(2);
      await expect(precio, "el precio del costeo debe llegar al editor").toHaveValue(new RegExp(String(PRECIO)), { timeout: 30000 });
      await foto("1-precio-original");

      // 2) Se cambia el precio de la partida EXISTENTE y se guarda.
      await precio.fill(String(PRECIO_NUEVO));
      await foto("2-precio-editado");
      // BL-104: en una OS en espera el editor ofrece "Guardar borrador" / "Guardar y mostrar al cliente".
      await page.getByRole("button", { name: /^guardar( borrador)?$/i }).first().click();
      await expect(page, "la cotización no se guardó (¿«Información incompleta»?)").toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });

      // 3) Lo que quedó guardado: el precio NUEVO, con su subtotal, y el costo
      //    de proveedor del Dueño intacto. (El síntoma era quedarse en 850.)
      const guardada = await leerPartida(request, d);
      expect(Number(guardada.unitPrice), "BL-66: el precio editado debe guardarse").toBe(PRECIO_NUEVO);
      expect(Number(guardada.cost), "el espejo `cost` va igual").toBe(PRECIO_NUEVO);
      expect(Number(guardada.subtotal), "subtotal = 2 × 990").toBe(2 * PRECIO_NUEVO);
      expect(Number(guardada.costProveedor), "el costo de proveedor no se pierde").toBe(COSTO);

      // 4) La vista muestra el total nuevo y, al reabrir el editor, el precio nuevo.
      await expect(page.getByText(/\$\s*1,980\.00/).first()).toBeVisible({ timeout: 20000 });
      await foto("3-vista-con-total-nuevo");
      await page.goto(editor);
      await expect(filaRefaccion(page).locator("input").nth(2), "al reabrir debe verse el precio nuevo")
        .toHaveValue(new RegExp(String(PRECIO_NUEVO)), { timeout: 30000 });
      await foto("4-reabierto");
    });
  }
});
