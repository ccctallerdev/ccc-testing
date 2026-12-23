/**
 * seed_volumenes_emulador.js — Llena el EMULADOR con los 14 volúmenes reales
 * de Academy (títulos, etapas, portadas y enlaces de PDF/audio), copiándolos
 * del catálogo público de QA.
 *
 * Para qué: en local la colección `volumes` suele estar vacía y la web cae en
 * su catálogo estático; las pruebas de BL-60 (código de acceso a Academy)
 * necesitan el catálogo de verdad en la base.
 *
 * Qué hace:
 *   1. LEE el catálogo de QA por su ruta pública (GET /v1/volumes: los
 *      volúmenes visibles, sin sesión ni llave).
 *   2. ESCRIBE volumes/v0…v13 en el Firestore del EMULADOR por su API REST.
 * No usa llaves de servicio y solo sabe escribir en localhost: no puede tocar
 * QA ni producción. No borra nada: crea o reemplaza esos 14 documentos.
 *
 * Los enlaces de PDF y audio apuntan a los archivos de QA (lectura pública).
 * OJO: cuando BL-60 proteja los archivos, la ruta pública de QA dejará de
 * traer los enlaces de v3–v13 y esta semilla los dejará vacíos; para entonces
 * habrá que cargar archivos en el Storage del emulador.
 *
 * Uso (PowerShell, desde ccc-testing, con los emuladores corriendo):
 *   node seed_volumenes_emulador.js            # muestra lo que haría
 *   node seed_volumenes_emulador.js --apply    # lo escribe en el emulador
 * Opcionales (variables de entorno):
 *   VOLUMENES_ORIGEN       API de donde se leen (por omisión, la de QA)
 *   FIRESTORE_EMULATOR_HOST  por omisión 127.0.0.1:8080
 *   EMU_PROJECT_ID           por omisión ccc-taller-refac
 */
const ORIGEN = (process.env.VOLUMENES_ORIGEN || "https://v1-hirpfgw7sa-uc.a.run.app/v1").replace(/\/+$/, "");
const EMU_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const PROYECTO = process.env.EMU_PROJECT_ID || "ccc-taller-refac";
const APPLY = process.argv.includes("--apply");

// Candado: el destino SOLO puede ser un emulador local.
if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(EMU_HOST)) {
  console.error(`⛔ FIRESTORE_EMULATOR_HOST="${EMU_HOST}" no es local. Este script solo escribe en el emulador.`);
  process.exit(1);
}

const CAMPOS = ["num", "titulo", "descripcion", "etapa", "portadaUrl", "pdfUrl", "audioUrl", "orden", "visible", "gratis"];
const KEYS = Array.from({ length: 14 }, (_, i) => `v${i}`);

/** Valor JS → valor de la API REST de Firestore (solo los tipos que usa `volumes`). */
function aValor(v) {
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { stringValue: String(v ?? "") };
}

async function main() {
  console.log(`\n=== seed_volumenes_emulador — de ${ORIGEN} al emulador ${EMU_HOST} (${PROYECTO}) ===`);
  const res = await fetch(`${ORIGEN}/volumes`);
  if (!res.ok) throw new Error(`No se pudo leer el catálogo de origen: ${res.status}`);
  const json = await res.json();
  const lista = (json && json.data && json.data.volumes) || [];
  const porKey = new Map(lista.map((v) => [v.key, v]));

  const docs = [];
  for (const key of KEYS) {
    const v = porKey.get(key);
    if (!v) { console.log(`  · ${key}: no está en el origen (se salta)`); continue; }
    const datos = {};
    for (const c of CAMPOS) if (v[c] !== undefined && v[c] !== null) datos[c] = v[c];
    datos.sembradoPor = "seed_volumenes_emulador";
    docs.push({ key, datos });
    console.log(`  · ${key}: ${String(datos.titulo || "").slice(0, 50).padEnd(50)} ${datos.gratis ? "gratis" : "goteo "}  pdf:${datos.pdfUrl ? "sí" : "no"}  audio:${datos.audioUrl ? "sí" : "no"}`);
  }
  if (docs.length === 0) throw new Error("El origen no devolvió ningún volumen v0…v13.");

  if (!APPLY) {
    console.log(`\nDRY-RUN: se escribirían ${docs.length} documentos en volumes/ del emulador. Vuelve a correr con --apply.\n`);
    return;
  }

  const base = `http://${EMU_HOST}/v1/projects/${PROYECTO}/databases/(default)/documents/volumes`;
  for (const { key, datos } of docs) {
    const fields = Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, aValor(v)]));
    // PATCH sin máscara = crea o REEMPLAZA el documento completo.
    const r = await fetch(`${base}/${key}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: "Bearer owner" },
      body: JSON.stringify({ fields }),
    });
    if (!r.ok) throw new Error(`No se pudo escribir ${key} en el emulador: ${r.status} ${await r.text()}`);
  }
  console.log(`\n✅ ${docs.length} volúmenes escritos en el emulador.\n`);
}

main().catch((e) => {
  console.error(`\n⛔ ${e.message}`);
  if (/ECONNREFUSED|fetch failed/.test(String(e.cause || e.message))) {
    console.error("   ¿Están corriendo los emuladores? ¿Hay internet para leer el catálogo de QA?");
  }
  process.exit(1);
});
