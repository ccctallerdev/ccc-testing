const { test, expect } = require("@playwright/test");
const { db, auth, modo } = require("../../adminFlex");
const { authHeaders } = require("#apiToken");
const { headersFor, forget } = require("../../qaAuth");

/**
 * ═══════════════════════════════════════════════════════════════════════
 * BL-6 — Cambio de correo con verificación: cliente desde el taller y
 * usuarios del equipo @api
 * (rama feat/bl-6-cambio-correo-api) — escrito NUEVO para la rama
 * ═══════════════════════════════════════════════════════════════════════
 *
 *   Reglas (decisiones de Dev, 28-oct y 22-dic):
 *   CLIENTE (el taller edita el correo)
 *     · verificado                         → bloqueado (409 EMAIL_LOCKED), sin reenvío
 *     · sin verificar, cuenta del TALLER   → cambio inmediato + reenvío de activación
 *     · sin verificar, cuenta de la APP    → el correo NO cambia; queda pendiente
 *                                            hasta que se confirme desde el buzón nuevo
 *     · POST /clients/:id/resend-email     → reenvía lo que le falte abrir
 *   USUARIOS DEL EQUIPO
 *     · PUT /users/:id con otro correo     → 422 (antes: 200 y se descartaba)
 *     · POST /users/:id/email-change       → pendiente; el usuario sigue entrando
 *                                            con el correo de antes
 *     · GET /users                         → trae emailVerified y pendingEmail
 *     · POST /users (alta)                 → manda la verificación (verificationSent)
 *
 *   Qué valida este spec y qué no:
 *     SÍ → respuestas, y el estado guardado en Auth, `users` y `clients`.
 *     NO → que el correo llegó ni lo que dice (guion PRUEBAS_MANUALES_BL-6 y
 *          unit del back: npm run test:bl-6:unit). La confirmación del enlace
 *          se SIMULA con el Admin SDK (cambia el correo en Auth y lo marca
 *          verificado, que es lo que hace Firebase al abrir el enlace).
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ─────────────────────────
 *   Local (emuladores + back de la rama en :3001):
 *     npx playwright test --project=qa tests/qa/BL-6_cambio-correo.api.spec.js
 *   Contra QA (con la rama desplegada en refac):
 *     $env:API = "https://v1-hirpfgw7sa-uc.a.run.app/v1"; $env:ID_WORKSHOP = "<taller de refac>"
 *     $env:SEED_EMAIL = "<dueño>"; $env:SEED_PASSWORD = "<contraseña>"
 *     npx playwright test --project=qa tests/qa/BL-6_cambio-correo.api.spec.js
 *   Opcional: $env:BL6_CORREO_BASE = "tu.correo@gmail.com" (los correos de
 *   prueba salen como tu.correo+bl6…@gmail.com; el back local SÍ manda correo).
 *
 * ── ROJO ESPERADO sin el cambio ───────────────────────────────────────────
 *   A1 (falta `origin`), A2 (falta `emailChange`/`previousEmail`), A3 y A5
 *   (404: la ruta no existe), B2–B6 (hoy el correo de la cuenta de la app se
 *   cambia al momento), C1 (falta `verificationSent`), C2, C3 (hoy 200),
 *   C4–C8 (404).
 * ═══════════════════════════════════════════════════════════════════════
 */

const API = (process.env.API || "http://localhost:3001/v1").replace(/\/+$/, "");
const ID_WORKSHOP = process.env.ID_WORKSHOP || (modo === "emulador" ? "taller-prueba" : null);
const S = String(Date.now()).slice(-7);
const BASE = process.env.BL6_CORREO_BASE || "ccctallerdev@gmail.com";
const [USUARIO, DOMINIO] = BASE.split("@");
const correo = (tag) => `${USUARIO}+bl6${tag}${S}@${DOMINIO}`.toLowerCase();
const tel = (n) => `55${S}${n}`; // 10 dígitos exactos (OBS31-08)

// A: cliente dado de alta por el taller. B: cliente que se registró en la app.
const A = { name: `Cliente Taller BL6 ${S}`, e1: correo("a1"), e2: correo("a2"), e3: correo("a3"), phone: tel(1) };
const B = { name: `Cliente App BL6 ${S}`, e1: correo("b1"), e2: correo("b2"), phone: tel(2), password: `Bl6-${S}-app` };
// U: usuario del equipo creado por el dueño.
const U = { e1: correo("u1"), e2: correo("u2"), phone: tel(3), password: `Bl6_${S}_Usr!` };

