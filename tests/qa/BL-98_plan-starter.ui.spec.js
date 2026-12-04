const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-98 — Caja "Plan Starter" gratis por 14 días en Planes @ui
 * (rama feat/bl-98-plan-starter-front) — escrito NUEVO, en ROJO antes del cambio
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Motivo: al escoger plan, el precio asusta al visitante y no se registra.
 *
 *   Decisión (Enrique, 3-dic): una cuarta caja en /planes, a la izquierda del
 *   Básico, que presenta la prueba de 14 días como "PLAN STARTER". Diseño elegido
 *   (propuesta B): etiqueta "EMPIEZA AQUÍ", "GRATIS" en grande, "14 DÍAS · SIN
 *   TARJETA", una frase, tres palomitas y el botón "COMENZAR RETO"; contorno que
 *   la resalta y, en escritorio, más ancha que las de pago. NO es un plan real (no existe en CMS ni en Stripe): su
 *   botón lleva a /registro-taller SIN plan, igual que "Reto 14 días" del menú.
 *
 *   En /registro-taller, cuando se entra SIN plan en la URL, el recuadro dice
 *   "Plan Starter gratis por 14 días" (no "Plan Premium · Mensual") y el enlace
 *   dice "Cambiar de plan" y lleva a las cajas de Planes (quedan al inicio de la pantalla). Si se entra desde
 *   Básico / Premium / Master, el recuadro queda como estaba.
 *
 *   De las pruebas manuales (misma rama): BL-99 — /registro-taller no subía al
 *   inicio al llegar desde /planes y el recuadro quedaba tapado por el menú; y
 *   la nota del ahorro anual se partía a media frase con cuatro cajas en fila.
 *
 * Es una página PÚBLICA: no hay sesión ni roles, así que aquí no aplica la
 * matriz de los 6 roles. Se recorre como visitante. No hay cambio de API.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front LOCAL con la rama (npm start en ccc-frontend, localhost:3000).
 *   npx playwright test --project=qa tests/qa/BL-98_plan-starter.ui.spec.js
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   A, B, C, D y F fallan: la caja "PLAN STARTER" no existe y el recuadro de
 *   /registro-taller dice "Plan Premium · Mensual" con "Cambiar a anual".
 *   E (entrar con plan elegido) pasa desde antes: es el candado de regresión.
 * ════════════════════════════════════════════════════════════════════════
 */

const seccionPlanes = (page) => page.locator("section#Planes");
const cajaStarter = (page) => page.getByTestId("plan-starter");
const recuadro = (page) => page.getByTestId("plan-elegido");

const esperarRegistro = (page) =>
  expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });

/** El recuadro en modo Starter: sin Premium, sin ciclo, sin importes. */
async function recuadroStarter(page, paso) {
  await expect(recuadro(page), `${paso}: recuadro del plan`).toBeVisible({ timeout: 15000 });
  await expect(recuadro(page).getByText("Plan Starter gratis por 14 días", { exact: true })).toBeVisible();
  const texto = await recuadro(page).innerText();
  expect(texto, `${paso}: no debe decir Premium`).not.toMatch(/premium/i);
  expect(texto, `${paso}: no debe decir Mensual ni Anual`).not.toMatch(/mensual|anual/i);
  expect(texto, `${paso}: no debe mostrar importes`).not.toMatch(/\$\s?\d|MXN/);
  await expect(recuadro(page).getByRole("link", { name: "Cambiar de plan" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Cambiar a (mensual|anual)/ })).toHaveCount(0);
}

test.describe.configure({ mode: "default" });

