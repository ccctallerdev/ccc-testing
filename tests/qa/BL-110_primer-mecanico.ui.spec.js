const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-110 — Primer uso guiado: crear el primer mecánico antes de la primera
 * entrada, con los seis roles @ui
 * (rama feat/bl-110-tutorial-primer-mecanico-front) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Decisiones de Dev (24-dic-2026): «primera vez» = el taller tiene 0
 *   mecánicos; solo se guía y se detiene a Dueño y Administrador; la entrada
 *   se detiene al INICIAR; el tutorial no se vuelve obligatorio.
 *
 *   Qué se revisa, por rol (a 375 px), con el taller SIN mecánicos:
 *     Dueño y Administrador
 *       P1 · «Buscar cliente o vehículo» y «Cliente y vehículo nuevo» muestran
 *            el aviso en vez del formulario; no se sale de la pantalla.
 *       P2 · «Crear mi primer mecánico» lleva a Usuarios con el alta abierta,
 *            el título de la guía y el rol Mecánico ya elegido; al cerrar, la
 *            dirección queda limpia y recargar no la reabre.
 *            El alta dice que el teléfono es obligatorio y no deja crear sin él.
 *       P3 · tutorial: el paso «Usuarios» avisa, el botón final lleva a crear
 *            el mecánico y «Cerrar» sigue disponible.
 *     Asesor y Recepción (registran entradas, no crean usuarios)
 *       P4 · NO se les bloquea: ven el formulario como hoy.
 *     Compras y Mecánico (no registran entradas)
 *       P5 · no ven el aviso (su rebote de permisos no cambia).
 *   Y con el Dueño:
 *     G1 · con al menos un mecánico no hay aviso (con uno basta).
 *     G2 · si la consulta falla (500), no se bloquea.
 *     G3 · `/usuarios?nuevo=mecanico` con mecánicos ya dados de alta abre un
 *          alta normal, sin el texto de «primer mecánico».
 *
 *   Cómo se simula «sin mecánicos» sin tocar los datos: se sustituye
 *   GET /users/get-mechanics (el servidor responde 404 cuando no hay ninguno)
 *   y, para la pantalla de Usuarios, se quitan los mecánicos de la respuesta
 *   real de la lista. No se crea ni se borra nada.
 *
 *   No hay spec de API: el ticket no cambia el servidor.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (front :3000 de la rama, back :3001, emuladores con las cuentas de rol):
 *     npx playwright test --project=qa tests/qa/BL-110_primer-mecanico.ui.spec.js
 *   Contra QA: BASE_URL, API y ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   P1, P2 y P3 de Dueño y Administrador, y G3. P4, P5, G1 y G2 pasan igual:
 *   son la red para no bloquear a quien no se debe.
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(API) && process.env.AUTH_REAL !== "1";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});
const ROLES = [
  { nombre: "Dueño", clave: "DUENO", tipo: "gestiona",
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", tipo: "gestiona", ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", tipo: "registra", ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", tipo: "registra", ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", tipo: "ajeno", ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", tipo: "ajeno", ...cuenta("MECANICO", "mecanico@ccc.test") },
];
const DUENO = ROLES[0];
const RUTAS_DE_INICIO = ["/elegir-vehiculo", "/crear-cliente-vehiculo"];

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
}
const tutorial = (page) => page.getByRole("dialog").filter({ hasText: /No volver a mostrar|Bienvenido a Control Central Car/ });
/** El tutorial de bienvenida (BL-76) puede abrirse encima al entrar: Esc lo cierra. */
async function cerrarTutorial(page) {
  await page.waitForTimeout(1500);
  if (await tutorial(page).isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await expect(tutorial(page)).toHaveCount(0);
}

// El front (:3000) llama al API en otro origen (:3001): la respuesta sustituida
// lleva sus cabeceras de CORS para que el navegador la entregue.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const json = (status, cuerpo) => ({ status, contentType: "application/json", headers: CORS, body: JSON.stringify(cuerpo) });

/** GET /users/get-mechanics sustituido. modo: "ninguno" | "uno" | "falla". Devuelve contador. */
async function mecanicos(page, modo) {
  const cuenta = { llamadas: 0 };
  await page.route(/\/users\/get-mechanics/, (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    cuenta.llamadas += 1;
    if (modo === "ninguno") {
      return route.fulfill(json(404, { status: 404, descripcion: "Usuario no encontrado", errors: [{ message: "Usuario no encontrado" }] }));
    }
    if (modo === "falla") return route.fulfill(json(500, { status: 500, descripcion: "Error" }));
    return route.fulfill(json(200, {
      status: 200, descripcion: "Usuario obtenido",
      data: { users: [{ id: "mec-bl110", userFullName: "Mecánico de prueba", isActive: true, hoursPerDay: null }] },
    }));
  });
  return cuenta;
}

/** Quita los mecánicos de la respuesta REAL de la lista de usuarios (no cambia datos). */
async function listaSinMecanicos(page) {
  const sinMecanicos = (nodo) => {
    if (Array.isArray(nodo)) {
      return nodo
        .filter((u) => !(u && typeof u === "object" && String(u.rol || "").toUpperCase() === "MECANICO"))
        .map(sinMecanicos);
    }
    if (nodo && typeof nodo === "object") {
      return Object.fromEntries(Object.entries(nodo).map(([k, v]) => [k, sinMecanicos(v)]));
    }
    return nodo;
  };
  await page.route(/\/users\?idWorkshop=/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const real = await route.fetch();
    let cuerpo;
    try { cuerpo = await real.json(); } catch { return route.fulfill({ response: real }); }
    return route.fulfill({ response: real, json: sinMecanicos(cuerpo) });
  });
}

