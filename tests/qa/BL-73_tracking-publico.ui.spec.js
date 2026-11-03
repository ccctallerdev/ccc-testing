const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BL-73 — Tracking de campaña (GA4 + píxel Meta) solo en el sitio público @ui
 * (ramas feat/tracking-landing-front / -api) — escrito NUEVO
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   Qué valida:
 *   1. SIN IDs (como corre QA y local por defecto) no se carga ningún script de
 *      Google/Meta en ninguna ruta.
 *   2. CON IDs de prueba, en rutas públicas se cargan gtag.js y fbevents.js
 *      (interceptados: no salen a internet) y cada cambio de ruta emite un
 *      page_view (GA4) y un PageView (Meta).
 *   3. CON IDs, en /login y dentro de la app NO se emite nada.
 *   4. El origen de campaña (utm_*, fbclid) se captura al entrar y queda en
 *      sessionStorage; navegar sin UTMs no lo pisa.
 *   5. El alta en /registro-taller manda `origen` al backend y dispara sign_up
 *      con lead_id (el backend se simula: no crea talleres de verdad).
 *
 *   Sitio PÚBLICO: sin sesión ni roles. Los casos 2–5 fuerzan los IDs con
 *   variables de entorno del FRONT, así que hay que arrancar el front con ellas:
 *
 * ── CÓMO CORRERLO (PowerShell) ─────────────────────────────────────────────
 *   Terminal 1, en ccc-frontend (rama), front local CON IDs DE PRUEBA:
 *     $env:REACT_APP_GA4_ID = "G-TESTBL73"
 *     $env:REACT_APP_META_PIXEL_ID = "111111111111111"
 *     npm start
 *   Terminal 2, en ccc-testing:
 *     $env:BASE_URL = "http://localhost:3000"
 *     $env:TRACKING_IDS_DE_PRUEBA = "1"
 *     npx playwright test --project=qa tests/qa/BL-73_tracking-publico.ui.spec.js
 *   Sin TRACKING_IDS_DE_PRUEBA solo corre el caso 1 (front sin IDs, como QA).
 *
 * ── ROJO ESPERADO sin el fix ──────────────────────────────────────────────
 *   Caso 1 pasa (no había nada). Casos 2–5: no se carga ningún script, no hay
 *   dataLayer ni fbq, no se captura origen y el alta no manda `origen`.
 */

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const CON_IDS = process.env.TRACKING_IDS_DE_PRUEBA === "1";
const GA = "G-TESTBL73";

/** Intercepta los scripts de Google/Meta: nunca salen a internet y quedan contados. */
async function interceptar(page) {
  const cargas = { ga: 0, meta: 0 };
  await page.route(/googletagmanager\.com\/gtag\/js/, (route) => {
    cargas.ga++;
    // stub mínimo de gtag.js: solo deja que la cola siga en dataLayer
    route.fulfill({ status: 200, contentType: "application/javascript", body: "window.__gtagStub=true;" });
  });
  await page.route(/connect\.facebook\.net\/.*fbevents\.js/, (route) => {
    cargas.meta++;
    route.fulfill({ status: 200, contentType: "application/javascript", body: "window.__fbqStub=true;" });
  });
  return cargas;
}

const leerEstado = (page) =>
  page.evaluate(() => {
    const dl = (window.dataLayer || []).map((a) => (a && a.event ? a : Array.from(a)));
    const fbq = window.fbq && window.fbq.queue ? window.fbq.queue.map((q) => Array.from(q)) : null;
    return {
      gtag: typeof window.gtag,
      fbq: typeof window.fbq,
      pageViews: dl.filter((a) => Array.isArray(a) && a[0] === "event" && a[1] === "page_view").map((a) => a[2].page_path),
      fbPageViews: fbq ? fbq.filter((q) => q[0] === "track" && q[1] === "PageView").length : 0,
      eventos: dl.filter((a) => Array.isArray(a) && a[0] === "event" && a[1] !== "page_view").map((a) => [a[1], a[2]]),
      fbEventos: fbq ? fbq.filter((q) => q[0] === "track" && q[1] !== "PageView").map((q) => [q[1], q[2]]) : [],
      origen: JSON.parse(window.sessionStorage.getItem("ccc-origen") || "null"),
      scripts: [...document.querySelectorAll("script[data-ccc-tracking]")].map((s) => s.dataset.cccTracking),
    };
  });

test("caso 1 — sin IDs no se carga ningún script de Google/Meta en ninguna ruta", async ({ page }) => {
  test.skip(CON_IDS, "el front está arrancado CON IDs de prueba");
  const cargas = await interceptar(page);
  for (const r of ["/", "/planes", "/registro-taller", "/login"]) {
    await page.goto(BASE + r, { waitUntil: "networkidle" });
    const e = await leerEstado(page);
    expect(e.scripts, r).toEqual([]);
    expect(e.gtag, r).toBe("undefined");
    expect(e.fbq, r).toBe("undefined");
  }
  expect(cargas.ga + cargas.meta).toBe(0);
  // el origen SÍ se captura aunque no haya IDs
  await page.goto(BASE + "/transformar?utm_source=meta&utm_campaign=reto14", { waitUntil: "networkidle" });
  const e = await leerEstado(page);
  expect(e.origen).toMatchObject({ utm_source: "meta", utm_campaign: "reto14", landing: "/transformar" });
});