test.describe("BL-98 — caja Plan Starter gratis por 14 días @ui", () => {
  test("BL-98 A — /planes muestra la caja Starter, primera y sin precio", async ({ page }, testInfo) => {
    await page.goto("/planes");
    await expect(seccionPlanes(page)).toBeVisible({ timeout: 30000 });
    await cajaStarter(page).scrollIntoViewIfNeeded();
    await expect(cajaStarter(page)).toBeVisible();

    // Es la primera caja de la sección (a la izquierda del Básico).
    const titulos = seccionPlanes(page).getByRole("heading", { level: 3 });
    await expect(titulos.first()).toHaveText("PLAN STARTER");
    expect(await titulos.count(), "Starter + los planes de pago").toBeGreaterThanOrEqual(2);

    // Textos acordados.
    await expect(cajaStarter(page).getByText("GRATIS", { exact: true })).toBeVisible();
    await expect(cajaStarter(page).getByText("14 DÍAS · SIN TARJETA", { exact: true })).toBeVisible();
    await expect(cajaStarter(page).getByText("EMPIEZA AQUÍ", { exact: true })).toBeVisible();
    await expect(cajaStarter(page).getByText("Prueba el sistema completo en tu taller. Eliges tu plan después.")).toBeVisible();
    await expect(cajaStarter(page).getByText("Todas las funcionalidades")).toBeVisible();
    await expect(cajaStarter(page).getByText("Usuarios ilimitados")).toBeVisible();
    await expect(cajaStarter(page).getByText("Sin tarjeta de crédito")).toBeVisible();

    // En escritorio ancho va en la misma fila y es más ancha que las de pago.
    await page.setViewportSize({ width: 1440, height: 900 });
    const st = await cajaStarter(page).boundingBox();
    const basico = await titulos.nth(1).locator("xpath=ancestor::div[contains(@class,'rounded-[18px]')][1]").boundingBox();
    expect(Math.abs(st.y - basico.y), "misma fila que la caja siguiente").toBeLessThan(40);
    expect(st.x, "Starter a la izquierda").toBeLessThan(basico.x);
    expect(st.width, "Starter más ancha que la caja de pago").toBeGreaterThan(basico.width * 1.15);

    // Lo que NO debe traer: importes ni número de órdenes.
    const texto = await cajaStarter(page).innerText();
    expect(texto, "sin importes").not.toMatch(/\$\s?\d|MXN/);
    expect(texto, "sin '/ mes' ni '/ año'").not.toMatch(/\/\s?(mes|año)\b/i);
    expect(texto, "sin número de órdenes").not.toMatch(/órdenes/i);

    // El botón entra al registro SIN plan.
    const cta = cajaStarter(page).getByRole("link", { name: /COMENZAR RETO/i });
    await expect(cta).toHaveAttribute("href", "/registro-taller");

    // Las cajas de pago siguen llevando su plan.
    const otros = seccionPlanes(page).locator('a[href*="/registro-taller?plan="]');
    expect(await otros.count(), "las cajas de pago conservan ?plan=").toBeGreaterThanOrEqual(1);

    await testInfo.attach("A-planes-con-starter", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("BL-98 B — el interruptor Mensual/Anual no cambia la caja Starter", async ({ page }) => {
    await page.goto("/planes");
    await cajaStarter(page).scrollIntoViewIfNeeded();
    await expect(cajaStarter(page).getByText("GRATIS", { exact: true })).toBeVisible({ timeout: 30000 });
    await seccionPlanes(page).getByRole("switch").click();
    await expect(seccionPlanes(page).getByRole("switch")).toHaveAttribute("aria-checked", "true");
    await expect(cajaStarter(page).getByText("GRATIS", { exact: true })).toBeVisible();
    await expect(cajaStarter(page).getByRole("link", { name: /COMENZAR RETO/i })).toHaveAttribute("href", "/registro-taller");
    expect(await cajaStarter(page).innerText()).not.toMatch(/\$\s?\d|\/\s?año/i);

    // La nota del ahorro anual ("Ahorra 2 meses, sólo pagas 10"): si no cabe en un
    // renglón, el salto cae después de la coma, nunca a media frase.
    await page.setViewportSize({ width: 1440, height: 900 });
    const notas = seccionPlanes(page).getByTestId("plan-nota-anual");
    const n = await notas.count();
    for (let i = 0; i < n; i++) {
      const partes = await notas.nth(i).locator("span").evaluateAll((els) =>
        els.map((e) => ({ texto: e.textContent.trim(), alto: e.getBoundingClientRect().height, renglon: parseFloat(getComputedStyle(e).lineHeight) || 21 })));
      for (const parte of partes) {
        expect(parte.alto, `"${parte.texto}" va en un solo renglón`).toBeLessThan(parte.renglon * 1.6);
      }
      if (partes.length === 2) expect(partes[0].texto.endsWith(","), "la primera parte termina en la coma").toBe(true);
    }
  });

  test("BL-99 — /registro-taller abre desde arriba aunque se llegue con la página desplazada", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 640 });
    for (const destino of ["starter", "pago"]) {
      await page.goto("/planes");
      const boton = destino === "starter"
        ? cajaStarter(page).getByRole("link", { name: /COMENZAR RETO/i })
        : seccionPlanes(page).locator('a[href*="/registro-taller?plan="]').first();
      await boton.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => window.scrollY), "se parte de una página desplazada").toBeGreaterThan(300);
      await boton.click();
      await esperarRegistro(page);
      await expect.poll(() => page.evaluate(() => window.scrollY), { message: `${destino}: la página queda arriba` }).toBe(0);
      await expect(recuadro(page), `${destino}: el recuadro del plan se ve sin desplazar`).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeInViewport({ ratio: 1 });
    }
  });

  test("BL-98 C — desde la caja Starter: registro como Plan Starter y 'Cambiar de plan' regresa a Planes", async ({ page }, testInfo) => {
    await page.goto("/planes");
    await cajaStarter(page).scrollIntoViewIfNeeded();
    await cajaStarter(page).getByRole("link", { name: /COMENZAR RETO/i }).click();

    await esperarRegistro(page);
    expect(new URL(page.url()).pathname).toBe("/registro-taller");
    expect(new URL(page.url()).search, "sin plan en la URL").toBe("");
    await recuadroStarter(page, "al llegar desde la caja");
    await expect(page.getByText(/14 días gratis, sin tarjeta de crédito/)).toBeVisible();
    await expect(page.getByText("Datos del taller")).toBeVisible();
    await testInfo.attach("C1-registro-starter", { body: await page.screenshot(), contentType: "image/png" });

    await recuadro(page).getByRole("link", { name: "Cambiar de plan" }).click();
    await expect(page).toHaveURL(/\/planes#PlanesCajas$/);
    await expect(cajaStarter(page)).toBeVisible({ timeout: 15000 });
    // La pantalla queda con las cajas al inicio: la Starter justo debajo del menú
    // (64 px), con su etiqueta "EMPIEZA AQUÍ" a la vista y no a media pantalla.
    await expect
      .poll(async () => Math.round((await cajaStarter(page).boundingBox()).y), { message: "la caja Starter queda arriba, bajo el menú", timeout: 10000 })
      .toBeLessThanOrEqual(130);
    expect((await cajaStarter(page).boundingBox()).y, "la caja no queda tapada por el menú").toBeGreaterThanOrEqual(80);
    await expect(cajaStarter(page).getByText("EMPIEZA AQUÍ", { exact: true })).toBeInViewport({ ratio: 1 });
    await testInfo.attach("C2-de-vuelta-en-planes", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("BL-98 D — 'Reto 14 días' del menú y la URL directa entran como Plan Starter", async ({ page }) => {
    await page.goto("/registro-taller");
    await esperarRegistro(page);
    await recuadroStarter(page, "URL directa");

    await page.goto("/planes");
    await page.getByRole("link", { name: "Reto 14 días" }).first().click();
    await esperarRegistro(page);
    await recuadroStarter(page, "botón del menú");
  });

  test("BL-98 E — con un plan elegido el recuadro queda como estaba", async ({ page }) => {
    // Mensual: nombre del plan y cambio de ciclo.
    await page.goto("/registro-taller?plan=premium&cycle=0");
    await esperarRegistro(page);
    const contenido = page.locator("div.max-w-3xl").filter({ has: page.getByRole("heading", { name: "Registra tu taller" }) });
    await expect(contenido.getByText(/Plan .+ · Mensual/)).toBeVisible({ timeout: 15000 });
    await expect(contenido.getByRole("button", { name: "Cambiar a anual" })).toBeVisible();
    await expect(contenido.getByText(/Plan Starter/i)).toHaveCount(0);
    await expect(contenido.getByRole("link", { name: "Cambiar de plan" })).toHaveCount(0);

    // Cambiar de ciclo conserva el plan (no cae a Starter).
    await contenido.getByRole("button", { name: "Cambiar a anual" }).click();
    await expect(contenido.getByText(/Plan .+ · Anual/)).toBeVisible();
    await expect(contenido.getByText(/Plan Starter/i)).toHaveCount(0);

    // Desde una caja de pago de /planes se llega con ese plan.
    await page.goto("/planes");
    const pago = seccionPlanes(page).locator('a[href*="/registro-taller?plan="]').first();
    await pago.scrollIntoViewIfNeeded();
    await pago.click();
    await esperarRegistro(page);
    expect(new URL(page.url()).search).toMatch(/plan=/);
    await expect(contenido.getByText(/Plan .+ · (Mensual|Anual)/)).toBeVisible({ timeout: 15000 });
    await expect(contenido.getByText(/Plan Starter/i)).toHaveCount(0);
  });

  test("BL-98 F — celular (375 px): la caja se ve completa, sin desbordar y con botón cómodo", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 760 });
    await page.goto("/planes");
    await cajaStarter(page).scrollIntoViewIfNeeded();
    await expect(cajaStarter(page)).toBeVisible({ timeout: 30000 });

    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborde, "sin scroll horizontal en /planes").toBeLessThanOrEqual(1);

    const caja = await cajaStarter(page).boundingBox();
    expect(caja.x, "la caja no se sale por la izquierda").toBeGreaterThanOrEqual(0);
    expect(caja.x + caja.width, "la caja no se sale por la derecha").toBeLessThanOrEqual(376);

    const boton = await cajaStarter(page).getByRole("link", { name: /COMENZAR RETO/i }).boundingBox();
    expect(boton.height, "botón de al menos 44 px de alto").toBeGreaterThanOrEqual(44);
    await testInfo.attach("F1-planes-celular", { body: await page.screenshot(), contentType: "image/png" });

    await page.goto("/registro-taller");
    await esperarRegistro(page);
    await recuadroStarter(page, "celular");
    const enlace = await recuadro(page).getByRole("link", { name: "Cambiar de plan" }).boundingBox();
    expect(enlace.height, "enlace 'Cambiar de plan' de al menos 44 px de alto").toBeGreaterThanOrEqual(44);
    const desborde2 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborde2, "sin scroll horizontal en /registro-taller").toBeLessThanOrEqual(1);
    await testInfo.attach("F2-registro-celular", { body: await page.screenshot(), contentType: "image/png" });
  });
});
