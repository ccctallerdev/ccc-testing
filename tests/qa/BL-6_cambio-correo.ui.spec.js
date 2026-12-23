const { test, expect } = require("@playwright/test");
const { db, auth, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-6 — Cambio de correo con verificación: advertencias, reenvío y
 * «Cambiar correo», con los seis roles @ui
 * (rama feat/bl-6-cambio-correo-front) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué se revisa:
 *   CONFIGURACIÓN (los seis roles)
 *     · correo verificado → sin advertencia; sin verificar → advertencia chica
 *       «Sin verificar» cuyo tooltip dice que el enlace expira en 1 hora y que
 *       no afecta el inicio de sesión (abre con el teclado).
 *     · «Cambiar correo» → queda «Cambio pendiente» con el correo nuevo.
 *     · a 375 px no hay desplazamiento horizontal.
 *   USUARIOS (Dueño y Administrador; los demás no entran)
 *     · advertencia por usuario, botón de correo, «Enviar verificación».
 *   EDITAR CLIENTE (Dueño, Administrador, Asesor y Recepción —que comparte
 *   permisos con Asesor—; Compras y Mecánico no entran)
 *     · sin verificar → advertencia con el correo anterior y «Reenviar correo»;
 *       verificado → campo bloqueado, sin advertencia y sin botón.
 *
 *   Para no depender de qué cuentas estén verificadas en cada ambiente ni
 *   mandar correos, el ESTADO del correo y los envíos se simulan en el
 *   navegador (se intercepta la respuesta del back). Las reglas reales del
 *   back las cubre BL-6_cambio-correo.api.spec.js; el correo real, el guion
 *   PRUEBAS_MANUALES_BL-6.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (front :3000 y back :3001 de las ramas, emuladores, cuentas de rol):
 *     npx playwright test --project=qa tests/qa/BL-6_cambio-correo.ui.spec.js
 *   Contra QA: BASE_URL, API, ID_WORKSHOP y ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   Los seis roles fallan en Configuración: no existe la advertencia ni el
 *   botón «Cambiar correo».
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(API) && process.env.AUTH_REAL !== "1";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (modo === "emulador" ? "taller-prueba" : null);
const S = String(Date.now()).slice(-7);
const BASE = process.env.BL6_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE.split("@");

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

// usuarios = entra a /usuarios (CAN_MANAGE_USERS); clientes = entra a /clientes (CAN_VIEW_CLIENTS).
const ROLES = [
  { nombre: "Dueño", clave: "DUENO", usuarios: true, clientes: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", usuarios: true, clientes: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", usuarios: false, clientes: true, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", usuarios: false, clientes: true, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", usuarios: false, clientes: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", usuarios: false, clientes: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

const CLIENTE = {
  name: `Cliente Aviso BL6 ${S}`,
  email: `${USUARIO}+bl6ui${S}@${DOMINIO}`.toLowerCase(),
  phone: `55${S}7`,
  anterior: `anterior.bl6.${S}@ejemplo.com`,
};
const ctx = { clientId: null, uid: null };

async function entrarComo(page, rol) {
  await page.goto("/login");
  await page.locator("#email").fill(rol.email);
  await page.locator("#password").fill(rol.pass);
  await page.getByRole("button", { name: /iniciar sesi[oó]n/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30000 });
}

/** El tutorial de bienvenida (BL-76) puede abrirse encima: Esc lo cierra. */
async function cerrarTutorial(page) {
  await page.waitForTimeout(1500);
  const popup = page.getByRole("dialog");
  if (await popup.isVisible().catch(() => false)) await page.keyboard.press("Escape");
}

const ok = (data) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ status: 200, descripcion: "ok", data }) });
const NO_SON_ID = new Set(["get-mechanics", "users-client", "password", "me", "lookup", "unassigned", "with-account", "no-token"]);
const ultimo = (url) => new URL(url).pathname.split("/").filter(Boolean).pop();

