/**
 * Crea en los EMULADORES una cuenta por cada rol del taller de prueba, para
 * poder recorrer a mano (o con los specs de UI por roles) lo que cada rol ve.
 *
 *   Administrador  admin@ccc.test       claim ADMIN
 *   Asesor         asesor@ccc.test      claim ASESOR
 *   Recepción      recepcion@ccc.test   claim RECEPCION
 *   Compras        compras@ccc.test     claim COMPRAS
 *   Mecánico       mecanico@ccc.test    claim MECANICO
 *   Contraseña de todas: prueba123
 *
 * El Dueño (prueba@ccc.test, claim SUPER_ADMIN desde BL-14) lo crea
 * seed_emulator_user.js: corre ese primero.
 *
 * USO:  1) emuladores corriendo · 2) node seed_emulator_user.js · 3) node seed_roles_emulador.js
 * Es idempotente: si la cuenta ya existe, repara contraseña, claim y documento.
 *
 * SOLO emuladores. No toca refac ni producción (no usa llave de servicio).
 */
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";

const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");

const ID_WORKSHOP = process.env.ID_WORKSHOP || "taller-prueba";
const PASSWORD = "prueba123";

const ROLES = [
  { rol: "ADMIN", email: "admin@ccc.test", name: "Administrador", firstSurname: "Prueba" },
  { rol: "ASESOR", email: "asesor@ccc.test", name: "Asesor", firstSurname: "Prueba" },
  { rol: "RECEPCION", email: "recepcion@ccc.test", name: "Recepción", firstSurname: "Prueba" },
  { rol: "COMPRAS", email: "compras@ccc.test", name: "Compras", firstSurname: "Prueba" },
  { rol: "MECANICO", email: "mecanico@ccc.test", name: "Mecánico", firstSurname: "Cuenta" },
];

initializeApp({ projectId: "ccc-taller-refac" });
const db = getFirestore();
const auth = getAuth();

async function main() {
  console.log(`🌱 Sembrando cuentas por rol en emuladores (taller ${ID_WORKSHOP})\n`);
  const now = Date.now();
  for (const r of ROLES) {
    let user;
    try {
      user = await auth.createUser({
        email: r.email, password: PASSWORD, displayName: `${r.name} ${r.firstSurname}`, emailVerified: true,
      });
    } catch (e) {
      if (e.code !== "auth/email-already-exists") throw e;
      user = await auth.getUserByEmail(r.email);
      await auth.updateUser(user.uid, { password: PASSWORD, emailVerified: true });
    }
    // El backend autoriza por el custom claim firmado, no por el documento.
    await auth.setCustomUserClaims(user.uid, { role: r.rol, idWorkshop: ID_WORKSHOP });
    await db.collection("users").doc(user.uid).set(
      {
        uid: user.uid,
        name: r.name,
        firstSurname: r.firstSurname,
        secondSurname: "",
        email: r.email,
        rol: r.rol,
        idWorkshop: ID_WORKSHOP,
        isActive: true,
        isDeleted: false,
        // BL-76: sin tutorial de bienvenida en las cuentas de prueba (ver
        // seed_emulator_user.js).
        hideTutorial: true,
        createdAt: now,
        updatedAt: now,
      },
      { merge: true },
    );
    console.log(`✅ ${r.name.padEnd(14)} ${r.email.padEnd(22)} claim ${r.rol}`);
  }
  console.log(`\n🎉 LISTO. Contraseña de todas: ${PASSWORD}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error("❌", e); process.exit(1); });
