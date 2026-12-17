const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-107 — Avisos de Mi suscripción y título del registro de pago @ui
 * (rama feat/bl-107-pago-directo-front) — escrito NUEVO para la rama
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Decisiones (Dev, 16-dic):
 *     1. Quien YA PAGÓ y no ha confirmado su correo lo confirma a su criterio:
 *        el aviso le dice para qué lo necesita (cambiar contraseña, avisos de
 *        pagos) y le deja CAMBIAR el correo en una ventana. En la prueba sin
 *        tarjeta el aviso queda como estaba.
 *     2. La cuenta creada que nunca pagó lee "Tu taller aún no tiene un plan
 *        activo" (antes "No encontramos una suscripción para tu taller…").
 *     3. /registro-taller con plan de pago se titula "Suscríbete y registra tu
 *        taller | CCC"; sin plan sigue con el título del Reto.
 *
 *   Cómo se prueba: se entra con UNA cuenta real del ambiente y se SIMULA lo
 *   que responde `GET /billing/status/:taller`. Reenviar y cambiar el correo
 *   también van contra respuestas simuladas: el spec NO manda correos.
 *
 *   Solo el Dueño/Administrador ve Mi suscripción: no aplica la matriz de roles.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front y back LOCALES con las ramas.
 *     npx playwright test --project=qa tests/qa/BL-107_avisos-mi-suscripcion.ui.spec.js
 *   La cuenta sale de ccc-testing/.env.local (BL107_CUENTA_EMAIL y
 *   BL107_CUENTA_PASSWORD) o de las mismas variables de entorno. Sin cuenta,
 *   los casos A–E se SALTAN (no cuenta como verde); el F no la necesita.
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   A, B, C, E y F fallan (aviso viejo sin "Cambiar mi correo", texto viejo de
 *   sin suscripción, título del Reto en el registro de pago). D pasa: candado.
 * ════════════════════════════════════════════════════════════════════════
 */

function deEnvLocal(nombre) {
  try {
    const texto = require("fs").readFileSync(require("path").join(__dirname, "..", "..", ".env.local"), "utf8");
    const linea = texto.split(/\r?\n/).find((l) => l.startsWith(`${nombre}=`));
    return linea ? linea.slice(nombre.length + 1).trim() : "";
  } catch {
    return "";
  }
}
const EMAIL = process.env.BL107_CUENTA_EMAIL || deEnvLocal("BL107_CUENTA_EMAIL");
const PASSWORD = process.env.BL107_CUENTA_PASSWORD || deEnvLocal("BL107_CUENTA_PASSWORD");
const CORREO_ACTUAL = "dueno.sin.confirmar@test.com";
const CORREO_NUEVO = `nuevo+bl107${String(Date.now()).slice(-7)}@test.com`;

const DIA = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const activa = (extra = {}) => ({
  id: "sub-bl107", plan_name: "premium", max_orders: 70, billing_cycle: 0, cardTrialDays: 7,
  trialType: "card", stripeStatus: "active", hasAccess: true, status: 2, isTrial: false,
  externalSubscriptionId: "sub_test_bl107", nextStep: "none", diasGratisAlContratar: 0,
  current_period_end: iso(Date.now() + 20 * DIA), accessUntil: iso(Date.now() + 20 * DIA),
  emailVerificationPending: true, adminEmail: CORREO_ACTUAL, ...extra,
});
const starter = (extra = {}) => {
  const fin = Date.now() + 9 * DIA;
  return {
    id: "sub-bl107", plan_name: "premium", max_orders: 70, billing_cycle: 0, cardTrialDays: 7,
    trialType: "cardless", stripeStatus: null, externalSubscriptionId: null, hasAccess: true, status: 1,
    nextStep: "register_card", isTrial: true, autoRenew: false, trialEndsAtMs: fin, trialEndsAt: iso(fin),
    trialDaysLeft: 9, diasGratisAlContratar: 16, emailVerificationPending: true, adminEmail: CORREO_ACTUAL, ...extra,
  };
};

async function simularEstado(page, data) {
  await page.route(/\/billing\/status\/[^/?]+/, (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (data === null) {
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ message: "Sin suscripción" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data }) });
  });
}