const aviso = (page) => page.getByTestId("aviso-primer-mecanico");
const sinDesborde = async (page) => {
  const d = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(d, "sin desplazamiento horizontal").toBeLessThanOrEqual(0);
};
const altaAbierta = (page) => page.locator(".ant-modal").filter({ hasText: /Confirmar contraseña/ });

test.describe("BL-110 — taller sin mecánicos, por roles @ui", () => {
  test.describe.configure({ mode: "default" });
  test.use({ viewport: { width: 375, height: 812 } });

  for (const rol of ROLES.filter((r) => r.tipo === "gestiona")) {
    test(`${rol.nombre} · P1 al iniciar una entrada ve el aviso, no el formulario`, async ({ page }) => {
      test.skip(!rol.email || !rol.pass, `faltan ROL_${rol.clave}_EMAIL / ROL_${rol.clave}_PASS`);
      await mecanicos(page, "ninguno");
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      for (const ruta of RUTAS_DE_INICIO) {
        await page.goto(ruta);
        await expect(aviso(page), `${ruta}: aviso en vez del formulario`).toBeVisible({ timeout: 20000 });
        await expect(page.getByRole("heading", { level: 1, name: /registra a un mec[aá]nico/i })).toBeVisible();
        await expect(page.getByRole("heading", { name: /Buscar cliente o veh[ií]culo/i })).toHaveCount(0);
        await expect(page.locator("#selectMec")).toHaveCount(0);
        for (const id of ["btn-crear-primer-mecanico", "btn-volver-entradas"]) {
          const caja = await page.getByTestId(id).boundingBox();
          expect(caja.height, `${id} mide al menos 44 px`).toBeGreaterThanOrEqual(44);
        }
        await sinDesborde(page);
      }
      await page.getByTestId("btn-volver-entradas").click();
      await expect(page).toHaveURL(/\/registro$/);
    });

    test(`${rol.nombre} · P2 «Crear mi primer mecánico» abre el alta guiada en Usuarios`, async ({ page }) => {
      test.skip(!rol.email || !rol.pass, `faltan ROL_${rol.clave}_EMAIL / ROL_${rol.clave}_PASS`);
      await mecanicos(page, "ninguno");
      await listaSinMecanicos(page);
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      await page.goto("/elegir-vehiculo");
      await page.getByTestId("btn-crear-primer-mecanico").click();
      await expect(page).toHaveURL(/\/usuarios\?nuevo=mecanico/);
      await expect(altaAbierta(page), "el alta se abre sola").toBeVisible({ timeout: 20000 });
      await expect(page.getByTestId("guia-primer-mecanico")).toBeVisible();
      await expect(altaAbierta(page)).toContainText("Registra a tu primer mecánico");
      await expect(altaAbierta(page).locator("select")).toHaveValue("MECANICO");
      // Hallazgo de la prueba manual: el servidor exige el teléfono en el alta y
      // el formulario dejaba enviar sin él («Error de validación», sin decir qué).
      await expect(page.getByTestId("alta-falta-telefono")).toHaveText("Obligatorio: 10 dígitos.");
      await expect(altaAbierta(page).getByRole("button", { name: "Crear usuario" })).toBeDisabled();
      await sinDesborde(page);

      // Cerrar limpia la dirección; recargar no reabre el alta. No se crea nada.
      await altaAbierta(page).getByRole("button", { name: /cancelar/i }).click();
      await expect(altaAbierta(page)).toHaveCount(0);
      await expect(page).toHaveURL(/\/usuarios$/);
      await page.reload();
      await expect(page.getByRole("heading", { name: /Usuarios y Roles/i })).toBeVisible({ timeout: 20000 });
      await expect(altaAbierta(page)).toHaveCount(0);
    });

    test(`${rol.nombre} · P3 el tutorial avisa y su botón final lleva a crear el mecánico`, async ({ page }) => {
      test.skip(!rol.email || !rol.pass, `faltan ROL_${rol.clave}_EMAIL / ROL_${rol.clave}_PASS`);
      await mecanicos(page, "ninguno");
      await entrarComo(page, rol);
      // Se abre solo o, si la cuenta marcó «No volver a mostrar», desde el menú de perfil.
      await page.waitForTimeout(1500);
      if (!(await tutorial(page).isVisible().catch(() => false))) {
        await page.locator('button[aria-haspopup="menu"]').click();
        await page.getByRole("menuitem", { name: "Manual y tutoriales" }).click();
      }
      await expect(tutorial(page)).toBeVisible({ timeout: 20000 });
      const siguiente = () => tutorial(page).getByRole("button", { name: "Siguiente" });
      await siguiente().click(); // Configuración
      await siguiente().click(); // Usuarios
      await expect(page.getByTestId("tutorial-sin-mecanicos")).toBeVisible({ timeout: 15000 });
      await expect(tutorial(page).getByRole("button", { name: "Cerrar" })).toBeVisible();
      while (await siguiente().isVisible().catch(() => false)) await siguiente().click();
      await expect(tutorial(page).getByRole("button", { name: "¡Allá vamos!" })).toHaveCount(0);
      await expect(tutorial(page).getByRole("button", { name: "Cerrar" }), "no es obligatorio").toBeVisible();
      await sinDesborde(page);
      await page.getByTestId("tutorial-crear-mecanico").click();
      await expect(page).toHaveURL(/\/usuarios\?nuevo=mecanico/);
      await expect(tutorial(page)).toHaveCount(0);
      await expect(altaAbierta(page)).toBeVisible({ timeout: 20000 });
    });
  }

  for (const rol of ROLES.filter((r) => r.tipo === "registra")) {
    test(`${rol.nombre} · P4 NO se le bloquea: ve el formulario`, async ({ page }) => {
      test.skip(!rol.email || !rol.pass, `faltan ROL_${rol.clave}_EMAIL / ROL_${rol.clave}_PASS`);
      const cuenta = await mecanicos(page, "ninguno");
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      await page.goto("/elegir-vehiculo");
      await expect(page.getByRole("heading", { name: /Buscar cliente o veh[ií]culo/i })).toBeVisible({ timeout: 20000 });
      await expect(aviso(page)).toHaveCount(0);
      expect(cuenta.llamadas, "quien no crea usuarios ni siquiera consulta").toBe(0);
    });
  }

  for (const rol of ROLES.filter((r) => r.tipo === "ajeno")) {
    test(`${rol.nombre} · P5 no ve el aviso (no registra entradas)`, async ({ page }) => {
      test.skip(!rol.email || !rol.pass, `faltan ROL_${rol.clave}_EMAIL / ROL_${rol.clave}_PASS`);
      await mecanicos(page, "ninguno");
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      await page.goto("/elegir-vehiculo");
      await page.waitForTimeout(2500);
      await expect(aviso(page)).toHaveCount(0);
      await expect(page, "sigue rebotando por permisos").not.toHaveURL(/\/elegir-vehiculo/);
    });
  }
});

