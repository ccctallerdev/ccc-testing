const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { signIn, claimsOf } = require("../../qaAuth");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-76 — Tutorial de bienvenida: popup de 4 pasos y "Manual y tutoriales"
 * en el menú de perfil  @ui
 * (ramas feat/tutorial-bienvenida-front y -api) — escrito NUEVO
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Qué debe pasar:
 *   · Dueño y Administrador: al iniciar sesión se abre el popup
 *     (Bienvenida → Configuración → Usuarios → Inventarios y proveedores).
 *     - Cerrarlo SIN marcar la casilla: no vuelve al recargar, pero sí en el
 *       siguiente inicio de sesión.
 *     - Marcar "No volver a mostrar el tutorial": ya no se abre solo.
 *     - Menú de perfil (avatar) → "Manual y tutoriales" lo reabre, con la
 *       casilla como quedó guardada.
 *   · Asesor, Recepción, Compras y Mecánico: no se les abre y no tienen la
 *     opción en el menú (el tutorial habla de pantallas que no ven).
 *
 *   Los videos de los pasos 2 a 4 todavía no existen: el spec solo exige que
 *   el recuadro de arriba se vea (video o ícono), no que haya video.
 *
 *   El spec enciende el tutorial de cada cuenta por API, y al terminar la DEJA
 *   CON LA CASILLA MARCADA: las cuentas de prueba no deben abrirlo (taparía la
 *   pantalla en los demás specs).
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Emuladores + back local (rama feat/tutorial-bienvenida-api), front local
 *   (rama feat/tutorial-bienvenida-front) con REACT_APP_USE_EMULATORS=true, y
 *   las cuentas de seed_emulator_user.js + seed_roles_emulador.js.
 *   npx playwright test --project=qa tests/qa/BL-76_tutorial-bienvenida.ui.spec.js
 * ════════════════════════════════════════════════════════════════════════
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO", tutorial: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", tutorial: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", tutorial: false, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", tutorial: false, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", tutorial: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", tutorial: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

/** La casilla, leída y escrita por API con la sesión del propio rol. */
async function sesionApi(request, rol) {
  const token = await signIn(rol.email, rol.pass);
  const headers = { Authorization: `Bearer ${token}` };
  const uid = claimsOf(token).user_id;
  return {
    poner: async (valor) => {
      const res = await request.put(`${API}/users/me`, { headers, data: { hideTutorial: valor } });
      expect(res.status(), `PUT /users/me: ${await res.text()}`).toBe(200);
    },
    leer: async () => {
      const res = await request.get(`${API}/users/${uid}`, { headers });
      const json = await res.json();
      return (json?.data ?? json)?.hideTutorial;
    },
  };
}

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/\/suscripcion/, { timeout: 5000 });
  await expect(avatar(page)).toBeVisible({ timeout: 30000 });
}

const avatar = (page) => page.locator('button[aria-haspopup="menu"]');
const popup = (page) => page.getByRole("dialog");
const titulo = (page, texto) => popup(page).getByRole("heading", { name: texto });
const casilla = (page) => popup(page).getByRole("checkbox", { name: "No volver a mostrar el tutorial" });
const boton = (page, nombre) => popup(page).getByRole("button", { name: nombre, exact: true });
const opcionMenu = (page) => page.getByRole("menuitem", { name: "Manual y tutoriales" });

/** El tutorial se abre al cargar el perfil: se le da tiempo antes de afirmar que NO salió. */
async function esperarQueNoSeAbra(page) {
  await page.waitForTimeout(2500);
  await expect(popup(page)).toHaveCount(0);
}

test.describe.configure({ mode: "default" });