const ctx = { clientA: null, uidA: null, clientB: null, uidB: null, uidU: null, miUid: null };

async function llamar(request, headers, method, path, body) {
  const res = await request[method](`${API}${path}`, { headers: headers || {}, ...(body ? { data: body } : {}) });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}
const comoDueno = async (request, method, path, body) => llamar(request, await authHeaders(), method, path, body);
const txt = (r) => JSON.stringify(r.body).slice(0, 400);
const q = `?idWorkshop=${encodeURIComponent(ID_WORKSHOP || "")}`;

/** Lo que hace Firebase cuando alguien abre el enlace de confirmar el cambio. */
async function simularConfirmacion(uid, nuevo) {
  await auth().updateUser(uid, { email: nuevo, emailVerified: true });
}

test.describe.configure({ mode: "default" });

test.beforeAll(() => {
  if (!ID_WORKSHOP) throw new Error('Falta ID_WORKSHOP (taller de refac). Ej.: $env:ID_WORKSHOP="05Pf5VZ7IGCbi6JA8ObU"');
});

test.afterAll(async () => {
  // Limpieza de lo que creó el spec (cuentas y expedientes de prueba).
  for (const uid of [ctx.uidA, ctx.uidB, ctx.uidU].filter(Boolean)) {
    await auth().deleteUser(uid).catch(() => {});
    await db().collection("users").doc(uid).delete().catch(() => {});
  }
  for (const c of [ctx.clientA, ctx.clientB].filter(Boolean)) {
    const toks = await db().collection("tokens").where("idClient", "==", c).get().catch(() => null);
    if (toks) for (const t of toks.docs) await t.ref.delete().catch(() => {});
    await db().collection("clients").doc(c).delete().catch(() => {});
  }
});

test.describe("BL-6 A — cliente con cuenta creada por el TALLER @api", () => {
  test("A1 — el alta marca el origen y Editar cliente lo recibe", async ({ request }) => {
    const alta = await comoDueno(request, "post", "/clients/with-account", {
      fullName: A.name, email: A.e1, phone: A.phone, createdBy: "spec-bl6", idWorkshop: ID_WORKSHOP,
    });
    expect(alta.status, `with-account A: ${txt(alta)}`).toBe(201);
    ctx.clientA = alta.data.client.id;
    ctx.uidA = (await auth().getUserByEmail(A.e1)).uid;

    const u = (await db().collection("users").doc(ctx.uidA).get()).data();
    expect(u.origen, "la cuenta creada por el taller debe nacer con origen 'taller'").toBe("taller");

    const g = await comoDueno(request, "get", `/clients/${ctx.clientA}${q}`);
    expect(g.status, txt(g)).toBe(200);
    expect(g.data.account).toMatchObject({ hasAccount: true, emailVerified: false, origin: "taller", pendingEmail: null, previousEmail: null });
  });

  test("A2 — cambio de correo: INMEDIATO, y se guarda el correo anterior", async ({ request }) => {
    test.skip(!ctx.clientA, "A1 no creó al cliente");
    const r = await comoDueno(request, "put", `/clients/${ctx.clientA}${q}`, { email: A.e2 });
    expect(r.status, txt(r)).toBe(200);
    expect(r.data.emailChange).toBe("inmediato");
    expect(r.data.emailChanged).toBe(true);
    expect(r.data.email).toBe(A.e2);
    expect(r.data.account).toMatchObject({ emailVerified: false, origin: "taller", pendingEmail: null, previousEmail: A.e1 });
    expect(r.data, "campos internos no viajan").not.toHaveProperty("_authEmail");

    expect((await auth().getUser(ctx.uidA)).email).toBe(A.e2);
    expect((await db().collection("users").doc(ctx.uidA).get()).data().email).toBe(A.e2);
    const c = (await db().collection("clients").doc(ctx.clientA).get()).data();
    expect(c.email).toBe(A.e2);
    expect(c.previousEmail).toBe(A.e1);
  });

  test("A3 — «Reenviar correo» manda la ACTIVACIÓN al correo vigente", async ({ request }) => {
    test.skip(!ctx.clientA, "A1 no creó al cliente");
    const r = await comoDueno(request, "post", `/clients/${ctx.clientA}/resend-email${q}`, {});
    expect(r.status, txt(r)).toBe(200);
    expect(r.data).toMatchObject({ sent: true, kind: "activacion", to: A.e2 });
  });

  test("A4 — ya verificado: el correo queda BLOQUEADO", async ({ request }) => {
    test.skip(!ctx.uidA, "A1 no creó la cuenta");
    await auth().updateUser(ctx.uidA, { emailVerified: true });
    const g = await comoDueno(request, "get", `/clients/${ctx.clientA}${q}`);
    expect(g.data.account.emailVerified).toBe(true);

    const r = await comoDueno(request, "put", `/clients/${ctx.clientA}${q}`, { email: A.e3 });
    expect(r.status, txt(r)).toBe(409);
    expect(r.data.code).toBe("EMAIL_LOCKED");
    expect((await auth().getUser(ctx.uidA)).email, "nada cambió").toBe(A.e2);
  });

  test("A5 — ya verificado: no hay nada que reenviar (el botón desaparece)", async ({ request }) => {
    test.skip(!ctx.uidA, "A1 no creó la cuenta");
    const r = await comoDueno(request, "post", `/clients/${ctx.clientA}/resend-email${q}`, {});
    expect(r.status, txt(r)).toBe(409);
    expect(r.data.code).toBe("EMAIL_VERIFIED");
  });
});

