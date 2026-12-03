const { test, expect } = require("@playwright/test");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * OBS28-06 — Aviso por correo a soporte en cada alta de taller @api
 * (rama feat/obs28-06-aviso-alta-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   Qué cambia: al terminar un alta, el backend manda UN correo interno a los
 *   destinatarios de SIGNUP_NOTICE_EMAILS (QA: ccctallerdev@gmail.com) con
 *   taller, dueño, plan y origen de campaña. Si Brevo falla, el alta no se cae.
 *
 *   Qué puede validar este spec y qué no:
 *     SÍ  → que el alta sigue respondiendo 201 con el mismo contrato y sin
 *           volverse lenta, y que un alta rechazada (correo repetido) no crea
 *           nada (y por lo tanto no debe avisar).
 *     NO  → que el correo llegó. Eso se revisa a ojo en el buzón y en
 *           Brevo → Transaccional → Tiempo real (guion PRUEBAS_MANUALES_OBS28-06).
 *           El spec imprime al final qué asunto buscar.
 *   La lógica del aviso (destinatarios, HTML, que la contraseña no viaje, que
 *   un fallo no tumbe el alta) está cubierta en el unit del backend:
 *     ccc-backend/functions → npm run test:obs28-06:unit
 *
 *   Es un flujo PÚBLICO, sin sesión: no aplica la matriz de roles.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Contra QA (después de desplegar la rama en refac):
 *     npx playwright test --project=qa tests/qa/OBS28-06_aviso-alta.api.spec.js
 *   Contra el back local con la rama (ccc-backend/functions → npm run dev):
 *     $env:API = "http://localhost:3001/v1"
 *     npx playwright test --project=qa tests/qa/OBS28-06_aviso-alta.api.spec.js
 *   Opcionales:
 *     $env:ALTA_CORREO_BASE = "tu.correo@gmail.com"   # a dónde llega la verificación del dueño
 *     $env:OBS2806_LIMPIAR = "1"                       # borra el taller al terminar (pide llave de refac)
 *
 * ── ROJO ESPERADO sin el fix ──────────────────────────────────────────────
 *   Los casos 1 y 2 pasan igual (el contrato no cambia). La diferencia es que
 *   NO llega el correo "Nueva alta: …". Por eso el rojo real de esta rama es
 *   el unit del backend, que sin el fix marca 19 fallidos.
 * ═══════════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "https://v1-hirpfgw7sa-uc.a.run.app/v1").replace(/\/+$/, "");
const LIMPIAR = process.env.OBS2806_LIMPIAR === "1";
const S = String(Date.now()).slice(-7);

// El alta manda un correo de verificación DE VERDAD al dueño: va a un buzón
// real con +etiqueta, no a @test.com (rebotaría y ensucia la cuenta de envío).
const BASE = process.env.ALTA_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE.split("@");
const ADMIN_CORREO = `${USUARIO}+obs2806a${S}@${DOMINIO}`;
const TALLER_CORREO = `${USUARIO}+obs2806t${S}@${DOMINIO}`;
const TALLER_NOMBRE = `Taller OBS28-06 ${S}`;

const ALTA = {
  workshop: { name: TALLER_NOMBRE, email: TALLER_CORREO, address: "Calle Prueba 2806, Puebla", phone: `55${S}0` },
  admin: { name: "Prueba", firstSurname: "Aviso", secondSurname: "Alta", email: ADMIN_CORREO, phone: `55${S}1`, password: `Qa-${S}-obs2806` },
  planKey: "premium",
  billingCycle: 0,
  origen: { utm_source: "prueba", utm_campaign: `obs2806_${S}`, landing: "/registro-taller" },
};

const ctx = { idWorkshop: null, leadId: null };

test.describe.configure({ mode: "default" });

test.describe("OBS28-06 — el aviso de alta no cambia el contrato del registro @api", () => {
  test("caso 1 — el alta sin tarjeta responde 201, con leadId, y no se vuelve lenta", async ({ request }) => {
    const t0 = Date.now();
    const res = await request.post(`${API}/billing/signup-trial`, { data: ALTA });
    const ms = Date.now() - t0;
    const json = await res.json().catch(() => null);

    expect(res.status(), `signup-trial respondió ${res.status()}: ${JSON.stringify(json)}`).toBe(201);
    const data = (json && json.data) || {};
    expect(data.idWorkshop, "debe devolver el id del taller").toBeTruthy();
    expect(data.leadId, "debe devolver el leadId (BL-73)").toMatch(/^[0-9a-f-]{36}$/i);
    expect(data.planKey).toBe("premium");
    expect(Number.isNaN(Date.parse(data.trialEndsAt)), "trialEndsAt debe ser fecha").toBe(false);
    // El aviso se espera dentro del alta (una llamada más a Brevo). Si esto
    // sube de 20 s, el aviso está colgando el registro.
    expect(ms, `el alta tardó ${ms} ms`).toBeLessThan(20_000);

    ctx.idWorkshop = data.idWorkshop;
    ctx.leadId = data.leadId;
  });

  test("caso 2 — un alta rechazada (correo ya registrado) no crea otro taller", async ({ request }) => {
    test.skip(!ctx.idWorkshop, "el caso 1 no dio de alta el taller");
    const res = await request.post(`${API}/billing/signup-trial`, {
      data: { ...ALTA, workshop: { ...ALTA.workshop, phone: `55${S}2` }, admin: { ...ALTA.admin, phone: `55${S}3` } },
    });
    const json = await res.json().catch(() => null);
    expect(res.status(), `debería rechazarse, respondió ${res.status()}: ${JSON.stringify(json)}`).toBeGreaterThanOrEqual(400);
    expect(res.status()).toBeLessThan(500);
    const data = (json && json.data) || {};
    expect(data.idWorkshop, "un alta rechazada no devuelve taller").toBeFalsy();
  });

  test.afterAll(async () => {
    if (ctx.idWorkshop) {
      console.log(
        `\n   📬 REVISAR A OJO (el spec no puede leer buzones):\n` +
          `      · Debe haber llegado UN correo con asunto  "Nueva alta: ${TALLER_NOMBRE} — prueba gratis"\n` +
          `        a los destinatarios de SIGNUP_NOTICE_EMAILS (QA: ccctallerdev@gmail.com).\n` +
          `      · Dentro: campaña "obs2806_${S}", lead ${ctx.leadId}, taller ${ctx.idWorkshop}.\n` +
          `      · Solo UNO: el caso 2 (alta rechazada) no debe haber generado otro.\n`,
      );
    }
    if (!LIMPIAR || !ctx.idWorkshop) {
      if (ctx.idWorkshop) {
        console.log(`   ℹ️  Taller de prueba conservado: "${TALLER_NOMBRE}" (${ctx.idWorkshop}). Para borrarlo solo: $env:OBS2806_LIMPIAR="1"\n`);
      }
      return;
    }
    try {
      const { db, auth } = require("../../adminFlex");
      const subs = await db().collection("subscriptions").where("idReference", "==", ctx.idWorkshop).get();
      for (const doc of subs.docs) await doc.ref.delete();
      await db().collection("workshops").doc(ctx.idWorkshop).delete().catch(() => {});
      const user = await auth().getUserByEmail(ADMIN_CORREO).catch(() => null);
      if (user) {
        await auth().deleteUser(user.uid);
        await db().collection("users").doc(user.uid).delete().catch(() => {});
      }
      console.log(`   🧹 Limpieza hecha: ${TALLER_NOMBRE}\n`);
    } catch (e) {
      console.log(`   ⚠️  No pude limpiar del todo (${e.message}). Revísalo a mano.\n`);
    }
  });
});
