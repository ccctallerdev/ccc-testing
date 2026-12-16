const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BL-104 — Al guardar la cotización se decide si el cliente ya la ve en su app
 * (rama fix/bl-104-cotizacion-lista-cliente-front) — escrito NUEVO, por los 6 roles @ui
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Qué pasaba: la app del cliente ofrecía a autorizar cualquier cotización en
 * cuanto se generaba desde el costeo, antes de que el Asesor la terminara.
 * No había forma de decir "esta ya está lista para el cliente".
 *
 * Qué cambia en la pantalla (editor de cotización, orden en espera):
 *   · En lugar de un solo «Guardar» hay dos: «Guardar borrador» y «Guardar y
 *     mostrar al cliente», con un texto que explica la diferencia.
 *   · La vista de la cotización lleva una etiqueta: «Borrador: el cliente aún
 *     no la ve en la app» o «Visible para el cliente en la app».
 *   · En una anexa (orden ya aprobada) sigue habiendo un solo «Guardar»: eso
 *     lo cubre la regresión de BL-95, que guarda una anexa con ese botón.
 *
 * Qué hace cada rol:
 *   Dueño, Administrador, Asesor, Recepción   ven los dos botones; guardan
 *       como borrador (sin marca, etiqueta de borrador), luego mostrando al
 *       cliente (marca del servidor, etiqueta de visible) y de vuelta a
 *       borrador (la marca se quita).
 *   Compras, Mecánico   el editor los rebota y la cotización no cambia.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell) ──────────────────────────────────
 *   Emuladores + `npm run backend` + front con REACT_APP_USE_EMULATORS=true.
 *   cd ccc-testing
 *   node seed_emulator_user.js ; node seed_roles_emulador.js
 *   npx playwright test --project=qa tests/qa/BL-104_cotizacion-lista-cliente.ui.spec.js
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

