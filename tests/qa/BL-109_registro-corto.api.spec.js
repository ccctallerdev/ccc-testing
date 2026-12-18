const { test, expect } = require("@playwright/test");
const { signIn, claimsOf } = require("../../qaAuth");

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * BL-109 — Registro inicial corto @api
 * (rama feat/bl-109-registro-corto-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   Qué cambia: el alta del taller (`POST /v1/billing/signup-trial` para el
 *   Plan Starter y `POST /v1/billing/signup` para los planes de pago) ya no
 *   exige el correo, el teléfono ni la dirección del taller, ni los apellidos
 *   de la persona. Lo que no llega se guarda VACÍO y el dueño lo llena después
 *   en Configuración (`PUT /v1/workshops/:id`). Lo que sí llega se valida igual.
 *
 *   Casos:
 *     1. Alta Starter con el registro corto → 201.
 *     2. El taller quedó con correo, teléfono y dirección vacíos, y el dueño
 *        sin apellidos (leído con la sesión del dueño recién creado).
 *     3. El dueño llena después los tres datos (sin logo) → se guardan.
 *     4. Alta con pago directo con el registro corto → 201 con URL de pago.
 *     5. Datos del taller inválidos (correo mal escrito, teléfono trunco) → se
 *        rechazan y no crean taller.
 *     6. Sin nombre del taller o sin teléfono de la persona → se rechaza.
 *     7. Regresión: el registro largo de antes sigue entrando.
 *
 *   Es un flujo PÚBLICO y los casos 2 y 3 son del DUEÑO del taller recién
 *   creado (el único usuario que existe en ese taller): aquí no aplica la
 *   matriz de los 6 roles. La regla está cubierta además en el unit del back:
 *     ccc-backend/functions → npm run test:bl-109:unit
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Contra el back local con la rama (ccc-backend/functions → npm run dev):
 *     $env:API = "http://localhost:3001/v1"
 *     npx playwright test --project=qa tests/qa/BL-109_registro-corto.api.spec.js
 *   Contra QA (después de desplegar la rama en refac): sin $env:API.
 *   Opcionales:
 *     $env:ALTA_CORREO_BASE = "tu.correo@gmail.com"  # a dónde llega la verificación del dueño
 *     $env:BL109_LIMPIAR = "1"                       # borra los talleres al terminar (pide llave de refac)
 *
 * ── ROJO ESPERADO sin el fix ──────────────────────────────────────────────
 *   Casos 1 y 4 fallan (el back exige correo, teléfono y dirección del taller
 *   y el primer apellido); 2 y 3 se saltan porque dependen del 1. Los casos
 *   5, 6 y 7 pasan desde antes: son el candado de regresión.
 * ═══════════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "https://v1-hirpfgw7sa-uc.a.run.app/v1").replace(/\/+$/, "");
const LIMPIAR = process.env.BL109_LIMPIAR === "1";

// Misma regla que apiToken.js: con la API en local, la sesión del dueño se
// abre contra el EMULADOR de Auth (ahí vive la cuenta recién creada); con
// cualquier otra API, contra el Firebase real. AUTH_EMU o AUTH_REAL=1 la
// fuerzan. qaAuth lee AUTH_EMU en cada llamada, así que basta fijarla aquí.
if (!process.env.AUTH_EMU && process.env.AUTH_REAL !== "1" && /\/\/(localhost|127\.0\.0\.1)[:/]/.test(API)) {
  process.env.AUTH_EMU = "http://127.0.0.1:9099";
}
const S = String(Date.now()).slice(-7);

// El alta manda un correo de verificación DE VERDAD al dueño: va a un buzón
// real con +etiqueta, no a @test.com (rebotaría y ensucia la cuenta de envío).
const BASE = process.env.ALTA_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE.split("@");
const correo = (tag) => `${USUARIO}+bl109${tag}${S}@${DOMINIO}`;
const CLAVE = `Qa-${S}-bl109`;

// Teléfonos: 10 dígitos exactos y únicos por corrida (estándar OBS31-08).
const corta = (tag, n, extra = {}) => ({
  workshop: { name: `Taller BL-109 ${tag} ${S}` },
  admin: { name: "Lucía Prueba", email: correo(tag), phone: `55${S}${n}`, password: CLAVE },
  planKey: "premium",
  billingCycle: 0,
  origen: { utm_source: "prueba", utm_campaign: `bl109_${S}`, landing: "/registro-taller" },
  ...extra,
});

