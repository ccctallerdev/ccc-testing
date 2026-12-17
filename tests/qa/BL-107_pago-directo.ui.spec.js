const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-107 — Planes de pago con pago directo, sin periodo de prueba @ui
 * (rama feat/bl-107-pago-directo-front) — escrito NUEVO para la rama
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Pedido (Roberto, 15-dic): como la prueba gratis ya está en el Plan Starter,
 *   los planes de pago ya no llevan el botón de prueba; quien se suscribe paga
 *   con tarjeta en ese momento.
 *
 *   Decisiones (Dev, 15 y 16-dic):
 *     · En Básico, Premium y Master el botón "COMENZAR RETO · 14 días gratis sin
 *       tarjeta" se cambia por "SUSCRIBIRME" (una sola línea, sin subtexto),
 *       sin la nota de "+7 días extra". La caja Plan Starter no cambia.
 *     · /registro-taller con plan en la URL crea la cuenta y manda a pagar a
 *       Stripe (POST /billing/signup). Sin plan (Plan Starter) sigue igual
 *       (POST /billing/signup-trial, 14 días sin tarjeta).
 *     · Quien viene del Starter conserva los 7 días extra al registrar tarjeta.
 *
 * Es un flujo PÚBLICO: no hay sesión ni roles, así que aquí no aplica la
 * matriz de los 6 roles. Se recorre como visitante. Los envíos del formulario
 * van contra un backend SIMULADO (no crean talleres ni abren Stripe); el alta
 * real se valida en BL-107_pago-directo.api.spec.js y en el guion manual.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front LOCAL con la rama (npm start en ccc-frontend, localhost:3000).
 *   npx playwright test --project=qa tests/qa/BL-107_pago-directo.ui.spec.js
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   A, B, C, D y G fallan: las cajas de pago dicen "COMENZAR RETO", el registro
 *   con plan promete 14 días gratis y envía a /billing/signup-trial.
 *   E y F (Plan Starter) pasan desde antes: son el candado de regresión.
 * ════════════════════════════════════════════════════════════════════════
 */

const CLAVE_DIAS = "ccc:diasGratisCheckout";
const seccionPlanes = (page) => page.locator("section#Planes");
const cajaStarter = (page) => page.getByTestId("plan-starter");
const recuadro = (page) => page.getByTestId("plan-elegido");
const contenido = (page) =>
  page.locator("div.max-w-3xl").filter({ has: page.getByRole("heading", { name: "Registra tu taller" }) });
const esperarRegistro = (page) =>
  expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });

// Teléfonos: 10 dígitos exactos y únicos por corrida (estándar OBS31-08).
const S = String(Date.now()).slice(-7);

/** Llena el formulario tal como está hoy (los campos opcionales que existan). */
async function llenarFormulario(page, etiqueta) {
  const llenar = async (name, valor) => {
    const campo = page.locator(`[name="${name}"]`).first();
    if (await campo.count()) await campo.fill(valor);
  };
  await llenar("workshopName", `Taller BL-107 ${etiqueta}`);
  await llenar("workshopEmail", `taller+bl107${etiqueta}${S}@test.com`);
  await llenar("workshopPhone", `55${S}0`);
  await llenar("workshopAddress", "Av. Juárez 107, Puebla");
  await llenar("name", "Ana");
  await llenar("firstSurname", "Prueba");
  await llenar("email", `bl107+${etiqueta}${S}@test.com`);
  await llenar("phone", `55${S}1`);
  await llenar("password", "secreto123");
  await llenar("confirmPassword", "secreto123");
}

const CICLOS = [
  { nombre: "básico mensual", url: "/registro-taller?plan=basico&cycle=0", titulo: /Plan .+ · Mensual/, periodo: /al mes/ },
  { nombre: "premium mensual", url: "/registro-taller?plan=premium&cycle=0", titulo: /Plan .+ · Mensual/, periodo: /al mes/ },
  { nombre: "premium anual", url: "/registro-taller?plan=premium&cycle=1", titulo: /Plan .+ · Anual/, periodo: /al año/ },
  { nombre: "Club Elite", url: "/registro-taller?plan=premium&cycle=2", titulo: /Plan .+ · Club Elite \(anual\)/, periodo: /al año/ },
];

test.describe.configure({ mode: "default" });

