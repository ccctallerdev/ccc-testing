const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-60 — Academy dentro del sistema, por SESIÓN: página pública, menú de
 * perfil, página /mi-academy y tutorial, con los seis roles @ui
 * (rama feat/bl-60-academy-codigo-front) — escrito NUEVO: sustituye a
 * BL-60_academy-codigo.ui.spec.js (el código de acceso se retiró el
 * 23-dic-2026 porque se podía pasar entre talleres).
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué se revisa:
 *   PÁGINA PÚBLICA /academy, a 375 px y sin sesión
 *     P1 · ya no hay «Tengo un código»; los volúmenes gratis se descargan; los
 *          del método salen con candado, «Dentro del sistema» y SIN enlaces.
 *   DENTRO DEL SISTEMA, los seis roles (a 375 px)
 *     · Dueño y Administrador: en el menú de perfil aparece «Academy» debajo
 *       de «Manual y tutoriales»; lleva a /mi-academy, que muestra el resumen
 *       el manual de usuario hasta arriba y los 14 volúmenes; los pendientes
 *       no traen enlaces. En Configuración
 *       ya no hay tarjeta de Academy.
 *     · Asesor, Recepción, Compras y Mecánico: no ven «Academy» en el menú y
 *       /mi-academy los regresa a su pantalla.
 *   TUTORIAL (Dueño)
 *     T1 · el último paso es «Academy» y su enlace cierra el tutorial y lleva
 *          a /mi-academy.
 *
 *   Las reglas del servidor las cubren BL-60_academy-sesion.api.spec.js y
 *   BL-60_academy-archivos.api.spec.js; la descarga real y el video del
 *   tutorial, el guion PRUEBAS_MANUALES_BL-60.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (front :3000 y back :3001 de las ramas, emuladores con los volúmenes
 *   reales —node seed_volumenes_emulador.js --apply— y las cuentas de rol):
 *     npx playwright test --project=qa tests/qa/BL-60_academy-sesion.ui.spec.js
 *   Contra QA: BASE_URL, API y ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *
 * ── ROJO ESPERADO sin el cambio (con el front del código) ─────────────────
 *   P1 (existe «Tengo un código»), Dueño y Administrador (no existe «Academy»
 *   en el menú ni /mi-academy) y T1. Los otros cuatro roles pasan igual.
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(API) && process.env.AUTH_REAL !== "1";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});
// academy = ve Academy dentro del sistema (Dueño y Administrador).
const ROLES = [
  { nombre: "Dueño", clave: "DUENO", academy: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", academy: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", academy: false, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", academy: false, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", academy: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", academy: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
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
const abrirMenuDePerfil = async (page) => {
  await page.locator('button[aria-haspopup="menu"]').click();
  await expect(page.getByRole("menuitem", { name: "Cerrar sesión" })).toBeVisible();
};

test.describe.configure({ mode: "default" });

test.describe("BL-60 P — /academy pública, sin sesión, a 375 px @ui", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("P1 — sin «Tengo un código»: gratis con formulario (BL-114) y el método con candado, sin enlaces", async ({ page }, info) => {
    await page.goto("/academy");
    const vol = (key) => page.getByTestId(`academy-vol-${key}`);
    await expect(vol("v3"), "el catálogo trae el volumen 3 (¿corriste seed_volumenes_emulador.js?)").toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("academy-acceso"), "ya no hay recuadro de código").toHaveCount(0);
    await expect(page.getByText(/Tengo un código|Perdí mi código/)).toHaveCount(0);
    await expect(vol("v0")).toHaveAttribute("data-abierto", "si");
    // BL-114 cambió esto a propósito: el gratuito ya no trae enlaces; se pide con
    // el formulario de recursos gratuitos (lo cubre BL-114_recursos-gratuitos.ui.spec.js).
    await expect(vol("v0").getByRole("link"), "el gratuito ya no trae enlaces").toHaveCount(0);
    expect(await vol("v0").getByRole("button").count(), "el gratuito se pide con el formulario").toBeGreaterThan(0);
    for (const key of ["v3", "v4", "v13"]) {
      await expect(vol(key), `${key} cerrado en la web pública`).toHaveAttribute("data-abierto", "no");
      await expect(vol(key).getByRole("link"), `${key} sin enlaces`).toHaveCount(0);
      await expect(vol(key)).toContainText("Dentro del sistema");
    }
    await sinDesborde(page);
    await info.attach("BL-60-P1-publica", { body: await page.screenshot(), contentType: "image/png" });
  });
});

