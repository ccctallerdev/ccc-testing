const { test, expect } = require("@playwright/test");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-60 (bloque 3) — Archivos protegidos de Academy @api
 * (rama feat/bl-60-academy-codigo-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué cambia:
 *     · GET /v1/volumes sin sesión ya NO devuelve los enlaces de PDF y audio
 *       de los volúmenes no gratuitos (antes cualquiera los obtenía de ahí).
 *     · Los archivos del goteo viven en la carpeta privada `academia/**` de
 *       Storage, sin lectura para nadie; el back entrega un enlace temporal
 *       solo a la sesión del Dueño o de un Administrador, y solo de
 *       volúmenes ya desbloqueados.
 *
 *   Casos A (corren en local y en QA): contrato de GET /volumes.
 *   Casos B (SOLO emulador): suben un archivo de prueba a academia/, lo
 *   cuelgan del volumen v3 y comprueban que directo no se abre y con la
 *   sesión del Dueño sí. En QA esto se revisa con el guion manual, después de correr
 *   scripts/proteger-archivos-academy.js; aquí se saltan con su motivo.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (emuladores con Storage en :9199 + back de la rama en :3001 + los
 *   volúmenes reales: node seed_volumenes_emulador.js --apply):
 *     npx playwright test --project=qa tests/qa/BL-60_academy-archivos.api.spec.js
 *   Las reglas de Storage las carga el emulador al arrancar: si cambiaste
 *   storage.rules con los emuladores prendidos, reinícialos.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   A1 (los no gratuitos traen pdfUrl/audioUrl), B1 (academia/ no tiene regla:
 *   también da 403, pasa) y B2 (el sistema devuelve el enlace público, no el
 *   protegido).
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = modo === "emulador";
const STORAGE_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
const BUCKET = process.env.ACADEMY_BUCKET || "ccc-taller-refac.firebasestorage.app";
const S = String(Date.now()).slice(-7);
const RUTA = `academia/volumenes/v3/bl60-prueba-${S}.pdf`;
const CONTENIDO = `%PDF-1.4 archivo de prueba BL-60 ${S}`;
const DIA = 24 * 60 * 60 * 1000;

// Taller del Dueño de la semilla (el de authHeaders): con su sesión se pide el archivo.
const ID_WORKSHOP = process.env.ID_WORKSHOP || "taller-prueba";
const ctx = { previo: null, accesoPrevio: undefined, subido: false };

const leer = async (request, ruta, headers) => {
  const res = await request.get(`${API}${ruta}`, { headers: headers || {} });
  const json = await res.json().catch(() => null);
  return { status: res.status(), json, data: (json && json.data) || {} };
};
const objeto = (ruta) => `http://${STORAGE_HOST}/v0/b/${BUCKET}/o/${encodeURIComponent(ruta)}`;

test.describe.configure({ mode: "default" });

test.afterAll(async () => {
  if (ctx.previo) await db().collection("volumes").doc("v3").set(ctx.previo); // deja v3 como estaba
  // El registro de Academy del taller de la semilla vuelve a como estaba.
  if (ctx.accesoPrevio === null) await db().collection("academy_access").doc(ID_WORKSHOP).delete().catch(() => {});
  else if (ctx.accesoPrevio) await db().collection("academy_access").doc(ID_WORKSHOP).set(ctx.accesoPrevio);
  if (ctx.subido) {
    await fetch(objeto(RUTA), { method: "DELETE", headers: { Authorization: "Bearer owner" } }).catch(() => {});
  }
});

test.describe("BL-60 A — GET /volumes ya no reparte los enlaces del goteo @api", () => {
  test("A1 — sin sesión: los no gratuitos van sin enlaces ni rutas; los gratuitos tampoco traen enlaces (BL-114)", async ({ request }) => {
    const r = await leer(request, "/volumes");
    expect(r.status).toBe(200);
    const vols = r.data.volumes || [];
    test.skip(vols.length === 0, "catálogo vacío: corre `node seed_volumenes_emulador.js --apply`");
    const privados = vols.filter((v) => v.gratis !== true);
    expect(privados.length, "hay volúmenes del goteo en el catálogo").toBeGreaterThan(0);
    for (const v of privados) {
      expect(v.pdfUrl, `${v.key}: sin enlace de PDF`).toBe("");
      expect(v.audioUrl, `${v.key}: sin enlace de audio`).toBe("");
      for (const campo of ["pdfPath", "audioPath", "pdfUrlAnterior", "audioUrlAnterior"]) {
        expect(v, `${v.key}: no viaja ${campo}`).not.toHaveProperty(campo);
      }
      expect(typeof v.tienePdf, `${v.key}: dice si tiene PDF`).toBe("boolean");
    }
    const cuerpo = JSON.stringify(privados);
    expect(cuerpo, "ninguna ruta privada en la respuesta").not.toContain("academia/");
    // BL-114 cambió esto a propósito: los gratuitos tampoco traen enlaces (se
    // entregan con el formulario de la landing). Lo cubre BL-114_recursos-gratuitos.api.spec.js.
    const gratis = vols.filter((v) => v.gratis === true);
    expect(gratis.some((v) => v.pdfUrl || v.audioUrl), "los gratuitos ya no traen enlaces").toBe(false);
  });

  test("A2 — ?all=1 sin sesión tampoco los entrega; con sesión de taller, se rechaza", async ({ request }) => {
    const anon = await leer(request, "/volumes?all=1");
    expect(anon.status).toBe(200);
    for (const v of (anon.data.volumes || []).filter((x) => x.gratis !== true)) {
      expect(v.pdfUrl || v.audioUrl || "", `${v.key} sin enlaces`).toBe("");
    }
    // La vista completa es del panel (TECH_SUPPORT): el dueño de un taller no la obtiene.
    const dueno = await leer(request, "/volumes?all=1", await authHeaders());
    expect(dueno.status, "un usuario de taller no ve la vista completa").toBe(403);
  });
});

test.describe("BL-60 B — el archivo protegido solo se abre con la sesión del taller (emulador) @api", () => {
  test.beforeAll(async () => {
    if (!EMU) return;
    // Archivo de prueba en la carpeta privada (el emulador acepta «owner» como administrador).
    const sube = await fetch(`http://${STORAGE_HOST}/v0/b/${BUCKET}/o?name=${encodeURIComponent(RUTA)}`, {
      method: "POST",
      headers: { "Content-Type": "application/pdf", Authorization: "Bearer owner" },
      body: CONTENIDO,
    });
    if (!sube.ok) throw new Error(`No se pudo subir el archivo de prueba al Storage del emulador (${sube.status}). ¿Está corriendo en ${STORAGE_HOST}?`);
    ctx.subido = true;
    const doc = await db().collection("volumes").doc("v3").get();
    if (!doc.exists) throw new Error("No existe volumes/v3: corre `node seed_volumenes_emulador.js --apply`.");
    ctx.previo = doc.data();
    await db().collection("volumes").doc("v3").set({ pdfPath: RUTA, pdfUrl: "" }, { merge: true });
    // El taller de la semilla, por lo que dura el spec: registrado ayer y sin
    // pagos → v3 abierto y v4 pendiente. Se guarda lo que tenía para restaurarlo.
    const ref = db().collection("academy_access").doc(ID_WORKSHOP);
    const antes = await ref.get();
    ctx.accesoPrevio = antes.exists ? antes.data() : null;
    await ref.set({
      idWorkshop: ID_WORKSHOP, registradoEl: new Date(Date.now() - DIA), pagosMensuales: [], anualDesde: null,
      createdAt: new Date(), updatedAt: new Date(),
    });
  });

  test("B1 — el archivo no se puede leer directo (ni conociendo la ruta)", async () => {
    test.skip(!EMU, "solo emulador; en QA se revisa con el guion manual tras proteger-archivos-academy.js");
    const directo = await fetch(`${objeto(RUTA)}?alt=media`);
    expect(directo.status, "lectura directa sin sesión").toBe(403);
  });

  test("B2 — con la sesión del Dueño, el sistema entrega un enlace que sí abre el archivo", async ({ request }) => {
    test.skip(!EMU, "solo emulador; en QA se revisa con el guion manual tras proteger-archivos-academy.js");
    const res = await request.get(`${API}/academy/volumes`, { headers: await authHeaders() });
    const json = await res.json().catch(() => null);
    expect(res.status(), JSON.stringify(json).slice(0, 300)).toBe(200);
    const vols = json.data.volumenes;
    const v3 = vols.find((v) => v.key === "v3");
    expect(v3.desbloqueado).toBe(true);
    expect(v3.pdfUrl, "v3 trae enlace de PDF").toBeTruthy();
    expect(JSON.stringify(vols), "la respuesta no revela la ruta privada como campo").not.toContain('"pdfPath"');
    const bajado = await fetch(v3.pdfUrl);
    expect(bajado.status, "el enlace entregado abre el archivo").toBe(200);
    expect(await bajado.text()).toBe(CONTENIDO);
    // v4 sigue bloqueado: ni enlace ni ruta.
    const v4 = vols.find((v) => v.key === "v4");
    expect(v4.desbloqueado).toBe(false);
    expect(v4.pdfUrl).toBe("");
  });
});
