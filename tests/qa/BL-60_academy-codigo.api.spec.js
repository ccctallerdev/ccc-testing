const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { headersFor } = require("../../qaAuth");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-60 (bloques 1 y 2) — Código de acceso al material de Academy @api
 * (rama feat/bl-60-academy-codigo-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué cambia: todo taller recibe al registrarse un código (uno por taller).
 *   Con él, POST /public/academy/unlock devuelve qué volúmenes (v3–v13) tiene
 *   desbloqueados según el calendario del goteo y cuándo se abren los demás.
 *   El dueño y el administrador lo ven con sesión (GET /academy/access) y
 *   pueden reenviarlo; «perdí mi código» es POST /public/academy/resend.
 *
 *   Qué valida este spec y qué no:
 *     SÍ → que el alta crea el código; que el código abre lo que toca y nada
 *          más (los pendientes NO traen enlaces); el calendario contra fechas
 *          reales del documento (el paso del tiempo y los pagos se SIMULAN
 *          moviendo `registradoEl` / `pagosMensuales` con el Admin SDK);
 *          que el reenvío no delata correos; permisos de las rutas con sesión.
 *     NO → que el correo llegó ni lo que dice (guion manual y unit del back:
 *          npm run test:bl-60:unit); el aviso de cobro de la pasarela (unit);
 *          la protección de los archivos (bloque 3, aún no hecho).
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (emuladores + back de la rama en :3001):
 *     npx playwright test --project=qa tests/qa/BL-60_academy-codigo.api.spec.js
 *   Contra QA: $env:API = "https://v1-hirpfgw7sa-uc.a.run.app/v1" (pide la
 *   llave de refac) y, para el caso 9, ROL_MECANICO_EMAIL / ROL_MECANICO_PASS.
 *   El alta manda correos reales al buzón de ALTA_CORREO_BASE (con +etiqueta).
 *
 *   Si el catálogo `volumes` está vacío (emulador sin la semilla de landings),
 *   el spec siembra 14 volúmenes de prueba y los borra al terminar.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   Caso 1 (no existe `academy_access`) y todos los demás (404: las rutas no
 *   existen).
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = modo === "emulador";
const S = String(Date.now()).slice(-7);
const BASE = process.env.ALTA_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE.split("@");
const DUENO_CORREO = `${USUARIO}+bl60d${S}@${DOMINIO}`.toLowerCase();
const CLAVE = `Qa-${S}-bl60`;
const DIA = 24 * 60 * 60 * 1000;

const ALTA = {
  workshop: { name: `Taller BL-60 ${S}` },
  admin: { name: "Lucía Academy", email: DUENO_CORREO, phone: `55${S}4`, password: CLAVE },
  planKey: "premium",
  billingCycle: 0,
  origen: { utm_source: "prueba", utm_campaign: `bl60_${S}`, landing: "/registro-taller" },
};

const ctx = { idWorkshop: null, code: null, sembrados: [] };

const enviar = async (request, ruta, cuerpo, headers) => {
  const res = await request.post(`${API}${ruta}`, { data: cuerpo, headers: headers || {} });
  const json = await res.json().catch(() => null);
  return { status: res.status(), json, data: (json && json.data) || {} };
};
const leer = async (request, ruta, headers) => {
  const res = await request.get(`${API}${ruta}`, { headers: headers || {} });
  const json = await res.json().catch(() => null);
  return { status: res.status(), json, data: (json && json.data) || {} };
};
const txt = (r) => JSON.stringify(r.json).slice(0, 400);
const acceso = () => db().collection("academy_access").doc(ctx.idWorkshop);
const abrir = async (request) => {
  const r = await enviar(request, "/public/academy/unlock", { code: ctx.code });
  expect(r.status, `unlock: ${txt(r)}`).toBe(200);
  return r.data.volumenes;
};
const abiertos = (vols) => vols.filter((v) => v.desbloqueado && !v.gratis).map((v) => v.key);
const de = (vols, key) => vols.find((v) => v.key === key);

test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  // Catálogo: si el ambiente no tiene volúmenes, se siembran 14 de prueba.
  const snap = await db().collection("volumes").get();
  if (snap.empty) {
    if (!EMU) throw new Error("La colección `volumes` está vacía en este ambiente: corre seed-landing-material.js antes.");
    for (let n = 0; n <= 13; n++) {
      const key = `v${n}`;
      await db().collection("volumes").doc(key).set({
        num: n, titulo: `Volumen de prueba ${n}`, etapa: n <= 2 ? "despertar" : n <= 5 ? "transformar" : "dirigir",
        portadaUrl: "", pdfUrl: `https://example.com/bl60/${key}.pdf`, audioUrl: `https://example.com/bl60/${key}.mp3`,
        orden: n, visible: true, gratis: n <= 2, sembradoPor: "spec-bl60",
      });
      ctx.sembrados.push(key);
    }
  }
});

