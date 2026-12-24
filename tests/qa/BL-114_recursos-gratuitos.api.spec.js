const { test, expect } = require("@playwright/test");
const crypto = require("crypto");
const { db, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-114 — Formulario para obtener los recursos gratuitos de la landing @api
 * (rama feat/bl-114-recursos-gratuitos-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Qué cambia:
 *     · GET /v1/volumes sin sesión ya NO devuelve enlaces de PDF ni de audio
 *       de NINGÚN volumen, tampoco de los gratuitos (v0–v2).
 *     · POST /v1/public/recursos: guarda al prospecto (nombre, correo, país,
 *       teléfono opcional, casilla de novedades) y le manda por correo un
 *       enlace de 7 días a la página /recursos. Responde siempre igual.
 *     · GET /v1/public/recursos/:token: con un enlace vigente entrega los
 *       volúmenes gratuitos con enlaces temporales; si no, 410.
 *     · Con sesión, Academy sigue entregando los gratuitos.
 *
 *   Casos A y B corren en local y en QA. Los casos C son SOLO emulador: suben
 *   un archivo de prueba a academia/, lo cuelgan de v0 y fabrican sus propios
 *   enlaces (el token real solo viaja en el correo). En QA eso se revisa con
 *   el guion manual; aquí se saltan con su motivo.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (emuladores con Storage en :9199 + back de la rama en :3001 + los
 *   volúmenes: node seed_volumenes_emulador.js --apply):
 *     npx playwright test --project=qa tests/qa/BL-114_recursos-gratuitos.api.spec.js
 *   El back local SÍ manda correo: salen DOS, a ccctallerdev+bl114…@gmail.com.
 *   Otro buzón: $env:BL114_CORREO_BASE = "tu.correo@gmail.com"
 *
 *   Cada corrida se presenta con una IP distinta (cabecera x-forwarded-for)
 *   para no chocar con el límite por IP de la corrida anterior.
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   A1 (los gratuitos traen sus enlaces), B1–B4 y C1–C2 (las rutas no
 *   existen: 404) y C3 (con sesión, v0 llega sin enlace temporal).
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const EMU = modo === "emulador";
const STORAGE_HOST = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199";
const BUCKET = process.env.ACADEMY_BUCKET || "ccc-taller-refac.firebasestorage.app";
const S = String(Date.now()).slice(-7);
const RUTA = `academia/volumenes/v0/bl114-prueba-${S}.pdf`;
const CONTENIDO = `%PDF-1.4 archivo de prueba BL-114 ${S}`;
const DIA = 24 * 60 * 60 * 1000;

const BASE = process.env.BL114_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE.split("@");
const CORREO = `${USUARIO}+bl114${S}@${DOMINIO}`.toLowerCase();
const TEL = `55${S}0`; // 10 dígitos limpios, únicos por corrida (OBS31-08)

// Una IP por corrida y otra aparte para el caso que agota el límite.
const ip = (n) => ({ "x-forwarded-for": `10.114.${Number(S.slice(-4, -2))}.${(Number(S.slice(-2)) + n) % 250 + 1}` });
const IP = ip(0);
const IP_LIMITE = ip(100);

const huella = (token) => crypto.createHash("sha256").update(token).digest("hex");
const nuevoToken = () => crypto.randomBytes(32).toString("base64url");
const TOKEN_BUENO = nuevoToken();
const TOKEN_VENCIDO = nuevoToken();
const ctx = { v0Previo: null, subido: false };

const enviar = async (request, cuerpo, headers = IP) => {
  const res = await request.post(`${API}/public/recursos`, { data: cuerpo, headers });
  const json = await res.json().catch(() => null);
  return { status: res.status(), json, headers: res.headers() };
};
const abrir = async (request, token) => {
  const res = await request.get(`${API}/public/recursos/${token}`, { headers: IP });
  const json = await res.json().catch(() => null);
  return { status: res.status(), json, data: (json && json.data) || {}, headers: res.headers() };
};
const objeto = (ruta) => `http://${STORAGE_HOST}/v0/b/${BUCKET}/o/${encodeURIComponent(ruta)}`;
const SOLICITUD = { nombre: `Prueba BL-114 ${S}`, email: CORREO, pais: "MX", telefono: TEL, quiereNovedades: true };

test.describe.configure({ mode: "default" });

test.afterAll(async () => {
  // Lo que este spec creó: su prospecto y sus enlaces.
  await db().collection("leads").doc(CORREO).delete().catch(() => {});
  const propios = await db().collection("leads_accesos").where("email", "==", CORREO).get().catch(() => null);
  if (propios) await Promise.all(propios.docs.map((d) => d.ref.delete().catch(() => {})));
  if (!EMU) return;
  if (ctx.v0Previo) await db().collection("volumes").doc("v0").set(ctx.v0Previo); // deja v0 como estaba
  if (ctx.subido) {
    await fetch(objeto(RUTA), { method: "DELETE", headers: { Authorization: "Bearer owner" } }).catch(() => {});
  }
});

test.describe("BL-114 A — GET /volumes ya no reparte ningún enlace @api", () => {
  test("A1 — sin sesión: ningún volumen trae enlaces ni rutas, tampoco los gratuitos", async ({ request }) => {
    const res = await request.get(`${API}/volumes`);
    const json = await res.json().catch(() => null);
    expect(res.status()).toBe(200);
    const vols = (json.data && json.data.volumes) || [];
    test.skip(vols.length === 0, "catálogo vacío: corre `node seed_volumenes_emulador.js --apply`");
    const gratis = vols.filter((v) => v.gratis === true);
    expect(gratis.length, "hay volúmenes gratuitos en el catálogo").toBeGreaterThan(0);
    for (const v of vols) {
      expect(v.pdfUrl, `${v.key}: sin enlace de PDF`).toBe("");
      expect(v.audioUrl, `${v.key}: sin enlace de audio`).toBe("");
      for (const campo of ["pdfPath", "audioPath", "pdfUrlAnterior", "audioUrlAnterior"]) {
        expect(v, `${v.key}: no viaja ${campo}`).not.toHaveProperty(campo);
      }
      expect(typeof v.tienePdf, `${v.key}: dice si tiene PDF`).toBe("boolean");
      expect(typeof v.tieneAudio, `${v.key}: dice si tiene audio`).toBe("boolean");
    }
    expect(JSON.stringify(vols), "ninguna ruta privada en la respuesta").not.toContain("academia/");
  });
});

test.describe("BL-114 B — POST /public/recursos @api", () => {
  test("B1 — solicitud válida: 201 y el prospecto queda guardado con sus datos y un enlace de 7 días", async ({ request }) => {
    const r = await enviar(request, SOLICITUD);
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(201);
    expect(r.json.data).toEqual({ ok: true });
    expect(JSON.stringify(r.json), "la respuesta no trae el enlace").not.toMatch(/recursos\?t=|token/i);

    const doc = await db().collection("leads").doc(CORREO).get();
    expect(doc.exists, "se guardó el prospecto").toBe(true);
    const lead = doc.data();
    expect([lead.nombre, lead.email, lead.pais, lead.telefono, lead.quiereNovedades, lead.source])
      .toEqual([SOLICITUD.nombre, CORREO, "MX", TEL, true, "recursos-gratuitos"]);
    expect(lead.telefonoLada, "el código del país se guarda aparte del teléfono").toBe("52");
    expect(lead.novedadesAceptadasEl, "fecha en que aceptó novedades").toBeTruthy();
    expect(lead.recursosEnvios.length, "un correo anotado").toBe(1);
    expect(lead.delivered, "aún no abre el enlace").toBe(false);

    const accesos = await db().collection("leads_accesos").where("email", "==", CORREO).get();
    expect(accesos.size, "un enlace emitido").toBe(1);
    const acceso = accesos.docs[0];
    expect(acceso.id, "el documento es la huella, no el token").toMatch(/^[a-f0-9]{64}$/);
    const dias = (acceso.data().venceEl.toDate().getTime() - Date.now()) / DIA;
    expect(dias, "vence en 7 días").toBeGreaterThan(6.9);
    expect(dias).toBeLessThanOrEqual(7);
    expect(JSON.stringify(acceso.data()), "no se guarda el token").not.toMatch(/token/i);
  });

  test("B2 — el mismo correo otra vez: respuesta idéntica, un solo prospecto, y la casilla no se retira sola", async ({ request }) => {
    const antes = await db().collection("leads").doc(CORREO).get();
    test.skip(!antes.exists, "depende de B1");
    const r = await enviar(request, { ...SOLICITUD, nombre: `Otro nombre ${S}`, quiereNovedades: false, telefono: "" });
    expect(r.status).toBe(201);
    expect(r.json.data, "misma respuesta que la primera vez").toEqual({ ok: true });
    const lead = (await db().collection("leads").doc(CORREO).get()).data();
    expect(lead.requests, "cuenta las dos solicitudes").toBe(antes.data().requests + 1);
    expect(lead.nombre, "actualiza el nombre").toBe(`Otro nombre ${S}`);
    expect(lead.telefono, "no borra el teléfono que ya tenía").toBe(TEL);
    expect(lead.quiereNovedades, "sigue aceptando novedades").toBe(true);
    const accesos = await db().collection("leads_accesos").where("email", "==", CORREO).get();
    expect(accesos.size, "segundo enlace; el primero sigue vivo").toBe(2);
  });

  test("B3 — datos inválidos: 422 con el campo señalado, y no se guarda nada", async ({ request }) => {
    const malo = `${USUARIO}+bl114malo${S}@${DOMINIO}`.toLowerCase();
    const casos = [
      ["correo mal escrito", { ...SOLICITUD, email: "no-es-correo" }, "email"],
      ["país fuera de la lista", { ...SOLICITUD, email: malo, pais: "XX" }, "pais"],
      ["sin país", { nombre: "Ana", email: malo }, "pais"],
      ["nombre de una letra", { ...SOLICITUD, email: malo, nombre: "A" }, "nombre"],
      ["teléfono de México con 9 dígitos", { ...SOLICITUD, email: malo, telefono: "551234567" }, "telefono"],
    ];
    for (const [nota, cuerpo, campo] of casos.slice(0, 4)) {
      const r = await enviar(request, cuerpo, ip(10));
      expect(r.status, nota).toBe(422);
      expect(JSON.stringify(r.json.errors), `${nota}: señala ${campo}`).toContain(campo);
    }
    const [nota, cuerpo, campo] = casos[4];
    const r = await enviar(request, cuerpo, ip(11));
    expect(r.status, nota).toBe(422);
    expect(JSON.stringify(r.json.errors), `${nota}: señala ${campo}`).toContain(campo);
    expect((await db().collection("leads").doc(malo).get()).exists, "ningún prospecto con datos inválidos").toBe(false);
  });

  test("B4 — la sexta solicitud seguida desde la misma IP se frena con 429", async ({ request }) => {
    // Cuerpos inválidos a propósito: agotan el límite sin mandar ni un correo.
    for (let i = 0; i < 5; i++) {
      const r = await enviar(request, { nombre: "x" }, IP_LIMITE);
      expect(r.status, `intento ${i + 1}`).toBe(422);
    }
    const sexta = await enviar(request, SOLICITUD, IP_LIMITE);
    expect(sexta.status).toBe(429);
    expect(sexta.headers["retry-after"], "dice cuánto esperar").toBeTruthy();
  });
});

test.describe("BL-114 C — la página /recursos y la sesión del taller (emulador) @api", () => {
  test.beforeAll(async () => {
    if (!EMU) return;
    const sube = await fetch(`http://${STORAGE_HOST}/v0/b/${BUCKET}/o?name=${encodeURIComponent(RUTA)}`, {
      method: "POST",
      headers: { "Content-Type": "application/pdf", Authorization: "Bearer owner" },
      body: CONTENIDO,
    });
    if (!sube.ok) throw new Error(`No se pudo subir el archivo de prueba al Storage del emulador (${sube.status}). ¿Está corriendo en ${STORAGE_HOST}?`);
    ctx.subido = true;
    const doc = await db().collection("volumes").doc("v0").get();
    if (!doc.exists) throw new Error("No existe volumes/v0: corre `node seed_volumenes_emulador.js --apply`.");
    ctx.v0Previo = doc.data();
    await db().collection("volumes").doc("v0").set({ gratis: true, visible: true, pdfPath: RUTA, pdfUrl: "" }, { merge: true });
    // Dos enlaces fabricados aquí: uno vigente y uno que venció hace un minuto.
    await db().collection("leads_accesos").doc(huella(TOKEN_BUENO)).set({
      email: CORREO, venceEl: new Date(Date.now() + 7 * DIA), createdAt: new Date(), usos: 0,
    });
    await db().collection("leads_accesos").doc(huella(TOKEN_VENCIDO)).set({
      email: CORREO, venceEl: new Date(Date.now() - 60 * 1000), createdAt: new Date(Date.now() - 7 * DIA), usos: 0,
    });
  });

  test("C1 — enlace vigente: solo los gratuitos, con un enlace que sí abre el archivo", async ({ request }) => {
    test.skip(!EMU, "solo emulador; en QA se revisa con el guion manual (el token viaja en el correo)");
    const r = await abrir(request, TOKEN_BUENO);
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    expect(r.headers["cache-control"], "no se guarda en caché").toContain("no-store");
    const vols = r.data.volumenes;
    expect(vols.length, "trae volúmenes").toBeGreaterThan(0);
    const catalogo = (await db().collection("volumes").get()).docs.map((d) => ({ key: d.id, ...d.data() }));
    const delGoteo = new Set(catalogo.filter((v) => v.gratis !== true).map((v) => v.key));
    for (const v of vols) expect(delGoteo.has(v.key), `${v.key} no es del goteo`).toBe(false);
    expect(JSON.stringify(vols), "sin rutas privadas como campo").not.toMatch(/"pdfPath"|"audioPath"/);
    const v0 = vols.find((v) => v.key === "v0");
    expect(v0.pdfUrl, "v0 trae enlace de PDF").toBeTruthy();
    const bajado = await fetch(v0.pdfUrl);
    expect(bajado.status, "el enlace entregado abre el archivo").toBe(200);
    expect(await bajado.text()).toBe(CONTENIDO);
    expect(new Date(r.data.venceEl).getTime(), "dice cuándo vence").toBeGreaterThan(Date.now());
    // Abrir la página anota el uso y marca al prospecto como entregado.
    const acceso = (await db().collection("leads_accesos").doc(huella(TOKEN_BUENO)).get()).data();
    expect(acceso.usos).toBeGreaterThanOrEqual(1);
  });

  test("C2 — enlace vencido, inventado o mal formado: 410 con el mismo mensaje y sin volúmenes", async ({ request }) => {
    test.skip(!EMU, "solo emulador; en QA se revisa con el guion manual");
    const respuestas = [];
    for (const token of [TOKEN_VENCIDO, nuevoToken(), "abc", "..%2F..%2Fvolumes"]) {
      const r = await abrir(request, token);
      expect(r.status, `token ${token.slice(0, 8)}…`).toBe(410);
      expect(JSON.stringify(r.json), "sin enlaces").not.toMatch(/pdfUrl|audioUrl|academia\//);
      respuestas.push(JSON.stringify(r.json));
    }
    expect(new Set(respuestas).size, "no distingue el motivo").toBe(1);
  });

  test("C3 — con la sesión del Dueño, Academy sigue entregando el gratuito ya protegido", async ({ request }) => {
    test.skip(!EMU, "solo emulador; en QA se revisa con el guion manual");
    const res = await request.get(`${API}/academy/volumes`, { headers: await authHeaders() });
    const json = await res.json().catch(() => null);
    expect(res.status(), JSON.stringify(json).slice(0, 300)).toBe(200);
    const v0 = json.data.volumenes.find((v) => v.key === "v0");
    expect([v0.gratis, v0.desbloqueado, v0.motivo]).toEqual([true, true, "gratis"]);
    expect(v0.pdfUrl, "v0 trae enlace de PDF").toBeTruthy();
    const bajado = await fetch(v0.pdfUrl);
    expect(bajado.status, "el enlace de la sesión abre el archivo").toBe(200);
    expect(await bajado.text()).toBe(CONTENIDO);
  });

  test("C4 — el archivo del gratuito no se puede leer directo (ni conociendo la ruta)", async () => {
    test.skip(!EMU, "solo emulador; en QA se revisa con el guion manual");
    const directo = await fetch(`${objeto(RUTA)}?alt=media`);
    expect(directo.status, "lectura directa sin sesión").toBe(403);
  });
});
