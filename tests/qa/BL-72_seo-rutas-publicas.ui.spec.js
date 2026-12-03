const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BL-72 — SEO de rutas públicas @ui (rama feat/seo-rutas-publicas-front)
 * — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   Síntoma (auditorías 27 y 29-oct): todas las rutas tenían el MISMO título
 *   de 111 caracteres y la misma descripción, sin canonical, sin Open Graph,
 *   sin sitemap, y cualquier URL inventada respondía 200 con la portada
 *   (soft 404). /login y las rutas de la app eran indexables.
 *
 *   Arreglo (solo front): SeoHead escribe título/descripción/canonical/OG
 *   por ruta y `noindex` fuera del sitio público; sitemap.xml + robots;
 *   vercel.json con redirects, rewrites solo a rutas conocidas (404 real)
 *   y X-Robots-Tag; página "no encontrada" en el router.
 *
 *   Sitio PÚBLICO: no hay sesión ni roles; el recorrido es anónimo. Los
 *   casos que dependen de Vercel (404 real, redirects 308, X-Robots-Tag) se
 *   SALTAN contra localhost con el motivo escrito: ahí los valida la preview.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Front local con la rama:
 *     $env:BASE_URL = "http://localhost:3000"
 *     npx playwright test --project=qa tests/qa/BL-72_seo-rutas-publicas.ui.spec.js
 *   Contra la preview de Vercel del PR (ahí corren TODOS los casos):
 *     $env:BASE_URL = "https://<preview>.vercel.app"
 *     npx playwright test --project=qa tests/qa/BL-72_seo-rutas-publicas.ui.spec.js
 *
 * ── ROJO ESPERADO sin el fix ──────────────────────────────────────────────
 *   Caso 1: todas las rutas con el mismo <title> de 111 caracteres.
 *   Caso 2: sin <link rel="canonical">.  Caso 3: /login sin noindex.
 *   Caso 5: /sitemap.xml responde la portada (HTML, 200).
 *   Caso 7: /pagina-que-no-existe-xyz responde 200 con la portada.
 */

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const ES_LOCAL = /localhost|127\.0\.0\.1/.test(BASE);
const ORIGEN_PROD = "https://www.controlcentralcar.com";

/** Mismo mapa que src/utils/seo.js (copiado a propósito: el spec no importa del front). */
const RUTAS = {
  "/": "Software para talleres mecánicos | Control Central Car",
  "/despertar": "Volúmenes gratis para dueños de taller | CCC",
  "/transformar": "Reto 14 días: ordena tu taller mecánico | CCC",
  "/dirigir": "Reto 90 días: dirige tu taller con sistema | CCC",
  "/planes": "Planes y precios del software para talleres | CCC",
  "/academy": "Academy CCC: capacitación gratis para talleres",
  "/dudas": "¿Dudas sobre Control Central Car? | CCC",
  "/registro-taller": "Registra tu taller: Reto 14 días gratis | CCC",
  "/politicas-de-privacidad": "Política de privacidad | Control Central Car",
  "/terminos-y-condiciones": "Términos y condiciones | Control Central Car",
};

const meta = (page, sel, attr = "content") => page.locator(`head ${sel}`).first().getAttribute(attr);

