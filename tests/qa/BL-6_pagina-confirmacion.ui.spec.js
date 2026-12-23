const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-6 — Página que confirma un CAMBIO de correo (/acciones-cuenta) @ui
 * (rama feat/bl-6-cambio-correo-front) — escrito NUEVO, sale de la prueba
 * manual del 22-dic
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Hallazgo: un Mecánico confirmó su cambio de correo y la página le dijo
 *   «aquí te llegarán las facturas y los avisos de cobro». Eso es solo del
 *   dueño del taller (mismo defecto que BL-112 corrigió en la verificación).
 *
 *   La página es pública y no sabe el rol; el enlace lo dice:
 *     · sin marca      → personal del taller: texto general, va al login web
 *     · titular=1      → dueño: facturas y avisos de cobro, va al login web
 *     · app=1          → cliente de la app: lo manda a la app, no al login
 *   No hace falta sesión ni roles: el código de Firebase se simula.
 *
 *   npx playwright test --project=qa tests/qa/BL-6_pagina-confirmacion.ui.spec.js
 *
 *   ROJO ESPERADO sin el cambio: el caso A (aparece «facturas»).
 * ═══════════════════════════════════════════════════════════════════════
 */

async function simularCodigoValido(page) {
  await page.route(/accounts:update/, async (route) => {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "POST, OPTIONS",
    };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: "application/json",
      body: JSON.stringify({ email: "prueba@test.com", emailVerified: true }),
    });
  });
}

async function abrir(page, query) {
  await simularCodigoValido(page);
  const codigo = `BL6-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await page.goto(`/acciones-cuenta?${query}&oobCode=${codigo}`);
  const resultado = page.getByTestId("accion-resultado");
  await expect(resultado).toBeVisible({ timeout: 20000 });
  return resultado;
}

test.describe("BL-6 — página de confirmación del cambio de correo", () => {
  test.use({ viewport: { width: 375, height: 740 } });

  test("A. Personal que no es dueño: sin facturas ni cobros, y va al inicio de sesión", async ({ page }) => {
    const r = await abrir(page, "mode=verifyAndChangeEmail");
    await expect(r).toContainText("nuevo correo de tu cuenta");
    await expect(r).not.toContainText("facturas");
    await expect(r).not.toContainText("cobro");
    await expect(page.getByRole("link", { name: /ir al inicio de sesión/i })).toHaveAttribute("href", "/login");
    await expect(page.locator('a[href*="play.google.com"]')).toHaveCount(0);
  });

  test("B. Dueño (titular=1): se le habla de facturas y avisos de cobro", async ({ page }) => {
    const r = await abrir(page, "mode=verifyAndChangeEmail&titular=1");
    await expect(r).toContainText("nuevo correo de tu cuenta");
    await expect(r).toContainText("facturas");
    await expect(page.getByRole("link", { name: /ir al inicio de sesión/i })).toHaveCount(1);
  });

  test("C. Cliente de la app (app=1): lo manda a la app, no al inicio de sesión de la web", async ({ page }) => {
    const r = await abrir(page, "mode=verifyAndChangeEmail&app=1");
    await expect(r).toContainText("Abre la app");
    await expect(r).not.toContainText("facturas");
    await expect(page.locator('a[href*="play.google.com"]')).toHaveCount(1);
    await expect(page.getByRole("link", { name: /ir al inicio de sesión/i })).toHaveCount(0);
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(desborde, "sin desplazamiento horizontal a 375 px").toBeLessThanOrEqual(0);
  });
});
