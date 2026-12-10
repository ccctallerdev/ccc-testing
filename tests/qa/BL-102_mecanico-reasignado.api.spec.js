const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { headersFor, claimsOf } = require("../../qaAuth");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-102 — AL REASIGNAR EL MECÁNICO DESDE SERVICIOS, EL MECÁNICO NUEVO NO VE
 * EL AUTO  @api
 * (rama fix/bl-102-mecanico-reasignado-api) — escrito NUEVO
 *
 * Síntoma (9-dic, emulador, al recorrer BL-94): el Dueño reasigna la OS 135 a
 * otro mecánico desde Servicios; la tarjeta lo muestra asignado, pero ese
 * mecánico entra y ve "No tienes autos asignados" / "0 autos en servicio".
 *
 * Causa (lectura de código): Servicios guarda `assigned_mechanic` como texto
 * JSON (`{"type":"registered","id":"<uid>"}`) y el uid en
 * `assigned_mechanic_id`. El back aplica el alcance "solo lo suyo" del
 * mecánico comparando `assigned_mechanic == uid` (lista y GET /entries/:id).
 * Una entrada nueva guarda el uid a secas, así que funciona hasta la primera
 * reasignación.
 *
 * Contrato que este spec fija:
 *   1. Recién reasignada desde Servicios (formato JSON), el mecánico la ve en
 *      su lista y la puede abrir.
 *   2. Una entrada creada con su uid a secas la sigue viendo (formato de alta).
 *   3. El alcance NO se afloja: no ve la de otro mecánico (en ninguno de los
 *      dos formatos), ni una asignada a un mecánico EXTERNO aunque el nombre
 *      libre coincida con su uid.
 *
 * ESTE SPEC NACE EN ROJO (caso 3).
 *
 * CÓMO CORRE:
 *   EMULADORES: emuladores + backend local + seed_emulator_user.js +
 *   seed_roles_emulador.js
 *     npx playwright test --project=qa tests/qa/BL-102_mecanico-reasignado.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; ID_WORKSHOP, SEED_EMAIL/SEED_PASSWORD (Dueño),
 *     ROL_MECANICO_EMAIL/ROL_MECANICO_PASS.
 * ─────────────────────────────────────────────────────────────────────────
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";
const ID_WORKSHOP = process.env.ID_WORKSHOP || (EMU ? "taller-prueba" : null);
if (!ID_WORKSHOP) {
  throw new Error('Falta ID_WORKSHOP (taller real de refac). Ej: $env:ID_WORKSHOP="05Pf..."');
}
const OTRO_MECANICO = process.env.MECHANIC_ID || "mecanico-prueba";
const MEC_EMAIL = process.env.ROL_MECANICO_EMAIL || (EMU ? "mecanico@ccc.test" : undefined);
const MEC_PASS = process.env.ROL_MECANICO_PASS || (EMU ? "prueba123" : undefined);

// Únicos por corrida. Teléfono: EXACTAMENTE 10 dígitos (estándar OBS31-08).
const S = String(Date.now()).slice(-7);

let mecHeaders;
let mecUid;
let clientId;
let carA; // auto de la OS que se reasigna
let carB; // auto de la OS creada con el uid a secas
let osReasignada; // nace con otro mecánico; se reasigna como lo hace Servicios
let osDeAlta; // nace con el uid del mecánico a secas

