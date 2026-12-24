const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-114 — Formulario para obtener los recursos gratuitos de la landing:
 * Despertar, Academy pública y la página /recursos, sin sesión y con los
 * seis roles @ui
 * (rama feat/bl-114-recursos-gratuitos-front) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué se revisa:
 *   SIN SESIÓN, a 375 px
 *     D1 · Despertar: los volúmenes 0–2 ya no traen enlaces de descarga;
 *          «Descargar» abre el formulario con el foco dentro; Esc lo cierra y
 *          el foco regresa al botón.
 *     D2 · validación: errores con texto junto al campo, foco al primero,
 *          México preseleccionado y la casilla de novedades sin marcar.
 *     D3 · envío: lo que viaja al servidor y el mensaje «Revisa tu correo».
 *     D4 · demasiados intentos (429): mensaje propio, sin texto técnico.
 *     D5 · teclado: Tab y Shift+Tab se quedan dentro de la ventana.
 *     D6 · audio sin recorte cargado: el botón abre el formulario.
 *     D7 · audio con recorte: suena el fragmento y al terminar abre el formulario.
 *     D8 · teléfono: solo dígitos y con tope al escribir (México 10, otro país 15).
 *     A1 · /academy: gratuitos sin enlaces y con botones que abren el
 *          formulario; los del método siguen con candado.
 *   PÁGINA /recursos
 *     R1 · sin enlace: ofrece el formulario.
 *     R2 · enlace vigente: los tres volúmenes con documento y audio, y el
 *          token desaparece de la barra de direcciones.
 *     R3 · enlace vencido: aviso y formulario para pedir otro.
 *   CON SESIÓN, los seis roles (a 375 px)
 *     · /recursos abre también con sesión (no rebota al sistema).
 *     · Dueño y Administrador: en /mi-academy el volumen 0 sigue abierto y
 *       con archivos. Los otros cuatro siguen sin entrar a /mi-academy.
 *
 *   El envío del formulario y la página /recursos se prueban aquí con el
 *   servidor SUSTITUIDO (page.route): así no sale correo ni se gasta el
 *   límite por IP. El servidor de verdad lo cubre
 *   BL-114_recursos-gratuitos.api.spec.js; el correo real, el guion
 *   PRUEBAS_MANUALES_BL-114.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (front :3000 y back :3001 de las ramas, emuladores con los
 *   volúmenes —node seed_volumenes_emulador.js --apply— y las cuentas de rol):
 *     npx playwright test --project=qa tests/qa/BL-114_recursos-gratuitos.ui.spec.js
 *   Contra QA: BASE_URL, API y ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   Todos los casos sin sesión y los de /recursos (no existen el formulario
 *   ni la página). De los roles, pasan igual los cuatro que no ven Academy.
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(API) && process.env.AUTH_REAL !== "1";
const TOKEN = "A".repeat(43);

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});
const ROLES = [
  { nombre: "Dueño", clave: "DUENO", academy: true,
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", academy: true, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", academy: false, ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", academy: false, ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", academy: false, ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", academy: false, ...cuenta("MECANICO", "mecanico@ccc.test") },
];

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
// El front (:3000) llama al API en otro origen (:3001): la respuesta sustituida
// lleva sus cabeceras de CORS para que el navegador la entregue.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const json = (status, cuerpo) => ({ status, contentType: "application/json", headers: CORS, body: JSON.stringify(cuerpo) });
const ok = (data, status = 200) => json(status, { status, descripcion: "ok", data });
const sinDesborde = async (page) => {
  const d = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(d, "sin desplazamiento horizontal").toBeLessThanOrEqual(0);
};
const focoDentro = (page) => page.evaluate(() => {
  const caja = document.querySelector('[data-testid="modal-recursos"]');
  return Boolean(caja && caja.contains(document.activeElement));
});
const ventana = (page) => page.getByTestId("modal-recursos");
const volDespertar = (page, key) => page.getByTestId(`despertar-vol-${key}`);

/** WAV mudo de ~0.2 s: lo que «suena» en el caso del recorte. */
function wavMudo() {
  const muestras = 1600; // 0.2 s a 8 kHz, 8 bits, mono
  const b = Buffer.alloc(44 + muestras, 128);
  b.write("RIFF", 0); b.writeUInt32LE(36 + muestras, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write("data", 36); b.writeUInt32LE(muestras, 40);
  return b;
}

test.describe.configure({ mode: "default" });

test.describe("BL-114 D — Despertar, sin sesión, a 375 px @ui", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("D1 — sin enlaces de descarga; «Descargar» abre el formulario y Esc regresa el foco", async ({ page }, info) => {
    await page.goto("/despertar");
    await expect(volDespertar(page, "v0"), "salen los volúmenes gratuitos").toBeVisible({ timeout: 30000 });
    for (const key of ["v0", "v1", "v2"]) {
      await expect(volDespertar(page, key).getByRole("link"), `${key} sin enlaces`).toHaveCount(0);
    }
    // Enlaces a un ARCHIVO (Storage, PDF o audio). El pie de página tiene un
    // enlace «Volúmenes» a /#volumenes, que es navegación y no cuenta.
    await expect(
      page.locator('a[href*="firebasestorage"], a[href*="storage.googleapis"], a[href*=".pdf"], a[href*=".mp3"]'),
      "ningún enlace directo a un archivo de volumen",
    ).toHaveCount(0);
    await expect(page.getByText(/Recíbelos en tu correo$/), "ya no existe el formulario opcional anterior").toHaveCount(0);

    const descargar = volDespertar(page, "v0").getByRole("button", { name: /Recibir por correo el documento/ });
    const caja = await descargar.boundingBox();
    expect(caja.height, "botón de 44 px para el dedo").toBeGreaterThanOrEqual(44);
    await descargar.click();
    await expect(ventana(page)).toBeVisible();
    await expect(ventana(page)).toHaveAttribute("aria-modal", "true");
    await expect(page.getByRole("heading", { name: "Recibe los 3 volúmenes gratis en tu correo" })).toBeVisible();
    await expect(page.getByLabel("Tu nombre"), "el foco entra al primer campo").toBeFocused();
    await sinDesborde(page);
    await info.attach("BL-114-D1-formulario", { body: await page.screenshot(), contentType: "image/png" });

    await page.keyboard.press("Escape");
    await expect(ventana(page)).toHaveCount(0);
    await expect(descargar, "el foco regresa al botón que abrió").toBeFocused();
    await sinDesborde(page);
  });

  test("D2 — validación con texto junto al campo; México y casilla sin marcar por omisión", async ({ page }) => {
    await page.goto("/despertar");
    await page.getByTestId("abrir-formulario-recursos").click();
    await expect(page.getByLabel("País")).toHaveValue("MX");
    await expect(page.getByLabel(/Quiero recibir novedades/)).not.toBeChecked();
    await expect(ventana(page).getByRole("link", { name: /aviso de privacidad/i })).toHaveAttribute("href", "/politicas-de-privacidad");

    await page.getByRole("button", { name: "Enviarme el enlace" }).click();
    await expect(ventana(page).getByText("Escribe tu nombre.")).toBeVisible();
    await expect(ventana(page).getByText("Escribe tu correo.")).toBeVisible();
    await expect(page.getByLabel("Tu nombre"), "foco al primer campo con error").toBeFocused();
    await expect(page.getByLabel("Tu nombre")).toHaveAttribute("aria-invalid", "true");

    await page.getByLabel("Tu nombre").fill("Ana Pérez");
    await page.getByLabel("Tu correo electrónico").fill("ana@correo");
    await page.getByLabel(/Teléfono/).fill("551234567");
    await page.getByRole("button", { name: "Enviarme el enlace" }).click();
    await expect(ventana(page).getByText(/correo válido/)).toBeVisible();
    await expect(ventana(page).getByText("El teléfono debe tener 10 dígitos.")).toBeVisible();
    await expect(page.getByLabel("Tu correo electrónico")).toBeFocused();

    // Otro país: el mismo teléfono de 9 dígitos sí es válido.
    await page.getByLabel("Tu correo electrónico").fill("ana@correo.com");
    await page.getByLabel("País").selectOption("CO");
    let enviado = false;
    await page.route("**/public/recursos", (r) => { enviado = true; return r.fulfill(ok({ ok: true }, 201)); });
    await page.getByRole("button", { name: "Enviarme el enlace" }).click();
    await expect(ventana(page).getByRole("heading", { name: "Revisa tu correo" })).toBeVisible();
    expect(enviado).toBe(true);
  });

  test("D3 — envío: lo que viaja al servidor y el mensaje de «Revisa tu correo»", async ({ page }, info) => {
    let cuerpo = null;
    await page.route("**/public/recursos", (r) => { cuerpo = r.request().postDataJSON(); return r.fulfill(ok({ ok: true }, 201)); });
    await page.goto("/despertar?utm_source=meta&utm_campaign=bl114");
    await page.getByTestId("abrir-formulario-recursos").click();
    await page.getByLabel("Tu nombre").fill("  Ana Pérez ");
    await page.getByLabel("Tu correo electrónico").fill("Ana.Perez@Correo.com");
    await page.getByLabel(/Teléfono/).fill("55 1234-5678");
    await page.getByLabel(/Quiero recibir novedades/).check();
    await page.getByRole("button", { name: "Enviarme el enlace" }).click();

    await expect(ventana(page).getByRole("heading", { name: "Revisa tu correo" })).toBeVisible();
    await expect(ventana(page)).toContainText("ana.perez@correo.com", { ignoreCase: true });
    await expect(ventana(page)).toContainText("7 días");
    expect(cuerpo, "se llamó al servidor").toBeTruthy();
    expect({ nombre: cuerpo.nombre, email: cuerpo.email, pais: cuerpo.pais, telefono: cuerpo.telefono, quiereNovedades: cuerpo.quiereNovedades })
      .toEqual({ nombre: "Ana Pérez", email: "ana.perez@correo.com", pais: "MX", telefono: "5512345678", quiereNovedades: true });
    expect(cuerpo.origen && cuerpo.origen.utm_source, "viaja el origen de campaña").toBe("meta");
    await info.attach("BL-114-D3-enviado", { body: await page.screenshot(), contentType: "image/png" });

    await page.getByRole("button", { name: "Entendido" }).click();
    await expect(ventana(page)).toHaveCount(0);
  });

  test("D4 — demasiados intentos (429): mensaje propio y el formulario sigue ahí", async ({ page }) => {
    await page.route("**/public/recursos", (r) => r.fulfill(json(429, { status: 429, descripcion: "Demasiados intentos", errors: "Espera unos minutos y vuelve a intentarlo." })));
    await page.goto("/despertar");
    await page.getByTestId("abrir-formulario-recursos").click();
    await page.getByLabel("Tu nombre").fill("Ana Pérez");
    await page.getByLabel("Tu correo electrónico").fill("ana@correo.com");
    await page.getByRole("button", { name: "Enviarme el enlace" }).click();
    const aviso = ventana(page).getByRole("alert");
    await expect(aviso).toContainText(/Espera unos minutos/);
    await expect(aviso).not.toContainText(/429|status|Error:/);
    await expect(page.getByLabel("Tu correo electrónico"), "no se pierde lo escrito").toHaveValue("ana@correo.com");
  });

  test("D5 — teclado: Tab y Shift+Tab no salen de la ventana", async ({ page }) => {
    await page.goto("/despertar");
    await page.getByTestId("abrir-formulario-recursos").click();
    await expect(ventana(page)).toBeVisible();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await focoDentro(page), `Tab ${i + 1}: el foco sigue dentro`).toBe(true);
    }
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await focoDentro(page), `Shift+Tab ${i + 1}: el foco sigue dentro`).toBe(true);
    }
  });

  test("D8 — teléfono: solo dígitos y con tope (México 10, otro país 15)", async ({ page }) => {
    await page.goto("/despertar");
    await page.getByTestId("abrir-formulario-recursos").click();
    const tel = page.getByLabel(/Teléfono/);
    const lada = page.getByTestId("telefono-lada");
    await expect(lada, "México: muestra su código de país").toContainText("+52");
    // Tecleado de más y con letras: se queda en 10 dígitos, con la máscara.
    await tel.pressSequentially("55abc12345678999999");
    await expect(tel, "México: 10 dígitos, lo demás no entra").toHaveValue("551-234-5678");
    // Pegado con guiones: no pierde dígitos.
    await tel.fill("555-123-4567");
    await expect(tel).toHaveValue("555-123-4567");
    await expect(tel, "sin maxLength en el campo").not.toHaveAttribute("maxlength", /.*/);
    // Otro país: hasta 15 dígitos, sin máscara.
    await page.getByLabel("País").selectOption("CO");
    await expect(lada, "el código cambia con el país").toContainText("+57");
    await tel.fill("+57 300 123 4567 890123456789");
    await expect(tel, "otro país: 15 dígitos").toHaveValue("573001234567890");
    // De vuelta a México: lo que sobra se corta.
    await page.getByLabel("País").selectOption("OT");
    await expect(lada, "«otro país» no tiene código fijo").toHaveCount(0);
    await page.getByLabel("País").selectOption("MX");
    await expect(tel).toHaveValue("573-001-2345");
  });

  test("D6 — audio sin recorte cargado: el botón abre el formulario, con su encabezado", async ({ page }) => {
    await page.route("**/v1/volumes", (r) => r.fulfill(ok({ volumes: [
      { key: "v0", num: 0, titulo: "EL ESPEJO OPERATIVO", etapa: "despertar", orden: 0, visible: true, gratis: true, portadaUrl: "", pdfUrl: "", audioUrl: "", tienePdf: true, tieneAudio: true },
    ] })));
    await page.goto("/despertar");
    await volDespertar(page, "v0").getByTestId("boton-vista-previa").click();
    await expect(page.getByRole("heading", { name: "¿Quieres escucharlo completo? Te lo enviamos gratis" })).toBeVisible();
  });

  test("D7 — audio con recorte: suena el fragmento y al terminar abre el formulario", async ({ page }) => {
    await page.route("**/recorte-bl114.wav", (r) => r.fulfill({ status: 200, contentType: "audio/wav", body: wavMudo() }));
    await page.route("**/v1/volumes", (r) => r.fulfill(ok({ volumes: [
      { key: "v0", num: 0, titulo: "EL ESPEJO OPERATIVO", etapa: "despertar", orden: 0, visible: true, gratis: true, portadaUrl: "", pdfUrl: "", audioUrl: "", tienePdf: true, tieneAudio: true, audioPreviewUrl: "/recorte-bl114.wav" },
    ] })));
    await page.goto("/despertar");
    const boton = volDespertar(page, "v0").getByTestId("boton-vista-previa");
    await expect(boton).toHaveAttribute("aria-pressed", "false");
    await expect(boton).toHaveAccessibleName(/Escuchar un fragmento de EL ESPEJO OPERATIVO/);
    await boton.click();
    // El fragmento dura 0.2 s: al terminar se abre el formulario solo.
    await expect(page.getByRole("heading", { name: "¿Quieres escucharlo completo? Te lo enviamos gratis" })).toBeVisible({ timeout: 15000 });
    await expect(ventana(page).locator("audio"), "el formulario no trae el audio completo").toHaveCount(0);
  });
});