test.afterAll(async () => {
  for (const key of ctx.sembrados) await db().collection("volumes").doc(key).delete().catch(() => {});
});

test.describe("BL-60 — código de acceso a Academy @api", () => {
  test("caso 1 — el alta del taller crea su código de acceso", async ({ request }) => {
    const r = await enviar(request, "/billing/signup-trial", ALTA);
    expect(r.status, `signup-trial: ${txt(r)}`).toBe(201);
    ctx.idWorkshop = r.data.idWorkshop;

    const doc = await acceso().get();
    expect(doc.exists, "debe existir academy_access/{idWorkshop}").toBe(true);
    const a = doc.data();
    expect(a.code, "código de 8 caracteres sin O/0/I/1/L").toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(a.pagosMensuales || []).toHaveLength(0);
    expect(Math.abs(a.registradoEl.toDate().getTime() - Date.now()), "registradoEl = ahora").toBeLessThan(5 * 60 * 1000);
    ctx.code = a.code;
  });

  test("caso 2 — recién registrado: el código abre solo v3; v4 trae su fecha y sin enlaces", async ({ request }) => {
    test.skip(!ctx.code, "el caso 1 no creó el código");
    // Escrito como lo teclearía una persona: minúsculas y con guion.
    const tecleado = `${ctx.code.slice(0, 4)}-${ctx.code.slice(4)}`.toLowerCase();
    const r = await enviar(request, "/public/academy/unlock", { code: tecleado });
    expect(r.status, txt(r)).toBe(200);
    expect(r.data.code).toBe(`${ctx.code.slice(0, 4)}-${ctx.code.slice(4)}`);
    const vols = r.data.volumenes;
    expect(abiertos(vols)).toEqual(["v3"]);
    expect(de(vols, "v3").pdfUrl || de(vols, "v3").audioUrl, "el desbloqueado trae al menos un enlace").toBeTruthy();

    const v4 = de(vols, "v4");
    expect(v4.motivo).toBe("fecha");
    const dias = (new Date(v4.fecha).getTime() - Date.now()) / DIA;
    expect(dias, "v4 se abre al día 5").toBeGreaterThan(4.9);
    expect(dias).toBeLessThan(5.1);
    expect(de(vols, "v6").motivo).toBe("suscribirte");
    expect(de(vols, "v6").fecha).toBeNull();
    for (const v of vols.filter((x) => !x.desbloqueado)) {
      expect(v.pdfUrl, `${v.key} bloqueado no trae PDF`).toBe("");
      expect(v.audioUrl, `${v.key} bloqueado no trae audio`).toBe("");
    }
    // Los gratuitos siguen abiertos.
    expect(vols.filter((v) => v.gratis).every((v) => v.desbloqueado)).toBe(true);
  });

  test("caso 3 — código inexistente o mal escrito: el mismo 404", async ({ request }) => {
    const a = await enviar(request, "/public/academy/unlock", { code: "ZZZZ-ZZZZ" });
    const b = await enviar(request, "/public/academy/unlock", { code: "123" });
    const c = await enviar(request, "/public/academy/unlock", {});
    for (const r of [a, b, c]) expect(r.status, txt(r)).toBe(404);
    expect(JSON.stringify(a.json)).toBe(JSON.stringify(b.json));
    expect(a.data.volumenes, "sin código válido no viaja ningún volumen").toBeUndefined();
  });

  test("caso 4 — a los 10 días de registrado se abren v3, v4 y v5 (reto de 14 días)", async ({ request }) => {
    test.skip(!ctx.code, "el caso 1 no creó el código");
    await acceso().set({ registradoEl: new Date(Date.now() - 10 * DIA - 60000) }, { merge: true });
    expect(abiertos(await abrir(request))).toEqual(["v3", "v4", "v5"]);
  });

  test("caso 5 — un mes pagado hace 25 días: se abren v6–v8; v9 espera la renovación", async ({ request }) => {
    test.skip(!ctx.code, "el caso 1 no creó el código");
    await acceso().set({ pagosMensuales: [new Date(Date.now() - 25 * DIA)] }, { merge: true });
    const vols = await abrir(request);
    expect(abiertos(vols)).toEqual(["v3", "v4", "v5", "v6", "v7", "v8"]);
    expect(de(vols, "v9").motivo).toBe("renovar");
    expect(de(vols, "v9").fecha).toBeNull();
  });

  test("caso 6 — segundo mes pagado hoy: se abre v9; v10 trae fecha a 10 días", async ({ request }) => {
    test.skip(!ctx.code, "el caso 1 no creó el código");
    await acceso().set({ pagosMensuales: [new Date(Date.now() - 25 * DIA), new Date(Date.now() - 60000)] }, { merge: true });
    const vols = await abrir(request);
    expect(abiertos(vols).slice(-1)).toEqual(["v9"]);
    const dias = (new Date(de(vols, "v10").fecha).getTime() - Date.now()) / DIA;
    expect(dias).toBeGreaterThan(9.9);
    expect(dias).toBeLessThan(10.1);
    expect(de(vols, "v12").motivo).toBe("renovar");
  });

  test("caso 7 — plan anual pagado hace 80 días: los 11 volúmenes abiertos", async ({ request }) => {
    test.skip(!ctx.code, "el caso 1 no creó el código");
    await acceso().set({ pagosMensuales: [], anualDesde: new Date(Date.now() - 80 * DIA) }, { merge: true });
    expect(abiertos(await abrir(request))).toHaveLength(11);
    await acceso().set({ anualDesde: null }, { merge: true });
  });

  test("caso 8 — «perdí mi código»: misma respuesta exista o no el correo", async ({ request }) => {
    test.skip(!ctx.code, "el caso 1 no creó el código");
    const existe = await enviar(request, "/public/academy/resend", { email: DUENO_CORREO });
    test.skip(existe.status === 429, "límite por IP alcanzado: reinicia el back local y vuelve a correr");
    const noExiste = await enviar(request, "/public/academy/resend", { email: `nadie.bl60.${S}@ejemplo.com` });
    expect(existe.status, txt(existe)).toBe(200);
    expect(noExiste.status, txt(noExiste)).toBe(200);
    expect(JSON.stringify(existe.json)).toBe(JSON.stringify(noExiste.json));
    expect(JSON.stringify(existe.json), "la respuesta no trae el código").not.toContain(ctx.code);
    const malo = await enviar(request, "/public/academy/resend", { email: "no-es-correo" });
    expect(malo.status).toBe(422);
    // Al que sí existe se le anotó el envío.
    expect((await acceso().get()).data().lastSentAt, "queda rastro del reenvío").toBeTruthy();
  });

  test("caso 9 — con sesión: el dueño ve su código y lo reenvía; otro rol no entra", async ({ request }) => {
    test.skip(!ctx.code, "el caso 1 no creó el código");
    const dueno = await headersFor(DUENO_CORREO, CLAVE);
    const r = await leer(request, "/academy/access", dueno);
    expect(r.status, txt(r)).toBe(200);
    expect(r.data.code).toBe(`${ctx.code.slice(0, 4)}-${ctx.code.slice(4)}`);
    expect(Array.isArray(r.data.volumenes)).toBe(true);
    const reenvio = await enviar(request, "/academy/access/resend", {}, dueno);
    expect(reenvio.status, txt(reenvio)).toBe(200);
    expect(reenvio.data).toMatchObject({ sent: true, to: DUENO_CORREO });

    // Sin sesión no hay acceso.
    expect((await leer(request, "/academy/access")).status).toBe(401);

    // Un rol que no es Dueño ni Administrador no ve el código.
    const mecCorreo = process.env.ROL_MECANICO_EMAIL || (EMU ? "mecanico@ccc.test" : null);
    const mecClave = process.env.ROL_MECANICO_PASS || (EMU ? "prueba123" : null);
    test.skip(!mecCorreo || !mecClave, "sin cuenta de Mecánico (ROL_MECANICO_EMAIL/PASS): no se probó el 403");
    const mecanico = await headersFor(mecCorreo, mecClave);
    expect((await leer(request, "/academy/access", mecanico)).status, "Mecánico no ve el código").toBe(403);
    expect((await enviar(request, "/academy/access/resend", {}, mecanico)).status).toBe(403);
  });
});