/** Simula el estado del correo en la lectura del perfil (GET /users/:id). */
async function simularPerfil(page, estado) {
  await page.route(/\/users\/[^/?]+(\?[^/]*)?$/, async (route) => {
    const req = route.request();
    if (req.method() !== "GET" || NO_SON_ID.has(ultimo(req.url()))) return route.fallback();
    const resp = await route.fetch();
    const json = await resp.json().catch(() => null);
    if (!json?.data?.email) return route.fulfill({ response: resp });
    json.data.emailVerified = estado.emailVerified;
    json.data.pendingEmail = estado.pendingEmail ?? null;
    return route.fulfill({ response: resp, json });
  });
}

test.describe.configure({ mode: "default" });

test.beforeAll(async ({ request }) => {
  if (!ID_WORKSHOP) throw new Error('Falta ID_WORKSHOP (taller de refac). Ej.: $env:ID_WORKSHOP="05Pf5VZ7IGCbi6JA8ObU"');
  // Un cliente propio para abrir «Editar cliente» (alta real por el taller).
  const res = await request.post(`${API}/clients/with-account`, {
    headers: await authHeaders(),
    data: { fullName: CLIENTE.name, email: CLIENTE.email, phone: CLIENTE.phone, createdBy: "spec-bl6-ui", idWorkshop: ID_WORKSHOP },
  });
  const json = await res.json().catch(() => null);
  expect(res.status(), `with-account: ${JSON.stringify(json).slice(0, 300)}`).toBe(201);
  ctx.clientId = json.data.client.id;
  ctx.uid = (await auth().getUserByEmail(CLIENTE.email)).uid;
});

test.afterAll(async () => {
  if (ctx.uid) {
    await auth().deleteUser(ctx.uid).catch(() => {});
    await db().collection("users").doc(ctx.uid).delete().catch(() => {});
  }
  if (ctx.clientId) {
    const toks = await db().collection("tokens").where("idClient", "==", ctx.clientId).get().catch(() => null);
    if (toks) for (const t of toks.docs) await t.ref.delete().catch(() => {});
    await db().collection("clients").doc(ctx.clientId).delete().catch(() => {});
  }
});