test.describe("BL-107 — planes de pago con pago directo @ui", () => {
  test("BL-107 A — /planes: las cajas de pago dicen SUSCRIBIRME y la Starter conserva la prueba", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/planes");
    await expect(seccionPlanes(page)).toBeVisible({ timeout: 30000 });
    await cajaStarter(page).scrollIntoViewIfNeeded();

    const botones = seccionPlanes(page).locator('a[data-testid^="plan-suscribirme-"]');
    await expect(botones.first()).toBeVisible({ timeout: 15000 });
    const n = await botones.count();
    expect(n, "al menos una caja de pago").toBeGreaterThanOrEqual(1);
    for (let i = 0; i < n; i++) {
      await expect(botones.nth(i)).toHaveText("SUSCRIBIRME");
      const texto = await botones.nth(i).innerText();
      expect(texto, "sin subtexto de pago con tarjeta").not.toMatch(/pago con tarjeta/i);
      expect(texto, "el botón de pago no ofrece prueba").not.toMatch(/reto|gratis|sin tarjeta/i);
      expect(await botones.nth(i).getAttribute("href")).toMatch(/^\/registro-taller\?plan=[a-z0-9-]+&cycle=[01]$/);
      const alto = (await botones.nth(i).boundingBox()).height;
      expect(alto, "botón de al menos 44 px de alto").toBeGreaterThanOrEqual(44);
    }

    // "COMENZAR RETO" y la nota de los 7 días quedan SOLO en la caja Starter.
    await expect(seccionPlanes(page).getByRole("link", { name: /COMENZAR RETO/i })).toHaveCount(1);
    await expect(cajaStarter(page).getByRole("link", { name: /COMENZAR RETO/i })).toHaveAttribute("href", "/registro-taller");
    await expect(seccionPlanes(page).getByText(/\+7 días extra al registrar tu tarjeta/)).toHaveCount(1);
    await expect(cajaStarter(page).getByText(/\+7 días extra al registrar tu tarjeta/)).toBeVisible();

    // En anual el botón conserva el texto y lleva cycle=1.
    await seccionPlanes(page).getByRole("switch").click();
    await expect(seccionPlanes(page).getByRole("switch")).toHaveAttribute("aria-checked", "true");
    await expect(botones.first()).toContainText("SUSCRIBIRME");
    expect(await botones.first().getAttribute("href")).toMatch(/cycle=1$/);

    await testInfo.attach("A-planes", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("BL-107 B — inicio (Centro de Comando): las cajas de plan también dicen SUSCRIBIRME", async ({ page }) => {
    await page.goto("/");
    const botones = page.locator('a[data-testid^="plan-suscribirme-"]');
    await botones.first().scrollIntoViewIfNeeded({ timeout: 30000 });
    const n = await botones.count();
    expect(n).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < n; i++) {
      await expect(botones.nth(i)).toHaveText("SUSCRIBIRME");
    }
  });

  for (const c of CICLOS) {
    test(`BL-107 C — registro con plan de pago (${c.nombre}): avisa del cobro de hoy`, async ({ page }, testInfo) => {
      await page.goto(c.url);
      await esperarRegistro(page);
      await expect(recuadro(page).getByText(c.titulo)).toBeVisible({ timeout: 15000 });

      // Texto de arriba: pago con tarjeta hoy, nada de prueba gratis.
      const intro = page.getByTestId("registro-intro");
      await expect(intro).toContainText("pagar con tarjeta: el cargo se hace hoy");
      expect(await intro.innerText(), "la introducción no promete días gratis").not.toMatch(/gratis|día 15|día 22/i);

      // Recuadro: importe que se cobra hoy, con su periodo.
      const importe = page.getByTestId("plan-importe-hoy");
      await expect(importe).toBeVisible();
      await expect(importe).toContainText(/\$\d[\d,]* MXN/);
      await expect(importe).toContainText(c.periodo);
      await expect(importe).toContainText("El cargo se hace hoy");
      expect(await importe.innerText(), "importe mayor que cero").not.toMatch(/\$0 MXN/);
      await expect(recuadro(page).getByText("Comienza tu prueba gratuita")).toHaveCount(0);

      // Botón y pie.
      await expect(page.getByRole("button", { name: /Crear mi cuenta y continuar al pago/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /empezar los 14 días gratis/ })).toHaveCount(0);
      const pie = page.getByTestId("registro-pie");
      await expect(pie).toContainText("página segura de Stripe");
      expect(await pie.innerText(), "el pie no promete días gratis").not.toMatch(/gratis|día 22/i);

      // Salida para quien prefiere probar primero.
      await expect(page.getByTestId("ir-a-starter")).toHaveAttribute("href", "/registro-taller");
      const alto = (await page.getByTestId("ir-a-starter").boundingBox()).height;
      expect(alto, "enlace de al menos 44 px de alto").toBeGreaterThanOrEqual(44);

      await testInfo.attach(`C-${c.nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });
  }

  test("BL-107 D — enviar con plan de pago: va a /billing/signup y sale a la página de pago", async ({ page }) => {
    const llamadas = { signup: null, trial: 0 };
    await page.route(/\/billing\/signup-trial$/, (route) => {
      llamadas.trial++;
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "no debió llamarse" }) });
    });
    await page.route(/\/billing\/signup$/, (route) => {
      llamadas.signup = route.request().postDataJSON();
      // La "pasarela" simulada es una página del mismo sitio, para poder leer
      // lo que el registro dejó anotado antes de salir.
      const destino = new URL("/suscripcion/cancelado?bl107=pasarela", page.url()).toString();
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ data: { idWorkshop: "taller-bl107", leadId: "lead-bl107", sessionId: "cs_test_bl107", url: destino } }),
      });
    });

    await page.goto("/registro-taller?plan=premium&cycle=1");
    await esperarRegistro(page);
    await llenarFormulario(page, "pago");
    await page.getByRole("button", { name: /Crear mi cuenta y continuar al pago/ }).click();

    await expect(page).toHaveURL(/\/suscripcion\/cancelado\?bl107=pasarela$/, { timeout: 20000 });
    expect(llamadas.trial, "NO debe usar el alta de prueba gratis").toBe(0);
    expect(llamadas.signup, "debe usar el alta con tarjeta").not.toBeNull();
    expect(llamadas.signup.planKey).toBe("premium");
    expect(llamadas.signup.billingCycle).toBe(1);
    expect(llamadas.signup.workshop.name).toBe("Taller BL-107 pago");
    expect(llamadas.signup.admin.email).toBe(`bl107+pago${S}@test.com`);
    // La página de éxito sabrá que hubo cargo hoy (0 días gratis).
    expect(await page.evaluate((k) => sessionStorage.getItem(k), CLAVE_DIAS)).toBe("0");
  });

  test("BL-107 D2 — si el alta con tarjeta falla, avisa y deja reintentar", async ({ page }) => {
    await page.route(/\/billing\/signup$/, (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ message: "Ya existe una cuenta con ese correo electrónico. Inicia sesión." }),
      }),
    );
    await page.goto("/registro-taller?plan=basico&cycle=0");
    await esperarRegistro(page);
    await llenarFormulario(page, "falla");
    await page.getByRole("button", { name: /Crear mi cuenta y continuar al pago/ }).click();

    await expect(page).toHaveURL(/\/registro-taller\?plan=basico&cycle=0$/);
    await expect(page.getByRole("button", { name: /Crear mi cuenta y continuar al pago/ })).toBeEnabled({ timeout: 15000 });
    expect(await page.evaluate((k) => sessionStorage.getItem(k), CLAVE_DIAS), "sin pago no se anota nada").toBeNull();
  });

  test("BL-107 E — Plan Starter intacto: promete la prueba y envía a /billing/signup-trial", async ({ page }) => {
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
        body: JSON.stringify({ data: { idWorkshop: "taller-bl107-s", planKey: llamadas.trial.planKey, billingCycle: 0, trialDays: 14, cardTrialDays: 7, trialEndsAt: new Date().toISOString(), leadId: "lead-bl107-s" } }),
      });
    });

    await page.goto("/registro-taller");
    await esperarRegistro(page);
    await expect(recuadro(page).getByText("Plan Starter gratis por 14 días", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("registro-intro")).toContainText("14 días gratis, sin tarjeta de crédito");
    await expect(page.getByTestId("plan-importe-hoy")).toHaveCount(0);
    await expect(page.getByTestId("ir-a-starter")).toHaveCount(0);
    expect(await contenido(page).innerText(), "Starter sin importes").not.toMatch(/\$\s?\d|MXN/);
    await expect(page.getByTestId("registro-pie")).toContainText("No pedimos tarjeta");

    await llenarFormulario(page, "starter");
    await page.getByRole("button", { name: /Crear mi cuenta y empezar los 14 días gratis/ }).click();
    await expect.poll(() => llamadas.trial, { timeout: 15000 }).not.toBeNull();
    expect(llamadas.signup, "el Starter NO pasa por el alta con tarjeta").toBe(0);
    expect(llamadas.trial.billingCycle).toBe(0);
  });

  test("BL-107 F — desde un plan de pago se puede pasar al Plan Starter", async ({ page }) => {
    await page.goto("/registro-taller?plan=master&cycle=0");
    await esperarRegistro(page);
    await page.getByTestId("ir-a-starter").click();
    await expect(page).toHaveURL(/\/registro-taller$/);
    await expect(recuadro(page).getByText("Plan Starter gratis por 14 días", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /empezar los 14 días gratis/ })).toBeVisible();
  });

  test("BL-107 G — desde una caja de pago de /planes se llega al registro con pago directo", async ({ page }) => {
    await page.goto("/planes");
    const pago = seccionPlanes(page).locator('a[data-testid^="plan-suscribirme-"]').first();
    await pago.scrollIntoViewIfNeeded();
    await pago.click();
    await esperarRegistro(page);
    expect(new URL(page.url()).search).toMatch(/plan=/);
    await expect(page.getByTestId("plan-importe-hoy")).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: /Crear mi cuenta y continuar al pago/ })).toBeVisible();
  });

  test("BL-107 H — celular (375 px): el registro de pago se ve completo y sin desbordar", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 760 });
    await page.goto("/registro-taller?plan=premium&cycle=0");
    await esperarRegistro(page);
    await expect(page.getByTestId("plan-importe-hoy")).toBeVisible({ timeout: 15000 });
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborde, "sin scroll horizontal").toBeLessThanOrEqual(1);
    await testInfo.attach("H-registro-pago-celular", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  });
});