test.describe("BL-6 B — cliente que se registró solo en la APP (sin verificar) @api", () => {
  test("B1 — el registro marca el origen 'app'", async ({ request }) => {
    const alta = await llamar(request, null, "post", "/public/signup", {
      name: "Cliente", firstSurname: `App${S}`, email: B.e1, phone: B.phone, password: B.password,
    });
    expect(alta.status, `signup B: ${txt(alta)}`).toBe(201);
    ctx.uidB = alta.data.uid;
    expect((await db().collection("users").doc(ctx.uidB).get()).data().origen).toBe("app");

    const afil = await comoDueno(request, "post", "/clients/with-account", {
      fullName: B.name, email: B.e1, phone: B.phone, createdBy: "spec-bl6", idWorkshop: ID_WORKSHOP,
    });
    expect(afil.status, `with-account B: ${txt(afil)}`).toBe(201);
    ctx.clientB = afil.data.client.id;

    const g = await comoDueno(request, "get", `/clients/${ctx.clientB}${q}`);
    expect(g.data.account).toMatchObject({ hasAccount: true, emailVerified: false, origin: "app" });
  });

  test("B2 — correo de otra persona: rechazo a secas, sin decir de quién es", async ({ request }) => {
    test.skip(!ctx.clientB || !ctx.clientA, "faltan los clientes A y B");
    const r = await comoDueno(request, "put", `/clients/${ctx.clientB}${q}`, { email: A.e2 });
    expect(r.status, txt(r)).toBe(409);
    expect(r.data.code).toBe("CLIENT_EXISTS");
    const cuerpo = JSON.stringify(r.body);
    expect(cuerpo, "no debe revelar nombre ni teléfono del otro cliente").not.toContain(A.name);
    expect(cuerpo).not.toContain(A.phone);
  });

  test("B3 — cambio de correo: queda PENDIENTE y el correo actual no se toca", async ({ request }) => {
    test.skip(!ctx.clientB, "B1 no creó al cliente");
    // El alta desde el taller (with-account) ya liga el expediente a la cuenta
    // que encuentra con ese correo; el cambio de correo no debe mover ese vínculo.
    const vinculoAntes = (await db().collection("clients").doc(ctx.clientB).get()).data().idUser ?? null;
    const r = await comoDueno(request, "put", `/clients/${ctx.clientB}${q}`, { email: B.e2 });
    expect(r.status, txt(r)).toBe(200);
    expect(r.data.emailChange).toBe("pendiente");
    expect(r.data.emailChanged, "el correo del cliente sigue siendo el mismo").toBe(false);
    expect(r.data.email).toBe(B.e1);
    expect(r.data.account).toMatchObject({ emailVerified: false, origin: "app", pendingEmail: B.e2 });
    expect(typeof r.data.verificationSent).toBe("boolean");
    expect(r.data).not.toHaveProperty("pendingEmailUid");

    const cuenta = await auth().getUser(ctx.uidB);
    expect(cuenta.email, "Auth no cambia hasta que se confirme").toBe(B.e1);
    expect((await db().collection("users").doc(ctx.uidB).get()).data().pendingEmail).toBe(B.e2);
    const c = (await db().collection("clients").doc(ctx.clientB).get()).data();
    expect(c.email).toBe(B.e1);
    expect(c.pendingEmail).toBe(B.e2);
    expect(c.idUser ?? null, "pedir el cambio no mueve el vínculo del expediente con la cuenta").toBe(vinculoAntes);
  });

  test("B4 — «Reenviar correo» manda el enlace del CAMBIO al correo nuevo", async ({ request }) => {
    test.skip(!ctx.clientB, "B1 no creó al cliente");
    const r = await comoDueno(request, "post", `/clients/${ctx.clientB}/resend-email${q}`, {});
    expect(r.status, txt(r)).toBe(200);
    expect(r.data).toMatchObject({ sent: true, kind: "cambio", to: B.e2 });
  });

  test("B5 — volver a escribir el correo vigente CANCELA el cambio pendiente", async ({ request }) => {
    test.skip(!ctx.clientB, "B1 no creó al cliente");
    const r = await comoDueno(request, "put", `/clients/${ctx.clientB}${q}`, { email: B.e1 });
    expect(r.status, txt(r)).toBe(200);
    expect(r.data.account.pendingEmail).toBeNull();
    expect((await db().collection("users").doc(ctx.uidB).get()).data().pendingEmail ?? null).toBeNull();
    // Se vuelve a pedir para el caso siguiente.
    const otra = await comoDueno(request, "put", `/clients/${ctx.clientB}${q}`, { email: B.e2 });
    expect(otra.data.emailChange).toBe("pendiente");
  });

  test("B6 — al confirmar, el expediente se pone al día y guarda el correo anterior", async ({ request }) => {
    test.skip(!ctx.uidB || !ctx.clientB, "B1 no creó la cuenta");
    await simularConfirmacion(ctx.uidB, B.e2);
    const g = await comoDueno(request, "get", `/clients/${ctx.clientB}${q}`);
    expect(g.status, txt(g)).toBe(200);
    expect(g.data.email).toBe(B.e2);
    expect(g.data.account).toMatchObject({ emailVerified: true, pendingEmail: null, previousEmail: B.e1 });

    const c = (await db().collection("clients").doc(ctx.clientB).get()).data();
    expect(c.email).toBe(B.e2);
    expect(c.idUser, "ya confirmado, el expediente queda ligado a la cuenta").toBe(ctx.uidB);
    expect((await db().collection("users").doc(ctx.uidB).get()).data().email).toBe(B.e2);
  });
});

