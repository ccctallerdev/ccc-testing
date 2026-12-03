const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * OBS21-09 — "Ojito" para ver la contraseña donde se CREA una contraseña @ui
 * (rama fix/obs21-09-ojito-registro-front) — escrito NUEVO para este ticket
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Síntoma (Roberto, 21-sep, punto 10): al registrar el taller no hay forma
 *   de ver lo que se escribió en Contraseña ni en Confirmar contraseña.
 *
 *   Alcance (Enrique, 3-dic): todos los campos donde se crea una contraseña y
 *   no tenían ojito:
 *     A) /registro-taller            → Contraseña y Confirmar contraseña
 *     B) /acciones-cuenta (activar cuenta y nueva contraseña, el enlace que
 *        llega por correo)           → Contraseña y Confirmar contraseña
 *   Login, alta de usuarios y "Cambiar contraseña" ya lo tenían: no se tocan.
 *
 * Son páginas PÚBLICAS: no hay sesión ni roles, así que no aplica la matriz de
 * los 6 roles. No hay cambio de API (por eso no hay spec de API).
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front LOCAL con la rama (npm start en ccc-frontend, localhost:3000).
 *   Para el bloque B, además el emulador de Auth arriba (127.0.0.1:9099):
 *   el spec crea ahí una cuenta desechable y pide su enlace de contraseña.
 *   No necesita el backend. Si el emulador no responde, el bloque B se SALTA
 *   con el motivo escrito (y un saltado no cuenta como verde).
 *
 *   npx playwright test --project=qa tests/qa/OBS21-09_ojito-crear-contrasena.ui.spec.js
 *
 *   Variables opcionales: AUTH_EMU (http://127.0.0.1:9099),
 *   EMU_PROJECT_ID (ccc-taller-refac).
 *
 * ── ROJO ESPERADO sin el fix ─────────────────────────────────────────────
 *   Todos los casos fallan al buscar el botón "Mostrar contraseña": no existe.
 * ════════════════════════════════════════════════════════════════════════
 */

const AUTH_EMU = process.env.AUTH_EMU || "http://127.0.0.1:9099";
const PROJECT_ID = process.env.EMU_PROJECT_ID || "ccc-taller-refac";

const CLAVE = "Secreta#2026";
const OTRA = "Distinta#2026";

const boton = (page, nombre) => page.getByRole("button", { name: nombre, exact: true });

/**
 * Recorrido común: cada campo tiene su propio ojito, mostrar uno no muestra el
 * otro, lo escrito no se pierde y el ojito no envía el formulario.
 */
async function recorrerOjitos(page, { clave, confirmar, foto }) {
  // Estado inicial: ocultos y con un ojito cada uno.
  await expect(clave, "Contraseña empieza oculta").toHaveAttribute("type", "password");
  await expect(confirmar, "Confirmar empieza oculta").toHaveAttribute("type", "password");
  await expect(boton(page, "Mostrar contraseña")).toBeVisible();
  await expect(boton(page, "Mostrar confirmación de contraseña")).toBeVisible();

  await clave.fill(CLAVE);
  await confirmar.fill(OTRA);
  await foto("1-ocultas");

  // Mostrar la contraseña: solo ese campo cambia.
  await boton(page, "Mostrar contraseña").click();
  await expect(clave, "tras el ojito, Contraseña se lee").toHaveAttribute("type", "text");
  await expect(clave).toHaveValue(CLAVE);
  await expect(confirmar, "Confirmar sigue oculta").toHaveAttribute("type", "password");
  await expect(boton(page, "Ocultar contraseña")).toBeVisible();
  await expect(boton(page, "Mostrar contraseña")).toHaveCount(0);
  await foto("2-contrasena-visible");

  // Mostrar la confirmación: ahora se leen las dos.
  await boton(page, "Mostrar confirmación de contraseña").click();
  await expect(confirmar).toHaveAttribute("type", "text");
  await expect(confirmar).toHaveValue(OTRA);
  await expect(clave, "Contraseña sigue visible").toHaveAttribute("type", "text");
  await foto("3-las-dos-visibles");

  // Se puede seguir escribiendo con el campo visible. Al cambiar de puntos a
  // texto el navegador deja el cursor al inicio si se entra al campo sin clic,
  // así que se manda al final antes de teclear (como haría la persona).
  await clave.press("End");
  await clave.pressSequentially("x");
  await expect(clave).toHaveValue(`${CLAVE}x`);

  // Ocultar con TECLADO (foco en el ojito + Enter): no se pierde lo escrito.
  await boton(page, "Ocultar contraseña").focus();
  await page.keyboard.press("Enter");
  await expect(clave, "con Enter sobre el ojito se vuelve a ocultar").toHaveAttribute("type", "password");
  await expect(clave).toHaveValue(`${CLAVE}x`);
  await boton(page, "Ocultar confirmación de contraseña").click();
  await expect(confirmar).toHaveAttribute("type", "password");
  await expect(confirmar).toHaveValue(OTRA);
  await foto("4-ocultas-de-nuevo");
}

/** El ojito queda DENTRO de la caja de su campo y con tamaño tocable. */
async function ojitoDentroDelCampo(page, campo, nombreBoton) {
  const c = await campo.boundingBox();
  const b = await boton(page, nombreBoton).boundingBox();
  expect(c && b, `hay caja para el campo y para "${nombreBoton}"`).toBeTruthy();
  expect(b.x, "el ojito no se sale por la izquierda").toBeGreaterThanOrEqual(c.x - 1);
  expect(b.x + b.width, "el ojito no se sale por la derecha").toBeLessThanOrEqual(c.x + c.width + 1);
  expect(b.y, "el ojito no se sale por arriba").toBeGreaterThanOrEqual(c.y - 1);
  expect(b.y + b.height, "el ojito no se sale por abajo").toBeLessThanOrEqual(c.y + c.height + 1);
  expect(b.width, "ancho tocable con el dedo").toBeGreaterThanOrEqual(40);
}

test.describe.configure({ mode: "default" });

// ─────────────────────────────────────────────────────────────────────────
// A) Registro del taller
// ─────────────────────────────────────────────────────────────────────────
test.describe("OBS21-09 — A) registro del taller @ui", () => {
  const campos = (page) => ({
    clave: page.getByPlaceholder("Contraseña (mín. 6 caracteres) *"),
    confirmar: page.getByPlaceholder("Confirmar contraseña *"),
  });

  const abrir = async (page) => {
    await page.goto("/registro-taller");
    await expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });
  };

  test("OBS21-09 A1 — cada campo tiene su ojito y muestra/oculta lo escrito", async ({ page }, testInfo) => {
    const foto = async (n) => testInfo.attach(`A1-${n}`, { body: await page.screenshot(), contentType: "image/png" });
    await abrir(page);
    const { clave, confirmar } = campos(page);
    await clave.scrollIntoViewIfNeeded();
    await recorrerOjitos(page, { clave, confirmar, foto });

    // El ojito NO envió el formulario: seguimos en el registro, sin avisos de error.
    await expect(page).toHaveURL(/\/registro-taller/);
    await expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible();
    await expect(page.getByText("Las contraseñas no coinciden")).toHaveCount(0);
  });

  test("OBS21-09 A2 — el ojito no cambia el nombre, la obligatoriedad ni el mínimo de los campos", async ({ page }) => {
    // Con el campo visible, el formulario sigue enviando y validando lo mismo que antes.
    await abrir(page);
    const { clave, confirmar } = campos(page);
    await clave.fill(CLAVE);
    await confirmar.fill(OTRA);
    await boton(page, "Mostrar contraseña").click();
    // Los campos siguen siendo obligatorios y con su mínimo de 6.
    await expect(clave).toHaveAttribute("required", "");
    await expect(clave).toHaveAttribute("minlength", "6");
    await expect(confirmar).toHaveAttribute("required", "");
    await expect(clave).toHaveAttribute("name", "password");
    await expect(confirmar).toHaveAttribute("name", "confirmPassword");
  });

  test("OBS21-09 A3 — en celular (375 px) el ojito queda dentro del campo", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await abrir(page);
    const { clave, confirmar } = campos(page);
    await clave.scrollIntoViewIfNeeded();
    await ojitoDentroDelCampo(page, clave, "Mostrar contraseña");
    await ojitoDentroDelCampo(page, confirmar, "Mostrar confirmación de contraseña");
    await clave.fill(CLAVE);
    await boton(page, "Mostrar contraseña").click();
    await expect(clave).toHaveAttribute("type", "text");
    await testInfo.attach("A3-celular", { body: await page.screenshot(), contentType: "image/png" });
    // Sin barra horizontal por culpa del ojito.
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborde, "la página no se desborda a lo ancho").toBeLessThanOrEqual(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// B) Enlace del correo: activar cuenta / nueva contraseña
// ─────────────────────────────────────────────────────────────────────────

/**
 * Crea una cuenta desechable en el EMULADOR de Auth y devuelve un oobCode de
 * PASSWORD_RESET para ella (el mismo tipo de código que traen "Activa tu
 * cuenta" y "Restablecer contraseña"). Devuelve { motivo } si no se puede.
 */
async function codigoDelEmulador(request, etiqueta) {
  const correo = `obs21-09.${etiqueta}.${Date.now()}@test.com`;
  const idtk = `${AUTH_EMU}/identitytoolkit.googleapis.com/v1`;
  let alta;
  try {
    alta = await request.post(`${idtk}/accounts:signUp?key=fake-key`, {
      data: { email: correo, password: "Temporal#2026", returnSecureToken: true },
      timeout: 5000,
    });
  } catch {
    return { motivo: `el emulador de Auth no responde en ${AUTH_EMU}` };
  }
  if (!alta.ok()) return { motivo: `el emulador de Auth rechazó el alta de prueba (${alta.status()})` };

  const envio = await request.post(`${idtk}/accounts:sendOobCode?key=fake-key`, {
    data: { requestType: "PASSWORD_RESET", email: correo },
  });
  if (!envio.ok()) return { motivo: `el emulador no generó el enlace de contraseña (${envio.status()})` };

  const lista = await request.get(`${AUTH_EMU}/emulator/v1/projects/${PROJECT_ID}/oobCodes`);
  const { oobCodes = [] } = lista.ok() ? await lista.json() : {};
  const mio = [...oobCodes].reverse().find((c) => c.email === correo && c.requestType === "PASSWORD_RESET");
  if (!mio) {
    return { motivo: `no encontré el código de ${correo} en el proyecto ${PROJECT_ID} del emulador (¿EMU_PROJECT_ID?)` };
  }
  return { correo, oobCode: mio.oobCode };
}

const MODOS = [
  { modo: "activate", nombre: "activar cuenta", texto: "Activa tu cuenta" },
  { modo: "resetPassword", nombre: "nueva contraseña", texto: /Nueva contraseña para/ },
];

test.describe("OBS21-09 — B) enlace del correo para crear contraseña @ui", () => {
  for (const m of MODOS) {
    test(`OBS21-09 B — ${m.nombre}: cada campo tiene su ojito`, async ({ page, request }, testInfo) => {
      const dato = await codigoDelEmulador(request, m.modo.toLowerCase());
      test.skip(!dato.oobCode, `SALTADO, no validado: ${dato.motivo}`);

      const foto = async (n) =>
        testInfo.attach(`B-${m.modo}-${n}`, { body: await page.screenshot(), contentType: "image/png" });

      await page.goto(`/acciones-cuenta?mode=${m.modo}&oobCode=${encodeURIComponent(dato.oobCode)}`);
      await expect(page.getByText(m.texto).first()).toBeVisible({ timeout: 30000 });
      await expect(page.getByText(dato.correo)).toBeVisible();

      const clave = page.locator("#acciones-password");
      const confirmar = page.locator("#acciones-confirm");
      await recorrerOjitos(page, { clave, confirmar, foto });

      // El ojito no envió el formulario: el botón de guardar sigue ahí y no hubo error.
      await expect(page).toHaveURL(/\/acciones-cuenta/);
      await expect(clave).toBeVisible();
      await expect(page.getByText(/expiró o ya fue usado/)).toHaveCount(0);

      // En celular también cabe.
      await page.setViewportSize({ width: 375, height: 740 });
      await ojitoDentroDelCampo(page, clave, "Mostrar contraseña");
      await ojitoDentroDelCampo(page, confirmar, "Mostrar confirmación de contraseña");
      await foto("5-celular");
    });
  }
});
