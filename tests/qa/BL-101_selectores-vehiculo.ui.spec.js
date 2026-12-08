const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-101 — Alta de vehículo: Marca, Modelo y Color escritos a mano @ui
 * (rama fix/bl-101-selectores-vehiculo-front) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Síntoma (8-dic, producción y QA): en "Nuevo vehículo", escribir "Virtus" y
 *   "Azul" SIN tocar la opción de la lista dejaba los campos en rojo, sin
 *   mensaje, y no dejaba crear el vehículo. Causa: el texto solo se guardaba al
 *   dar clic en una opción o, al salir del campo, cuando NO había ninguna
 *   coincidencia en la lista.
 *
 *   Arreglo: al salir del campo se guarda siempre lo escrito (la opción de la
 *   lista si coincide; texto libre si no) y el campo vacío avisa con texto.
 *
 * El rojo→verde del arreglo está en el jest del front:
 *   ccc-frontend/src/pages/utils/BL-101_selectores-vehiculo.test.jsx
 *   (9 de 15 en rojo antes del arreglo; 15/15 después).
 * Este spec recorre la pantalla real por rol: Clientes → "Nuevo Vehículo".
 *
 * Matriz (permissions.config.js, CAN_VIEW_CLIENTS): Dueño, Administrador,
 * Asesor y Recepción entran a /clientes (el claim RECEPCION se normaliza a
 * "advisor": mismo puesto de mostrador); Compras y Mecánico no.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Emuladores + back local (ccc-backend: npm run serve / npm run backend),
 *   front local con REACT_APP_USE_EMULATORS=true, y las cuentas de
 *   seed_emulator_user.js + seed_roles_emulador.js.
 *   npx playwright test --project=qa tests/qa/BL-101_selectores-vehiculo.ui.spec.js
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
const MECHANIC_ID = process.env.MECHANIC_ID || "mecanico-prueba";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", entra: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", entra: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", entra: true, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", entra: true, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", entra: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", entra: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const S0 = String(Date.now()).slice(-7);

async function crearCliente(request, i) {
  // Teléfono: exactamente 10 dígitos, único por rol y por corrida (OBS31-08).
  const S = String(Number(S0) + i).padStart(7, "0").slice(-7);
  const nombre = `Cliente bl101 ${S}`;
  const res = await request.post(`${API}/clients`, {
    headers: await authHeaders(),
    data: { fullName: nombre, email: `bl101.${S}@test.com`, phone: `55${S}1`, idWorkshop: ID_WORKSHOP, createdBy: MECHANIC_ID },
  });
  expect(res.status(), `cliente: ${await res.text()}`).toBeLessThan(300);
  const json = await res.json();
  const idClient = json?.data?.id ?? json?.data?.clientId ?? json?.id;
  expect(idClient, `id del cliente en la respuesta: ${JSON.stringify(json)}`).toBeTruthy();
  // POST /clients crea SOLO el cliente. La lista de /clientes sale de las
  // afiliaciones (colección tokens): sin este paso el cliente no aparece.
  const afiliacion = await request.post(`${API}/tokens`, {
    headers: await authHeaders(),
    data: { idWorkshop: ID_WORKSHOP, idClient },
  });
  expect(afiliacion.status(), `afiliación al taller: ${await afiliacion.text()}`).toBeLessThan(300);
  return { nombre, S };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
}

const marca = (page) => page.getByPlaceholder("Escribe o selecciona una marca");
const modelo = (page) => page.getByPlaceholder(/Escribe o selecciona el modelo|Escribe el modelo \(libre\)|Primero elige la marca/);
const color = (page) => page.getByPlaceholder("Escribe o selecciona un color");

/** Escribe y sale del campo con Tab, SIN tocar la lista. */
async function escribirYSalir(campo, texto) {
  await campo.click();
  await campo.fill(texto);
  await campo.press("Tab");
}

async function abrirNuevoVehiculo(page, nombreCliente) {
  await page.goto("/clientes");
  const buscador = page.getByPlaceholder("Nombre, email, teléfono o placas del auto");
  await expect(buscador).toBeVisible({ timeout: 30000 });
  await buscador.fill(nombreCliente);
  await buscador.press("Enter");
  await expect(page.getByText(nombreCliente).first()).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Nuevo Vehículo" }).first().click();
  await expect(page.getByText("Información del vehículo")).toBeVisible({ timeout: 15000 });
}

async function llenarLoDemas(page, S, n) {
  await page.locator("#codeCar").fill(`B${n}${S.slice(-4)}`);
  await page.locator("#vin").fill(`1VWBL1A${n}${S}00`.slice(0, 17));
  await page.locator("#year").fill("2024");
  await page.locator("#transmition").selectOption({ label: "Manual" });
  await page.locator("#fuel").selectOption({ label: "Gasolina" });
  await page.locator("#km").fill("80011");
}

test.describe.configure({ mode: "default" });