test.describe("con IDs de prueba", () => {
  test.skip(!CON_IDS, "arranca el front con REACT_APP_GA4_ID / REACT_APP_META_PIXEL_ID y pon TRACKING_IDS_DE_PRUEBA=1");

  test("caso 2 — rutas públicas: scripts cargados una vez y page_view/PageView por ruta", async ({ page }) => {
    const cargas = await interceptar(page);
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    let e = await leerEstado(page);
    expect(e.scripts.sort()).toEqual(["ga4", "meta"]);
    expect(e.pageViews).toEqual(["/"]);
    expect(e.fbPageViews).toBe(1);
    // config de GA4 sin page_view automático (evita duplicados en la SPA)
    const config = await page.evaluate(() => (window.dataLayer || []).map((a) => Array.from(a)).find((a) => a[0] === "config"));
    expect(config[1]).toBe(GA);
    expect(config[2]).toEqual({ send_page_view: false });

    // navegación interna por el menú: un page_view más por ruta, sin recargar scripts
    await page.getByRole("link", { name: "Planes", exact: true }).first().click();
    await page.waitForURL(/\/planes$/);
    await page.getByRole("link", { name: "Academy", exact: true }).first().click();
    await page.waitForURL(/\/academy$/);
    // el page_view sale en el efecto de React, un instante después del cambio de URL
    await expect.poll(async () => (await leerEstado(page)).pageViews.length, { timeout: 5_000 }).toBe(3);
    e = await leerEstado(page);
    expect(e.pageViews).toEqual(["/", "/planes", "/academy"]);
    expect(e.fbPageViews).toBe(3);
    expect(cargas.ga).toBe(1);
    expect(cargas.meta).toBe(1);
  });

  test("caso 3 — /login y rutas de la app no emiten nada", async ({ page }) => {
    await interceptar(page);
    await page.goto(BASE + "/login", { waitUntil: "networkidle" });
    let e = await leerEstado(page);
    expect(e.scripts).toEqual([]);
    expect(e.pageViews).toEqual([]);
    // una ruta de la app sin sesión rebota a /login: tampoco mide
    await page.goto(BASE + "/clientes", { waitUntil: "networkidle" });
    e = await leerEstado(page);
    expect(e.pageViews).toEqual([]);
    expect(e.fbPageViews).toBe(0);
  });

  test("caso 4 — el origen se captura al entrar y no se pisa al navegar sin UTMs", async ({ page }) => {
    await interceptar(page);
    await page.goto(BASE + "/dirigir?utm_source=google&utm_medium=cpc&gclid=G-123", { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "Planes", exact: true }).first().click();
    await page.waitForURL(/\/planes$/);
    const e = await leerEstado(page);
    expect(e.origen).toMatchObject({ utm_source: "google", utm_medium: "cpc", gclid: "G-123", landing: "/dirigir" });
    // la nueva campaña sí reemplaza
    await page.goto(BASE + "/?utm_source=meta&utm_campaign=b", { waitUntil: "networkidle" });
    expect((await leerEstado(page)).origen.utm_source).toBe("meta");
  });

  test("caso 5 — el alta manda `origen` y dispara sign_up con lead_id (backend simulado)", async ({ page }) => {
    await interceptar(page);
    let cuerpo = null;
    await page.route(/\/billing\/signup-trial$/, (route) => {
      cuerpo = route.request().postDataJSON();
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ data: { idWorkshop: "taller-bl73", planKey: cuerpo.planKey, billingCycle: 0, trialDays: 14, cardTrialDays: 7, trialEndsAt: new Date().toISOString(), leadId: "lead-bl73-uuid" } }),
      });
    });
    // El auto-login de Firebase va a fallar (cuenta inexistente): la página lo
    // maneja mandando a /login, y el evento ya se emitió antes.
    const S = String(Date.now()).slice(-7);
    await page.goto(BASE + "/registro-taller?utm_source=meta&utm_campaign=reto14&fbclid=FB1", { waitUntil: "networkidle" });

    const llenar = async (name, valor) => page.locator(`[name="${name}"]`).first().fill(valor);
    await llenar("workshopName", "Taller BL-73");
    await llenar("workshopEmail", `taller+bl73${S}@test.com`);
    await llenar("workshopPhone", `55${S}0`);
    await llenar("workshopAddress", "Calle 1, Puebla");
    await llenar("name", "Ruth");
    await llenar("firstSurname", "Solis");
    await llenar("email", `bl73+${S}@test.com`);
    await llenar("phone", `55${S}1`);
    await llenar("password", "secreto123");
    await llenar("confirmPassword", "secreto123");
    await page.locator("form button[type=submit]").first().click();
    await expect.poll(() => cuerpo, { timeout: 15_000 }).not.toBeNull();

    expect(cuerpo.origen).toMatchObject({ utm_source: "meta", utm_campaign: "reto14", fbclid: "FB1", landing: "/registro-taller" });
    // nunca PII en el origen
    expect(cuerpo.origen.email).toBeUndefined();

    await expect.poll(async () => (await leerEstado(page)).eventos.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const e = await leerEstado(page);
    const signUp = e.eventos.find(([n]) => n === "sign_up");
    expect(signUp).toBeTruthy();
    expect(signUp[1]).toMatchObject({ lead_id: "lead-bl73-uuid", plan: cuerpo.planKey, utm_source: "meta", utm_campaign: "reto14" });
    expect(signUp[1].email).toBeUndefined();
    expect(e.fbEventos.some(([n, p]) => n === "CompleteRegistration" && p.lead_id === "lead-bl73-uuid")).toBe(true);
  });
});