test.describe("BL-76 — Tutorial de bienvenida, por roles @ui", () => {
  for (const rol of ROLES) {
    test(`BL-76 — ${rol.nombre}`, async ({ page, browser, request }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(180000);
      const foto = async (pagina, nombre) =>
        testInfo.attach(nombre, { body: await pagina.screenshot(), contentType: "image/png" });

      const api = await sesionApi(request, rol);
      await api.poner(false); // cuenta "nueva": sin la casilla marcada
      const contextos = [];
      const otraSesion = async () => {
        const ctx = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
        contextos.push(ctx);
        const p = await ctx.newPage();
        await entrarComo(p, rol);
        return p;
      };

      try {
        await entrarComo(page, rol);

        if (!rol.tutorial) {
          // ── Roles sin tutorial: ni popup ni opción en el menú ──
          await esperarQueNoSeAbra(page);
          await avatar(page).click();
          await expect(page.getByRole("menuitem", { name: /cerrar sesi[oó]n/i })).toBeVisible();
          await expect(opcionMenu(page)).toHaveCount(0);
          await foto(page, `${rol.clave}-sin-tutorial`);
          return;
        }

        // ── 1. Se abre solo, en la bienvenida ──
        await expect(titulo(page, "¡Bienvenido a Control Central Car!")).toBeVisible({ timeout: 15000 });
        await expect(casilla(page)).toHaveCount(0); // el paso 1 no trae casilla
        await expect(boton(page, "Anterior")).toHaveCount(0);
        await expect(boton(page, "Cerrar")).toBeVisible();
        await foto(page, `${rol.clave}-1-bienvenida`);

        // ── 2. Los pasos, con su recuadro de video (BL-60, 23-dic-2026: se agregó «Academy» al final) ──
        for (const paso of ["Configuración", "Usuarios", "Inventarios y proveedores", "Academy"]) {
          await boton(page, "Siguiente").click();
          await expect(titulo(page, paso)).toBeVisible();
          await expect(popup(page).getByTestId("tutorial-media")).toBeVisible();
          await expect(casilla(page)).toBeVisible();
          await expect(casilla(page)).not.toBeChecked();
          await foto(page, `${rol.clave}-2-${paso}`);
        }
        await expect(boton(page, "Siguiente")).toHaveCount(0);
        await expect(boton(page, "Cerrar")).toHaveCount(0);
        await expect(popup(page).getByRole("link", { name: /Abrir el manual/ })).toHaveAttribute("href", "/manual.pdf");
        await boton(page, "Anterior").click();
        await expect(titulo(page, "Inventarios y proveedores")).toBeVisible();
        await boton(page, "Siguiente").click();

        // ── 3. Cerrar SIN marcar la casilla ──
        await boton(page, "¡Allá vamos!").click();
        await expect(popup(page)).toHaveCount(0);
        expect(await api.leer(), "sin casilla no se guarda nada").toBe(false);
        // …no vuelve al recargar (misma sesión)
        await page.reload();
        await expect(avatar(page)).toBeVisible({ timeout: 30000 });
        await esperarQueNoSeAbra(page);

        // ── 4. …pero sí en el siguiente inicio de sesión. Ahí se marca la casilla ──
        const segunda = await otraSesion();
        await expect(titulo(segunda, "¡Bienvenido a Control Central Car!")).toBeVisible({ timeout: 15000 });
        await boton(segunda, "Siguiente").click();
        await casilla(segunda).check();
        await foto(segunda, `${rol.clave}-4-casilla-marcada`);
        await boton(segunda, "Cerrar").click();
        await expect(popup(segunda)).toHaveCount(0);
        await expect.poll(() => api.leer(), { timeout: 10000 }).toBe(true);

        // ── 5. Con la casilla guardada ya no se abre solo ──
        const tercera = await otraSesion();
        await esperarQueNoSeAbra(tercera);

        // ── 6. Menú de perfil → "Manual y tutoriales" lo reabre ──
        await avatar(tercera).click();
        await expect(opcionMenu(tercera)).toBeVisible();
        await foto(tercera, `${rol.clave}-6-menu-perfil`);
        await opcionMenu(tercera).click();
        await expect(titulo(tercera, "¡Bienvenido a Control Central Car!")).toBeVisible();
        await boton(tercera, "Siguiente").click();
        await expect(casilla(tercera)).toBeChecked(); // sale como quedó guardada

        // ── 7. Esc cierra y no cambia lo guardado ──
        await tercera.keyboard.press("Escape");
        await expect(popup(tercera)).toHaveCount(0);
        expect(await api.leer()).toBe(true);

        // ── 8. Desmarcarla desde el menú la apaga de nuevo ──
        await avatar(tercera).click();
        await opcionMenu(tercera).click();
        await boton(tercera, "Siguiente").click();
        await casilla(tercera).uncheck();
        await boton(tercera, "Cerrar").click();
        await expect.poll(() => api.leer(), { timeout: 10000 }).toBe(false);
        // Detalle hallado en las manuales (10-dic): al desmarcarla en un
        // tutorial abierto a mano, el popup se cerraba y volvía a abrirse en
        // el paso 1. Debe quedarse cerrado…
        await esperarQueNoSeAbra(tercera);

        // ── 9. …también saliendo por "¡Allá vamos!" (el camino del reporte) ──
        await api.poner(true);
        const cuarta = await otraSesion();
        await esperarQueNoSeAbra(cuarta);
        await avatar(cuarta).click();
        await opcionMenu(cuarta).click();
        for (let i = 0; i < 4; i++) await boton(cuarta, "Siguiente").click();
        await casilla(cuarta).uncheck();
        await boton(cuarta, "¡Allá vamos!").click();
        await expect.poll(() => api.leer(), { timeout: 10000 }).toBe(false);
        await esperarQueNoSeAbra(cuarta);
        // …y en el siguiente inicio de sesión sí vuelve a abrirse solo.
        const quinta = await otraSesion();
        await expect(titulo(quinta, "¡Bienvenido a Control Central Car!")).toBeVisible({ timeout: 15000 });
      } finally {
        for (const ctx of contextos) await ctx.close();
        await api.poner(true); // las cuentas de prueba se quedan SIN tutorial
      }
    });
  }

  test("BL-76 — en celular (375 px) el popup cabe y los botones se alcanzan", async ({ browser, request }, testInfo) => {
    const rol = ROLES[0];
    test.skip(!rol.email || !rol.pass, "Sin credenciales del Dueño");
    test.setTimeout(120000);
    const api = await sesionApi(request, rol);
    await api.poner(false);
    const ctx = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: { width: 375, height: 667 },
    });
    try {
      const page = await ctx.newPage();
      await entrarComo(page, rol);
      await expect(titulo(page, "¡Bienvenido a Control Central Car!")).toBeVisible({ timeout: 15000 });
      await boton(page, "Siguiente").click();
      await expect(titulo(page, "Configuración")).toBeVisible();
      // Nada se sale de la pantalla a lo ancho.
      const desborde = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(desborde, "sin scroll horizontal").toBeLessThanOrEqual(0);
      // Casilla y botones a la vista y de al menos 44 px de alto.
      for (const control of [boton(page, "Anterior"), boton(page, "Siguiente"), boton(page, "Cerrar")]) {
        await expect(control).toBeInViewport();
        expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
      }
      await expect(casilla(page)).toBeInViewport();
      await testInfo.attach("celular-configuracion", { body: await page.screenshot(), contentType: "image/png" });
      await boton(page, "Cerrar").click();
      await expect(popup(page)).toHaveCount(0);
    } finally {
      await ctx.close();
      await api.poner(true);
    }
  });
});
