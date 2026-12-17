const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BL-107 — Alta con tarjeta sin periodo de prueba (pago directo) @api
 * (rama feat/bl-107-pago-directo-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   Qué cambia: `POST /v1/billing/signup` (alta de los planes de pago) abría
 *   el checkout de la pasarela con 7 días de prueba. Ahora lo abre con 0: se
 *   cobra al contratar. El alta sin tarjeta (`/billing/signup-trial`, Plan
 *   Starter) no cambia: 14 días y +7 al registrar la tarjeta.
 *
 *   Qué puede validar este spec y qué no:
 *     SÍ  → el contrato del alta con tarjeta (201, taller, leadId, URL de
 *           pago), que el Starter sigue anunciando 14 + 7, y que un correo
 *           repetido se rechaza.
 *     SÍ, con llave de PRUEBA de Stripe → que la sesión de pago trae importe
 *           mayor que cero (con periodo de prueba el importe de hoy es 0).
 *     NO  → el cobro real ni la página de Stripe: guion PRUEBAS_MANUALES_BL-107.
 *   La regla de los días está cubierta en el unit del backend:
 *     ccc-backend/functions → npm run test:bl-107:unit
 *
 *   Es un flujo PÚBLICO, sin sesión: no aplica la matriz de roles.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Contra el back local con la rama (ccc-backend/functions → npm run dev):
 *     $env:API = "http://localhost:3001/v1"
 *     npx playwright test --project=qa tests/qa/BL-107_pago-directo.api.spec.js
 *   Contra QA (después de desplegar la rama en refac): sin $env:API.
 *   Opcionales:
 *     $env:STRIPE_TEST_KEY = "sk_test_…"             # activa el caso 2 (solo modo Test)
 *     $env:ALTA_CORREO_BASE = "tu.correo@gmail.com"  # a dónde llega la verificación del dueño
 *     $env:BL107_LIMPIAR = "1"                       # borra los talleres al terminar (pide llave de refac)
 *
 * ── ROJO ESPERADO sin el fix ──────────────────────────────────────────────
 *   Caso 2 falla: la sesión de pago trae importe 0 (7 días de prueba). Los
 *   casos 1, 3 y 4 pasan igual: el contrato no cambia.
 * ═══════════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "https://v1-hirpfgw7sa-uc.a.run.app/v1").replace(/\/+$/, "");
const STRIPE_KEY = process.env.STRIPE_TEST_KEY || "";
const LIMPIAR = process.env.BL107_LIMPIAR === "1";
const S = String(Date.now()).slice(-7);

// El alta manda un correo de verificación DE VERDAD al dueño: va a un buzón
// real con +etiqueta, no a @test.com (rebotaría y ensucia la cuenta de envío).
const BASE = process.env.ALTA_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE.split("@");
const correo = (tag) => `${USUARIO}+bl107${tag}${S}@${DOMINIO}`;

// Teléfonos: 10 dígitos exactos y únicos por corrida (estándar OBS31-08).
const alta = (tag, n, extra = {}) => ({
  workshop: { name: `Taller BL-107 ${tag} ${S}`, email: correo(`t${tag}`), address: "Calle Prueba 107, Puebla", phone: `55${S}${n}` },
  admin: { name: "Prueba", firstSurname: "Pago", secondSurname: "Directo", email: correo(`a${tag}`), phone: `55${S}${n + 1}`, password: `Qa-${S}-bl107` },
  planKey: "premium",
  billingCycle: 0,
  origen: { utm_source: "prueba", utm_campaign: `bl107_${S}`, landing: "/registro-taller" },
  ...extra,
});

const ctx = { pago: null, starter: null, correos: [] };

test.describe.configure({ mode: "default" });

