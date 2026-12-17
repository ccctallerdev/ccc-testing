const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-100 — Centro de Comando: cajas con el estilo de Planes y franja del
 * Reto con el estilo de la caja GRATIS @ui
 * (rama feat/bl-100-reto-estilo-starter-front) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Pedido (Enrique, 3-dic): en la página de inicio (Centro de Comando), el
 *   capítulo "Elige tu plan y empieza hoy" debe verse como /planes:
 *     - las tres cajas (Básico / Premium / Master) son las mismas de /planes
 *       (banda de color, órdenes por mes, precio, "COMENZAR RETO");
 *     - la franja "El Reto de los 14 Días" deja el fondo azul y toma el estilo
 *       de la caja Plan Starter: etiqueta "EMPIEZA AQUÍ", "GRATIS" en grande,
 *       "14 DÍAS · SIN TARJETA", borde negro con aro amarillo y botón negro
 *       "Aceptar el reto" (entra al registro sin plan → Plan Starter). Va ARRIBA
 *       de las cajas de plan.
 *
 * Página PÚBLICA: no hay sesión ni roles; se recorre como visitante.
 * Sin cambio de API.
 *
 * OJO: por decisión de Enrique NO hubo corrida en rojo antes del cambio (es
 * presentación nueva; el spec viejo no existía). Este spec fija el resultado.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front LOCAL con la rama (npm start en ccc-frontend, localhost:3000).
 *   npx playwright test --project=qa tests/qa/BL-100_centro-comando-estilo-planes.ui.spec.js
 * ════════════════════════════════════════════════════════════════════════
 */

const decision = (page) => page.locator("section#precios");
const franja = (page) => page.getByTestId("reto-starter");

test.describe.configure({ mode: "default" });