/** OS en espera con una cotización recién generada desde el costeo (sin marca). */
async function sembrar(request, etiqueta, i) {
  // Teléfono: exactamente 10 dígitos, único por caso y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente bl104 ui ${S}`, email: `bl104ui.${S}@test.com`,
    phone: `57${S}4`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2021,
    vin: `BL104UI${S}000000`.slice(0, 17), codeCar: `B4U-${S.slice(-4)}`,
    color: "Rojo", fuel: "Gasolina", transmition: "Manual", km: 51000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec BL-104 UI ${etiqueta}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec BL-104 UI", km: 51000, fuel_tank: "1/2",
  }), "hoja");
  const costeo = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "ROJO · Frenos: Sus frenos están al límite.",
    parts: [{
      description: "Balatas delanteras", count: 2, unitPrice: 850, cost: 850, subtotal: 1700,
      state: true, costProveedor: 600, utilidad: 41.67, supplierId: `SUP-${S0}`,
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

const leerCotizacion = async (request, d) =>
  bloque((await call(request, "get", `/entries/${d.entryId}/quotes/${d.quoteId}`)).data);
const marca = async (request, d) => (await leerCotizacion(request, d)).clientReadyAt ?? null;

const btnBorrador = (page) => page.getByRole("button", { name: /^guardar borrador$/i });
const btnMostrar = (page) => page.getByRole("button", { name: /^guardar y mostrar al cliente$/i });
const etiqueta = (page) => page.getByTestId("cliente-visibilidad");

test.describe.configure({ mode: "default" });

test.describe("BL-104 — borrador o mostrar al cliente, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(180000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, rol.clave, i++);
    datosPorRol.CELULAR = await sembrar(request, "celular", i++);
  });

  for (const rol of ROLES) {
    test(`BL-104 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `sin credenciales de ${rol.nombre} (ROL_${rol.clave}_EMAIL / _PASS)`);
      test.setTimeout(150000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      const editor = `/cotizacion-editar/${d.entryId}?quoteId=${d.quoteId}`;

      expect(await marca(request, d), "recién generada desde el costeo: sin marca").toBeNull();

      await entrarComo(page, rol);
      await page.goto(editor);

      if (!rol.cotiza) {
        // Sin permiso de cotizar: el editor los rebota y nada cambia.
        await expect(page, `${rol.nombre} no debe quedarse en el editor`).not.toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
        await foto("rebote-editor");
        expect(await marca(request, d), "la cotización sigue sin mostrarse al cliente").toBeNull();
        return;
      }

      // 1) El editor pregunta: dos botones y el texto que explica la diferencia.
      await expect(btnBorrador(page), "falta «Guardar borrador»").toBeVisible({ timeout: 30000 });
      await expect(btnMostrar(page), "falta «Guardar y mostrar al cliente»").toBeVisible();
      await expect(page.getByRole("button", { name: /^guardar$/i }), "ya no hay un «Guardar» a secas").toHaveCount(0);
      await expect(page.getByTestId("ayuda-visibilidad-cliente")).toContainText(/el cliente aún no la ve/i);
      await foto("1-editor-dos-botones");

      // 2) Guardar BORRADOR: sin marca y la vista lo dice con palabras.
      await btnBorrador(page).click();
      await expect(page, "la cotización no se guardó (¿«Información incompleta»?)").toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
      await expect(etiqueta(page), "la vista debe decir que es borrador").toHaveAttribute("data-estado", "BORRADOR", { timeout: 30000 });
      await expect(etiqueta(page)).toContainText(/borrador/i);
      expect(await marca(request, d), "guardar borrador no marca").toBeNull();
      await foto("2-vista-borrador");

      // 3) Guardar y MOSTRAR AL CLIENTE: marca del servidor y etiqueta de visible.
      const antes = Date.now();
      await page.goto(editor);
      await expect(btnMostrar(page)).toBeVisible({ timeout: 30000 });
      await btnMostrar(page).click();
      await expect(page).toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
      await expect(etiqueta(page), "la vista debe decir que el cliente ya la ve").toHaveAttribute("data-estado", "VISIBLE", { timeout: 30000 });
      await expect(etiqueta(page)).toContainText(/visible para el cliente/i);
      const guardada = await leerCotizacion(request, d);
      expect(typeof guardada.clientReadyAt, "la marca es la hora del servidor").toBe("number");
      expect(guardada.clientReadyAt).toBeGreaterThanOrEqual(antes - 60000);
      expect(Number(guardada.parts[0].unitPrice), "el guardado no cambió el precio").toBe(850);
      await foto("3-vista-visible");

      // 4) De vuelta a BORRADOR: la marca se quita.
      await page.goto(editor);
      await expect(btnBorrador(page)).toBeVisible({ timeout: 30000 });
      await btnBorrador(page).click();
      await expect(page).toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
      await expect(etiqueta(page)).toHaveAttribute("data-estado", "BORRADOR", { timeout: 30000 });
      expect(await marca(request, d), "volver a borrador quita la marca").toBeNull();
      await foto("4-vista-borrador-otra-vez");
    });
  }

  test("BL-104 — en celular (375 px) los botones caben, se alcanzan y se pueden usar con teclado", async ({ page, request }, testInfo) => {
    test.skip(!DUENO.email || !DUENO.pass, "sin credenciales de Dueño");
    test.setTimeout(120000);
    const d = datosPorRol.CELULAR;
    await page.setViewportSize({ width: 375, height: 740 });
    await entrarComo(page, DUENO);
    await page.goto(`/cotizacion-editar/${d.entryId}?quoteId=${d.quoteId}`);
    await expect(btnMostrar(page)).toBeVisible({ timeout: 30000 });

    for (const [nombre, boton] of [["Guardar borrador", btnBorrador(page)], ["Guardar y mostrar al cliente", btnMostrar(page)]]) {
      await boton.scrollIntoViewIfNeeded();
      const caja = await boton.boundingBox();
      expect(caja, `«${nombre}» debe estar en pantalla`).toBeTruthy();
      expect(caja.height, `«${nombre}»: al menos 44 px de alto`).toBeGreaterThanOrEqual(44);
      expect(caja.x, `«${nombre}» no se sale por la izquierda`).toBeGreaterThanOrEqual(0);
      expect(caja.x + caja.width, `«${nombre}» no se sale por la derecha`).toBeLessThanOrEqual(375);
    }
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(desborde, "la página no debe tener scroll horizontal").toBeLessThanOrEqual(1);
    await testInfo.attach("celular-editor", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    // Con teclado: foco en el botón y Enter.
    await btnMostrar(page).focus();
    await expect(btnMostrar(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/cotizacion-vista\//, { timeout: 30000 });
    await expect(etiqueta(page)).toHaveAttribute("data-estado", "VISIBLE", { timeout: 30000 });
    expect(typeof (await marca(request, d)), "quedó marcada").toBe("number");
    await testInfo.attach("celular-vista", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  });
});