const ctx = { starter: null, cuerpoStarter: null, pago: null, largo: null, headers: null };

const enviar = async (request, ruta, cuerpo) => {
  const res = await request.post(`${API}${ruta}`, { data: cuerpo });
  const json = await res.json().catch(() => null);
  return { status: res.status(), json, data: (json && json.data) || {} };
};
const leerTaller = async (request) => {
  const res = await request.get(`${API}/workshops/${ctx.starter.idWorkshop}`, { headers: ctx.headers });
  const json = await res.json().catch(() => null);
  expect(res.status(), `GET /workshops respondió ${res.status()}: ${JSON.stringify(json)}`).toBe(200);
  return (json && json.data) || {};
};

test.describe.configure({ mode: "default" });

test.describe("BL-109 — registro inicial corto @api", () => {
  test("caso 1 — alta Starter solo con nombre del taller y datos de la persona → 201", async ({ request }) => {
    const cuerpo = corta("starter", 1);
    const r = await enviar(request, "/billing/signup-trial", cuerpo);
    expect(r.status, `signup-trial respondió ${r.status}: ${JSON.stringify(r.json)}`).toBe(201);
    expect(r.data.idWorkshop, "debe devolver el id del taller").toBeTruthy();
    expect(r.data.trialDays, "la prueba sigue siendo de 14 días").toBe(14);
    ctx.starter = r.data;
    ctx.cuerpoStarter = cuerpo;
  });

  test("caso 2 — el taller queda con correo, teléfono y dirección vacíos, y el dueño sin apellidos", async ({ request }) => {
    test.skip(!ctx.starter, "el caso 1 no dio de alta el taller");
    const token = await signIn(ctx.cuerpoStarter.admin.email, CLAVE);
    ctx.headers = { Authorization: `Bearer ${token}` };

    const taller = await leerTaller(request);
    expect(taller.name).toBe(ctx.cuerpoStarter.workshop.name);
    expect(taller.email, "correo del taller vacío").toBe("");
    expect(taller.phone, "teléfono del taller vacío").toBe("");
    expect(taller.address, "dirección del taller vacía").toBe("");

    const uid = claimsOf(token).user_id;
    expect(uid, "uid en el token del dueño").toBeTruthy();
    const res = await request.get(`${API}/users/${uid}`, { headers: ctx.headers });
    const json = await res.json().catch(() => null);
    expect(res.status(), `GET /users/${uid} respondió ${res.status()}: ${JSON.stringify(json)}`).toBe(200);
    const yo = (json && json.data) || {};
    expect(yo.name).toBe("Lucía Prueba");
    expect(yo.firstSurname || "", "sin primer apellido").toBe("");
    expect(yo.secondSurname || "", "sin segundo apellido").toBe("");
    expect(JSON.stringify(yo), "ningún dato del dueño dice undefined").not.toContain("undefined");
  });

  test("caso 3 — el dueño llena después correo, teléfono y dirección del taller (sin logo)", async ({ request }) => {
    test.skip(!ctx.headers, "el caso 2 no inició la sesión del dueño");
    const datos = { email: correo("taller"), phone: `556-${S.slice(0, 3)}-${S.slice(3)}`, address: "Av. Juárez 109, Puebla" };
    const res = await request.put(`${API}/workshops/${ctx.starter.idWorkshop}`, { headers: ctx.headers, data: datos });
    const json = await res.json().catch(() => null);
    expect(res.status(), `PUT /workshops respondió ${res.status()}: ${JSON.stringify(json)}`).toBe(200);

    const taller = await leerTaller(request);
    expect(taller.email).toBe(datos.email);
    expect(taller.phone, "teléfono guardado limpio, 10 dígitos").toBe(`556${S}`);
    expect(taller.address).toBe(datos.address);
    expect(taller.name, "el nombre no se toca").toBe(ctx.cuerpoStarter.workshop.name);
  });

  test("caso 4 — alta con pago directo con el registro corto → 201 con URL de pago", async ({ request }) => {
    const r = await enviar(request, "/billing/signup", corta("pago", 2));
    expect(r.status, `signup respondió ${r.status}: ${JSON.stringify(r.json)}`).toBe(201);
    expect(r.data.idWorkshop).toBeTruthy();
    expect(String(r.data.url || ""), "debe devolver la URL de la pasarela").toMatch(/^https:\/\//);
    ctx.pago = r.data;
  });

  test("caso 5 — datos del taller inválidos se rechazan y no crean taller", async ({ request }) => {
    const malos = [
      ["correo mal escrito", { email: "no-es-correo" }],
      ["teléfono de 8 dígitos", { phone: "55123456" }],
      ["dirección de un carácter", { address: "x" }],
    ];
    for (const [i, [nombre, extra]] of malos.entries()) {
      const cuerpo = corta(`malo${i}`, 3 + i);
      cuerpo.workshop = { ...cuerpo.workshop, ...extra };
      for (const ruta of ["/billing/signup-trial", "/billing/signup"]) {
        const r = await enviar(request, ruta, cuerpo);
        expect(r.status, `${ruta} con ${nombre} debería rechazarse, respondió ${r.status}: ${JSON.stringify(r.json)}`).toBeGreaterThanOrEqual(400);
        expect(r.status, `${ruta} con ${nombre}`).toBeLessThan(500);
        expect(r.data.idWorkshop, `${ruta} con ${nombre}: no debe crear taller`).toBeFalsy();
      }
    }
  });

  test("caso 6 — sin nombre del taller o sin teléfono de la persona se rechaza", async ({ request }) => {
    const sinTaller = corta("sintaller", 6);
    sinTaller.workshop = {};
    const sinTelefono = corta("sintel", 7);
    delete sinTelefono.admin.phone;
    const sinNombre = corta("sinnombre", 8);
    delete sinNombre.admin.name;
    for (const [nombre, cuerpo] of [["sin nombre del taller", sinTaller], ["sin teléfono de la persona", sinTelefono], ["sin nombre de la persona", sinNombre]]) {
      const r = await enviar(request, "/billing/signup-trial", cuerpo);
      expect(r.status, `${nombre} debería rechazarse, respondió ${r.status}: ${JSON.stringify(r.json)}`).toBeGreaterThanOrEqual(400);
      expect(r.status, nombre).toBeLessThan(500);
      expect(r.data.idWorkshop, `${nombre}: no debe crear taller`).toBeFalsy();
    }
  });

  test("caso 7 — regresión: el registro largo de antes sigue entrando", async ({ request }) => {
    const cuerpo = corta("largo", 9);
    cuerpo.workshop = { ...cuerpo.workshop, email: correo("tlargo"), phone: `557${S}`, address: "Calle Prueba 109, Puebla" };
    cuerpo.admin = { ...cuerpo.admin, name: "Lucía", firstSurname: "Prueba", secondSurname: "Larga" };
    const r = await enviar(request, "/billing/signup-trial", cuerpo);
    expect(r.status, `signup-trial respondió ${r.status}: ${JSON.stringify(r.json)}`).toBe(201);
    expect(r.data.idWorkshop).toBeTruthy();
    ctx.largo = r.data;
  });

  test.afterAll(async () => {
    const ids = [ctx.starter, ctx.pago, ctx.largo].filter(Boolean).map((t) => t.idWorkshop);
    if (!LIMPIAR || ids.length === 0) {
      if (ids.length) console.log(`\n   ℹ️  Talleres de prueba conservados: ${ids.join(", ")}. Para borrarlos solo: $env:BL109_LIMPIAR="1"\n`);
      return;
    }
    try {
      const { db, auth } = require("../../adminFlex");
      for (const id of ids) {
        const subs = await db().collection("subscriptions").where("idReference", "==", id).get();
        for (const doc of subs.docs) await doc.ref.delete();
        const usuarios = await db().collection("users").where("idWorkshop", "==", id).get();
        for (const doc of usuarios.docs) {
          await auth().deleteUser(doc.id).catch(() => {});
          await doc.ref.delete();
        }
        await db().collection("workshops").doc(id).delete().catch(() => {});
      }
      console.log(`\n   🧹 Talleres de prueba borrados: ${ids.join(", ")}\n`);
    } catch (e) {
      console.log(`\n   ⚠️  No se pudieron borrar los talleres de prueba (${e.message}): ${ids.join(", ")}\n`);
    }
  });
});
