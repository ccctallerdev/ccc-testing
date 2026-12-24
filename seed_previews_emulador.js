/**
 * seed_previews_emulador.js — Carga en el EMULADOR los recortes de vista
 * previa de los audios (BL-114), para oír en local el fragmento que suena en
 * Despertar y en Academy antes de que aparezca el formulario.
 *
 * Para qué: en local los volúmenes no tienen recorte, así que el botón
 * «Audio» abre el formulario sin reproducir nada. Con esta semilla el local se
 * comporta como quedará QA después de `scripts/subir-previews-audio.js`.
 *
 * Qué hace, por cada `vN.mp3` de la carpeta cuyo volumen existe en el emulador:
 *   1. SUBE el archivo al Storage del EMULADOR, en
 *      `marketing/volumenes/previews/vN.mp3` (carpeta de lectura pública).
 *   2. GUARDA su enlace en `volumes/vN.audioPreviewUrl` del Firestore del
 *      EMULADOR, sin tocar los demás campos del volumen.
 * No usa llaves de servicio y solo sabe escribir en localhost: no puede tocar
 * QA ni producción. No borra nada; volver a correrlo reemplaza el recorte.
 *
 * Un archivo de más de 2 MB no se sube: un recorte de 30 s pesa unos 250 KB;
 * algo más grande es casi seguro el audio completo.
 *
 * Uso (PowerShell, desde ccc-testing, con los emuladores corriendo y los
 * volúmenes sembrados con seed_volumenes_emulador.js):
 *   node seed_previews_emulador.js            # muestra lo que haría
 *   node seed_previews_emulador.js --apply    # lo escribe en el emulador
 * Opcionales:
 *   --carpeta="C:\ruta\con\v0.mp3…"   por omisión ..\assets\previews-audio-bl114
 *   FIRESTORE_EMULATOR_HOST           por omisión 127.0.0.1:8080
 *   FIREBASE_STORAGE_EMULATOR_HOST    por omisión 127.0.0.1:9199
 *   EMU_PROJECT_ID                    por omisión ccc-taller-refac
 *   ACADEMY_BUCKET                    por omisión <proyecto>.firebasestorage.app
 */
const fs = require("fs");
const path = require("path");

const arg = (nombre) => {
  const a = process.argv.find((x) => x.startsWith(`--${nombre}=`));
  return a ? a.slice(nombre.length + 3).replace(/^"|"$/g, "") : null;
};
const APPLY = process.argv.includes("--apply");
const CARPETA = arg("carpeta") || path.join(__dirname, "..", "assets", "previews-audio-bl114");
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const ST_HOST = (process.env.FIREBASE_STORAGE_EMULATOR_HOST || "127.0.0.1:9199").replace(/^https?:\/\//, "");
const PROYECTO = process.env.EMU_PROJECT_ID || "ccc-taller-refac";
const BUCKET = process.env.ACADEMY_BUCKET || `${PROYECTO}.firebasestorage.app`;
const DESTINO = "marketing/volumenes/previews";
const MAX_BYTES = 2 * 1024 * 1024;
const DUENO = { Authorization: "Bearer owner" }; // el emulador lo acepta como administrador

// Candado: los dos destinos SOLO pueden ser emuladores locales.
for (const [nombre, host] of [["FIRESTORE_EMULATOR_HOST", FS_HOST], ["FIREBASE_STORAGE_EMULATOR_HOST", ST_HOST]]) {
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) {
    console.error(`⛔ ${nombre}="${host}" no es local. Este script solo escribe en el emulador.`);
    process.exit(1);
  }
}

const docDe = (key) => `http://${FS_HOST}/v1/projects/${PROYECTO}/databases/(default)/documents/volumes/${key}`;
const objeto = (ruta) => `http://${ST_HOST}/v0/b/${BUCKET}/o/${encodeURIComponent(ruta)}`;

async function main() {
  console.log(`\n=== seed_previews_emulador — de ${CARPETA}\n    al emulador (Storage ${ST_HOST}, Firestore ${FS_HOST}, ${PROYECTO}) ===`);
  console.log(APPLY ? "MODO: --apply\n" : "MODO: dry-run (no escribe nada)\n");
  if (!fs.existsSync(CARPETA) || !fs.statSync(CARPETA).isDirectory()) throw new Error(`La carpeta no existe: ${CARPETA}`);

  const acciones = [];
  const nombres = fs.readdirSync(CARPETA).sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
  for (const nombre of nombres) {
    const m = nombre.match(/^(v\d{1,2})\.mp3$/i);
    if (!m) { console.log(`  · ${nombre.padEnd(10)} no se llama vN.mp3: se ignora`); continue; }
    const key = m[1].toLowerCase();
    const local = path.join(CARPETA, nombre);
    const bytes = fs.statSync(local).size;
    if (bytes > MAX_BYTES) {
      console.log(`  ⛔ ${nombre.padEnd(10)} pesa ${(bytes / 1048576).toFixed(1)} MB: parece el audio COMPLETO, no un recorte. No se sube.`);
      continue;
    }
    const doc = await fetch(docDe(key), { headers: DUENO });
    if (doc.status === 404) { console.log(`  ⚠ ${nombre.padEnd(10)} no existe volumes/${key} en el emulador (corre seed_volumenes_emulador.js): se salta`); continue; }
    if (!doc.ok) throw new Error(`El emulador de Firestore respondió ${doc.status} al leer volumes/${key}`);
    const destino = `${DESTINO}/${key}.mp3`;
    console.log(`  → ${nombre.padEnd(10)} ${(bytes / 1024).toFixed(0)} KB  ⇒  ${destino}  y volumes/${key}.audioPreviewUrl`);
    acciones.push({ key, local, destino });
  }

  console.log(`\n${acciones.length} recorte(s) por cargar.`);
  if (acciones.length === 0) { console.log("Nada que hacer.\n"); return; }
  if (!APPLY) { console.log("DRY-RUN: no se escribió nada. Vuelve a correr con --apply.\n"); return; }

  for (const { key, local, destino } of acciones) {
    const sube = await fetch(`http://${ST_HOST}/v0/b/${BUCKET}/o?name=${encodeURIComponent(destino)}`, {
      method: "POST",
      headers: { ...DUENO, "Content-Type": "audio/mpeg" },
      body: fs.readFileSync(local),
    });
    if (!sube.ok) throw new Error(`No se pudo subir ${destino} al Storage del emulador: ${sube.status} ${await sube.text()}`);
    const url = `${objeto(destino)}?alt=media`;
    // updateMask: solo ese campo; el resto del volumen queda como estaba.
    const guarda = await fetch(`${docDe(key)}?updateMask.fieldPaths=audioPreviewUrl`, {
      method: "PATCH",
      headers: { ...DUENO, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { audioPreviewUrl: { stringValue: url } } }),
    });
    if (!guarda.ok) throw new Error(`No se pudo guardar volumes/${key}.audioPreviewUrl: ${guarda.status} ${await guarda.text()}`);
    console.log(`  ✅ ${key}: recorte cargado`);
  }
  console.log("\nListo. Recarga /despertar o /academy y toca «Audio»: suena el fragmento y al terminar se abre el formulario.\n");
}

main().catch((e) => {
  console.error(`\n⛔ ${e.message}`);
  if (/ECONNREFUSED|fetch failed/.test(String(e.cause || e.message))) console.error("   ¿Están corriendo los emuladores (Firestore y Storage)?");
  process.exit(1);
});
