const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-111 (parte 2) — El auto-login después de pagar ya no responde con el
 * texto técnico del fallo @api
 * (rama fix/bl-111-mensaje-exito-pago-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué se revisa contra el servidor de verdad (ruta PÚBLICA, sin sesión):
 *     A1 · un pago que la pasarela no conoce: responde con código propio y
 *          mensaje fijo; ni el id ni el texto de la pasarela viajan.
 *     A2 · lo mismo con otro id: el mensaje es idéntico (no depende del dato).
 *     A3 · sessionId mal formado: sigue siendo 422 de validación.
 *     A4 · sin cuerpo: 422, sin texto técnico.
 *
 *   Lo que NO se puede provocar desde aquí: el fallo de permisos al emitir el
 *   token (el del 22-dic) necesita un pago real y quitar un permiso en la
 *   nube. Ese camino lo cubre la prueba unitaria
 *   ccc-backend/functions/tests/BL-111_mensaje-exito-pago.unit.test.js
 *   y la pantalla, BL-111_mensaje-exito-pago.ui.spec.js.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (back :3001 de la rama):
 *     npx playwright test --project=qa tests/qa/BL-111_mensaje-exito-pago.api.spec.js
 *   Contra QA: $env:API = "https://v1-hirpfgw7sa-uc.a.run.app/v1"
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   A1 y A2: el servidor responde 400 con «No such checkout.session: cs_…».
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const S = String(Date.now()).slice(-7);
const TECNICO = /no such|checkout\.session|cs_test|stripe|iam\.|permission|firebase|api key|https?:/i;
// Si el servidor local no tiene llave de la pasarela, el fallo es interno y
// sale por el otro código: las dos respuestas son válidas, ninguna con texto técnico.
const CODIGOS = ["SESSION_LOGIN_NOT_FOUND", "SESSION_LOGIN_FAILED"];

const pedir = (request, data) =>
  request.post(`${API}/billing/session-login`, { data, failOnStatusCode: false });

test.describe("BL-111 — respuesta del auto-login cuando falla @api", () => {
  test.describe.configure({ mode: "default" });

  test("A1 · pago que la pasarela no conoce: código propio y mensaje fijo", async ({ request }) => {
    const r = await pedir(request, { sessionId: `cs_test_bl111_${S}_a` });
    const cuerpo = await r.json();
    expect([404, 500], `status ${r.status()}: ${JSON.stringify(cuerpo)}`).toContain(r.status());
    expect(CODIGOS, "el fallo sale con código propio").toContain(cuerpo.code);
    const mensaje = cuerpo.errors?.[0]?.message || "";
    expect(mensaje, "trae un mensaje para la persona").toMatch(/inicia sesi[oó]n/i);
    expect(JSON.stringify(cuerpo), "BL-111: ningún texto técnico en la respuesta").not.toMatch(TECNICO);
    expect(cuerpo.data, "sin token").toBeFalsy();
  });

  test("A2 · el mensaje no depende del id que se mande", async ({ request }) => {
    const [r1, r2] = await Promise.all([
      pedir(request, { sessionId: `cs_test_bl111_${S}_b` }),
      pedir(request, { sessionId: `cs_test_bl111_${S}_c_otro_distinto` }),
    ]);
    const [c1, c2] = [await r1.json(), await r2.json()];
    expect(c1.errors?.[0]?.message).toBe(c2.errors?.[0]?.message);
    expect(c1.code).toBe(c2.code);
    expect(r1.status()).toBe(r2.status());
  });

  test("A3 · sessionId mal formado: sigue siendo validación (422)", async ({ request }) => {
    const r = await pedir(request, { sessionId: `no-es-de-la-pasarela-${S}` });
    expect(r.status()).toBe(422);
    const cuerpo = await r.json();
    expect(CODIGOS).not.toContain(cuerpo.code);
    expect(JSON.stringify(cuerpo)).not.toMatch(TECNICO);
  });

  test("A4 · sin cuerpo: 422 y sin texto técnico", async ({ request }) => {
    const r = await pedir(request, {});
    expect(r.status()).toBe(422);
    expect(JSON.stringify(await r.json())).not.toMatch(TECNICO);
  });
});
