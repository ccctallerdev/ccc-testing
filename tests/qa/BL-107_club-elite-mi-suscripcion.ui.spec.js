const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-107 — Club Elite en Mi suscripción: solo para la cuenta que nunca pagó @ui
 * (rama feat/bl-107-pago-directo-front) — escrito NUEVO para la rama
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Decisión (Dev, 16-dic): Club Elite es una promoción de ALTA. En
 *   /suscripcion aparece, debajo de los planes, SOLO para la cuenta que se
 *   creó y no llegó a pagar (el taller no tiene ninguna suscripción). No sale
 *   con una suscripción vencida, cancelada o con cobro fallido, ni en el Plan
 *   Starter, ni con suscripción activa. En esa vista las cajas llevan contorno
 *   amarillo oscuro. Las cajas de plan usan los colores de /planes.
 *
 *   Cómo se prueba: se entra con UNA cuenta real del ambiente y se SIMULA lo
 *   que responde `GET /billing/status/:taller` para cada etapa (no hay forma
 *   barata de tener a la mano una suscripción vencida de verdad). Lo que se
 *   revisa es la pantalla real con ese estado.
 *
 *   Solo el Dueño/Administrador llega a /suscripcion sin acceso; los demás
 *   roles no contratan, así que aquí no aplica la matriz de los 6 roles.
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front y back LOCALES con las ramas.
 *     npx playwright test --project=qa tests/qa/BL-107_club-elite-mi-suscripcion.ui.spec.js
 *   La cuenta sale de ccc-testing/.env.local (BL107_CUENTA_EMAIL y
 *   BL107_CUENTA_PASSWORD; archivo local, en .gitignore) o de las mismas
 *   variables de entorno, que mandan si existen. Sirve cualquier cuenta de
 *   dueño (el estado se simula). Sin cuenta todos los casos se SALTAN: una
 *   corrida así no cuenta como verde.
 *
 * ── ROJO ESPERADO sin el cambio ──────────────────────────────────────────
 *   Caso A falla: /suscripcion no tenía Club Elite. Los demás pasan (no
 *   existía la sección), y quedan como candado para que no se abra de más.
 * ════════════════════════════════════════════════════════════════════════
 */

/** Lee una variable de ccc-testing/.env.local (archivo local, fuera de git) si no viene del entorno. */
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

const DIA = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const base = (extra) => ({
  id: "sub-bl107", plan_name: "premium", max_orders: 70, billing_cycle: 0, cardTrialDays: 7,
  emailVerificationPending: false, adminEmail: EMAIL, ...extra,
});
const conTarjeta = (stripeStatus, hasAccess, status) =>
  base({
    trialType: "card", stripeStatus, hasAccess, status, externalSubscriptionId: "sub_test_bl107",
    nextStep: hasAccess ? "none" : "subscribe", isTrial: false, diasGratisAlContratar: 0,
    current_period_end: iso(Date.now() + (hasAccess ? 20 : -5) * DIA),
    accessUntil: iso(Date.now() + (hasAccess ? 20 : -5) * DIA),
  });
const starter = (diasRestantes) => {
  const fin = Date.now() + diasRestantes * DIA;
  const vigente = diasRestantes > 0;
  return base({
    trialType: "cardless", stripeStatus: null, externalSubscriptionId: null, hasAccess: vigente,
    status: vigente ? 1 : 3, nextStep: "register_card", isTrial: true, autoRenew: false,
    trialEndsAtMs: fin, trialEndsAt: iso(fin), trialDaysLeft: vigente ? diasRestantes : null,
    diasGratisAlContratar: (vigente ? diasRestantes : 0) + 7,
  });
};

/** Etapas que NO deben ver Club Elite. */
const SIN_CLUB_ELITE = [
  { nombre: "suscripción cancelada", data: conTarjeta("canceled", false, 3) },
  { nombre: "suscripción vencida", data: conTarjeta("ended", false, 3) },
  { nombre: "cobro fallido (past_due)", data: conTarjeta("past_due", false, 3) },
  { nombre: "pago incompleto expirado", data: conTarjeta("incomplete_expired", false, 3) },
  { nombre: "Plan Starter vencido", data: starter(-1) },
  { nombre: "Plan Starter vigente (día 5)", data: starter(9) },
  { nombre: "suscripción activa", data: conTarjeta("active", true, 2) },
];

const clubElite = (page) => page.getByTestId("club-elite");
const cajaPlan = (page, key) => page.getByTestId(`plan-card-${key}`);