test.describe("BL-114 A — /academy pública, sin sesión, a 375 px @ui", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("A1 — gratuitos sin enlaces y con botones que abren el formulario; el método, con candado", async ({ page }, info) => {
    await page.goto("/academy");
    const vol = (key) => page.getByTestId(`academy-vol-${key}`);
    await expect(vol("v3"), "el catálogo trae el volumen 3 (¿corriste seed_volumenes_emulador.js?)").toBeVisible({ timeout: 30000 });
    for (const key of ["v0", "v1", "v2"]) {
      await expect(vol(key)).toHaveAttribute("data-abierto", "si");
      await expect(vol(key).getByRole("link"), `${key} sin enlaces`).toHaveCount(0);
    }
    for (const key of ["v3", "v13"]) {
      await expect(vol(key)).toHaveAttribute("data-abierto", "no");
      await expect(vol(key).getByRole("button"), `${key} sin botones`).toHaveCount(0);
    }
    const documento = vol("v0").getByRole("button", { name: /Recibir por correo el documento/ });
    const caja = await documento.boundingBox();
    expect(Math.min(caja.width, caja.height), "botón de 44 px").toBeGreaterThanOrEqual(44);
    await documento.click();
    await expect(ventana(page)).toBeVisible();
    await expect(page.getByLabel("Tu nombre")).toBeFocused();
    await sinDesborde(page);
    await info.attach("BL-114-A1-academy", { body: await page.screenshot(), contentType: "image/png" });
  });
});

