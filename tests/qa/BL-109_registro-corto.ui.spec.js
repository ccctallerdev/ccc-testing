const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-109 — Registro inicial corto @ui
 * (rama feat/bl-109-registro-corto-front) — escrito NUEVO para la rama
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Pedido (Programación, 16 y 17-dic): quitar fricción del registro. El
 *   formulario /registro-taller deja de pedir el correo, el teléfono y la
 *   dirección del taller y los dos apellidos, en TODOS los caminos (Plan
 *   Starter y planes de pago). Esos datos del taller quedan vacíos y el dueño
 *   los llena después en Configuración.
 *
 *   Casos:
 *     A. Plan Starter: los cinco campos ya no existen; quedan seis campos en
 *        un solo bloque (sin secciones ni aviso de datos por llenar después),
 *        cada uno con su etiqueta visible arriba, de 44 px o más, y cabe en un
 *        celular de 375 px.
 *     B. Planes de pago (mensual, anual, Club Elite): los mismos seis campos.
 *     C. Enviar el Starter: el alta viaja solo con el nombre del taller y sin
 *        apellidos.
 *     D. Enviar un plan de pago: lo mismo, y sale a la página de pago.
 *     E. DE PUNTA A PUNTA (alta real): registrarse con el formulario corto,
 *        entrar, abrir Configuración, ver vacíos los datos del taller,
 *        llenarlos SIN subir logo, guardar y verlos después de recargar.
 *
 *   El registro es PÚBLICO (sin sesión ni roles) y el caso E lo recorre el
 *   DUEÑO del taller recién creado, que es el único usuario que existe en ese
 *   taller y el único rol que ve "Información de Taller" en Configuración:
 *   aquí no aplica la matriz de los 6 roles.
 *
 *   A–D van contra un backend SIMULADO (no crean talleres). E crea un taller
 *   de verdad: necesita el front y el back de las ramas levantados.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front LOCAL con la rama (npm start en ccc-frontend, localhost:3000) y back
 *   LOCAL con la rama (ccc-backend/functions → npm run dev).
 *   npx playwright test --project=qa tests/qa/BL-109_registro-corto.ui.spec.js
 *   Opcional: $env:ALTA_CORREO_BASE = "tu.correo@gmail.com"  (a dónde llega la
 *   verificación del dueño del caso E).
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   A, B, C y D fallan: los cinco campos siguen en el formulario y viajan en
 *   el alta. E falla al enviar (el formulario exige los campos que el spec ya
 *   no llena) y, con el formulario nuevo pero sin el arreglo de Configuración,
 *   falla al guardar: el taller sin logo rechazaba todo el guardado.
 * ════════════════════════════════════════════════════════════════════════
 */

const QUITADOS = ["workshopEmail", "workshopPhone", "workshopAddress", "firstSurname", "secondSurname"];
const QUEDAN = [
  ["workshopName", "Nombre del taller"],
  ["name", "Nombre de usuario"],
  ["phone", "Teléfono"],
  ["email", "Correo (será tu usuario)"],
  ["password", "Contraseña"],
  ["confirmPassword", "Confirmar contraseña"],
];
const RUTAS_PAGO = [
  { nombre: "básico mensual", url: "/registro-taller?plan=basico&cycle=0" },
  { nombre: "premium anual", url: "/registro-taller?plan=premium&cycle=1" },
  { nombre: "Club Elite", url: "/registro-taller?plan=premium&cycle=2" },
];

// Teléfonos: 10 dígitos exactos y únicos por corrida (estándar OBS31-08).
const S = String(Date.now()).slice(-7);
const BASE_CORREO = process.env.ALTA_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE_CORREO.split("@");

const esperarRegistro = (page) =>
  expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });
const campo = (page, name) => page.locator(`form [name="${name}"]`);

async function revisarCampos(page) {
  for (const name of QUITADOS) {
    await expect(campo(page, name), `el campo ${name} ya no debe existir`).toHaveCount(0);
  }
  for (const [name, etiqueta] of QUEDAN) {
    await expect(campo(page, name), `el campo ${name} debe seguir`).toHaveCount(1);
    await expect(campo(page, name)).toBeVisible();
    // Etiqueta VISIBLE y ligada al campo: lleno, se sigue sabiendo cuál es.
    const id = await campo(page, name).getAttribute("id");
    expect(id, `${name} debe tener id para ligar su etiqueta`).toBeTruthy();
    const rotulo = page.locator(`form label[for="${id}"]`);
    await expect(rotulo, `etiqueta visible de ${name}`).toBeVisible();
    await expect(rotulo).toHaveText(`${etiqueta} *`);
    const tamano = await rotulo.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(tamano, `etiqueta de ${name}: letra de 16 px o más`).toBeGreaterThanOrEqual(16);
    const caja = await campo(page, name).boundingBox();
    expect(caja.height, `${name}: al menos 44 px de alto`).toBeGreaterThanOrEqual(44);
  }
  // Solo quedan esos seis campos para escribir.
  await expect(page.locator("form input")).toHaveCount(QUEDAN.length);
  await expect(page.getByText(/Correo del taller|Teléfono del taller|apellido/i)).toHaveCount(0);
  // Todo en un solo bloque, sin títulos de sección ni aviso de datos pendientes.
  await expect(page.getByTestId("registro-campos").locator("input")).toHaveCount(QUEDAN.length);
  await expect(page.locator("form fieldset"), "sin secciones separadas").toHaveCount(0);
  await expect(page.getByText(/Datos del taller|Tu cuenta de administrador/)).toHaveCount(0);
  await expect(page.getByText(/agregar después|llenar después|dentro del sistema/i), "sin aviso de datos por llenar después").toHaveCount(0);
}

