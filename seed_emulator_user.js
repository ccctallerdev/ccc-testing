/**
 * Crea el usuario de prueba en los EMULADORES (Auth + Firestore) para poder
 * iniciar sesión en la app apuntando a emuladores.
 *
 * Crea:
 *   - Usuario de Auth (emulador):  prueba@ccc.test / prueba123
 *   - users/{uid} en Firestore con rol SUPER_ADMIN (Dueño, BL-14) e idWorkshop = "taller-prueba"
 *   - workshops/{idWorkshop} mínimo
 *
 * USO:
 *   1) Ten los emuladores corriendo (firebase emulators:start ...).
 *   2) node seed_emulator_user.js
 *
 * Apunta a los emuladores por variables de entorno (ya seteadas abajo).
 */

// Apuntar firebase-admin a los emuladores ANTES de inicializar.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";

const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");

// ── Config del usuario/taller de prueba ──────────────────────────────────────
const EMAIL = process.env.SEED_EMAIL || "prueba@ccc.test";
const PASSWORD = process.env.SEED_PASSWORD || "prueba123";
const ID_WORKSHOP = process.env.ID_WORKSHOP || "taller-prueba";
// Segundo taller (AJENO al admin de prueba) para probar el aislamiento entre
// talleres: el owner de taller-prueba NO debe poder tocar este.
const ID_WORKSHOP_B = process.env.ID_WORKSHOP_B || "taller-prueba-b";
// ─────────────────────────────────────────────────────────────────────────────

initializeApp({ projectId: "ccc-taller-refac" });
const db = getFirestore();
const auth = getAuth();
const now = Date.now();