test.describe("BL-110 — guardas, con el Dueño @ui", () => {
  test.describe.configure({ mode: "default" });
  test.use({ viewport: { width: 375, height: 812 } });
  test.beforeEach(() => {
    test.skip(!DUENO.email || !DUENO.pass, "faltan ROL_DUENO_EMAIL / ROL_DUENO_PASS");
  });

  test("G1 · con al menos un mecánico no hay aviso", async ({ page }) => {
    await mecanicos(page, "uno");
    await entrarComo(page, DUENO);
    await cerrarTutorial(page);
    await page.goto("/elegir-vehiculo");
    await expect(page.getByRole("heading", { name: /Buscar cliente o veh[ií]culo/i })).toBeVisible({ timeout: 20000 });
    await expect(aviso(page)).toHaveCount(0);
  });

  test("G2 · si la consulta falla, no se bloquea", async ({ page }) => {
    await mecanicos(page, "falla");
    await entrarComo(page, DUENO);
    await cerrarTutorial(page);
    await page.goto("/elegir-vehiculo");
    await expect(page.getByRole("heading", { name: /Buscar cliente o veh[ií]culo/i })).toBeVisible({ timeout: 20000 });
    await expect(aviso(page)).toHaveCount(0);
  });

  test("G3 · /usuarios?nuevo=mecanico con mecánicos ya dados de alta: alta normal", async ({ page }) => {
    await entrarComo(page, DUENO);
    await cerrarTutorial(page);
    await page.goto("/usuarios?nuevo=mecanico");
    await expect(altaAbierta(page)).toBeVisible({ timeout: 20000 });
    // Necesita que el taller de la cuenta tenga un mecánico (las semillas lo traen).
    const hayMecanico = await page.locator("td", { hasText: /^\s*Mec[aá]nico\s*$/ }).count();
    test.skip(hayMecanico === 0, "el taller de esta cuenta no tiene mecánicos: G3 no aplica");
    await expect(page.getByTestId("guia-primer-mecanico")).toHaveCount(0);
    await expect(altaAbierta(page)).toContainText("Nuevo usuario");
  });
});