async function llenar(page, { taller, correo, telefono }) {
  await campo(page, "workshopName").fill(taller);
  await campo(page, "name").fill("Lucía Prueba");
  await campo(page, "phone").fill(telefono);
  await campo(page, "email").fill(correo);
  await campo(page, "password").fill(`Qa-${S}-bl109`);
  await campo(page, "confirmPassword").fill(`Qa-${S}-bl109`);
}

function revisarAlta(cuerpo, taller) {
  expect(cuerpo, "el alta debió enviarse").not.toBeNull();
  expect(Object.keys(cuerpo.workshop).sort(), "del taller solo viaja el nombre").toEqual(["name"]);
  expect(cuerpo.workshop.name).toBe(taller);
  expect(Object.keys(cuerpo.admin).sort(), "de la persona: correo, nombre, contraseña y teléfono").toEqual(["email", "name", "password", "phone"]);
  expect(cuerpo.admin.name).toBe("Lucía Prueba");
}

test.describe.configure({ mode: "default" });

test.describe("BL-109 — registro inicial corto @ui", () => {
  test("BL-109 A — Plan Starter: el formulario ya no pide datos del taller ni apellidos", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/registro-taller");
    await esperarRegistro(page);
    await revisarCampos(page);

    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(desborde, "sin desplazamiento horizontal a 375 px").toBeLessThanOrEqual(0);
    await testInfo.attach("A-starter-375", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await revisarCampos(page);
    await testInfo.attach("A-starter-1440", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  });

  for (const ruta of RUTAS_PAGO) {
    test(`BL-109 B — plan de pago (${ruta.nombre}): los mismos seis campos`, async ({ page }, testInfo) => {
      await page.goto(ruta.url);
      await esperarRegistro(page);
      await revisarCampos(page);
      await expect(page.getByRole("button", { name: /Crear mi cuenta y continuar al pago/ })).toBeVisible();
      await testInfo.attach(`B-${ruta.nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });
  }

  test("BL-109 C — enviar el Starter: el alta viaja solo con el nombre del taller y sin apellidos", async ({ page }) => {
    const llamadas = { trial: null, signup: 0 };
    await page.route(/\/billing\/signup$/, (route) => {
      llamadas.signup++;
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "no debió llamarse" }) });
    });
    await page.route(/\/billing\/signup-trial$/, (route) => {
      llamadas.trial = route.request().postDataJSON();
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ data: { idWorkshop: "taller-bl109", leadId: "lead-bl109", trialDays: 14, cardTrialDays: 7 } }),
      });
    });

    await page.goto("/registro-taller");
    await esperarRegistro(page);
    await llenar(page, { taller: "  Taller BL-109 Starter  ", correo: `bl109+c${S}@test.com`, telefono: `55${S}1` });
    await page.getByRole("button", { name: /Crear mi cuenta y empezar los 14 días gratis/ }).click();

    await expect.poll(() => llamadas.trial, { timeout: 20000 }).not.toBeNull();
    revisarAlta(llamadas.trial, "Taller BL-109 Starter");
    expect(llamadas.signup, "el Starter NO pasa por el alta con tarjeta").toBe(0);
  });

  test("BL-109 D — enviar un plan de pago: mismo alta corta y sale a la página de pago", async ({ page }) => {
    const llamadas = { signup: null };
    await page.route(/\/billing\/signup$/, (route) => {
      llamadas.signup = route.request().postDataJSON();
      const destino = new URL("/suscripcion/cancelado?bl109=pasarela", page.url()).toString();
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ data: { idWorkshop: "taller-bl109", leadId: "lead-bl109", sessionId: "cs_test_bl109", url: destino } }),
      });
    });

    await page.goto("/registro-taller?plan=premium&cycle=0");
    await esperarRegistro(page);
    await llenar(page, { taller: "Taller BL-109 Pago", correo: `bl109+d${S}@test.com`, telefono: `55${S}2` });
    await page.getByRole("button", { name: /Crear mi cuenta y continuar al pago/ }).click();

    await expect(page).toHaveURL(/\/suscripcion\/cancelado\?bl109=pasarela$/, { timeout: 20000 });
    revisarAlta(llamadas.signup, "Taller BL-109 Pago");
    expect(llamadas.signup.planKey).toBe("premium");
  });

  test("BL-109 E — de punta a punta: registro corto, entrar y llenar después los datos del taller (sin logo)", async ({ page }, testInfo) => {
    test.setTimeout(120000);
    const taller = `Taller BL-109 UI ${S}`;
    const correoDueno = `${USUARIO}+bl109ui${S}@${DOMINIO}`;
    const datos = { address: "Av. Juárez 109, Puebla", email: `${USUARIO}+bl109taller${S}@${DOMINIO}`, phone: `558${S}` };
    const campoTaller = (etiqueta) => page.locator(`div:has(> label:text-is("${etiqueta}")) input`);
    const cerrarTutorial = async () => {
      // BL-76: el tutorial de bienvenida puede abrirse al entrar; Esc lo cierra.
      const popup = page.getByRole("dialog");
      if (await popup.isVisible().catch(() => false)) await page.keyboard.press("Escape");
    };

    // 1) Registro real con el formulario corto.
    const alta = page.waitForResponse((r) => /\/billing\/signup-trial$/.test(r.url()) && r.request().method() === "POST", { timeout: 30000 });
    await page.goto("/registro-taller");
    await esperarRegistro(page);
    await llenar(page, { taller, correo: correoDueno, telefono: `55${S}3` });
    await page.getByRole("button", { name: /Crear mi cuenta y empezar los 14 días gratis/ }).click();
    const respuesta = await alta;
    expect(respuesta.status(), `el alta respondió ${respuesta.status()}: ${await respuesta.text().catch(() => "")}`).toBe(201);

    // 2) Entra solo a la app (inicio de sesión automático).
    await expect(page, "tras el registro debe salir de /registro-taller").not.toHaveURL(/registro-taller|\/login/, { timeout: 30000 });
    await page.waitForTimeout(1500);
    await cerrarTutorial();

    // 3) Configuración: los datos del taller están vacíos.
    await page.goto("/configuracion");
    await expect(page.getByRole("button", { name: /guardar taller/i })).toBeVisible({ timeout: 30000 });
    await cerrarTutorial();
    await expect(campoTaller("Nombre del taller")).toHaveValue(taller);
    await expect(campoTaller("Dirección"), "dirección vacía tras el registro").toHaveValue("");
    await expect(campoTaller("Correo de contacto del taller"), "correo del taller vacío tras el registro").toHaveValue("");
    await expect(campoTaller("Teléfono de contacto del taller"), "teléfono del taller vacío tras el registro").toHaveValue("");
    await expect(campoTaller("Dirección"), "teclado de texto en la dirección").toHaveAttribute("inputmode", "text");
    await expect(campoTaller("Correo de contacto del taller"), "teclado de correo").toHaveAttribute("inputmode", "email");
    await testInfo.attach("E-configuracion-vacia", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    // 4) Los llena SIN subir logo y guarda.
    let cuerpoGuardado = null;
    page.on("request", (req) => {
      if (req.method() === "PUT" && /\/workshops\//.test(req.url())) cuerpoGuardado = req.postDataJSON();
    });
    await campoTaller("Dirección").fill(datos.address);
    await campoTaller("Correo de contacto del taller").fill(datos.email);
    await campoTaller("Teléfono de contacto del taller").fill(datos.phone);
    await page.getByRole("button", { name: /guardar taller/i }).click();
    await expect(page.getByText(/taller actualizado/i), "guardar sin logo debe funcionar").toBeVisible({ timeout: 15000 });
    expect(cuerpoGuardado, "el guardado debió enviarse").not.toBeNull();
    expect("logo" in cuerpoGuardado, "sin logo, el logo no viaja").toBe(false);

    // 5) Después de recargar siguen ahí.
    await page.reload();
    await expect(page.getByRole("button", { name: /guardar taller/i })).toBeVisible({ timeout: 30000 });
    await cerrarTutorial();
    await expect(campoTaller("Dirección")).toHaveValue(datos.address);
    await expect(campoTaller("Correo de contacto del taller")).toHaveValue(datos.email);
    await expect(campoTaller("Teléfono de contacto del taller")).toHaveValue(/^558[\d-]+$/);
    const telefonoGuardado = (await campoTaller("Teléfono de contacto del taller").inputValue()).replace(/\D/g, "");
    expect(telefonoGuardado, "teléfono del taller con sus 10 dígitos").toBe(datos.phone);
    await testInfo.attach("E-configuracion-llena", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    console.log(`\n   ℹ️  Taller de prueba creado por el caso E: «${taller}» (dueño ${correoDueno}).\n`);
  });
});
