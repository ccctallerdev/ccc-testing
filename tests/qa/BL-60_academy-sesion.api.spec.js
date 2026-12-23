const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { headersFor } = require("../../qaAuth");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-60 — Academy dentro del sistema, por SESIÓN (sin código) @api
 * (rama feat/bl-60-academy-codigo-api) — escrito NUEVO: sustituye a
 * BL-60_academy-codigo.api.spec.js, que probaba el código de acceso retirado
 * el 23-dic-2026 (se podía pasar entre talleres).
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué cambia: los volúmenes del método (v3–v13) se abren SOLO dentro del
 *   sistema, con la sesión del Dueño o de un Administrador del taller:
 *   GET /academy/volumes devuelve los desbloqueados con sus enlaces y los
 *   pendientes con su fecha o lo que falta. No hay código, ni correo, ni
 *   ninguna ruta pública.
 *
 *   Qué valida este spec y qué no:
 *     SÍ → que el alta registra el inicio del calendario (sin código); que la
 *          sesión abre lo que toca y nada más (los pendientes NO traen
 *          enlaces); el calendario contra fechas reales del documento (el
 *          tiempo y los pagos se SIMULAN moviendo `registradoEl` /
 *          `pagosMensuales` con el Admin SDK); que ya no existen las puertas
 *          públicas; permisos por rol.
 *     NO → el aviso de cobro de la pasarela (unit del back:
 *          npm run test:bl-60:unit); la entrega del archivo protegido
 *          (BL-60_academy-archivos.api.spec.js); la pantalla (spec de UI).
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (emuladores + back de la rama en :3001):
 *     npx playwright test --project=qa tests/qa/BL-60_academy-sesion.api.spec.js
 *   Contra QA: $env:API = "https://v1-hirpfgw7sa-uc.a.run.app/v1" (pide la
 *   llave de refac) y, para el caso 8, ROL_<ROL>_EMAIL / ROL_<ROL>_PASS.
 *   El alta manda sus correos de siempre al buzón de ALTA_CORREO_BASE.
 *
 *   Si el catálogo `volumes` está vacío (emulador sin la semilla de landings),
 *   el spec siembra 14 volúmenes de prueba y los borra al terminar.
 *
 * ── ROJO ESPERADO sin el cambio (con el back del código) ──────────────────
 *   Caso 1 (el registro trae `code`), casos 2 y 4–7 (GET /academy/volumes no
 *   existe: 404), caso 3 (las rutas públicas todavía responden) y caso 8.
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