test.describe("BL-107 — alta con tarjeta sin periodo de prueba @api", () => {
  test("caso 1 — el alta con tarjeta responde 201 con el taller y la URL de pago", async ({ request }) => {
    const cuerpo = alta("pago", 0);
    const res = await request.post(`${API}/billing/signup`, { data: cuerpo });
    const json = await res.json().catch(() => null);

    expect(res.status(), `signup respondió ${res.status()}: ${JSON.stringify(json)}`).toBe(201);
    const data = (json && json.data) || {};
    expect(data.idWorkshop, "debe devolver el id del taller").toBeTruthy();
    expect(data.leadId, "debe devolver el leadId (BL-73)").toMatch(/^[0-9a-f-]{36}$/i);
    expect(data.sessionId, "debe devolver la sesión de pago").toBeTruthy();
    expect(String(data.url || ""), "debe devolver la URL de la pasarela").toMatch(/^https:\/\//);
    // No es una prueba gratis: no anuncia días ni fin de prueba.
    expect(data.trialDays, "el alta con tarjeta no anuncia días de prueba").toBeUndefined();
    expect(data.trialEndsAt, "el alta con tarjeta no trae fin de prueba").toBeUndefined();

    ctx.pago = data;
    ctx.correos.push(cuerpo.admin.email);
  });

  test("caso 2 — la sesión de pago cobra HOY (importe mayor que cero)", async ({ request }) => {
    test.skip(!ctx.pago, "el caso 1 no dio de alta el taller");
    test.skip(!STRIPE_KEY, "sin $env:STRIPE_TEST_KEY no se puede leer la sesión en Stripe: revisar a ojo el importe en la página de pago (guion manual, caso B)");
    expect(STRIPE_KEY.startsWith("sk_test_"), "SOLO llave de modo Test; nunca una llave Live").toBe(true);

    const res = await request.get(`https://api.stripe.com/v1/checkout/sessions/${ctx.pago.sessionId}`, {
      headers: { Authorization: `Bearer ${STRIPE_KEY}` },
    });
    const sesion = await res.json().catch(() => null);
    expect(res.status(), `Stripe respondió ${res.status()}: ${JSON.stringify(sesion && sesion.error)}`).toBe(200);
    expect(sesion.mode).toBe("subscription");
    expect(sesion.client_reference_id, "la sesión es del taller recién creado").toBe(ctx.pago.idWorkshop);
    // Con periodo de prueba Stripe pone amount_total en 0 ("0 hoy").
    expect(sesion.amount_total, "importe de hoy mayor que cero = sin periodo de prueba").toBeGreaterThan(0);
  });

  test("caso 3 — Plan Starter intacto: el alta sin tarjeta sigue anunciando 14 + 7", async ({ request }) => {
    const cuerpo = alta("starter", 2);
    const res = await request.post(`${API}/billing/signup-trial`, { data: cuerpo });
    const json = await res.json().catch(() => null);

    expect(res.status(), `signup-trial respondió ${res.status()}: ${JSON.stringify(json)}`).toBe(201);
    const data = (json && json.data) || {};
    expect(data.idWorkshop).toBeTruthy();
    expect(data.trialDays, "14 días sin tarjeta").toBe(14);
    expect(data.cardTrialDays, "7 días más al registrar la tarjeta").toBe(7);
    expect(Number.isNaN(Date.parse(data.trialEndsAt)), "trialEndsAt debe ser fecha").toBe(false);
    expect(data.url, "el alta sin tarjeta no abre la pasarela").toBeUndefined();

    ctx.starter = data;
    ctx.correos.push(cuerpo.admin.email);
  });

  test("caso 4 — un alta con tarjeta con correo ya registrado se rechaza y no crea otro taller", async ({ request }) => {
    test.skip(!ctx.pago, "el caso 1 no dio de alta el taller");
    const cuerpo = alta("pago", 4);
    const res = await request.post(`${API}/billing/signup`, { data: cuerpo });
    const json = await res.json().catch(() => null);
    expect(res.status(), `debería rechazarse, respondió ${res.status()}: ${JSON.stringify(json)}`).toBeGreaterThanOrEqual(400);
    expect(res.status()).toBeLessThan(500);
    const data = (json && json.data) || {};
    expect(data.idWorkshop, "un alta rechazada no devuelve taller").toBeFalsy();
    expect(data.url, "un alta rechazada no devuelve URL de pago").toBeFalsy();
  });

  test.afterAll(async () => {
    const ids = [ctx.pago && ctx.pago.idWorkshop, ctx.starter && ctx.starter.idWorkshop].filter(Boolean);
    if (ctx.pago) {
      console.log(
        `\n   👀 REVISAR A OJO si el caso 2 se saltó: abrir esta URL y confirmar que la página de pago\n` +
          `      muestra el importe del plan a pagar HOY, sin "días gratis":\n      ${ctx.pago.url}\n`,
      );
    }
    if (!LIMPIAR || ids.length === 0) {
      if (ids.length) console.log(`   ℹ️  Talleres de prueba conservados: ${ids.join(", ")}. Para borrarlos solo: $env:BL107_LIMPIAR="1"\n`);
      return;
    }
    try {
      const { db, auth } = require("../../adminFlex");
      for (const id of ids) {
        const subs = await db().collection("subscriptions").where("idReference", "==", id).get();
        for (const doc of subs.docs) await doc.ref.delete();
        await db().collection("workshops").doc(id).delete().catch(() => {});
      }
      for (const c of ctx.correos) {
        const user = await auth().getUserByEmail(c).catch(() => null);
        if (user) {
          await auth().deleteUser(user.uid);
          await db().collection("users").doc(user.uid).delete().catch(() => {});
        }
      }
      console.log(`   🧹 Limpieza hecha: ${ids.join(", ")}\n`);
    } catch (e) {
      console.log(`   ⚠️  No pude limpiar del todo (${e.message}). Revísalo a mano.\n`);
    }
  });
});
