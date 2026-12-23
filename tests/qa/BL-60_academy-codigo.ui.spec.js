const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-60 — Código de acceso a Academy: página pública y Configuración,
 * con los seis roles @ui
 * (rama feat/bl-60-academy-codigo-front) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué se revisa:
 *   PÁGINA PÚBLICA /academy, a 375 px y sin sesión
 *     P1 · sin código: aparece «Tengo un código»; los volúmenes gratis se
 *          descargan; los del método salen con candado y SIN enlaces.
 *     P2 · código que no existe: error en texto, la página no se abre.
 *     P3 · código bueno: resumen «N de M volúmenes abiertos», v3 «Disponible»,
 *          v4 «Disponible el <fecha>»; al recargar sigue abierto (se recuerda);
 *          «Usar otro código» lo olvida, también tras recargar.
 *     P4 · «Perdí mi código»: correo mal escrito → error; correo cualquiera →
 *          el mismo aviso (no dice si el correo existe).
 *   CONFIGURACIÓN, los seis roles
 *     · Dueño y Administrador ven la tarjeta «Academy» con el código del
 *       taller, lo copian y se lo mandan por correo. Con el Dueño, además, ese
 *       código abre /academy.
 *     · Asesor, Recepción, Compras y Mecánico NO ven la tarjeta.
 *
 *   El envío de correos se simula en el navegador (no manda nada ni gasta el
 *   límite de intentos). Las reglas reales del servidor las cubren
 *   BL-60_academy-codigo.api.spec.js y BL-60_academy-archivos.api.spec.js; el
 *   correo real y la descarga, el guion PRUEBAS_MANUALES_BL-60.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (front :3000 y back :3001 de las ramas, emuladores con los volúmenes
 *   reales —node seed_volumenes_emulador.js --apply— y las cuentas de rol):
 *     npx playwright test --project=qa tests/qa/BL-60_academy-codigo.ui.spec.js
 *   Contra QA: BASE_URL, API, ID_WORKSHOP y ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   P1–P4 (no existe «Tengo un código») y Dueño/Administrador (no existe la
 *   tarjeta). Asesor, Recepción, Compras y Mecánico pasan igual: tampoco la veían.
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(API) && process.env.AUTH_REAL !== "1";
const S = String(Date.now()).slice(-7);
const DIA = 24 * 60 * 60 * 1000;
// Código de prueba con la forma real: 8 caracteres del alfabeto (sin 0 ni 1).
const CODIGO = `UU${S.replace(/[01]/g, "3")}`.slice(0, 8);
const CON_GUION = `${CODIGO.slice(0, 4)}-${CODIGO.slice(4)}`;
const ID_ACCESO = `spec-bl60-ui-${S}`;
const FORMA = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/;

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});
// tarjeta = ve el código de Academy en Configuración (Dueño y Administrador).
const ROLES = [
  { nombre: "Dueño", clave: "DUENO", tarjeta: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", tarjeta: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", tarjeta: false, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", tarjeta: false, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", tarjeta: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", tarjeta: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
}
/** El tutorial de bienvenida (BL-76) puede abrirse encima: Esc lo cierra. */
async function cerrarTutorial(page) {
  await page.waitForTimeout(1500);
  const popup = page.getByRole("dialog");
  if (await popup.isVisible().catch(() => false)) await page.keyboard.press("Escape");
}
const ok = (data) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ status: 200, descripcion: "ok", data }) });
const sinDesborde = async (page) => {
  const d = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(d, "sin desplazamiento horizontal").toBeLessThanOrEqual(0);
};
const acceso = (page) => page.getByTestId("academy-acceso");
const vol = (page, key) => page.getByTestId(`academy-vol-${key}`);
async function abrirAcademy(page) {
  await page.goto("/academy");
  await expect(acceso(page)).toBeVisible({ timeout: 30000 });
  await expect(vol(page, "v3"), "el catálogo trae el volumen 3 (¿corriste seed_volumenes_emulador.js?)").toBeVisible({ timeout: 30000 });
}
async function escribirCodigo(page, codigo) {
  await page.getByTestId("academy-codigo-input").fill(codigo);
  await page.getByRole("button", { name: /abrir mis volúmenes/i }).click();
}