test.describe("BL-100 — Centro de Comando con el estilo de Planes @ui", () => {
  test("BL-100 A — las cajas del inicio son las de Planes", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await decision(page).scrollIntoViewIfNeeded();
    await expect(decision(page).getByRole("heading", { name: /Elige tu plan y empieza/ })).toBeVisible({ timeout: 30000 });

    const titulos = decision(page).getByRole("heading", { level: 3 }).filter({ hasText: /^PLAN / });
    await expect(titulos.first()).toBeVisible({ timeout: 15000 });
    expect(await titulos.count(), "cajas de plan con el título de /planes").toBeGreaterThanOrEqual(1);

    // Cada caja: órdenes por mes, precio mensual, las dos palomitas y el botón de /planes con su plan.
    const texto = await decision(page).innerText();
    expect(texto).toMatch(/ÓRDENES \/ MES/);
    expect(texto).toMatch(/\$\s?\d[\d,]*\s*\/ mes/);
    expect(texto).toMatch(/Todas las funcionalidades/);
    const botones = decision(page).locator('a[href*="/registro-taller?plan="]');
    expect(await botones.count()).toBe(await titulos.count());
    for (let i = 0; i < (await botones.count()); i++) {
      // BL-107 (16-dic-2026): las cajas de pago ya no ofrecen la prueba.
      await expect(botones.nth(i)).toContainText("SUSCRIBIRME");
      expect(await botones.nth(i).getAttribute("href"), "siempre en mensual").toMatch(/cycle=0$/);
    }

    // Lo de antes ya no está.
    await expect(decision(page).getByText("Probar 14 días gratis")).toHaveCount(0);
    await expect(decision(page).getByText("Cancela en línea cuando quieras.")).toHaveCount(0);
    await expect(decision(page).getByRole("link", { name: /Ver la comparativa completa de planes/ })).toBeVisible();

    await titulos.first().scrollIntoViewIfNeeded();
    await testInfo.attach("A-cajas-inicio", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("BL-100 B — la franja del Reto lleva el estilo de la caja GRATIS", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await franja(page).scrollIntoViewIfNeeded();
    await expect(franja(page)).toBeVisible({ timeout: 30000 });

    await expect(franja(page).getByText("EMPIEZA AQUÍ", { exact: true })).toBeVisible();
    await expect(franja(page).getByRole("heading", { name: "El Reto de los 14 Días" })).toBeVisible();
    await expect(franja(page).getByText(/Danos 14 días y convierte el caos en control/)).toBeVisible();
    await expect(franja(page).getByText("GRATIS", { exact: true })).toBeVisible();
    await expect(franja(page).getByText("14 DÍAS · SIN TARJETA", { exact: true })).toBeVisible();
    expect(await franja(page).innerText(), "sin importes").not.toMatch(/\$\s?\d|MXN/);

    // Estilo: fondo blanco, borde negro y aro amarillo (ya no la franja azul).
    const estilo = await franja(page).locator("div.rounded-\\[20px\\]").evaluate((el) => {
      const cs = getComputedStyle(el);
      return { fondo: cs.backgroundColor, borde: `${cs.borderTopWidth} ${cs.borderTopColor}`, aro: `${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}` };
    });
    expect(estilo.fondo).toBe("rgb(255, 255, 255)");
    expect(estilo.borde).toBe("3px rgb(17, 27, 28)");
    expect(estilo.aro).toBe("4px solid rgb(245, 196, 0)");

    // En escritorio: texto a la izquierda, oferta a la derecha.
    const titulo = await franja(page).getByRole("heading", { name: "El Reto de los 14 Días" }).boundingBox();
    const gratis = await franja(page).getByText("GRATIS", { exact: true }).boundingBox();
    expect(gratis.x, "GRATIS a la derecha del título").toBeGreaterThan(titulo.x + titulo.width - 1);
    // La franja va ARRIBA de las cajas de plan.
    const primeraCaja = await decision(page).getByRole("heading", { level: 3 }).filter({ hasText: /^PLAN / }).first().boundingBox();
    const cajaFranja = await franja(page).boundingBox();
    expect(cajaFranja.y + cajaFranja.height, "la franja termina antes de que empiecen las cajas").toBeLessThan(primeraCaja.y);
    await testInfo.attach("B-franja-reto", { body: await page.screenshot(), contentType: "image/png" });

    // El botón entra al registro sin plan → Plan Starter, desde arriba.
    const boton = franja(page).getByRole("link", { name: "Aceptar el reto" });
    await expect(boton).toHaveAttribute("href", "/registro-taller");
    await boton.click();
    await expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("plan-elegido").getByText("Plan Starter gratis por 14 días", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });

  test("BL-100 C — celular (375 px): una columna, sin desbordar, botón cómodo", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 760 });
    await page.goto("/");
    await franja(page).scrollIntoViewIfNeeded();
    await expect(franja(page)).toBeVisible({ timeout: 30000 });

    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborde, "sin scroll horizontal en el inicio").toBeLessThanOrEqual(1);

    const caja = await franja(page).boundingBox();
    expect(caja.x).toBeGreaterThanOrEqual(0);
    expect(caja.x + caja.width).toBeLessThanOrEqual(376);

    const titulo = await franja(page).getByRole("heading", { name: "El Reto de los 14 Días" }).boundingBox();
    const palabra = franja(page).getByText("GRATIS", { exact: true });
    const gratis = await palabra.boundingBox();
    expect(gratis.y, "GRATIS debajo del texto, no al lado").toBeGreaterThan(titulo.y + titulo.height);
    const cabe = await palabra.evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect().width <= el.getBoundingClientRect().width + 1 && el.getBoundingClientRect().height < 90;
    });
    expect(cabe, '"GRATIS" cabe en un renglón').toBe(true);

    const boton = await franja(page).getByRole("link", { name: "Aceptar el reto" }).boundingBox();
    expect(boton.height).toBeGreaterThanOrEqual(44);
    await testInfo.attach("C-franja-celular", { body: await page.screenshot(), contentType: "image/png" });

    // Las cajas de plan van una debajo de otra.
    const titulos = decision(page).getByRole("heading", { level: 3 }).filter({ hasText: /^PLAN / });
    if ((await titulos.count()) >= 2) {
      const a = await titulos.nth(0).boundingBox();
      const b = await titulos.nth(1).boundingBox();
      expect(b.y, "segunda caja debajo de la primera").toBeGreaterThan(a.y + 100);
    }
  });
});
