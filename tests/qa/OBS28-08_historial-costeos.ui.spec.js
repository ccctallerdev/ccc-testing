const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { headersFor } = require("../../qaAuth");

/**
 * ═════════════════════════════════════════════════════════════════════════
 * OBS28-08 — Historial de costeos, por los 6 roles  @ui
 * (ramas feat/obs28-08-historial-costeos-front + -api) — escrito NUEVO
 * ═════════════════════════════════════════════════════════════════════════
 *
 * Roberto (28-oct y 11-nov): "No hay historial de costeo"; el costeo debe
 * seguir consultable después de cotizar. Antes la pantalla de Costeo abría
 * VACÍA en cuanto existía la cotización.
 *
 * Qué ve cada rol:
 *   Dueño, Administrador   entran a /costeo: historial, costeo usado en solo
 *                          consulta CON costo de proveedor, generar cotización
 *                          y "Nuevo costeo a partir del actual".
 *   Asesor, Recepción      /costeo los rebota. En el editor de cotización ven
 *                          "viene del Costeo" SIN costo de proveedor, y su
 *                          guardado no borra el costo del Dueño (BL-15).
 *   Compras, Mecánico      /costeo y el editor de cotización los rebotan.
 *
 * Datos: una OS por rol (cliente, auto, hoja, diagnóstico y un costeo en
 * borrador), sembrada por API con la cuenta del Dueño. Para los roles que no
 * costean, además se genera la cotización.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell) ──────────────────────────────────
 *   Emuladores + `npm run backend` + front con REACT_APP_USE_EMULATORS=true.
 *   cd ccc-testing
 *   node seed_emulator_user.js ; node seed_roles_emulador.js
 *   npx playwright test --project=qa tests/qa/OBS28-08_historial-costeos.ui.spec.js
 *   (en emulador las cuentas por rol ya vienen por omisión; no hay que poner variables)
 *
 * ── CONTRA REFAC ─────────────────────────────────────────────────────────
 *   BASE_URL, API, AUTH_REAL=1, SKIP_SEED=1, ID_WORKSHOP, SEED_EMAIL/SEED_PASSWORD
 *   y ROL_<CLAVE>_EMAIL / ROL_<CLAVE>_PASS por cada rol (ADMINISTRADOR, ASESOR,
 *   RECEPCION, COMPRAS, MECANICO). Rol sin credenciales = caso SALTADO, y una
 *   corrida con saltados no cuenta como verde.
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   No existen el panel "Historial de costeos" ni la vista de solo consulta.
 * ═════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";
const HORA = 3600 * 1000;

const COSTO = 600;
const PRECIO = 850;
const PRECIO_ASESOR = 990;

// En emulador las cuentas salen de seed_emulator_user.js y seed_roles_emulador.js.
const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", costea: true, cotiza: true, veCosto: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", costea: true, cotiza: true, veCosto: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", costea: false, cotiza: true, veCosto: false, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", costea: false, cotiza: true, veCosto: false, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", costea: false, cotiza: false, veCosto: true, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", costea: false, cotiza: false, veCosto: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S0 = String(Date.now()).slice(-7);
const datosPorRol = {}; // clave → { entryId, costeoId, quoteId? }

async function call(request, method, path, body, headers) {
  const res = await request[method](`${API}${path}`, {
    headers: headers || (await authHeaders()),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d;
const ok = (r, msg) => expect(r.status, `${msg}: ${JSON.stringify(r.body)}`).toBeLessThan(300);
const bloque = (d) => (d?.descripcion && typeof d.descripcion === "object" ? d.descripcion : d);

const partida = () => ({
  description: "Balatas delanteras",
  count: 2,
  unitPrice: PRECIO,
  cost: PRECIO,
  subtotal: 2 * PRECIO,
  state: true,
  costProveedor: COSTO,
  utilidad: 29.41,
  supplierId: `SUP-${S0}`,
  supplierName: "Refaccionaria ACME",
  availability: "AMARILLO",
});

/** OS con hoja, diagnóstico y un costeo en BORRADOR; opcionalmente ya cotizada. */
async function sembrar(request, rol, i) {
  // Teléfono: exactamente 10 dígitos, único por rol y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const cliente = await call(request, "post", "/clients", {
    fullName: `Cliente obs2808 ui ${S}`, email: `obs2808ui.${S}@test.com`,
    phone: `55${S}8`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID,
  });
  ok(cliente, "cliente");
  const auto = await call(request, "post", "/cars", {
    clientId: idOf(cliente.data), brand: "Nissan", model: "Versa", year: 2020,
    vin: `O28UI${S}00000000`.slice(0, 17), codeCar: `O8U-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  ok(auto, "auto");
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId: idOf(cliente.data), carId: idOf(auto.data),
    assigned_mechanic: MECHANIC_ID, status: 1, observations: `spec OBS28-08 UI ${rol.clave}`,
    registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  ok(os, "OS");
  const entryId = idOf(os.data);
  ok(await call(request, "post", `/entries/${entryId}/service-sheet`, {
    car_items: ["Documentos"], checks: ["Servicio de Frenos"], isCheckAll: false,
    observations: "spec OBS28-08 UI", km: 48000, fuel_tank: "1/2",
  }), "hoja");
  // Sin diagnóstico la pantalla de Costeo no abre.
  ok(await call(request, "post", `/entries/${entryId}/diagnostics`, {
    idMechanic: MECHANIC_ID,
    generalObservations: "spec OBS28-08 UI",
    findings: [{
      id: "f-rojo", system: "Frenos", component: "Balatas delanteras",
      finding: "Balatas al límite.", severity: "ROJO", recommendation: "Reemplazar",
      commercialDescription: "Sus frenos están al límite.", consequence: "Riesgo de no frenar a tiempo.",
    }],
  }), "diagnóstico");
  const costeo = await call(request, "post", `/entries/${entryId}/costeos`, {
    diagnostic: "ROJO · Frenos: Sus frenos están al límite.", parts: [partida()], clientBringsParts: false,
  });
  ok(costeo, "costeo");
  const datos = { entryId, costeoId: bloque(costeo.data).id };
  if (!rol.costea) {
    const gen = await call(request, "post", `/entries/${entryId}/costeos/${datos.costeoId}/generate-quote`);
    ok(gen, "cotización desde el costeo");
    datos.quoteId = bloque(gen.data).quote.id;
    // El editor exige fecha promesa; la pone el Dueño por API para no depender de la UI.
    ok(await call(request, "put", `/entries/${entryId}/quotes/${datos.quoteId}`, {
      promiseDate: Date.now() + 72 * HORA,
    }), "fecha promesa");
  }
  return datos;
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

test.describe.configure({ mode: "default" });

test.describe("OBS28-08 — historial de costeos, por roles @ui", () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(120000);
    if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
    let i = 0;
    for (const rol of ROLES) datosPorRol[rol.clave] = await sembrar(request, rol, i++);
  });

  for (const rol of ROLES) {
    test(`OBS28-08 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(120000);
      const d = datosPorRol[rol.clave];
      const foto = async (nombre) =>
        testInfo.attach(`${rol.clave}-${nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      await entrarComo(page, rol);

      if (rol.costea) {
        // 1) El borrador abre para editar y ya aparece en el historial.
        await page.goto(`/costeo/${d.entryId}`);
        await expect(page.getByTestId("costeo-historial")).toBeVisible({ timeout: 30000 });
        await expect(page.getByTestId("costeo-renglon-1")).toContainText("Borrador");
        await expect(page.getByTestId("costeo-guardar")).toBeVisible();
        await foto("1-borrador");

        // 2) Generar pide confirmación; al aceptar lleva al editor de la cotización NUEVA.
        await page.getByTestId("costeo-generar").click();
        await expect(page.getByText("¿Generar la cotización?")).toBeVisible();
        await page.getByRole("button", { name: "Sí, generar" }).click();
        await expect(page).toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
        await expect(page.getByText(/viene del/i)).toBeVisible({ timeout: 30000 });
        await foto("2-editor-cotizacion");

        // 3) El caso de Roberto: al volver, el costeo se CONSULTA; no abre vacío.
        await page.goto(`/costeo/${d.entryId}`);
        const consulta = page.getByTestId("costeo-consulta");
        await expect(consulta).toBeVisible({ timeout: 30000 });
        await expect(consulta).toContainText("solo consulta");
        await expect(page.getByTestId("costeo-renglon-1")).toContainText("Usado en la cotización 1");
        const linea = page.getByTestId("costeo-consulta-partida").first();
        await expect(linea).toContainText("Balatas delanteras");
        await expect(linea).toContainText("Refaccionaria ACME");
        await expect(linea, "Dueño y Administrador sí ven el costo de proveedor").toContainText("Costo proveedor");
        await expect(linea).toContainText("600");
        await expect(page.getByTestId("costeo-guardar"), "un costeo usado no se edita").toHaveCount(0);
        await foto("3-consulta");

        // 4) Costeo nuevo a partir del actual: nace el 2 en borrador; el 1 no cambia.
        await page.getByTestId("costeo-nuevo-desde").click();
        await expect(page.getByTestId("costeo-renglon-2")).toContainText("Borrador", { timeout: 30000 });
        await expect(page.getByTestId("costeo-renglon-1")).toContainText("Usado en la cotización 1");
        await expect(page.getByTestId("costeo-guardar")).toBeVisible();
        await foto("4-costeo-nuevo");

        // 5) Estado persistido: dos costeos, UNA sola cotización, costo original intacto.
        const costeos = bloque((await call(request, "get", `/entries/${d.entryId}/costeos`)).data).costeos;
        expect(costeos).toHaveLength(2);
        const uno = costeos.find((c) => c.number === 1);
        expect(uno.status).toBe("USADO");
        expect(Number(uno.parts[0].costProveedor)).toBe(COSTO);
        const quotes = bloque((await call(request, "get", `/entries/${d.entryId}/quotes?limit=50`)).data).quotes;
        expect(quotes, "crear un costeo nuevo no crea otra cotización").toHaveLength(1);
        return;
      }

      // ── Roles que NO costean ───────────────────────────────────────────
      // a) La pantalla de Costeo los rebota.
      await page.goto(`/costeo/${d.entryId}`);
      await expect(page, `${rol.nombre} no debe quedarse en /costeo`).not.toHaveURL(/\/costeo\//, { timeout: 30000 });
      await expect(page.getByTestId("costeo-historial")).toHaveCount(0);
      await foto("a-rebote-costeo");

      // b) Por API (rutas sin candado, pendiente BL-1(c)): el costo de proveedor
      //    viaja solo a quien puede verlo.
      const propios = await headersFor(rol.email, rol.pass);
      const visto = await call(request, "get", `/entries/${d.entryId}/costeos/${d.costeoId}`, null, propios);
      expect(visto.status, JSON.stringify(visto.body)).toBe(200);
      const tieneCosto = bloque(visto.data).parts[0].costProveedor !== undefined;
      expect(tieneCosto, `${rol.nombre}: ¿recibe el costo de proveedor?`).toBe(rol.veCosto);

      if (!rol.cotiza) {
        // c) Sin permiso de cotizar: el editor también los rebota.
        await page.goto(`/cotizacion-editar/${d.entryId}?quoteId=${d.quoteId}`);
        await expect(page).not.toHaveURL(/\/cotizacion-editar\//, { timeout: 30000 });
        await foto("c-rebote-editor");
        return;
      }

      // d) Asesor / Recepción: en el editor ven de dónde viene, sin costos.
      await page.goto(`/cotizacion-editar/${d.entryId}?quoteId=${d.quoteId}`);
      await expect(page.getByText(/viene del/i)).toBeVisible({ timeout: 30000 });
      // La descripción vive en un campo de texto (su valor), no en texto suelto.
      await expect(page.getByPlaceholder("Ej. Filtro de aceite OEM").first()).toHaveValue("Balatas delanteras");
      await expect(page.getByText(/costo proveedor/i), "el Asesor no ve costo de proveedor").toHaveCount(0);
      await foto("d-editor-sin-costos");

      // e) BL-15: lo que el Asesor guarda (líneas censuradas) no borra el costo
      //    del Dueño ni en la cotización ni en el costeo.
      const leida = bloque((await call(request, "get", `/entries/${d.entryId}/quotes/${d.quoteId}`, null, propios)).data);
      const partes = leida.parts.map((p) => ({
        lineId: p.lineId, description: p.description, count: p.count,
        unitPrice: PRECIO_ASESOR, cost: PRECIO_ASESOR, subtotal: p.count * PRECIO_ASESOR, state: true,
      }));
      ok(await call(request, "put", `/entries/${d.entryId}/quotes/${d.quoteId}`, {
        diagnostic: leida.diagnostic ?? "", parts: partes, status: 2, clientBringsParts: false, stage: "COTIZACION",
        labor: [{ description: "Cambio de balatas", count: 1, unitPrice: 400, cost: 400, subtotal: 400, state: true }],
      }, propios), `guardado de ${rol.nombre}`);

      const cotizacion = bloque((await call(request, "get", `/entries/${d.entryId}/quotes/${d.quoteId}`)).data);
      expect(Number(cotizacion.parts[0].costProveedor), "la cotización conserva el costo del Dueño").toBe(COSTO);
      expect(Number(cotizacion.parts[0].unitPrice), "y sí toma el precio del Asesor").toBe(PRECIO_ASESOR);
      const costeo = bloque((await call(request, "get", `/entries/${d.entryId}/costeos/${d.costeoId}`)).data);
      expect(Number(costeo.parts[0].costProveedor), "el costeo conserva su costo").toBe(COSTO);
      expect(Number(costeo.parts[0].unitPrice), "y su precio original").toBe(PRECIO);
    });
  }
});