test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  // Un acceso de prueba registrado ayer: v3 abierto, v4 con fecha (a los 5 días).
  await db().collection("academy_access").doc(ID_ACCESO).set({
    idWorkshop: ID_ACCESO, code: CODIGO, registradoEl: new Date(Date.now() - DIA), pagosMensuales: [], anualDesde: null,
    createdAt: new Date(), updatedAt: new Date(), lastSentAt: null,
  });
});
test.afterAll(async () => {
  await db().collection("academy_access").doc(ID_ACCESO).delete().catch(() => {});
});

test.describe("BL-60 P — /academy con código, sin sesión, a 375 px @ui", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("P1 — sin código: «Tengo un código», gratis descargables y el método con candado y sin enlaces", async ({ page }, info) => {
    await abrirAcademy(page);
    await expect(acceso(page)).toHaveAttribute("data-estado", "sin-codigo");
    await expect(page.getByLabel("Tengo un código")).toBeVisible();
    await expect(vol(page, "v0")).toHaveAttribute("data-abierto", "si");
    for (const key of ["v3", "v4", "v13"]) {
      await expect(vol(page, key), `${key} cerrado sin código`).toHaveAttribute("data-abierto", "no");
      await expect(vol(page, key).getByRole("link"), `${key} sin enlaces`).toHaveCount(0);
      await expect(vol(page, key)).toContainText("Con tu código");
    }
    const alto = await page.getByTestId("academy-codigo-input").evaluate((el) => el.getBoundingClientRect().height);
    expect(alto, "campo de 44 px para el dedo").toBeGreaterThanOrEqual(44);
    await sinDesborde(page);
    await info.attach("BL-60-P1-sin-codigo", { body: await page.screenshot({ fullPage: false }), contentType: "image/png" });
  });

  test("P2 — código que no existe: lo dice en texto y no abre nada", async ({ page }) => {
    await abrirAcademy(page);
    await escribirCodigo(page, "ZZZZ-ZZZZ");
    await expect(page.getByTestId("academy-codigo-error")).toContainText(/no es válido/, { timeout: 15000 });
    await expect(acceso(page)).toHaveAttribute("data-estado", "sin-codigo");
    await expect(vol(page, "v3")).toHaveAttribute("data-abierto", "no");
    // Incompleto: ni siquiera viaja al servidor.
    await escribirCodigo(page, "ABC");
    await expect(page.getByTestId("academy-codigo-error")).toContainText(/8 letras y números/);
  });

  test("P3 — código bueno: abre lo disponible, dice la fecha de lo demás, se recuerda y se puede olvidar", async ({ page }, info) => {
    await abrirAcademy(page);
    // Se escribe en minúsculas y sin guion: el campo lo acomoda.
    await page.getByTestId("academy-codigo-input").fill(CODIGO.toLowerCase());
    await expect(page.getByTestId("academy-codigo-input")).toHaveValue(CON_GUION);
    await page.getByRole("button", { name: /abrir mis volúmenes/i }).click();

    await expect(acceso(page)).toHaveAttribute("data-estado", "abierto", { timeout: 15000 });
    await expect(acceso(page)).toContainText(CON_GUION);
    await expect(acceso(page)).toContainText(/1 de \d+ volúmenes del método abiertos/);
    await expect(acceso(page)).toContainText(/El siguiente se abre el \d+ de /);
    await expect(vol(page, "v3")).toHaveAttribute("data-abierto", "si");
    await expect(vol(page, "v3")).toContainText("Disponible");
    await expect(vol(page, "v4")).toHaveAttribute("data-abierto", "no");
    await expect(vol(page, "v4")).toContainText(/Disponible el \d+ de /);
    await expect(vol(page, "v4").getByRole("link"), "v4 pendiente: sin enlaces").toHaveCount(0);
    await expect(vol(page, "v6")).toContainText("Disponible al suscribirte");
    for (const enlace of await vol(page, "v3").getByRole("link").all()) {
      const caja = await enlace.boundingBox();
      expect(Math.min(caja.width, caja.height), "enlaces de descarga de 44 px").toBeGreaterThanOrEqual(44);
    }
    await sinDesborde(page);
    await info.attach("BL-60-P3-con-codigo", { body: await page.screenshot({ fullPage: false }), contentType: "image/png" });

    // Se recuerda en este navegador.
    await page.reload();
    await expect(acceso(page)).toHaveAttribute("data-estado", "abierto", { timeout: 30000 });
    await expect(vol(page, "v3")).toHaveAttribute("data-abierto", "si");

    // «Usar otro código» lo olvida, también después de recargar.
    await page.getByTestId("academy-usar-otro").click();
    await expect(acceso(page)).toHaveAttribute("data-estado", "sin-codigo");
    await expect(vol(page, "v3")).toHaveAttribute("data-abierto", "no");
    await page.reload();
    await expect(acceso(page)).toHaveAttribute("data-estado", "sin-codigo", { timeout: 30000 });
  });

  test("P4 — «Perdí mi código»: valida el correo y responde lo mismo exista o no", async ({ page }) => {
    let pedidos = 0;
    await page.route(/\/public\/academy\/resend/, (route) => { pedidos++; return route.fulfill(ok({ ok: true })); });
    await abrirAcademy(page);
    await page.getByTestId("academy-perdi").click();
    const correo = page.getByTestId("academy-reenvio-correo");
    await expect(correo).toBeVisible();
    await correo.fill("no-es-correo");
    await page.getByRole("button", { name: /reenviar mi código/i }).click();
    await expect(page.getByTestId("academy-reenvio-error")).toContainText(/correo electrónico válido/);
    expect(pedidos, "un correo mal escrito no viaja").toBe(0);
    await correo.fill(`nadie.${S}@ejemplo.com`);
    await page.getByRole("button", { name: /reenviar mi código/i }).click();
    const aviso = page.getByTestId("academy-reenvio-ok");
    await expect(aviso).toBeVisible({ timeout: 15000 });
    await expect(aviso).toContainText(/Si ese correo es del Dueño o de un Administrador/);
    expect(pedidos).toBe(1);
    await sinDesborde(page);
  });
});