test.describe("BL-114 R — la página /recursos, a 375 px @ui", () => {
  test.use({ viewport: { width: 375, height: 812 } });
  const VOLS = [0, 1, 2].map((n) => ({
    key: `v${n}`, num: n, titulo: `VOLUMEN ${n}`, descripcion: "", portadaUrl: "",
    pdfUrl: `https://ejemplo.test/firmado/v${n}.pdf?X-Goog-Signature=abc`,
    audioUrl: `https://ejemplo.test/firmado/v${n}.mp3?X-Goog-Signature=abc`,
  }));

  test("R1 — sin enlace: ofrece el formulario, sin ventana", async ({ page }) => {
    await page.goto("/recursos");
    await expect(page.getByRole("heading", { level: 1, name: "Recursos gratuitos del Método Don Sistema" })).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("formulario-recursos")).toBeVisible();
    await expect(ventana(page)).toHaveCount(0);
    await expect(page.getByTestId("recursos-lista")).toHaveCount(0);
    await sinDesborde(page);
  });

  test("R2 — enlace vigente: tres volúmenes con documento y audio; el token sale de la barra", async ({ page }, info) => {
    let pedido = "";
    await page.route("**/public/recursos/*", (r) => {
      pedido = r.request().url();
      return r.fulfill(ok({ volumenes: VOLS, venceEl: new Date(Date.now() + 6 * 864e5).toISOString() }));
    });
    await page.goto(`/recursos?t=${TOKEN}`);
    await expect(page.getByRole("heading", { level: 1, name: "Tus recursos gratuitos" })).toBeVisible({ timeout: 30000 });
    expect(pedido, "la página pide los enlaces con el token").toContain(TOKEN);
    await expect(page.getByTestId("recursos-lista").getByRole("listitem")).toHaveCount(3);
    const v0 = page.getByTestId("recurso-v0");
    await expect(v0.getByRole("link", { name: /Descargar el documento de VOLUMEN 0/ })).toHaveAttribute("href", VOLS[0].pdfUrl);
    await expect(v0.locator("audio")).toHaveAttribute("src", VOLS[0].audioUrl);
    await expect(v0.getByRole("link", { name: /Descargar el audio de VOLUMEN 0/ })).toHaveAttribute("href", VOLS[0].audioUrl);
    for (const enlace of await page.getByTestId("recursos-lista").getByRole("link").all()) {
      expect((await enlace.boundingBox()).height, "enlaces de 44 px").toBeGreaterThanOrEqual(44);
    }
    await expect(page.getByText(/Este enlace funciona hasta el/)).toBeVisible();
    expect(page.url(), "el token ya no está en la barra de direcciones").not.toContain(TOKEN);
    expect(new URL(page.url()).pathname).toBe("/recursos");
    await sinDesborde(page);
    await info.attach("BL-114-R2-recursos", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    // Recargar sigue funcionando en la misma pestaña.
    await page.reload();
    await expect(page.getByTestId("recurso-v2")).toBeVisible({ timeout: 30000 });
  });

  test("R3 — enlace vencido: aviso y formulario para pedir otro", async ({ page }) => {
    await page.route("**/public/recursos/*", (r) => r.fulfill(json(410, { status: 410, descripcion: "Enlace vencido", errors: "Este enlace ya no es válido." })));
    await page.goto(`/recursos?t=${TOKEN}`);
    await expect(page.getByText("Este enlace ya venció o no es válido. Pide uno nuevo y te llega a tu correo.")).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole("heading", { name: "Pide un enlace nuevo" })).toBeVisible();
    await expect(page.getByTestId("formulario-recursos")).toBeVisible();
    await expect(page.getByTestId("recursos-lista")).toHaveCount(0);
    expect(page.url()).not.toContain(TOKEN);
  });
});