/** Simula reenviar y cambiar correo; devuelve lo que la pantalla pidió. */
async function simularCorreos(page) {
  const pedidos = { reenvios: [], cambios: [] };
  await page.route(/\/public\/resend-verification$/, (route) => {
    pedidos.reenvios.push(route.request().postDataJSON());
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { ok: true } }) });
  });
  await page.route(/\/users\/me\/email-change$/, (route) => {
    pedidos.cambios.push(route.request().postDataJSON());
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { ok: true } }) });
  });
  return pedidos;
}

async function entrar(page, ruta) {
  await page.goto("/login");
  await page.getByPlaceholder("tucorreo@ejemplo.com").fill(EMAIL);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30000 });
  await page.goto(ruta);
}

const avisoPagado = (page) => page.getByTestId("aviso-correo-pagado");
const avisoPrueba = (page) => page.getByTestId("aviso-correo-prueba");
const ventana = (page) => page.getByRole("heading", { name: "Cambiar mi correo" }).locator("xpath=ancestor::div[contains(@class,'max-w-md')][1]");

test.describe.configure({ mode: "default" });

test.describe("BL-107 — avisos de Mi suscripción @ui", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(
      !/ F — /.test(testInfo.title) && (!EMAIL || !PASSWORD),
      "falta la cuenta de prueba: BL107_CUENTA_EMAIL y BL107_CUENTA_PASSWORD en ccc-testing/.env.local o como variables de entorno",
    );
  });

  test("BL-107 A — ya pagó y no ha confirmado: aviso nuevo con 'Cambiar mi correo' en /suscripcion", async ({ page }, testInfo) => {
    await simularEstado(page, activa());
    const pedidos = await simularCorreos(page);
    await entrar(page, "/suscripcion");

    await expect(avisoPagado(page)).toBeVisible({ timeout: 30000 });
    await expect(avisoPagado(page)).toContainText("Confirma tu correo.");
    await expect(avisoPagado(page)).toContainText(CORREO_ACTUAL);
    await expect(avisoPagado(page)).toContainText("cambiar tu contraseña");
    await expect(avisoPagado(page)).toContainText("avisos de tus pagos");
    expect(await avisoPagado(page).innerText(), "ya registró su tarjeta: no se le pide para eso").not.toMatch(/registrar tu tarjeta/i);
    await expect(avisoPrueba(page)).toHaveCount(0);

    for (const nombre of ["Reenviar correo", "Cambiar mi correo"]) {
      const boton = avisoPagado(page).getByRole("button", { name: nombre });
      await expect(boton).toBeVisible();
      expect((await boton.boundingBox()).height, `${nombre}: al menos 44 px`).toBeGreaterThanOrEqual(44);
    }
    await testInfo.attach("A1-aviso-pagado", { body: await page.screenshot(), contentType: "image/png" });

    // Reenviar va al correo actual.
    await avisoPagado(page).getByRole("button", { name: "Reenviar correo" }).click();
    await expect.poll(() => pedidos.reenvios.length, { timeout: 10000 }).toBe(1);
    expect(pedidos.reenvios[0].email).toBe(CORREO_ACTUAL);
  });

  test("BL-107 B — la ventana 'Cambiar mi correo': cancelar no cambia nada; mandar pide el cambio y lo confirma", async ({ page }, testInfo) => {
    await simularEstado(page, activa());
    const pedidos = await simularCorreos(page);
    await entrar(page, "/suscripcion");
    await expect(avisoPagado(page)).toBeVisible({ timeout: 30000 });

    // Cancelar.
    await avisoPagado(page).getByRole("button", { name: "Cambiar mi correo" }).click();
    await expect(page.getByRole("heading", { name: "Cambiar mi correo" })).toBeVisible();
    await expect(ventana(page)).toContainText(CORREO_ACTUAL);
    await expect(page.getByLabel("Correo nuevo")).toBeVisible();
    await testInfo.attach("B1-ventana", { body: await page.screenshot(), contentType: "image/png" });
    await ventana(page).getByRole("button", { name: "Cancelar" }).click();
    await expect(page.getByRole("heading", { name: "Cambiar mi correo" })).toHaveCount(0);
    expect(pedidos.cambios.length, "cancelar no pide ningún cambio").toBe(0);

    // Vacío no se envía (el campo es obligatorio).
    await avisoPagado(page).getByRole("button", { name: "Cambiar mi correo" }).click();
    await ventana(page).getByRole("button", { name: "Mandar enlace" }).click();
    expect(pedidos.cambios.length, "sin correo no se pide nada").toBe(0);

    // Mandar: se pide el cambio en minúsculas y sin espacios, y se confirma.
    await page.getByLabel("Correo nuevo").fill(`  ${CORREO_NUEVO.toUpperCase()}  `);
    await ventana(page).getByRole("button", { name: "Mandar enlace" }).click();
    await expect(page.getByTestId("cambio-correo-enviado")).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId("cambio-correo-enviado")).toContainText(CORREO_NUEVO);
    await expect(page.getByTestId("cambio-correo-enviado")).toContainText("sigue vigente tu correo actual");
    expect(pedidos.cambios).toEqual([{ email: CORREO_NUEVO }]);
    await testInfo.attach("B2-cambio-enviado", { body: await page.screenshot(), contentType: "image/png" });

    await page.getByRole("button", { name: "Entendido" }).click();
    await expect(page.getByRole("heading", { name: "Cambiar mi correo" })).toHaveCount(0);
  });

  test("BL-107 C — el mismo aviso aparece en Configuración → Mi suscripción", async ({ page }) => {
    await simularEstado(page, activa());
    await simularCorreos(page);
    await entrar(page, "/configuracion");
    await expect(avisoPagado(page)).toBeVisible({ timeout: 30000 });
    await expect(avisoPagado(page).getByRole("button", { name: "Cambiar mi correo" })).toBeVisible();
    await expect(avisoPagado(page)).toContainText(CORREO_ACTUAL);
  });

  test("BL-107 D — Plan Starter sin confirmar: aviso de siempre, sin 'Cambiar mi correo'; con correo confirmado no hay aviso", async ({ page }) => {
    await simularEstado(page, starter());
    await entrar(page, "/suscripcion");
    const aviso = page.getByRole("status").filter({ hasText: "Te falta confirmar tu correo." });
    await expect(aviso).toBeVisible({ timeout: 30000 });
    await expect(aviso).toContainText("vas a necesitar confirmarlo para registrar tu tarjeta");
    await expect(avisoPagado(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cambiar mi correo" })).toHaveCount(0);

    // Con el correo confirmado, quien ya pagó no ve ningún aviso de correo.
    await page.unroute(/\/billing\/status\/[^/?]+/);
    await simularEstado(page, activa({ emailVerificationPending: false }));
    await page.goto("/suscripcion");
    await expect(page.getByTestId("plan-card-premium")).toBeVisible({ timeout: 30000 });
    await expect(avisoPagado(page)).toHaveCount(0);
    await expect(page.getByText(/confirma(r)? tu correo/i)).toHaveCount(0);
  });

  test("BL-107 E — cuenta creada que nunca pagó: 'Tu taller aún no tiene un plan activo'", async ({ page }, testInfo) => {
    await simularEstado(page, null);
    await entrar(page, "/suscripcion");
    const aviso = page.getByRole("alert").filter({ hasText: "Tu taller aún no tiene un plan activo" });
    await expect(aviso).toBeVisible({ timeout: 30000 });
    await expect(aviso).toContainText("Elige un plan para empezar a usar el sistema");
    await expect(aviso).toContainText("soporte@controlcentralcar.com");
    const texto = await page.locator("main").innerText();
    expect(texto, "ya no suena a error").not.toMatch(/No encontramos una suscripción|no se haya completado/i);
    await testInfo.attach("E-sin-plan", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("BL-107 F — título de la pestaña del registro: de pago con plan, del Reto sin plan", async ({ page }) => {
    await page.goto("/registro-taller?plan=premium&cycle=0");
    await expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });
    await expect(page).toHaveTitle("Suscríbete y registra tu taller | CCC");

    // Cambiar de ciclo conserva el título de pago.
    await page.getByRole("button", { name: "Cambiar a anual" }).click();
    await expect(page).toHaveTitle("Suscríbete y registra tu taller | CCC");

    // Pasar al Plan Starter regresa al título del Reto, sin recargar.
    await page.getByTestId("ir-a-starter").click();
    await expect(page).toHaveURL(/\/registro-taller$/);
    await expect(page).toHaveTitle("Registra tu taller: Reto 14 días gratis | CCC");

    // Entrada directa sin plan y con solo UTMs: título del Reto.
    await page.goto("/registro-taller?utm_source=meta&utm_campaign=reto14");
    await expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });
    await expect(page).toHaveTitle("Registra tu taller: Reto 14 días gratis | CCC");
  });
});