async function call(request, method, path, body, headers) {
  const res = await request[method](`${API}${path}`, {
    headers: headers || (await authHeaders()),
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const idOf = (d) => d?.id ?? d?.entryId ?? d?._id ?? d;

/** Un auto solo puede tener UNA orden activa (409): cada OS del spec lleva su propio auto. */
async function crearAuto(request, n) {
  const auto = await call(request, "post", "/cars", {
    clientId, brand: "Nissan", model: "Versa", year: 2020,
    vin: `BL102A${n}${S}000`.slice(0, 17), codeCar: `B0${n}-${S.slice(-4)}`,
    color: "Gris", fuel: "Gasolina", transmition: "Manual", km: 48000,
  });
  expect(auto.status, JSON.stringify(auto.body)).toBeLessThan(300);
  return idOf(auto.data);
}

async function crearOS(request, assigned_mechanic, nota, carId) {
  const os = await call(request, "post", "/entries", {
    idWorkshop: ID_WORKSHOP, clientId, carId, assigned_mechanic, status: 1,
    observations: `spec BL-102 ${nota}`, registerDate: Date.now(), approvalState: "EN ESPERA",
  });
  expect(os.status, JSON.stringify(os.body)).toBeLessThan(300);
  return idOf(os.data);
}

/** Lo que manda Servicios.jsx (handleMechanicChange) al elegir un mecánico con cuenta. */
const reasignarComoServicios = (request, entryId, uid) =>
  call(request, "put", `/entries/${entryId}`, {
    assigned_mechanic: JSON.stringify({ type: "registered", id: uid }),
    assigned_mechanic_type: "registered",
    assigned_mechanic_id: uid,
    assigned_mechanic_name: "",
  });

/** Lo que manda Servicios.jsx al escribir un mecánico externo (nombre libre). */
const asignarExterno = (request, entryId, name) =>
  call(request, "put", `/entries/${entryId}`, {
    assigned_mechanic: JSON.stringify({ type: "external", name }),
    assigned_mechanic_type: "external",
    assigned_mechanic_id: name,
    assigned_mechanic_name: name,
  });

/** Ids de las órdenes que el mecánico ve en su lista (las más recientes). */
async function listaDelMecanico(request) {
  const r = await call(request, "get", `/entries?idWorkshop=${ID_WORKSHOP}&limit=100&page=1`, null, mecHeaders);
  expect(r.status, `lista del mecánico: ${JSON.stringify(r.body)}`).toBe(200);
  const entries = r.data?.entries ?? r.data?.descripcion?.entries ?? [];
  return entries.map((e) => e.id);
}
const abrirComoMecanico = (request, entryId) => call(request, "get", `/entries/${entryId}`, null, mecHeaders);

test.describe("BL-102 — el mecánico reasignado desde Servicios ve su auto @api", () => {
  test.describe.configure({ mode: "serial" });

  test("1. preparación: cuenta de mecánico, cliente y auto", async ({ request }) => {
    test.skip(!MEC_EMAIL || !MEC_PASS, "Sin credenciales de Mecánico (ROL_MECANICO_EMAIL/ROL_MECANICO_PASS)");
    mecHeaders = await headersFor(MEC_EMAIL, MEC_PASS);
    const token = String(mecHeaders.Authorization || mecHeaders.authorization || "").replace(/^Bearer\s+/i, "");
    mecUid = claimsOf(token).user_id || claimsOf(token).sub;
    expect(mecUid, "uid de la cuenta de mecánico").toBeTruthy();
    expect(mecUid, "la cuenta de mecánico no es el mecánico 'de relleno' de los specs").not.toBe(OTRO_MECANICO);

    const cliente = await call(request, "post", "/clients", {
      fullName: `Cliente BL-102 ${S}`, email: `bl102.${S}@test.com`, phone: `52${S}2`,
      idWorkshop: ID_WORKSHOP, createdBy: OTRO_MECANICO,
    });
    expect(cliente.status, JSON.stringify(cliente.body)).toBeLessThan(300);
    clientId = idOf(cliente.data);
    carA = await crearAuto(request, 1);
    carB = await crearAuto(request, 2);
  });

  test("2. control: una OS de otro mecánico no la ve ni la puede abrir", async ({ request }) => {
    test.skip(!mecHeaders, "Sin cuenta de mecánico");
    osReasignada = await crearOS(request, OTRO_MECANICO, "reasignada", carA);
    expect(await listaDelMecanico(request), "no está en su lista").not.toContain(osReasignada);
    expect((await abrirComoMecanico(request, osReasignada)).status, "abrirla responde 403").toBe(403);
  });

  test("3. EL CASO: reasignada desde Servicios (formato JSON), el mecánico la ve y la abre", async ({ request }) => {
    test.skip(!mecHeaders, "Sin cuenta de mecánico");
    const r = await reasignarComoServicios(request, osReasignada, mecUid);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);

    expect(await listaDelMecanico(request), "aparece en la lista del mecánico").toContain(osReasignada);
    const abierta = await abrirComoMecanico(request, osReasignada);
    expect(abierta.status, `abrirla: ${JSON.stringify(abierta.body)}`).toBe(200);
    expect(idOf(abierta.data)).toBe(osReasignada);
  });

  test("4. una OS creada con su uid a secas (formato del alta) la sigue viendo", async ({ request }) => {
    test.skip(!mecHeaders, "Sin cuenta de mecánico");
    osDeAlta = await crearOS(request, mecUid, "de alta", carB);
    const lista = await listaDelMecanico(request);
    expect(lista, "la de alta").toContain(osDeAlta);
    expect(lista, "y la reasignada, las dos a la vez").toContain(osReasignada);
    expect((await abrirComoMecanico(request, osDeAlta)).status).toBe(200);
  });

  test("5. el alcance no se afloja: reasignada a OTRO mecánico deja de verla", async ({ request }) => {
    test.skip(!mecHeaders, "Sin cuenta de mecánico");
    const r = await reasignarComoServicios(request, osReasignada, OTRO_MECANICO);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect(await listaDelMecanico(request), "ya no está en su lista").not.toContain(osReasignada);
    expect((await abrirComoMecanico(request, osReasignada)).status, "abrirla responde 403").toBe(403);
  });

  test("6. el alcance no se afloja: un mecánico EXTERNO cuyo nombre es su uid no le da acceso", async ({ request }) => {
    test.skip(!mecHeaders, "Sin cuenta de mecánico");
    const r = await asignarExterno(request, osReasignada, mecUid);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    expect(await listaDelMecanico(request), "no está en su lista").not.toContain(osReasignada);
    expect((await abrirComoMecanico(request, osReasignada)).status, "abrirla responde 403").toBe(403);
  });
});