/** Responde /billing/status con el estado simulado (null = el taller no tiene suscripción). */
async function simularEstado(page, data) {
  await page.route(/\/billing\/status\/[^/?]+/, (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (data === null) {
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ message: "Sin suscripción" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data }) });
  });
}

async function entrarYAbrirSuscripcion(page) {
  await page.goto("/login");
  await page.getByPlaceholder("tucorreo@ejemplo.com").fill(EMAIL);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30000 });
  await page.goto("/suscripcion");
  // El título cambia según la etapa ("Elige tu plan", "Registra tu tarjeta y
  // suma 7 días gratis"…): lo estable son las cajas de plan.
  await expect(cajaPlan(page, "premium")).toBeVisible({ timeout: 30000 });
}

test.describe.configure({ mode: "default" });

test.describe("BL-107 — Club Elite en Mi suscripción solo para la cuenta que nunca pagó @ui", () => {
  test.beforeEach(() => {
    test.skip(!EMAIL || !PASSWORD, "falta la cuenta de prueba: BL107_CUENTA_EMAIL y BL107_CUENTA_PASSWORD en ccc-testing/.env.local o como variables de entorno");
  });

  test("BL-107 A — cuenta creada que nunca pagó: SÍ ve Club Elite, con contorno amarillo y los colores de /planes", async ({ page }, testInfo) => {
    await simularEstado(page, null);
    await entrarYAbrirSuscripcion(page);

    await expect(clubElite(page)).toBeVisible({ timeout: 15000 });
    await expect(clubElite(page).getByRole("heading", { level: 2 })).toContainText("Club Elite");
    const cajas = clubElite(page).locator('[data-testid^="plan-elite-"]:not([data-testid*="ahorro"])');
    expect(await cajas.count(), "una caja por plan").toBeGreaterThanOrEqual(1);
    const botones = clubElite(page).getByRole("button", { name: "Entrar al Club Elite" });
    expect(await botones.count()).toBe(await cajas.count());

    for (let i = 0; i < (await cajas.count()); i++) {
      const caja = cajas.nth(i);
      // Contorno amarillo oscuro de 3 px (solo en esta vista).
      const borde = await caja.evaluate((el) => {
        const s = getComputedStyle(el);
        return { color: s.borderTopColor, ancho: parseFloat(s.borderTopWidth) };
      });
      expect(borde.color, "contorno amarillo oscuro").toBe("rgb(199, 154, 0)");
      expect(borde.ancho).toBeGreaterThanOrEqual(3);
      // Importe mayor que cero, pago anual y aviso de cobro hoy.
      const texto = await caja.innerText();
      expect(texto).toMatch(/\$\d[\d,]*\s*MXN/);
      expect(texto).toMatch(/Pago anual · 12 meses de uso/);
      expect(texto, "aquí se cobra hoy").toMatch(/El cargo se hace hoy/);
      const alto = (await botones.nth(i).boundingBox()).height;
      expect(alto, "botón de al menos 44 px").toBeGreaterThanOrEqual(44);
    }

    // Colores de /planes en las cajas de arriba: Básico azul, Premium naranja, Master verde.
    const colorBoton = (key) =>
      cajaPlan(page, key).getByRole("button").first().evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await colorBoton("basico")).toBe("rgb(29, 78, 216)");
    expect(await colorBoton("premium")).toBe("rgb(194, 65, 12)");
    expect(await colorBoton("master")).toBe("rgb(21, 128, 61)");

    await clubElite(page).scrollIntoViewIfNeeded();
    await testInfo.attach("A-club-elite-sin-pago", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("BL-107 A2 — celular (375 px): Club Elite en una columna y sin desbordar", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 760 });
    await simularEstado(page, null);
    await entrarYAbrirSuscripcion(page);
    await expect(clubElite(page)).toBeVisible({ timeout: 15000 });
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborde, "sin scroll horizontal").toBeLessThanOrEqual(1);
  });

  for (const c of SIN_CLUB_ELITE) {
    test(`BL-107 B — ${c.nombre}: NO ve Club Elite`, async ({ page }, testInfo) => {
      await simularEstado(page, c.data);
      await entrarYAbrirSuscripcion(page);

      await expect(clubElite(page)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Entrar al Club Elite" })).toHaveCount(0);
      expect(await page.locator("main").innerText(), "ni una mención a Club Elite").not.toMatch(/Club Elite/i);
      // Las cajas de plan siguen ahí, con sus colores.
      await expect(cajaPlan(page, "basico")).toBeVisible();
      await testInfo.attach(`B-${c.nombre}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    });
  }
});