test.describe("BL-101 — Marca, Modelo y Color escritos a mano, por roles @ui", () => {
  ROLES.forEach((rol, i) => {
    test(`BL-101 — ${rol.nombre}`, async ({ page, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(120000);
      const foto = async (nombre) =>
        testInfo.attach(nombre, { body: await page.screenshot(), contentType: "image/png" });

      await entrarComo(page, rol);

      if (!rol.entra) {
        // Sin "Ver clientes": la pantalla no es alcanzable ni por URL directa.
        await page.goto("/clientes");
        await expect(page).not.toHaveURL(/\/clientes/, { timeout: 15000 });
        await expect(page.getByRole("button", { name: "Nuevo Vehículo" })).toHaveCount(0);
        await foto(`${rol.clave}-sin-acceso`);
        return;
      }

      if (!ID_WORKSHOP) throw new Error("Falta ID_WORKSHOP (taller de refac).");
      const { nombre, S } = await crearCliente(request, i);

      // ── 1. Campo vacío: avisa, no solo con el borde rojo ──
      await abrirNuevoVehiculo(page, nombre);
      await llenarLoDemas(page, S, 1);
      // Marca y Modelo son `required` en el HTML: con ellos vacíos el NAVEGADOR
      // detiene el envío y muestra su propio globo ("Completa este campo"); el
      // formulario no llega a validar y la ventana sigue abierta.
      await page.getByRole("button", { name: "Crear vehículo" }).click();
      expect(await marca(page).evaluate((el) => el.validity.valueMissing), "el navegador marca la Marca vacía").toBe(true);
      await expect(page.getByText("Información del vehículo")).toBeVisible();
      await expect(page.getByText("Auto agregado")).toHaveCount(0);
      // Color NO es `required` en el HTML: ahí avisaba SOLO el borde rojo.
      // Con Marca y Modelo llenos y Color vacío debe salir el mensaje nuevo.
      await escribirYSalir(marca(page), "Volkswagen");
      await escribirYSalir(modelo(page), "Virtus");
      await page.getByRole("button", { name: "Crear vehículo" }).click();
      await expect(page.getByText("Escribe o elige el color.")).toBeVisible();
      await expect(color(page)).toHaveAttribute("aria-invalid", "true");
      await expect(page.getByText("Auto agregado")).toHaveCount(0);
      await foto(`${rol.clave}-1-mensaje-color`);

      // ── 2. El caso del reporte: "Virtus" y "Azul" escritos, sin tocar la lista ──
      // (Marca y Modelo ya quedaron escritos a mano en el paso 1.)
      await escribirYSalir(color(page), "Azul");
      await expect(marca(page)).toHaveValue("Volkswagen");
      await expect(modelo(page)).toHaveValue("Virtus");
      await expect(color(page)).toHaveValue("Azul");
      // Ya no deben quedar marcados como faltantes.
      await expect(page.getByText(/Escribe o elige (la marca|el modelo|el color)\./)).toHaveCount(0);
      await foto(`${rol.clave}-2-escritos`);
      await page.getByRole("button", { name: "Crear vehículo" }).click();
      await expect(page.getByText("Auto agregado")).toBeVisible({ timeout: 20000 });
      await expect(page.getByText("Información del vehículo")).toHaveCount(0);

      // ── 3. Modelo y color que NO están en el catálogo (texto libre) ──
      await abrirNuevoVehiculo(page, nombre);
      await llenarLoDemas(page, S, 2);
      await escribirYSalir(marca(page), "volkswagen"); // en minúsculas: toma la de la lista
      await expect(marca(page)).toHaveValue("Volkswagen");
      await escribirYSalir(modelo(page), "Modelo Nuevo 27");
      await escribirYSalir(color(page), "Verde aqua perla");
      await expect(modelo(page)).toHaveValue("Modelo Nuevo 27");
      await expect(color(page)).toHaveValue("Verde aqua perla");
      await page.getByRole("button", { name: "Crear vehículo" }).click();
      await expect(page.getByText("Auto agregado")).toBeVisible({ timeout: 20000 });

      // ── 4. Elegir de la lista con clic sigue funcionando ──
      await abrirNuevoVehiculo(page, nombre);
      await llenarLoDemas(page, S, 3);
      await marca(page).click();
      await marca(page).fill("Volks");
      await page.getByRole("button", { name: "Volkswagen", exact: true }).click();
      await modelo(page).click();
      await modelo(page).fill("Vir");
      await page.getByRole("button", { name: "Virtus", exact: true }).click();
      await color(page).click();
      await color(page).fill("Azul M");
      await page.getByRole("button", { name: "Azul Marino", exact: true }).click();
      await expect(color(page)).toHaveValue("Azul Marino");
      await page.getByRole("button", { name: "Crear vehículo" }).click();
      await expect(page.getByText("Auto agregado")).toBeVisible({ timeout: 20000 });
      await foto(`${rol.clave}-4-final`);
    });
  });
});