test.describe("BL-6 C — usuarios del equipo @api", () => {
  test("C1 — el alta de un usuario manda la verificación y nace sin verificar", async ({ request }) => {
    const alta = await comoDueno(request, "post", "/users", {
      name: "Prueba", firstSurname: "Correo", secondSurname: "BL6",
      email: U.e1, phone: U.phone, password: U.password,
      rol: "MECANICO", country: "México", idWorkshop: ID_WORKSHOP,
    });
    expect(alta.status, `alta U: ${txt(alta)}`).toBe(201);
    ctx.uidU = alta.data.id ?? alta.data.uid;
    expect(typeof alta.data.verificationSent, "el alta debe decir si mandó la verificación").toBe("boolean");
    expect(alta.data.emailVerified).toBe(false);
  });

  test("C2 — el panel de Usuarios recibe el estado del correo", async ({ request }) => {
    test.skip(!ctx.uidU, "C1 no creó al usuario");
    const l = await comoDueno(request, "get", `/users${q}`);
    expect(l.status, txt(l)).toBe(200);
    const u = (l.data.users || []).find((x) => x.id === ctx.uidU);
    expect(u, "el usuario nuevo debe salir en la lista").toBeTruthy();
    expect(u.emailVerified).toBe(false);
    expect(u.pendingEmail ?? null).toBeNull();
  });

  test("C3 — PUT /users/:id con OTRO correo se rechaza (antes: 200 y no hacía nada)", async ({ request }) => {
    test.skip(!ctx.uidU, "C1 no creó al usuario");
    const r = await comoDueno(request, "put", `/users/${ctx.uidU}${q}`, { email: U.e2, name: "Prueba" });
    expect(r.status, txt(r)).toBe(422);
    expect((await db().collection("users").doc(ctx.uidU).get()).data().email).toBe(U.e1);
    // El formulario de edición manda el mismo correo: eso sí pasa.
    const ok = await comoDueno(request, "put", `/users/${ctx.uidU}${q}`, { email: U.e1, name: "Prueba Editada" });
    expect(ok.status, txt(ok)).toBe(200);
    expect(ok.data.name).toBe("Prueba Editada");
  });

  test("C4 — el dueño pide cambiar el correo de OTRO usuario: queda pendiente", async ({ request }) => {
    test.skip(!ctx.uidU, "C1 no creó al usuario");
    const r = await comoDueno(request, "post", `/users/${ctx.uidU}/email-change${q}`, { email: U.e2 });
    expect(r.status, txt(r)).toBe(200);
    expect(r.data).toMatchObject({ pendingEmail: U.e2, currentEmail: U.e1 });
    expect((await auth().getUser(ctx.uidU)).email, "Auth no cambia hasta confirmar").toBe(U.e1);
    expect((await db().collection("users").doc(ctx.uidU).get()).data().pendingEmail).toBe(U.e2);

    const l = await comoDueno(request, "get", `/users${q}`);
    const u = (l.data.users || []).find((x) => x.id === ctx.uidU);
    expect(u.pendingEmail).toBe(U.e2);
    expect(u.email).toBe(U.e1);
  });

  test("C5 — sin verificar y con cambio pendiente, el usuario SIGUE iniciando sesión", async ({ request }) => {
    test.skip(!ctx.uidU, "C1 no creó al usuario");
    forget(U.e1);
    const h = await headersFor(U.e1, U.password); // truena si no puede entrar
    const yo = await llamar(request, h, "get", `/users/${ctx.uidU}${q}`);
    expect(yo.status, txt(yo)).toBe(200);
    expect(yo.data.emailVerified).toBe(false);
    expect(yo.data.pendingEmail).toBe(U.e2);

    // Y puede pedir él mismo que le reenvíen el correo.
    const r = await llamar(request, h, "post", `/users/me/resend-verification${q}`, {});
    expect(r.status, txt(r)).toBe(200);
    expect(r.data.kind).toBe("cambio");
  });

  test("C6 — un rol que no administra usuarios NO puede cambiar correos ajenos", async ({ request }) => {
    test.skip(!ctx.uidU, "C1 no creó al usuario");
    const h = await headersFor(U.e1, U.password);
    const lista = await comoDueno(request, "get", `/users${q}`);
    const otro = (lista.data.users || []).find((x) => x.id !== ctx.uidU);
    test.skip(!otro, "el taller no tiene otro usuario contra quien probar");
    const r = await llamar(request, h, "post", `/users/${otro.id}/email-change${q}`, { email: correo("x") });
    expect(r.status, txt(r)).toBe(403);
    const r2 = await llamar(request, h, "post", `/users/${otro.id}/resend-verification${q}`, {});
    expect(r2.status, txt(r2)).toBe(403);
  });

  test("C7 — una cuenta de CLIENTE no se cambia por la ruta de usuarios", async ({ request }) => {
    test.skip(!ctx.uidA, "A1 no creó la cuenta del cliente");
    const r = await comoDueno(request, "post", `/users/${ctx.uidA}/email-change${q}`, { email: correo("y") });
    expect(r.status, txt(r)).toBe(403);
  });

  test("C8 — «Enviar verificación» desde Usuarios, y al confirmar el panel se pone al día", async ({ request }) => {
    test.skip(!ctx.uidU, "C1 no creó al usuario");
    const r = await comoDueno(request, "post", `/users/${ctx.uidU}/resend-verification${q}`, {});
    expect(r.status, txt(r)).toBe(200);
    expect(r.data).toMatchObject({ kind: "cambio", pendingEmail: U.e2 });

    await simularConfirmacion(ctx.uidU, U.e2);
    const l = await comoDueno(request, "get", `/users${q}`);
    const u = (l.data.users || []).find((x) => x.id === ctx.uidU);
    expect(u.email).toBe(U.e2);
    expect(u.emailVerified).toBe(true);
    expect(u.pendingEmail ?? null).toBeNull();
    expect((await db().collection("users").doc(ctx.uidU).get()).data().email).toBe(U.e2);

    // Ya verificado y sin cambio pendiente: no hay nada que mandar.
    const otra = await comoDueno(request, "post", `/users/${ctx.uidU}/resend-verification${q}`, {});
    expect(otra.status, txt(otra)).toBe(409);
  });
});
