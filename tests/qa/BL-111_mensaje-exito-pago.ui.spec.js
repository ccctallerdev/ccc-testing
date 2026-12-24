const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-111 (parte 2) — /suscripcion/exito ya no muestra el texto técnico del
 * servidor: sin sesión y con los seis roles @ui
 * (rama fix/bl-111-mensaje-exito-pago-front) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué se revisa:
 *   SIN SESIÓN, a 375 px (así llega quien acaba de pagar)
 *     E1 · el caso del 22-dic: el servidor responde con el texto de permisos
 *          de la nube → la pantalla muestra SU mensaje, no ese texto.
 *     E2 · servidor ya corregido (500 + SESSION_LOGIN_FAILED): mensaje
 *          propio, el código para reportar, «Reintentar entrar» e «Iniciar
 *          sesión»; el reintento vuelve a llamar.
 *     E3 · pago no encontrado: lo dice, sin reintento y sin el id del pago.
 *     E4 · enlace ya usado: se sigue diciendo, sin reintento.
 *     E5 · un código que la pantalla no conoce, con texto técnico: mensaje
 *          propio y el código visible.
 *     E6 · sin red: mensaje propio, con reintento.
 *     E7 · el aviso se anuncia (role=alert), cabe a 375 px y los botones
 *          miden al menos 44 px.
 *     E8 · pago no encontrado: la pantalla NO festeja ni dice que la tarjeta
 *          quedó registrada (hallazgo de la prueba manual del 24-dic).
 *     E9 · `session_id` sin forma de pago: mismo aviso, sin llamar al servidor.
 *     E10 · fallo interno o enlace usado: SÍ hubo pago, el festejo se queda.
 *   CON SESIÓN, los seis roles (a 375 px)
 *     · la pantalla ofrece «Ir a mi taller», no intenta el auto-login y no
 *       muestra ningún aviso.
 *
 *   El servidor va SUSTITUIDO (page.route): el fallo real necesita un pago y
 *   quitar un permiso en la nube. El servidor de verdad lo cubren
 *   BL-111_mensaje-exito-pago.api.spec.js y la prueba unitaria del back.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (front :3000 de la rama; para los roles, back :3001 y emuladores
 *   con las cuentas de rol):
 *     npx playwright test --project=qa tests/qa/BL-111_mensaje-exito-pago.ui.spec.js
 *   Contra QA: BASE_URL, API y ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   E1, E2, E3 y E5 (la pantalla pinta el texto del servidor), E8 y E9 (la
 *   pantalla festeja un pago que no existe). E4, E6, E7, E10 y los roles
 *   pasan igual: son la red para no romper lo que ya servía.
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(API) && process.env.AUTH_REAL !== "1";
const RUTA = "/suscripcion/exito?session_id=cs_test_bl111";
const TEXTO_NUBE =
  "Permission 'iam.serviceAccounts.signBlob' denied on resource (or it may not exist).; Please refer to https://firebase.google.com/docs/auth/admin/create-custom-tokens";
const TECNICO = /iam\.|signBlob|Permission|firebase\.google|No such|cs_test/i;
const PROPIO = /no pudimos abrir tu sesi[oó]n autom[aá]ticamente/i;

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});
const ROLES = [
  { nombre: "Dueño", clave: "DUENO",
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", ...cuenta("MECANICO", "mecanico@ccc.test") },
];

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
}

// El front (:3000) llama al API en otro origen (:3001): la respuesta sustituida
// lleva sus cabeceras de CORS para que el navegador la entregue.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };

/** Sustituye POST /billing/session-login. Devuelve un contador de llamadas. */
async function responder(page, { status, code, message }) {
  const cuenta = { llamadas: 0 };
  await page.route(/\/billing\/session-login/, (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    cuenta.llamadas += 1;
    return route.fulfill({
      status,
      contentType: "application/json",
      headers: CORS,
      body: JSON.stringify({
        status,
        descripcion: "Error al validar el acceso",
        errors: [{ message }],
        ...(code ? { code } : {}),
      }),
    });
  });
  return cuenta;
}
const aviso = (page) => page.getByRole("alert");
const sinTextoTecnico = async (page) => {
  const texto = await page.locator("body").innerText();
  expect(texto, "BL-111: la pantalla no muestra texto técnico").not.toMatch(TECNICO);
};

