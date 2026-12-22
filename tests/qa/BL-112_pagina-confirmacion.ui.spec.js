const { test, expect } = require("@playwright/test");

/**
 * BL-112 (parte 3) — Página de confirmación del correo @ui
 * (rama fix/bl-112-pagina-confirmacion-front) — escrito NUEVO para la rama
 *
 *   De dónde sale (22-dic-2026, prueba manual de la parte 2): al pulsar
 *   "Verificar mi correo", /acciones-cuenta le decía a CUALQUIER usuario del
 *   taller "Ya puedes registrar tu tarjeta cuando quieras: a este buzón
 *   llegarán tus facturas…". Eso solo aplica al dueño. Decisión de
 *   Programación: a los demás roles, "Ya puedes recibir notificaciones y el
 *   enlace para recuperar tu cuenta cuando olvides tu contraseña."
 *
 *   La página es PÚBLICA: se abre desde el correo, sin sesión, y no sabe el
 *   rol. El back (misma fecha, fix/bl-112-correo-verificacion-api) agrega
 *   `&titular=1` al enlace solo cuando el destinatario es el dueño. Por eso
 *   aquí no se recorre la matriz de los 6 roles con sesión: lo que distingue
 *   a los roles es el enlace, y se prueban los dos enlaces posibles.
 *
 *   El código del enlace (oobCode) se consume una sola vez y solo existe en un
 *   correo real, así que la respuesta de Firebase al aplicarlo va SIMULADA.
 *   El enlace real se revisa en el guion manual.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front LOCAL con la rama (localhost:3000). No necesita back ni emuladores.
 *   npx playwright test --project=qa tests/qa/BL-112_pagina-confirmacion.ui.spec.js
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   B, C y F fallan (la página menciona tarjeta y facturas sin la marca del
 *   dueño; y el texto mide 14 px). A, D y E pasan: no deben cambiar.
 */

const TEXTO_GENERAL =
  "Tu correo quedó confirmado. Ya puedes recibir notificaciones y el enlace para recuperar tu cuenta cuando olvides tu contraseña.";

// Firebase aplica el código con POST …/accounts:update. Se contesta "aplicado".
async function simularCodigoValido(page) {
  await page.route(/accounts:update/, async (route) => {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "POST, OPTIONS",
    };
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: cors });
    }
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
  // Un código distinto por caso: la página recuerda el resultado por código.
  const codigo = `BL112-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await page.goto(`/acciones-cuenta?${query}&oobCode=${codigo}`);
  const resultado = page.getByTestId("accion-resultado");
  await expect(resultado).toBeVisible({ timeout: 20000 });
  return resultado;
}

test.describe("BL-112 — página de confirmación del correo", () => {
  test.use({ viewport: { width: 375, height: 740 } });

  test("A. Dueño (enlace con titular=1): se le habla de tarjeta y facturas", async ({ page }) => {
    const r = await abrir(page, "mode=verifyEmailStaff&titular=1");
    await expect(r).toContainText("registrar tu tarjeta");
    await expect(r).toContainText("facturas");
  });

  test("B. Los demás roles (enlace sin marca): texto general, sin tarjeta ni facturas", async ({ page }) => {
    const r = await abrir(page, "mode=verifyEmailStaff");
    await expect(r).toHaveText(TEXTO_GENERAL);
    await expect(r).not.toContainText("tarjeta");
    await expect(r).not.toContainText("factura");
    await expect(r).not.toContainText("cobro");
  });

  test("C. Una marca que no sea exactamente 1 no cuenta como dueño", async ({ page }) => {
    for (const marca of ["titular=0", "titular=true", "titular="]) {
      const r = await abrir(page, `mode=verifyEmailStaff&${marca}`);
      await expect(r, marca).toHaveText(TEXTO_GENERAL);
    }
  });

  test("D. Personal del taller, con o sin marca: va al inicio de sesión web, nunca a la tienda de apps", async ({ page }) => {
    for (const query of ["mode=verifyEmailStaff", "mode=verifyEmailStaff&titular=1"]) {
      await abrir(page, query);
      const boton = page.getByRole("link", { name: "Ir al inicio de sesión" });
      await expect(boton, query).toBeVisible();
      await expect(boton, query).toHaveAttribute("href", "/login");
      const caja = await boton.boundingBox();
      expect(caja.height, `${query}: alto del botón`).toBeGreaterThanOrEqual(44);
      await expect(page.locator('a[href*="play.google.com"]'), query).toHaveCount(0);
    }
  });

  test("E. No cambian los otros enlaces: cliente de la app y cambio de correo", async ({ page }) => {
    // La marca no debe convertir al cliente de la app en dueño.
    const cliente = await abrir(page, "mode=verifyEmail&titular=1");
    await expect(cliente).toContainText("Abre la app");
    await expect(cliente).not.toContainText("tarjeta");
    await expect(page.locator('a[href*="play.google.com"]')).toHaveCount(1);

    const cambio = await abrir(page, "mode=verifyAndChangeEmail");
    await expect(cambio).toContainText("nuevo correo de tu cuenta");
  });

  test("F. En un celular de 375 px: se lee (16 px o más) y no se sale de la pantalla", async ({ page }) => {
    const r = await abrir(page, "mode=verifyEmailStaff");
    const px = await r.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(px, "tamaño del texto").toBeGreaterThanOrEqual(16);
    const desborde = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(desborde, "desplazamiento horizontal").toBeLessThanOrEqual(0);
  });
});