test.describe("BL-60 — Academy dentro del sistema, por roles @ui", () => {
  for (const rol of ROLES) {
    test(`BL-60 — ${rol.nombre}`, async ({ page }, info) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(120000);
      await page.setViewportSize({ width: 375, height: 812 });
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      await abrirMenuDePerfil(page);
      const entrada = page.getByTestId("menu-academy");

      if (!rol.academy) {
        await expect(entrada, `${rol.nombre} no ve «Academy» en su menú`).toHaveCount(0);
        await page.keyboard.press("Escape");
        await page.goto("/mi-academy");
        await expect(page, `${rol.nombre} no entra a /mi-academy`).not.toHaveURL(/\/mi-academy/, { timeout: 30000 });
        await expect(page.getByTestId("mi-academy-resumen")).toHaveCount(0);
        return;
      }

      await expect(entrada).toBeVisible();
      // «Academy» va debajo de «Manual y tutoriales».
      const manual = await page.getByRole("menuitem", { name: "Manual y tutoriales" }).boundingBox();
      const academy = await entrada.boundingBox();
      expect(academy.y, "Academy queda debajo de Manual y tutoriales").toBeGreaterThan(manual.y);
      expect(academy.height, "entrada de 44 px para el dedo").toBeGreaterThanOrEqual(44);
      await entrada.click();
      await expect(page).toHaveURL(/\/mi-academy/);

      // Hasta arriba, el manual de usuario (el mismo PDF del tutorial), sin recorrer el tutorial.
      const abrirManual = page.getByTestId("mi-academy-manual").getByRole("link", { name: /Abrir el manual/ });
      await expect(abrirManual).toHaveAttribute("href", "/manual.pdf");
      await expect(abrirManual).toHaveAttribute("target", "_blank");
      expect((await abrirManual.boundingBox()).height, "botón del manual de 44 px").toBeGreaterThanOrEqual(44);

      const resumen = page.getByTestId("mi-academy-resumen");
      await expect(resumen).toBeVisible({ timeout: 30000 });
      expect((await page.getByTestId("mi-academy-manual").boundingBox()).y, "el manual va arriba de los volúmenes")
        .toBeLessThan((await resumen.boundingBox()).y);
      await cerrarTutorial(page);
      await expect(resumen).toContainText(/\d+ de \d+ volúmenes del método abiertos/);
      const tarjetas = page.locator('[data-testid^="mi-academy-vol-"]');
      expect(await tarjetas.count(), "salen los volúmenes del catálogo").toBeGreaterThanOrEqual(3);
      await expect(page.getByTestId("mi-academy-vol-v0")).toHaveAttribute("data-abierto", "si");
      // Ningún volumen pendiente trae enlaces; los enlaces que haya miden 44 px.
      for (const t of await page.locator('[data-testid^="mi-academy-vol-"][data-abierto="no"]').all()) {
        await expect(t.getByRole("link")).toHaveCount(0);
      }
      for (const enlace of await page.locator('[data-testid^="mi-academy-vol-"] a').all()) {
        const caja = await enlace.boundingBox();
        expect(caja.height, "botones de descarga de 44 px").toBeGreaterThanOrEqual(44);
      }
      await sinDesborde(page);
      await info.attach(`BL-60-${rol.clave}-mi-academy`, { body: await page.screenshot(), contentType: "image/png" });

      // En Configuración ya no hay tarjeta con código.
      await page.goto("/configuracion");
      await expect(page.getByRole("heading", { name: "Seguridad" })).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId("config-academy")).toHaveCount(0);
      await expect(page.getByTestId("academy-codigo")).toHaveCount(0);
    });
  }
});

test.describe("BL-60 T — el tutorial termina en Academy @ui", () => {
  test("T1 — Dueño: el último paso es «Academy» y su enlace lleva a /mi-academy", async ({ page }) => {
    const dueno = ROLES[0];
    test.skip(!dueno.email || !dueno.pass, "Sin credenciales de Dueño");
    test.setTimeout(120000);
    await entrarComo(page, dueno);
    await cerrarTutorial(page);
    await abrirMenuDePerfil(page);
    await page.getByRole("menuitem", { name: "Manual y tutoriales" }).click();
    const popup = page.getByRole("dialog");
    await expect(popup).toBeVisible();
    for (let i = 0; i < 4; i++) await popup.getByRole("button", { name: "Siguiente" }).click();
    await expect(popup.getByRole("heading", { name: "Academy" })).toBeVisible();
    await expect(popup.getByRole("button", { name: "¡Allá vamos!" })).toBeVisible();
    await expect(popup).toContainText("menú de tu perfil");
    await popup.getByTestId("tutorial-enlace").click();
    await expect(page).toHaveURL(/\/mi-academy/);
    await expect(popup).toBeHidden();
    await expect(page.getByTestId("mi-academy-resumen")).toBeVisible({ timeout: 30000 });
  });
});
