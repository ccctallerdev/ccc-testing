const { test, expect } = require("@playwright/test");

/**
 * ════════════════════════════════════════════════════════════════════════
 * OBS28-05 — El registro del taller no muestra el precio del plan @ui
 * (rama fix/obs28-05-registro-sin-precio-front) — escrito NUEVO, en ROJO antes del fix
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Síntoma: en /registro-taller, el recuadro del plan dice
 *     "Plan Premium · Mensual
 *      $999/mes MXN cuando termine tu prueba gratis"
 *   El visitante lee un cobro, no ve que es una prueba gratis y no se registra.
 *
 *   Decisión (Enrique, 2 y 3-dic): quitar SOLO la línea del precio y poner en
 *   su lugar "Comienza tu prueba gratuita". Se quedan el
 *   título "Plan Premium · Mensual", el enlace "Cambiar a anual", la línea de
 *   la promoción Club Elite y el texto de "14 días gratis, sin tarjeta".
 *
 * Es una página PÚBLICA: no hay sesión ni roles, así que aquí no aplica la
 * matriz de los 6 roles. Se recorre como visitante en los tres ciclos.
 * No hay cambio de API (por eso no hay spec de API para este ticket).
 *
 * ── CÓMO CORRERLO EN LOCAL (PowerShell, desde ccc-testing) ───────────────
 *   Front LOCAL con la rama (npm start en ccc-frontend, localhost:3000).
 *   npx playwright test --project=qa tests/qa/OBS28-05_registro-sin-precio.ui.spec.js
 *
 * ── ROJO ESPERADO sin el fix ─────────────────────────────────────────────
 *   Los 4 casos fallan en "no muestra importes": el recuadro trae
 *   "$999/mes MXN cuando termine tu prueba gratis" (o su equivalente anual).
 * ════════════════════════════════════════════════════════════════════════
 */

const CICLOS = [
  // BL-98 (3-dic): entrar SIN plan ya no muestra "Plan Premium · Mensual" sino
  // "Plan Starter gratis por 14 días"; ese caso vive en BL-98_plan-starter.ui.spec.js.
  // Aquí se cubre el recuadro CON plan elegido, que es donde podía salir el precio.
  { nombre: "básico mensual", url: "/registro-taller?plan=basico&cycle=0", titulo: /Plan .+ · Mensual/, cambiar: /Cambiar a anual/ },
  { nombre: "mensual", url: "/registro-taller?plan=premium&cycle=0", titulo: /Plan .+ · Mensual/, cambiar: /Cambiar a anual/ },
  { nombre: "anual", url: "/registro-taller?plan=premium&cycle=1", titulo: /Plan .+ · Anual/, cambiar: /Cambiar a mensual/ },
  { nombre: "Club Elite", url: "/registro-taller?plan=premium&cycle=2", titulo: /Plan .+ · Club Elite \(anual\)/, cambiar: null },
];

/** Contenido de la página de registro (sin encabezado ni pie del sitio). */
const contenido = (page) =>
  page.locator("div.max-w-3xl").filter({ has: page.getByRole("heading", { name: "Registra tu taller" }) });

async function sinImportes(page, paso) {
  const texto = await contenido(page).innerText();
  expect(texto, `${paso}: no debe decir "cuando termine tu prueba gratis"`).not.toMatch(/cuando termine tu prueba/i);
  expect(texto, `${paso}: no debe mostrar importes ($)`).not.toMatch(/\$\s?\d/);
  expect(texto, `${paso}: no debe mostrar "MXN"`).not.toMatch(/MXN/);
  expect(texto, `${paso}: no debe mostrar "/mes" ni "/año"`).not.toMatch(/\/\s?(mes|año)\b/i);
}

test.describe.configure({ mode: "default" });

test.describe("OBS28-05 — el registro del taller no muestra el precio del plan @ui", () => {
  for (const c of CICLOS) {
    test(`OBS28-05 — ${c.nombre}`, async ({ page }, testInfo) => {
      const foto = async (nombre) =>
        testInfo.attach(nombre, { body: await page.screenshot({ fullPage: false }), contentType: "image/png" });

      await page.goto(c.url);
      await expect(page.getByRole("heading", { name: "Registra tu taller" })).toBeVisible({ timeout: 30000 });

      // Lo que se queda: prueba gratis, título del plan y el cambio de ciclo.
      await expect(contenido(page).getByText(/14 días gratis, sin tarjeta de crédito/)).toBeVisible();
      await expect(contenido(page).getByText(c.titulo)).toBeVisible({ timeout: 15000 });
      // En el lugar del precio va la invitación a la prueba.
      await expect(contenido(page).getByText("Comienza tu prueba gratuita", { exact: true })).toBeVisible();
      if (c.cambiar) {
        await expect(contenido(page).getByRole("button", { name: c.cambiar })).toBeVisible();
      } else {
        await expect(contenido(page).getByText("Promoción Club Elite: paga 9 meses y usa 12")).toBeVisible();
        await expect(contenido(page).getByRole("button", { name: /Cambiar a/ })).toHaveCount(0);
      }
      await foto(`1-${c.nombre}`);

      // Lo que se va: cualquier importe.
      await sinImportes(page, "al cargar");

      // Cambiar de ciclo tampoco hace aparecer el precio.
      if (c.cambiar) {
        await contenido(page).getByRole("button", { name: c.cambiar }).click();
        await expect(contenido(page).getByRole("button", { name: /Cambiar a (mensual|anual)/ })).toBeVisible();
        await expect(contenido(page).getByRole("button", { name: c.cambiar })).toHaveCount(0);
        await expect(contenido(page).getByText("Comienza tu prueba gratuita", { exact: true })).toBeVisible();
        await foto(`2-${c.nombre}-tras-cambiar`);
        await sinImportes(page, "tras cambiar de ciclo");
      }

      // El formulario sigue ahí.
      await expect(page.getByText("Datos del taller")).toBeVisible();
    });
  }
});