test.describe("BL-6 — advertencia y cambio de correo, por roles @ui", () => {
  for (const rol of ROLES) {
    test(`BL-6 — ${rol.nombre}`, async ({ page }, testInfo) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(150000);
      const foto = async (nombre) => testInfo.attach(`BL-6-${rol.clave}-${nombre}`, { body: await page.screenshot(), contentType: "image/png" });

      // ─── CONFIGURACIÓN (todos los roles) ────────────────────────────────
      const perfil = { emailVerified: true, pendingEmail: null };
      await simularPerfil(page, perfil);
      await page.route(/\/users\/me\/email-change/, (route) => {
        const nuevo = route.request().postDataJSON()?.email;
        perfil.pendingEmail = nuevo;
        return route.fulfill(ok({ pendingEmail: nuevo, currentEmail: rol.email }));
      });

      await page.setViewportSize({ width: 375, height: 812 });
      await entrarComo(page, rol);
      await cerrarTutorial(page);
      await page.goto("/configuracion");
      const cambiar = page.getByTestId("config-cambiar-correo");
      await expect(cambiar, "todos los roles pueden pedir el cambio de SU correo").toBeVisible({ timeout: 30000 });
      await cerrarTutorial(page);
      const aviso = page.getByTestId("config-aviso-correo");
      await expect(aviso, "correo verificado: sin advertencia").toHaveCount(0);

      // Sin verificar: aparece la advertencia chica, y NO impide estar dentro.
      perfil.emailVerified = false;
      await page.reload();
      await expect(aviso).toBeVisible({ timeout: 30000 });
      await cerrarTutorial(page);
      await expect(aviso).toHaveText(/Sin verificar/);
      await expect(aviso).toHaveAttribute("data-estado", "sin_verificar");
      await expect(page, "sin verificar sigue dentro del sistema").not.toHaveURL(/\/login/);

      // El tooltip abre con el teclado y dice lo que pidió Dev.
      await aviso.focus();
      const texto = page.getByTestId("config-aviso-correo-texto");
      await expect(texto).toBeVisible();
      await expect(texto).toContainText("1 hora");
      await expect(texto).toContainText("no afecta el inicio de sesión");
      const alto = await aviso.evaluate((el) => el.getBoundingClientRect().height);
      expect(alto, "área de toque de 44 px en el celular").toBeGreaterThanOrEqual(44);
      await foto("config-sin-verificar");

      const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(desborde, "sin desplazamiento horizontal a 375 px").toBeLessThanOrEqual(0);

      // Cambiar correo: valida, y al pedirlo queda «Cambio pendiente».
      await cambiar.click();
      const modal = page.getByTestId("cambiar-correo-modal");
      await expect(modal).toBeVisible();
      await expect(modal.getByText(/expira en 1 hora/)).toBeVisible();
      await page.getByTestId("cambiar-correo-nuevo").fill("no-es-correo");
      await page.getByTestId("cambiar-correo-guardar").click();
      await expect(page.getByTestId("cambiar-correo-error")).toContainText(/correo electrónico válido/);
      const nuevo = `nuevo.bl6.${S}@ejemplo.com`;
      await page.getByTestId("cambiar-correo-nuevo").fill(nuevo);
      await page.getByTestId("cambiar-correo-guardar").click();
      await expect(modal).toBeHidden({ timeout: 15000 });
      await expect(aviso).toHaveText(/Cambio pendiente/);
      await aviso.focus();
      await expect(page.getByTestId("config-aviso-correo-texto")).toContainText(nuevo);
      await foto("config-cambio-pendiente");

      // ─── USUARIOS (Dueño y Administrador) ───────────────────────────────
      await page.setViewportSize({ width: 1280, height: 800 });
      const marcados = { sinVerificar: null, pendiente: null };
      await page.route(/\/users\?idWorkshop=/, async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const resp = await route.fetch();
        const json = await resp.json().catch(() => null);
        const lista = json?.data?.users;
        if (!Array.isArray(lista) || lista.length === 0) return route.fulfill({ response: resp });
        lista.forEach((u) => { u.emailVerified = true; u.pendingEmail = null; });
        lista[0].emailVerified = false;
        marcados.sinVerificar = lista[0].id;
        if (lista[1]) { lista[1].pendingEmail = `otro.bl6.${S}@ejemplo.com`; marcados.pendiente = lista[1].id; }
        return route.fulfill({ response: resp, json });
      });
      await page.route(/\/users\/[^/]+\/resend-verification/, (route) =>
        route.fulfill(ok({ kind: "verificacion", pendingEmail: null, currentEmail: "usuario@ejemplo.com" })));

      await page.goto("/usuarios");
      if (rol.usuarios) {
        await expect(page.getByRole("heading", { name: /usuarios y roles/i })).toBeVisible({ timeout: 30000 });
        await expect.poll(() => marcados.sinVerificar, { timeout: 30000 }).toBeTruthy();
        const chip = page.getByTestId(`usuarios-aviso-correo-${marcados.sinVerificar}`);
        await expect(chip).toHaveText(/Sin verificar/);
        await chip.focus();
        await expect(page.getByTestId(`usuarios-aviso-correo-${marcados.sinVerificar}-texto`)).toContainText("no afecta el inicio de sesión");
        if (marcados.pendiente) {
          await expect(page.getByTestId(`usuarios-aviso-correo-${marcados.pendiente}`)).toHaveText(/Cambio pendiente/);
        }
        // Los verificados no llevan advertencia: solo los marcados.
        await expect(page.locator('[data-testid^="usuarios-aviso-correo-"]:not([data-testid$="-texto"])'))
          .toHaveCount(marcados.pendiente ? 2 : 1);

        await page.getByTestId(`usuarios-correo-${marcados.sinVerificar}`).click();
        const m = page.getByTestId("cambiar-correo-modal");
        await expect(m).toBeVisible();
        await expect(page.getByTestId("cambiar-correo-estado")).toContainText(/aún no está verificado/);
        await page.getByTestId("cambiar-correo-reenviar").click();
        await expect(page.getByText("Correo enviado")).toBeVisible({ timeout: 15000 });
        await foto("usuarios");
        await page.keyboard.press("Escape");
      } else {
        await page.waitForTimeout(2500);
        await expect(page.locator('[data-testid^="usuarios-correo-"]'), `${rol.nombre} no administra usuarios`).toHaveCount(0);
      }

      // ─── EDITAR CLIENTE (Dueño, Administrador, Asesor y Recepción) ───────
      const cuentaCliente = { hasAccount: true, emailVerified: false, origin: "taller", pendingEmail: null, previousEmail: CLIENTE.anterior };
      await page.route(/\/clients\/[^/?]+(\?[^/]*)?$/, async (route) => {
        const req = route.request();
        if (req.method() !== "GET" || NO_SON_ID.has(ultimo(req.url()))) return route.fallback();
        const resp = await route.fetch();
        const json = await resp.json().catch(() => null);
        if (!json?.data || json.data.id !== ctx.clientId) return route.fulfill({ response: resp });
        json.data.account = { ...cuentaCliente };
        return route.fulfill({ response: resp, json });
      });
      await page.route(/\/clients\/[^/]+\/resend-email/, (route) =>
        route.fulfill(ok({ sent: true, kind: "activacion", to: CLIENTE.email, account: { ...cuentaCliente } })));

      await page.goto("/clientes");
      if (rol.clientes) {
        const buscar = page.getByPlaceholder(/nombre, email, teléfono/i);
        await expect(buscar).toBeVisible({ timeout: 30000 });
        await buscar.fill(CLIENTE.name);
        await page.getByRole("button", { name: /buscar/i }).click();
        await expect(page.getByText(CLIENTE.name).first()).toBeVisible({ timeout: 20000 });
        await page.getByRole("button", { name: /editar cliente/i }).first().click();
        const correo = page.getByTestId("edit-client-email");
        await expect(correo).toBeVisible({ timeout: 15000 });

        const chipCliente = page.getByTestId("edit-client-aviso-correo");
        await expect(chipCliente).toHaveText(/Sin verificar/);
        await chipCliente.focus();
        const t = page.getByTestId("edit-client-aviso-correo-texto");
        await expect(t).toContainText(`Correo anterior: ${CLIENTE.anterior}`);
        await expect(t).toContainText("1 hora");
        await expect(correo, "sin verificar: el correo se puede editar").not.toHaveAttribute("readonly", "");
        const reenviar = page.getByTestId("edit-client-reenviar");
        await expect(reenviar).toBeVisible();
        await reenviar.click();
        await expect(page.getByText("Correo reenviado")).toBeVisible({ timeout: 15000 });
        await foto("cliente-sin-verificar");

        // Verificado: campo bloqueado, sin advertencia y sin botón.
        cuentaCliente.emailVerified = true;
        cuentaCliente.previousEmail = null;
        await page.reload();
        await expect(buscar).toBeVisible({ timeout: 30000 });
        await buscar.fill(CLIENTE.name);
        await page.getByRole("button", { name: /buscar/i }).click();
        await expect(page.getByText(CLIENTE.name).first()).toBeVisible({ timeout: 20000 });
        await page.getByRole("button", { name: /editar cliente/i }).first().click();
        await expect(page.getByTestId("edit-client-email-help")).toContainText(/ya activó su cuenta/, { timeout: 15000 });
        await expect(page.getByTestId("edit-client-email")).toHaveAttribute("readonly", "");
        await expect(page.getByTestId("edit-client-aviso-correo")).toHaveCount(0);
        await expect(page.getByTestId("edit-client-reenviar")).toHaveCount(0);
        await foto("cliente-verificado");
      } else {
        await page.waitForTimeout(2500);
        await expect(page.getByPlaceholder(/nombre, email, teléfono/i), `${rol.nombre} no entra a Clientes`).toHaveCount(0);
      }
    });
  }
});