test.describe("BL-60 — tarjeta de Academy en Configuración, por roles @ui", () => {
  for (const rol of ROLES) {
    test(`BL-60 — ${rol.nombre}`, async ({ page, context }, info) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(120000);
      await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
      let reenvios = 0;
      await page.route(/\/academy\/access\/resend/, (route) => { reenvios++; return route.fulfill(ok({ sent: true, to: rol.email })); });

      await page.setViewportSize({ width: 375, height: 812 });
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      await page.goto("/configuracion");
      await expect(page.getByRole("heading", { name: "Configuración" })).toBeVisible({ timeout: 30000 });
      await cerrarTutorial(page);
      const tarjeta = page.getByTestId("config-academy");

      if (!rol.tarjeta) {
        await expect(page.getByRole("heading", { name: "Seguridad" })).toBeVisible();
        await expect(tarjeta, `${rol.nombre} no ve el código de Academy`).toHaveCount(0);
        await expect(page.getByRole("heading", { name: "Academy" })).toHaveCount(0);
        return;
      }

      const codigo = page.getByTestId("academy-codigo");
      await expect(codigo, `${rol.nombre} ve el código de su taller`).toBeVisible({ timeout: 30000 });
      const valor = (await codigo.textContent()).trim();
      expect(valor, "código con la forma XXXX-XXXX").toMatch(FORMA);
      await expect(tarjeta).toContainText(/\d+ de \d+ volúmenes del método abiertos/);
      await sinDesborde(page);
      await info.attach(`BL-60-${rol.clave}-configuracion`, { body: await page.screenshot(), contentType: "image/png" });

      await page.getByTestId("academy-copiar").click();
      await expect(page.getByTestId("academy-copiar")).toContainText("Copiado");
      const pegado = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
      if (pegado !== null) expect(pegado, "lo copiado es el código").toBe(valor);

      await page.getByTestId("academy-reenviar").click();
      await expect(page.getByText(`Te mandamos el código a ${rol.email}`)).toBeVisible({ timeout: 15000 });
      expect(reenvios).toBe(1);

      if (rol.clave === "DUENO") {
        // El código de Configuración es el que abre la página pública.
        await page.goto("/academy");
        await expect(acceso(page)).toBeVisible({ timeout: 30000 });
        if ((await acceso(page).getAttribute("data-estado")) === "abierto") await page.getByTestId("academy-usar-otro").click();
        await escribirCodigo(page, valor);
        await expect(acceso(page)).toHaveAttribute("data-estado", "abierto", { timeout: 15000 });
        await expect(acceso(page)).toContainText(valor);
      }
    });
  }
});