const ctx = { idWorkshop: null, dueno: null, sembrados: [] };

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
/** Los volúmenes como los ve el Dueño del taller recién creado, con su sesión. */
const abrir = async (request) => {
  if (!ctx.dueno) ctx.dueno = await headersFor(DUENO_CORREO, CLAVE);
  const r = await leer(request, "/academy/volumes", ctx.dueno);
  expect(r.status, `GET /academy/volumes: ${txt(r)}`).toBe(200);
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

test.describe("BL-60 — Academy por sesión @api", () => {
  test("caso 1 — el alta del taller registra el inicio de su calendario, sin código", async ({ request }) => {
    const r = await enviar(request, "/billing/signup-trial", ALTA);
    expect(r.status, `signup-trial: ${txt(r)}`).toBe(201);
    ctx.idWorkshop = r.data.idWorkshop;

    const doc = await acceso().get();
    expect(doc.exists, "debe existir academy_access/{idWorkshop}").toBe(true);
    const a = doc.data();
    expect(a, "ya no se genera código").not.toHaveProperty("code");
    expect(a.pagosMensuales || []).toHaveLength(0);
    expect(Math.abs(a.registradoEl.toDate().getTime() - Date.now()), "registradoEl = ahora").toBeLessThan(5 * 60 * 1000);
  });

  test("caso 2 — recién registrado: la sesión del Dueño abre solo v3; v4 trae su fecha y sin enlaces", async ({ request }) => {
    test.skip(!ctx.idWorkshop, "el caso 1 no creó el taller");
    const vols = await abrir(request);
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
    expect(JSON.stringify(vols), "la respuesta no habla de códigos ni de rutas privadas").not.toMatch(/"code"|"pdfPath"|"audioPath"/);
  });

  test("caso 3 — sin sesión no hay nada: ni la ruta nueva ni las puertas públicas del código", async ({ request }) => {
    expect((await leer(request, "/academy/volumes")).status, "sin token").toBe(401);
    // Las puertas públicas del código ya no existen. Sin token el back contesta
    // 401 (una ruta que no existe cae en el muro de sesión); lo que importa es
    // que NO respondan 200 ni entreguen volúmenes.
    const unlock = await enviar(request, "/public/academy/unlock", { code: "ZZZZ-ZZZZ" });
    expect([401, 404], `unlock ya no existe: ${txt(unlock)}`).toContain(unlock.status);
    expect(unlock.data.volumenes).toBeUndefined();
    const resend = await enviar(request, "/public/academy/resend", { email: DUENO_CORREO });
    expect([401, 404], `resend ya no existe: ${txt(resend)}`).toContain(resend.status);
    // La ruta vieja con sesión (devolvía el código) tampoco existe.
    test.skip(!ctx.idWorkshop, "el caso 1 no creó el taller");
    if (!ctx.dueno) ctx.dueno = await headersFor(DUENO_CORREO, CLAVE);
    // Con sesión de Dueño tampoco: ni las públicas ni la ruta vieja que devolvía el código.
    expect((await enviar(request, "/public/academy/unlock", { code: "ZZZZ-ZZZZ" }, ctx.dueno)).status, "unlock con sesión").toBe(404);
    expect((await leer(request, "/academy/access", ctx.dueno)).status, "/academy/access retirada").toBe(404);
    expect((await enviar(request, "/academy/access/resend", {}, ctx.dueno)).status).toBe(404);
  });

  test("caso 4 — a los 10 días de registrado se abren v3, v4 y v5 (reto de 14 días)", async ({ request }) => {
    test.skip(!ctx.idWorkshop, "el caso 1 no creó el taller");
    await acceso().set({ registradoEl: new Date(Date.now() - 10 * DIA - 60000) }, { merge: true });
    expect(abiertos(await abrir(request))).toEqual(["v3", "v4", "v5"]);
  });

  test("caso 5 — un mes pagado hace 25 días: se abren v6–v8; v9 espera la renovación", async ({ request }) => {
    test.skip(!ctx.idWorkshop, "el caso 1 no creó el taller");
    await acceso().set({ pagosMensuales: [new Date(Date.now() - 25 * DIA)] }, { merge: true });
    const vols = await abrir(request);
    expect(abiertos(vols)).toEqual(["v3", "v4", "v5", "v6", "v7", "v8"]);
    expect(de(vols, "v9").motivo).toBe("renovar");
    expect(de(vols, "v9").fecha).toBeNull();
  });

  test("caso 6 — segundo mes pagado hoy: se abre v9; v10 trae fecha a 10 días", async ({ request }) => {
    test.skip(!ctx.idWorkshop, "el caso 1 no creó el taller");
    await acceso().set({ pagosMensuales: [new Date(Date.now() - 25 * DIA), new Date(Date.now() - 60000)] }, { merge: true });
    const vols = await abrir(request);
    expect(abiertos(vols).slice(-1)).toEqual(["v9"]);
    const dias = (new Date(de(vols, "v10").fecha).getTime() - Date.now()) / DIA;
    expect(dias).toBeGreaterThan(9.9);
    expect(dias).toBeLessThan(10.1);
    expect(de(vols, "v12").motivo).toBe("renovar");
  });

  test("caso 7 — plan anual pagado hace 80 días: los 11 volúmenes abiertos", async ({ request }) => {
    test.skip(!ctx.idWorkshop, "el caso 1 no creó el taller");
    await acceso().set({ pagosMensuales: [], anualDesde: new Date(Date.now() - 80 * DIA) }, { merge: true });
    expect(abiertos(await abrir(request))).toHaveLength(11);
    await acceso().set({ anualDesde: null }, { merge: true });
  });

  test("caso 8 — por rol: Dueño y Administrador entran; Asesor, Recepción, Compras y Mecánico no", async ({ request }) => {
    const cuenta = (clave, emailEmu) => ({
      email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : null),
      pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : null),
    });
    const ROLES = [
      { nombre: "Dueño", espera: 200, ...cuenta("DUENO", "prueba@ccc.test") },
      { nombre: "Administrador", espera: 200, ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
      { nombre: "Asesor", espera: 403, ...cuenta("ASESOR", "asesor@ccc.test") },
      { nombre: "Recepción", espera: 403, ...cuenta("RECEPCION", "recepcion@ccc.test") },
      { nombre: "Compras", espera: 403, ...cuenta("COMPRAS", "compras@ccc.test") },
      { nombre: "Mecánico", espera: 403, ...cuenta("MECANICO", "mecanico@ccc.test") },
    ];
    const sin = ROLES.filter((r) => !r.email || !r.pass).map((r) => r.nombre);
    test.skip(sin.length > 0, `sin credenciales para: ${sin.join(", ")} (ROL_<ROL>_EMAIL/PASS)`);
    for (const rol of ROLES) {
      const r = await request.get(`${API}/academy/volumes`, { headers: await headersFor(rol.email, rol.pass) });
      expect(r.status(), `${rol.nombre}`).toBe(rol.espera);
      if (rol.espera === 200) {
        expect(String(r.headers()["cache-control"] || ""), "los enlaces temporales no se guardan en caché").toContain("no-store");
        const json = await r.json();
        expect(Array.isArray(json.data.volumenes)).toBe(true);
        expect(json.data, "sin código en la respuesta").not.toHaveProperty("code");
      }
    }
  });
});