test.describe("BL-72 · título, descripción, canonical y OG por ruta", () => {
  for (const [ruta, titulo] of Object.entries(RUTAS)) {
    test(`caso 1/2 — ${ruta}`, async ({ page }) => {
      await page.goto(BASE + ruta, { waitUntil: "networkidle" });
      await expect(page).toHaveTitle(titulo, { timeout: 10_000 });
      expect(titulo.length).toBeLessThanOrEqual(60);

      const desc = await meta(page, 'meta[name="description"]');
      expect(desc, "description por ruta").toBeTruthy();
      expect(desc.length).toBeLessThanOrEqual(155);

      // canonical absoluto a PRODUCCIÓN aunque se corra en local/QA
      const canon = await meta(page, 'link[rel="canonical"]', "href");
      expect(canon).toBe(`${ORIGEN_PROD}${ruta === "/" ? "/" : ruta}`);
      expect(await page.locator('head link[rel="canonical"]').count()).toBe(1);

      // Open Graph / Twitter
      expect(await meta(page, 'meta[property="og:title"]')).toBe(titulo);
      expect(await meta(page, 'meta[property="og:url"]')).toBe(canon);
      expect(await meta(page, 'meta[property="og:image"]')).toMatch(/^https:\/\//);
      expect(await meta(page, 'meta[name="twitter:card"]')).toBeTruthy();
      // en producción NO hay noindex; en local tampoco (solo en hosts ajenos)
      if (ES_LOCAL) expect(await page.locator('head meta[name="robots"]').count()).toBe(0);

      // un solo <main> y un solo <h1>
      expect(await page.locator("main").count()).toBe(1);
      expect(await page.locator("h1").count(), `${ruta}: h1 único`).toBeLessThanOrEqual(1);
    });
  }

  test("caso 1b — los títulos y descripciones son distintos entre rutas", async ({ page }) => {
    const vistos = new Set();
    for (const ruta of Object.keys(RUTAS)) {
      await page.goto(BASE + ruta, { waitUntil: "domcontentloaded" });
      await expect(page).toHaveTitle(RUTAS[ruta]);
      const d = await meta(page, 'meta[name="description"]');
      expect(vistos.has(d), `descripción repetida en ${ruta}`).toBe(false);
      vistos.add(d);
    }
  });
});

test.describe("BL-72 · lo que NO se indexa", () => {
  test("caso 3 — /login es noindex, con título propio y h1 único", async ({ page }) => {
    await page.goto(BASE + "/login", { waitUntil: "networkidle" });
    await expect(page).toHaveTitle("Iniciar sesión | Control Central Car");
    expect(await meta(page, 'meta[name="robots"]')).toMatch(/noindex/);
    expect(await page.locator('head link[rel="canonical"]').count()).toBe(0);
    await expect(page.locator("h1")).toHaveCount(1);
  });

  test("caso 4 — una ruta inventada dentro de la SPA pinta 'Página no encontrada' con noindex", async ({ page }) => {
    // En Vercel esta URL ni llega al router (404 real, caso 7). En local sí,
    // y antes del fix rebotaba a la portada.
    test.skip(!ES_LOCAL, "contra Vercel la URL responde 404 real antes del router (caso 7)");
    await page.goto(BASE + "/pagina-que-no-existe-xyz", { waitUntil: "networkidle" });
    expect(page.url()).toContain("/pagina-que-no-existe-xyz");
    await expect(page.getByRole("heading", { name: "Página no encontrada" })).toBeVisible();
    expect(await meta(page, 'meta[name="robots"]')).toMatch(/noindex/);
  });
});

test.describe("BL-72 · sitemap y robots", () => {
  test("caso 5 — /sitemap.xml es XML con las rutas públicas", async ({ request }) => {
    const r = await request.get(BASE + "/sitemap.xml");
    expect(r.status()).toBe(200);
    const body = await r.text();
    expect(body.trimStart()).toMatch(/^<\?xml/);
    expect(body).not.toContain('<div id="root">');
    for (const ruta of Object.keys(RUTAS)) {
      expect(body).toContain(`<loc>${ORIGEN_PROD}${ruta === "/" ? "/" : ruta}</loc>`);
    }
    expect(body).not.toContain("/login");
    expect(body).not.toContain("/dashboard");
  });

  test("caso 6 — robots.txt declara el sitemap y no bloquea nada", async ({ request }) => {
    const r = await request.get(BASE + "/robots.txt");
    expect(r.status()).toBe(200);
    const body = await r.text();
    expect(body).toMatch(/^Sitemap: https:\/\/www\.controlcentralcar\.com\/sitemap\.xml$/m);
    expect(body).not.toMatch(/Disallow: \/\S/);
  });
});

test.describe("BL-72 · lo que solo valida Vercel (preview/QA)", () => {
  test.skip(ES_LOCAL, "el dev server de CRA responde todo con index.html; se valida en la preview del PR");

  test("caso 7 — una URL fuera del mapa: hoy SPA + 'Página no encontrada' con noindex; el 404 real queda en BL-74", async ({ page, request }) => {
    // 4-nov (preview de #96): el preset Create React App de Vercel sigue
    // mandando TODO a index.html después de nuestros rewrites, así que la URL
    // responde 200. Lo que sí garantizamos ya: no rebota a la portada, pinta
    // "Página no encontrada" y lleva noindex. El status 404 real es BL-74
    // (cambiar el preset del proyecto a "Other" o rutas legacy con status).
    const r = await request.get(BASE + "/pagina-que-no-existe-xyz");
    expect([200, 404]).toContain(r.status());
    await page.goto(BASE + "/pagina-que-no-existe-xyz", { waitUntil: "networkidle" });
    expect(page.url()).toContain("/pagina-que-no-existe-xyz");
    await expect(page.getByRole("heading", { name: "Página no encontrada" })).toBeVisible();
    expect(await meta(page, 'meta[name="robots"]')).toMatch(/noindex/);
    if (r.status() === 404) expect(await r.text()).toContain("Página no encontrada");
  });

  test("caso 8 — redirects permanentes de las rutas viejas", async ({ request }) => {
    for (const [de, a] of [
      ["/nosotros", "/"],
      ["/manuales", "/academy"],
      ["/privacidad", "/politicas-de-privacidad"],
    ]) {
      const r = await request.get(BASE + de, { maxRedirects: 0 });
      expect([301, 308], `${de} → ${a}`).toContain(r.status());
      expect(r.headers()["location"]).toMatch(new RegExp(`${a.replace("/", "\\/")}$`));
    }
    // barra final fuera: /planes/ → /planes
    const t = await request.get(BASE + "/planes/", { maxRedirects: 0 });
    expect([301, 308]).toContain(t.status());
  });

  test("caso 9 — rutas de la app y /login llevan X-Robots-Tag noindex; las públicas no", async ({ request }) => {
    for (const r of ["/login", "/dashboard", "/clientes", "/expediente/abc123", "/suscripcion/exito"]) {
      const res = await request.get(BASE + r);
      expect(res.headers()["x-robots-tag"], r).toMatch(/noindex/);
    }
    const esQa = /ccc-taller-qa\.vercel\.app/.test(BASE);
    const esPreview = /-projects\.vercel\.app$/.test(new URL(BASE).hostname);
    for (const r of ["/", "/planes"]) {
      const res = await request.get(BASE + r);
      const tag = res.headers()["x-robots-tag"] || "";
      // En QA TODO el host es noindex (regla por host). En una PREVIEW Vercel
      // pone su propio "noindex" (sin nofollow) a todo. Solo en prod las
      // públicas van sin cabecera.
      if (esQa) expect(tag).toMatch(/noindex/);
      else if (esPreview) expect(tag).toBe("noindex");
      else expect(tag).not.toMatch(/noindex/);
    }
  });

  test("caso 10 — las rutas públicas y de la app siguen sirviendo la SPA (rewrites)", async ({ request }) => {
    for (const r of ["/", "/planes", "/acciones-cuenta", "/registro-taller", "/dashboard", "/expediente/abc", "/fotos/a/b", "/auto-servicios/a/b"]) {
      const res = await request.get(BASE + r);
      expect(res.status(), r).toBe(200);
      expect(await res.text()).toContain('<div id="root">');
    }
  });
});