test.describe("BL-114 — con sesión, por roles @ui", () => {
  for (const rol of ROLES) {
    test(`BL-114 — ${rol.nombre}`, async ({ page }, info) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);
      test.setTimeout(120000);
      await page.setViewportSize({ width: 375, height: 812 });
      await entrarComo(page, rol);
      await cerrarTutorial(page);

      // El enlace del correo también abre con sesión: no rebota al sistema.
      await page.goto("/recursos");
      await expect(page.getByTestId("formulario-recursos"), `${rol.nombre} ve /recursos con sesión`).toBeVisible({ timeout: 30000 });
      expect(new URL(page.url()).pathname).toBe("/recursos");

      await page.goto("/mi-academy");
      if (!rol.academy) {
        await expect(page, `${rol.nombre} sigue sin entrar a /mi-academy`).not.toHaveURL(/\/mi-academy/, { timeout: 30000 });
        return;
      }
      // Dueño y Administrador: el gratuito sigue abierto dentro del sistema.
      const v0 = page.getByTestId("mi-academy-vol-v0");
      await expect(v0).toBeVisible({ timeout: 30000 });
      await cerrarTutorial(page);
      await expect(v0).toHaveAttribute("data-abierto", "si");
      await sinDesborde(page);
      await info.attach(`BL-114-${rol.clave}-mi-academy`, { body: await page.screenshot(), contentType: "image/png" });
    });
  }
});
