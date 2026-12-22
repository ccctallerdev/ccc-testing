const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-112 (parte 1) — Configuración: teclado correcto en los datos del usuario @ui
 * (rama fix/bl-112-teclado-datos-usuario-front) — escrito NUEVO para la rama
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Hallazgo (Dev, 22-dic, en su teléfono contra QA): en Configuración →
 *   Cuenta → Información de usuario, al tocar Nombre, Primer Apellido o
 *   Segundo Apellido se abre el teclado NUMÉRICO: no se pueden escribir letras
 *   desde el celular.
 *
 *   Causa: los campos de texto llevaban `inputMode="decimal"`
 *   (pages/settings/UserConfigForm.jsx). Es el mismo defecto que BL-109
 *   corrigió en los datos del taller.
 *
 *   Qué se revisa, con CADA uno de los seis roles (todos tienen esta pantalla):
 *     · Nombre, Primer Apellido y Segundo Apellido piden teclado de letras.
 *     · Correo electrónico pide teclado de correo.
 *     · Teléfono sigue pidiendo teclado numérico.
 *     · En un celular (375 px) se puede escribir letras en Nombre.
 *     · Solo el Dueño ve "Información de Taller", y ahí Dirección sigue
 *       pidiendo letras (candado de BL-109).
 *   Un navegador de escritorio no muestra teclado en pantalla: lo que se
 *   puede afirmar aquí es qué teclado PIDE cada campo. El teclado real se
 *   confirma en el guion manual, en un teléfono.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front y back locales (emuladores) con las cuentas de rol sembradas.
 *   npx playwright test --project=qa tests/qa/BL-112_teclado-datos-usuario.ui.spec.js
 *   Contra QA: BASE_URL y las variables ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   Los seis roles fallan en el primer campo: Nombre pide "decimal".
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(API) && process.env.AUTH_REAL !== "1";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", veTaller: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", veTaller: false, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", veTaller: false, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", veTaller: false, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", veTaller: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", veTaller: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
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

// El campo que acompaña a una etiqueta exacta (label + contenedor del input).
const campo = (page, etiqueta) => page.locator(`div:has(> label:text-is("${etiqueta}")) input`);

test.describe.configure({ mode: "default" });

test.describe("BL-112 — teclado en los datos del usuario, por roles @ui", () => {
  for (const rol of ROLES) {
    test(`BL-112 — ${rol.nombre}`, async ({ page }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(90000);

      await page.setViewportSize({ width: 375, height: 812 });
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      await page.goto("/configuracion");
      await expect(page.getByRole("button", { name: /guardar usuario/i })).toBeVisible({ timeout: 30000 });
      await cerrarTutorial(page);

      // Nombre y apellidos: teclado de letras (el síntoma era "decimal").
      for (const etiqueta of ["Nombre", "Primer Apellido", "Segundo Apellido"]) {
        const c = campo(page, etiqueta);
        await expect(c, `debe existir el campo ${etiqueta}`).toHaveCount(1);
        await expect(c, `${etiqueta}: teclado de letras`).toHaveAttribute("inputmode", "text");
        await expect(c, `${etiqueta}: campo de texto`).toHaveAttribute("type", "text");
        await expect(c, `${etiqueta}: nombre accesible`).toHaveAttribute("aria-label", etiqueta);
      }

      // Correo: teclado de correo. Teléfono: sigue numérico.
      await expect(campo(page, "Correo electrónico"), "correo: teclado de correo").toHaveAttribute("inputmode", "email");
      await expect(campo(page, "Teléfono"), "teléfono: teclado numérico").toHaveAttribute("inputmode", "numeric");

      // En el celular se pueden escribir letras en Nombre (sin guardar nada).
      const nombre = campo(page, "Nombre");
      const original = await nombre.inputValue();
      await nombre.scrollIntoViewIfNeeded();
      await nombre.fill("");
      await nombre.pressSequentially("Ana María");
      await expect(nombre).toHaveValue("Ana María");
      await nombre.fill(original);

      // Solo el Dueño ve los datos del taller; ahí Dirección sigue con letras.
      const guardarTaller = page.getByRole("button", { name: /guardar taller/i });
      if (rol.veTaller) {
        await expect(guardarTaller, "el Dueño ve Información de Taller").toBeVisible();
        await expect(campo(page, "Dirección"), "dirección del taller: teclado de letras").toHaveAttribute("inputmode", "text");
      } else {
        await expect(guardarTaller, `${rol.nombre} no ve Información de Taller`).toHaveCount(0);
      }

      const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(desborde, "sin desplazamiento horizontal a 375 px").toBeLessThanOrEqual(0);

      await nombre.scrollIntoViewIfNeeded();
      await testInfo.attach(`BL-112-${rol.clave}`, { body: await page.screenshot(), contentType: "image/png" });
    });
  }
});