test.describe("BL-111 E — /suscripcion/exito sin sesión, a 375 px @ui", () => {
  test.describe.configure({ mode: "default" });
  test.use({ viewport: { width: 375, height: 812 } });

  test("E1 · el caso del 22-dic: llega el texto de permisos y la pantalla NO lo muestra", async ({ page }) => {
    await responder(page, { status: 400, message: TEXTO_NUBE });
    await page.goto(RUTA);
    await expect(aviso(page)).toBeVisible({ timeout: 20000 });
    await expect(aviso(page)).toContainText(PROPIO);
    await sinTextoTecnico(page);
    await expect(page.getByTestId("btn-login-fallback")).toBeVisible();
  });

  test("E2 · fallo interno con código: mensaje propio, código, reintento que vuelve a llamar", async ({ page }) => {
    const cuenta = await responder(page, { status: 500, code: "SESSION_LOGIN_FAILED", message: TEXTO_NUBE });
    await page.goto(RUTA);
    await expect(aviso(page)).toContainText(PROPIO, { timeout: 20000 });
    await expect(aviso(page)).toContainText("SESSION_LOGIN_FAILED");
    await sinTextoTecnico(page);
    await expect(page.getByTestId("btn-login-fallback")).toBeVisible();

    const reintentar = page.getByTestId("btn-reintentar-autologin");
    await expect(reintentar).toBeVisible();
    const antes = cuenta.llamadas;
    await reintentar.click();
    await expect.poll(() => cuenta.llamadas, { timeout: 15000 }).toBeGreaterThan(antes);
    await expect(aviso(page)).toContainText(PROPIO, { timeout: 20000 });
  });

  test("E3 · pago no encontrado: lo dice, sin reintento y sin el id", async ({ page }) => {
    await responder(page, { status: 404, code: "SESSION_LOGIN_NOT_FOUND", message: "No such checkout.session: cs_test_bl111" });
    await page.goto(RUTA);
    await expect(aviso(page)).toContainText(/no encontramos este pago/i, { timeout: 20000 });
    await sinTextoTecnico(page);
    await expect(page.getByTestId("btn-reintentar-autologin")).toHaveCount(0);
    await expect(page.getByTestId("btn-login-fallback")).toBeVisible();
  });

  test("E4 · enlace ya usado: se sigue diciendo, sin reintento", async ({ page }) => {
    await responder(page, { status: 410, code: "SESSION_LOGIN_USED", message: TEXTO_NUBE });
    await page.goto(RUTA);
    await expect(aviso(page)).toContainText(/ya fue utilizado/i, { timeout: 20000 });
    await expect(aviso(page)).toContainText("SESSION_LOGIN_USED");
    await sinTextoTecnico(page);
    await expect(page.getByTestId("btn-reintentar-autologin")).toHaveCount(0);
  });

  test("E5 · código que la pantalla no conoce: mensaje propio y el código visible", async ({ page }) => {
    await responder(page, { status: 409, code: "ALGO_NUEVO", message: TEXTO_NUBE });
    await page.goto(RUTA);
    await expect(aviso(page)).toContainText(PROPIO, { timeout: 20000 });
    await expect(aviso(page)).toContainText("ALGO_NUEVO");
    await sinTextoTecnico(page);
  });

  test("E6 · sin red: mensaje propio, con reintento", async ({ page }) => {
    await page.route(/\/billing\/session-login/, (route) => route.abort("failed"));
    await page.goto(RUTA);
    await expect(aviso(page)).toContainText(PROPIO, { timeout: 20000 });
    await expect(page.getByTestId("btn-reintentar-autologin")).toBeVisible();
    await sinTextoTecnico(page);
  });

  test("E7 · el aviso cabe a 375 px y los botones miden al menos 44 px", async ({ page }) => {
    await responder(page, { status: 500, code: "SESSION_LOGIN_FAILED", message: TEXTO_NUBE });
    await page.goto(RUTA);
    await expect(aviso(page)).toBeVisible({ timeout: 20000 });
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(desborde, "sin desplazamiento horizontal").toBeLessThanOrEqual(0);
    for (const id of ["btn-login-fallback", "btn-reintentar-autologin"]) {
      const caja = await page.getByTestId(id).boundingBox();
      expect(caja.height, `${id} mide al menos 44 px de alto`).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe("BL-111 S — sin pago detrás de la dirección, a 375 px @ui", () => {
  test.describe.configure({ mode: "default" });
  test.use({ viewport: { width: 375, height: 812 } });
  const titulo = (page) => page.getByTestId("titulo-exito");
  const FESTEJO = /listo|tarjeta qued[oó] registrada|pago recibido/i;

  test("E8 · pago no encontrado: no festeja ni dice que la tarjeta quedó registrada", async ({ page }) => {
    await responder(page, { status: 404, code: "SESSION_LOGIN_NOT_FOUND", message: "No such checkout.session: cs_test_bl111" });
    await page.goto(RUTA);
    await expect(aviso(page)).toContainText(/no encontramos este pago/i, { timeout: 20000 });
    await expect(titulo(page)).toHaveText("No encontramos tu pago");
    const cuerpo = await page.locator("div.mx-auto.max-w-lg").first().innerText();
    expect(cuerpo, "sin festejo ni «tarjeta registrada»").not.toMatch(FESTEJO);
    await expect(page.getByTestId("btn-login-fallback")).toBeVisible();
  });

  test("E9 · session_id sin forma de pago: mismo aviso y NO se llama al servidor", async ({ page }) => {
    const cuenta = await responder(page, { status: 422, message: "sessionId inválido" });
    await page.goto("/suscripcion/exito?session_id=abc");
    await expect(aviso(page)).toContainText(/no encontramos este pago/i, { timeout: 20000 });
    await expect(titulo(page)).toHaveText("No encontramos tu pago");
    await expect(page.getByTestId("btn-reintentar-autologin")).toHaveCount(0);
    expect(cuenta.llamadas, "un id que no es de pago no viaja al servidor").toBe(0);
  });

  test("E10 · fallo interno y enlace usado: sí hubo pago, el festejo se queda", async ({ page }) => {
    await responder(page, { status: 500, code: "SESSION_LOGIN_FAILED", message: TEXTO_NUBE });
    await page.goto(RUTA);
    await expect(aviso(page)).toContainText(PROPIO, { timeout: 20000 });
    await expect(titulo(page)).toHaveAttribute("data-sin-pago", "no");
    await expect(titulo(page)).toHaveText(/listo/i);
    await expect(page.locator("body")).toContainText("Tu tarjeta quedó registrada. Inicia sesión con el correo y la contraseña de tu cuenta.");
  });
});

test.describe("BL-111 — con sesión, por roles @ui", () => {
  test.describe.configure({ mode: "default" });
  test.use({ viewport: { width: 375, height: 812 } });

  for (const rol of ROLES) {
    test(`${rol.nombre} · con sesión ofrece «Ir a mi taller», sin auto-login ni avisos`, async ({ page }) => {
      test.skip(!rol.email || !rol.pass, `faltan ROL_${rol.clave}_EMAIL / ROL_${rol.clave}_PASS`);
      const cuenta = await responder(page, { status: 500, code: "SESSION_LOGIN_FAILED", message: TEXTO_NUBE });
      await entrarComo(page, rol);
      await page.goto(RUTA);
      await expect(page.getByRole("link", { name: /ir a mi taller/i })).toBeVisible({ timeout: 20000 });
      await expect(aviso(page)).toHaveCount(0);
      await expect(page.getByTestId("btn-login-fallback")).toHaveCount(0);
      expect(cuenta.llamadas, "con sesión no se intenta el auto-login").toBe(0);
      await sinTextoTecnico(page);
    });
  }
});