async function main() {
  console.log(`🌱 Sembrando usuario de prueba en emuladores (Auth ${process.env.FIREBASE_AUTH_EMULATOR_HOST}, Firestore ${process.env.FIRESTORE_EMULATOR_HOST})\n`);

  // 1) Usuario de Auth (emulador)
  let user;
  try {
    user = await auth.createUser({ email: EMAIL, password: PASSWORD, displayName: "Admin Prueba", emailVerified: true });
    console.log(`✅ Usuario de Auth creado: ${EMAIL} (uid ${user.uid})`);
  } catch (e) {
    if (e.code === "auth/email-already-exists") {
      user = await auth.getUserByEmail(EMAIL);
      // Reparar la contraseña al valor esperado por los tests: si alguien la
      // cambió a mano en la app, la seed la regresa a PASSWORD (idempotente).
      await auth.updateUser(user.uid, { password: PASSWORD, emailVerified: true });
      console.log(`↪️  Usuario de Auth ya existía: ${EMAIL} (uid ${user.uid}) — contraseña restablecida a la de la seed`);
    } else {
      throw e;
    }
  }
  const uid = user.uid;

  // 1b) Q20/roles: el backend ahora autoriza por el CUSTOM CLAIM firmado
  // (`role`), no por el campo de Firestore. Sin claim, TODA la API responde
  // 403 y la suite entera truena. SUPER_ADMIN = Dueño (owner) desde BL-14 (17-sep-2026).
  // Aislamiento multi-tenant: el claim firmado también lleva `idWorkshop`
  // (igual que en prod tras el Paso 1). El middleware verifyWorkshopAccess lo
  // usa para bloquear el acceso a talleres ajenos.
  await auth.setCustomUserClaims(uid, { role: "SUPER_ADMIN", idWorkshop: ID_WORKSHOP });
  console.log(`✅ Custom claim role='SUPER_ADMIN' (owner — BL-14) idWorkshop='${ID_WORKSHOP}' asignado a ${EMAIL}`);

  // 2) Doc de usuario en Firestore (la app carga userData desde aquí).
  //    El campo es `uid` (igual que en la base real), NO `id`.
  await db.collection("users").doc(uid).set(
    {
      uid,
      name: "Admin",
      firstSurname: "Prueba",
      secondSurname: "",
      email: EMAIL,
      rol: "SUPER_ADMIN",
      idWorkshop: ID_WORKSHOP,
      isActive: true,
      isDeleted: false,
      // BL-76: las cuentas de prueba no abren el tutorial de bienvenida; si no,
      // el popup taparía la pantalla en todos los specs de UI. El spec de
      // BL-76 lo enciende y lo vuelve a apagar él solo.
      hideTutorial: true,
      createdAt: now,
      updatedAt: now,
    },
    { merge: true },
  );
  console.log(`✅ Firestore users/${uid} (rol SUPER_ADMIN, idWorkshop ${ID_WORKSHOP})`);

  // 2b) Mecánico del taller (el asistente de nueva entrada exige asignar uno).
  await db.collection("users").doc("mecanico-prueba").set(
    {
      uid: "mecanico-prueba",
      name: "Mecánico",
      firstSurname: "Prueba",
      email: "mecanico@ccc.test",
      rol: "MECANICO",
      idWorkshop: ID_WORKSHOP,
      isActive: true,
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
    },
    { merge: true },
  );
  console.log("✅ Firestore users/mecanico-prueba (rol MECANICO)");

  // 2c) Usuario TECH_SUPPORT (CMS de marketing, Fase 2): edita planes públicos
  //     y contenido web en /gestion-contenido. SIN idWorkshop: es rol de
  //     plataforma, no pertenece a ningún taller. Idempotente como el admin.
  const TECH_EMAIL = process.env.TECH_EMAIL || "tech@ccc.test";
  const TECH_PASSWORD = process.env.TECH_PASSWORD || "prueba123";
  let tech;
  try {
    tech = await auth.createUser({ email: TECH_EMAIL, password: TECH_PASSWORD, displayName: "Tech Support", emailVerified: true });
    console.log(`✅ Usuario de Auth creado: ${TECH_EMAIL} (uid ${tech.uid})`);
  } catch (e) {
    if (e.code === "auth/email-already-exists") {
      tech = await auth.getUserByEmail(TECH_EMAIL);
      await auth.updateUser(tech.uid, { password: TECH_PASSWORD, emailVerified: true });
      console.log(`↪️  Usuario de Auth ya existía: ${TECH_EMAIL} — contraseña restablecida`);
    } else {
      throw e;
    }
  }
  await auth.setCustomUserClaims(tech.uid, { role: "TECH_SUPPORT" });
  await db.collection("users").doc(tech.uid).set(
    {
      uid: tech.uid,
      name: "Tech",
      firstSurname: "Support",
      secondSurname: "",
      email: TECH_EMAIL,
      rol: "TECH_SUPPORT",
      isActive: true,
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
    },
    { merge: true },
  );
  console.log(`✅ Firestore users/${tech.uid} (rol TECH_SUPPORT, sin taller) — login: ${TECH_EMAIL} / ${TECH_PASSWORD}`);

  // 3) Taller mínimo
  await db.collection("workshops").doc(ID_WORKSHOP).set(
    { id: ID_WORKSHOP, idWorkshop: ID_WORKSHOP, name: "Taller de Prueba", isDeleted: false, createdAt: now, updatedAt: now },
    { merge: true },
  );
  console.log(`✅ Firestore workshops/${ID_WORKSHOP}`);

  // 3b) Segundo taller AJENO (para el test de aislamiento). Existe y es válido,
  //     pero el admin de prueba NO pertenece a él → debe recibir 403 al pedirlo.
  await db.collection("workshops").doc(ID_WORKSHOP_B).set(
    { id: ID_WORKSHOP_B, idWorkshop: ID_WORKSHOP_B, name: "Taller Ajeno (B)", isDeleted: false, createdAt: now, updatedAt: now },
    { merge: true },
  );
  console.log(`✅ Firestore workshops/${ID_WORKSHOP_B} (taller ajeno, para aislamiento)`);

  // 4) Suscripción ACTIVA del taller (la app la pide al entrar; sin ella da 404).
  //    Se busca por el campo `idReference` = idWorkshop. trial_end muy futuro → no expira.
  await db.collection("subscriptions").doc(ID_WORKSHOP).set(
    {
      idReference: ID_WORKSHOP,
      subscriptionType: 0, // 0 = Workshop
      max_users: 10,
      plan_name: "Prueba",
      billing_cycle: 1, // 1 = Anual
      price: 0,
      status: 2, // 2 = Active
      isTrial: false,
      trial_end: Math.floor(now / 1000) + 10 * 365 * 24 * 3600, // +10 años (no expira)
      isActive: true,
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
    },
    { merge: true },
  );
  console.log(`✅ Firestore subscriptions (idReference ${ID_WORKSHOP}, activa)\n`);

  console.log("🎉 LISTO. Inicia sesión en la app con:");
  console.log(`   Correo:      ${EMAIL}`);
  console.log(`   Contraseña:  ${PASSWORD}`);
  console.log(`   idWorkshop:  ${ID_WORKSHOP}  (usa este mismo en seed_prueba_e2e.js)\n`);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error("\n❌ Error:", e.message);
  console.error("¿Están corriendo los emuladores? (firebase emulators:start)");
  process.exit(1);
});
