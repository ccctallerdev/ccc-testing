const { test, expect } = require("@playwright/test");
const { modo } = require("../../adminFlex");
const { signIn, claimsOf } = require("../../qaAuth");

/**
 * ─────────────────────────────────────────────────────────────────────────
 * BL-76 — TUTORIAL DE BIENVENIDA: la casilla "No volver a mostrar el
 * tutorial" se guarda en la cuenta del usuario  @api
 * (rama feat/tutorial-bienvenida-api) — escrito NUEVO
 *
 * Contrato que este spec fija:
 *   1. PUT /users/me { hideTutorial: true|false } guarda la preferencia del
 *      PROPIO usuario, con cualquier rol (es su perfil, no gestión de usuarios).
 *   2. GET /users/:uid (lo que lee la web al iniciar sesión) la devuelve.
 *   3. Guardarla no cambia nombre, rol ni taller.
 *   4. Un valor que no es verdadero/falso → 422 y no se guarda nada.
 *   5. Sin sesión → 401.
 *
 * El spec descubre el uid de cada cuenta desde su propio token y al terminar
 * DEJA LA CASILLA EN `true`: las cuentas de prueba no deben abrir el tutorial
 * (taparía la pantalla en los demás specs de UI).
 *
 * CÓMO CORRE:
 *   EMULADORES: emuladores + backend local + seed_emulator_user.js +
 *   seed_roles_emulador.js
 *     npx playwright test --project=qa tests/qa/BL-76_tutorial-bienvenida.api.spec.js
 *   REFAC: $env:AUTH_REAL="1"; SEED_EMAIL/SEED_PASSWORD (Dueño) y
 *     ROL_<ROL>_EMAIL / ROL_<ROL>_PASS de los demás.
 * ─────────────────────────────────────────────────────────────────────────
 */

const API = process.env.API || "http://localhost:3001/v1";
const EMU = modo === "emulador";

const cuenta = (clave, emailEmu) => ({
  email: process.env[`ROL_${clave}_EMAIL`] || (EMU ? emailEmu : undefined),
  pass: process.env[`ROL_${clave}_PASS`] || (EMU ? "prueba123" : undefined),
});

const ROLES = [
  { nombre: "Dueño", clave: "DUENO",
    email: process.env.ROL_DUENO_EMAIL || process.env.SEED_EMAIL || (EMU ? "prueba@ccc.test" : undefined),
    pass: process.env.ROL_DUENO_PASS || process.env.SEED_PASSWORD || (EMU ? "prueba123" : undefined) },
  { nombre: "Administrador", clave: "ADMINISTRADOR", ...cuenta("ADMINISTRADOR", "admin@ccc.test") },
  { nombre: "Asesor", clave: "ASESOR", ...cuenta("ASESOR", "asesor@ccc.test") },
  { nombre: "Recepción", clave: "RECEPCION", ...cuenta("RECEPCION", "recepcion@ccc.test") },
  { nombre: "Compras", clave: "COMPRAS", ...cuenta("COMPRAS", "compras@ccc.test") },
  { nombre: "Mecánico", clave: "MECANICO", ...cuenta("MECANICO", "mecanico@ccc.test") },
];

async function call(request, method, path, body, headers) {
  const res = await request[method](`${API}${path}`, {
    headers: headers || {},
    ...(body ? { data: body } : {}),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status(), body: json, data: json?.data ?? json };
}

test.describe.configure({ mode: "default" });

test.describe("BL-76 — la casilla del tutorial se guarda en la cuenta @api", () => {
  for (const rol of ROLES) {
    test(`BL-76 — ${rol.nombre}`, async ({ request }) => {
      test.skip(!rol.email || !rol.pass, `Sin credenciales para ${rol.nombre} (ROL_${rol.clave}_EMAIL/PASS)`);

      const token = await signIn(rol.email, rol.pass);
      const headers = { Authorization: `Bearer ${token}` };
      const uid = claimsOf(token).user_id;
      expect(uid, "uid en el token").toBeTruthy();
      const leer = async () => {
        const r = await call(request, "get", `/users/${uid}`, null, headers);
        expect(r.status, `GET /users/${uid}: ${JSON.stringify(r.body)}`).toBe(200);
        return r.data;
      };

      const antes = await leer();
      try {
        // 1 y 2 — se guarda en true y la lectura de inicio de sesión lo trae
        const marcar = await call(request, "put", "/users/me", { hideTutorial: true }, headers);
        expect(marcar.status, JSON.stringify(marcar.body)).toBe(200);
        expect(marcar.data?.hideTutorial).toBe(true);
        expect((await leer()).hideTutorial).toBe(true);

        // …y se puede volver a false (casilla desmarcada desde el menú de perfil)
        const desmarcar = await call(request, "put", "/users/me", { hideTutorial: false }, headers);
        expect(desmarcar.status, JSON.stringify(desmarcar.body)).toBe(200);
        const despues = await leer();
        expect(despues.hideTutorial).toBe(false);

        // 3 — nada más cambió
        for (const campo of ["name", "firstSurname", "rol", "idWorkshop", "email", "isActive"]) {
          expect(despues[campo], `el campo ${campo} no debe cambiar`).toEqual(antes[campo]);
        }

        // 4 — valores que no son verdadero/falso
        for (const malo of ["true", 1, "si"]) {
          const r = await call(request, "put", "/users/me", { hideTutorial: malo }, headers);
          expect(r.status, `hideTutorial=${JSON.stringify(malo)} → ${JSON.stringify(r.body)}`).toBe(422);
        }
        expect((await leer()).hideTutorial, "un valor inválido no se guarda").toBe(false);
      } finally {
        // Las cuentas de prueba se quedan SIN tutorial.
        await call(request, "put", "/users/me", { hideTutorial: true }, headers);
      }
    });
  }

  test("BL-76 — sin sesión no se puede guardar", async ({ request }) => {
    const r = await call(request, "put", "/users/me", { hideTutorial: true });
    expect(r.status).toBe(401);
  });
});
