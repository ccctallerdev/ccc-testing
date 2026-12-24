/**
 * seed_contenido_emulador.js — Llena el EMULADOR con el contenido de las
 * landings que se edita en el panel (colección `site_content`: videos y audios
 * del encabezado, cápsulas, imágenes, textos), copiándolo de QA.
 *
 * Para qué: en local esa colección suele estar vacía, y la web cae en los
 * valores de `data.js`, donde los videos y audios del encabezado van vacíos.
 * Por eso en local «VER VIDEO» dice «Próximamente» y el audio «Audio
 * próximamente», aunque en QA y en producción sí estén. Con esta semilla el
 * local se ve como QA.
 *
 * Qué hace:
 *   1. LEE cada página de QA por su ruta pública (GET /v1/site-content/<página>,
 *      sin sesión ni llave).
 *   2. ESCRIBE site_content/<página> en el Firestore del EMULADOR por su API REST.
 * No usa llaves de servicio y solo sabe escribir en localhost: no puede tocar
 * QA ni producción. No borra nada: crea o REEMPLAZA esos documentos.
 *
 * Los enlaces a archivos (audios, imágenes) apuntan a los de QA, de lectura
 * pública. Una página que en QA no tiene nada guardado se salta.
 *
 * Uso (PowerShell, desde ccc-testing, con los emuladores corriendo):
 *   node seed_contenido_emulador.js            # muestra lo que haría
 *   node seed_contenido_emulador.js --apply    # lo escribe en el emulador
 * Opcionales (variables de entorno):
 *   CONTENIDO_ORIGEN         API de donde se lee (por omisión, la de QA)
 *   FIRESTORE_EMULATOR_HOST  por omisión 127.0.0.1:8080
 *   EMU_PROJECT_ID           por omisión ccc-taller-refac
 */
const ORIGEN = (process.env.CONTENIDO_ORIGEN || "https://v1-hirpfgw7sa-uc.a.run.app/v1").replace(/\/+$/, "");
const EMU_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const PROYECTO = process.env.EMU_PROJECT_ID || "ccc-taller-refac";
const APPLY = process.argv.includes("--apply");

// Candado: el destino SOLO puede ser un emulador local.
if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(EMU_HOST)) {
  console.error(`⛔ FIRESTORE_EMULATOR_HOST="${EMU_HOST}" no es local. Este script solo escribe en el emulador.`);
  process.exit(1);
}

const PAGINAS = ["home", "despertar", "transformar", "dirigir", "planes", "academy", "dudas", "global"];

/** Valor JS → valor de la API REST de Firestore (el contenido trae mapas y listas anidados). */
function aValor(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(aValor) } };
  if (typeof v === "object") {
    // Las fechas llegan de la API como { _seconds, _nanoseconds }.
    if (typeof v._seconds === "number") return { timestampValue: new Date(v._seconds * 1000).toISOString() };
    return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, aValor(x)])) } };
  }
  return { stringValue: String(v) };
}

/** Lo que conviene ver de cada página antes de escribir: su video y su audio del encabezado. */
function resumen(datos) {
  const hero = Object.entries(datos).find(([k]) => /_HERO$/.test(k));
  if (!hero) return "";
  const { videoUrl, audioUrl } = hero[1] || {};
  return `video:${videoUrl ? "sí" : "no"}  audio:${audioUrl ? "sí" : "no"}`;
}

async function main() {
  console.log(`\n=== seed_contenido_emulador — de ${ORIGEN} al emulador ${EMU_HOST} (${PROYECTO}) ===`);
  const docs = [];
  for (const pagina of PAGINAS) {
    const res = await fetch(`${ORIGEN}/site-content/${pagina}`);
    if (!res.ok) { console.log(`  ⚠ ${pagina.padEnd(12)} el origen respondió ${res.status} (se salta)`); continue; }
    const json = await res.json();
    const datos = (json && json.data) || {};
    const claves = Object.keys(datos);
    if (claves.length === 0) { console.log(`  · ${pagina.padEnd(12)} sin contenido guardado en el origen (se salta)`); continue; }
    docs.push({ pagina, datos });
    console.log(`  → ${pagina.padEnd(12)} ${String(claves.length).padStart(2)} bloque(s)  ${resumen(datos)}`);
  }
  if (docs.length === 0) throw new Error("El origen no devolvió contenido de ninguna página.");

  if (!APPLY) {
    console.log(`\nDRY-RUN: se escribirían ${docs.length} documento(s) en site_content/ del emulador. Vuelve a correr con --apply.\n`);
    return;
  }

  const base = `http://${EMU_HOST}/v1/projects/${PROYECTO}/databases/(default)/documents/site_content`;
  for (const { pagina, datos } of docs) {
    const fields = Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, aValor(v)]));
    // PATCH sin máscara = crea o REEMPLAZA el documento completo.
    const r = await fetch(`${base}/${pagina}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: "Bearer owner" },
      body: JSON.stringify({ fields }),
    });
    if (!r.ok) throw new Error(`No se pudo escribir site_content/${pagina} en el emulador: ${r.status} ${await r.text()}`);
    console.log(`  ✅ site_content/${pagina}`);
  }
  console.log("\nListo. Recarga la página: el local ya muestra los videos y audios de QA.\n");
}

main().catch((e) => { console.error(`\n✗ ${e.message}\n`); process.exit(1); });
