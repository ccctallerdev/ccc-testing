const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");

/**
 * ════════════════════════════════════════════════════════════════════════
 * BL-112 — Inventario de campos con teclado numérico (candado de código)
 * escrito NUEVO el 22-dic-2026
 * ════════════════════════════════════════════════════════════════════════
 *
 *   Por qué existe: dos formularios de Configuración pedían teclado numérico
 *   en campos de TEXTO (dirección del taller, BL-109; nombre y apellidos del
 *   usuario, BL-112). En escritorio no se nota: solo se ve en el celular, así
 *   que pasó meses sin que nadie lo reportara.
 *
 *   Qué hace: lee el código del front (`ccc-frontend/src`) y junta TODOS los
 *   campos que piden teclado numérico o de teléfono:
 *       inputMode="decimal" · inputMode="numeric" · type="number" · type="tel"
 *   y los compara contra el INVENTARIO de abajo, que es la lista de campos
 *   donde ese teclado SÍ es correcto (importes, cantidades, horas, teléfonos),
 *   revisados uno por uno el 22-dic-2026.
 *
 *   Falla cuando:
 *     · aparece un archivo con teclado numérico que no está en el inventario;
 *     · en un archivo del inventario cambia el número de campos numéricos;
 *     · un archivo del inventario ya no existe o ya no tiene ninguno;
 *     · un formulario armado por lista de campos (los de Configuración) vuelve
 *       a fijar un teclado numérico para todos sus campos.
 *
 *   Qué hacer si falla: abrir el archivo que nombra el error, confirmar EN UN
 *   CELULAR que el campo nuevo debe abrir el teclado numérico, y entonces
 *   actualizar el inventario (archivo, cantidad y qué campos son). Si el campo
 *   es de texto, el defecto está en el front, no en este archivo.
 *
 *   No abre navegador ni necesita front ni back levantados. El teclado real
 *   de los formularios de Configuración se revisa además en
 *   BL-112_teclado-datos-usuario.ui.spec.js y en el caso E de BL-109.
 *
 * ── CÓMO CORRERLO (PowerShell, desde ccc-testing) ────────────────────────
 *   npx playwright test --project=qa tests/qa/BL-112_teclados-inventario.spec.js
 *   Si el front no está en ..\ccc-frontend:  $env:FRONT_SRC = "C:\ruta\ccc-frontend\src"
 *
 * ── ROJO ESPERADO sin el arreglo de BL-112 ───────────────────────────────
 *   Los casos 1 y 4 fallan por `pages/settings/UserConfigForm.jsx`
 *   (inputMode="decimal" en un formulario de texto).
 * ════════════════════════════════════════════════════════════════════════
 */

const FRONT_SRC = path.resolve(process.env.FRONT_SRC || path.join(__dirname, "..", "..", "..", "ccc-frontend", "src"));
const MARCA = /inputMode="(decimal|numeric)"|type="(number|tel)"/g;

// archivo (relativo a src) → [cuántas marcas tiene, qué campos son]
const INVENTARIO = {
  "common/inputs/PhoneField.jsx": [2, "campo de teléfono homologado (type tel + numeric)"],
  "modules/billing/pages/RegistroTallerPage.jsx": [2, "teléfono del registro (type tel + numeric)"],
  "pages/Agenda/AddEvent.jsx": [1, "teléfono del evento"],
  "pages/Agenda/EditEvent.jsx": [1, "teléfono del evento"],
  "pages/clients/AddClient.jsx": [1, "teléfono del cliente"],
  "pages/clients/EditClient.jsx": [1, "teléfono del cliente"],
  "pages/entry/diagnostic/components/CosteoPartsList.jsx": [3, "costo del proveedor, utilidad % y precio"],
  "pages/entry/quote/AnticiposModal.jsx": [1, "importe del anticipo"],
  "pages/entry/quote/LaborList.jsx": [2, "horas y precio unitario de mano de obra"],
  "pages/entry/quote/PartsList.jsx": [1, "precio unitario de la refacción"],
  "pages/entry/quote/QuoteEdit.jsx": [1, "importe en la edición de la cotización"],
  "pages/entry/steps/NewClientCar/AddClient.jsx": [1, "teléfono del cliente"],
  "pages/entry/steps/step1/Step1CreateClient.jsx": [1, "teléfono del cliente"],
  "pages/inventory/components/InventoryItemForm.jsx": [4, "costo, precio, existencia y mínimo"],
  "pages/landing/components/FormularioPrueba.jsx": [1, "teléfono del formulario de la landing"],
  "pages/platform/components/PlanEditorCard.jsx": [14, "precios, tope de órdenes, días de prueba y orden del plan (type number + numeric)"],
  "pages/procurement/components/HistoricoAbastecimiento.jsx": [1, "filtro por número de OS"],
  "pages/procurement/components/PlaceOrderForm.jsx": [2, "horas de entrega de la refacción"],
  "pages/procurement/components/PurchaseOrderForm.jsx": [4, "horas prometidas, cantidad y costo unitario"],
  "pages/procurement/components/ReceiveForm.jsx": [1, "cantidad recibida"],
  "pages/settings/AccountSafetyForm.jsx": [1, "minutos de inactividad"],
  "pages/settings/components/OperatingModelForm.jsx": [2, "parámetros numéricos del modelo operativo (todos sus campos son números)"],
  "pages/users/components/UserForm.jsx": [1, "horas de trabajo por día del mecánico"],
  "pages/warranties/components/HistoricoGarantias.jsx": [1, "filtro por número de OS"],
  "pages/warranties/components/WarrantyForm.jsx": [1, "costo de la garantía"],
};

// Formularios que pintan sus campos a partir de una lista (nombre, dirección,
// correo…): un teclado numérico fijo ahí le cae a TODOS los campos de texto.
const FORMULARIOS_POR_LISTA = [
  "pages/settings/UserConfigForm.jsx",
  "pages/settings/WorkshopConfigForm.jsx",
];

/** Código sin líneas de comentario, para no contar ejemplos escritos en notas. */
function codigoDe(archivo) {
  return fs
    .readFileSync(archivo, "utf8")
    .split(/\r?\n/)
    .filter((linea) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(linea))
    .join("\n");
}

function recorrer(dir, encontrados = {}) {
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    const ruta = path.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      if (!/^(node_modules|__tests__)$/.test(entrada.name)) recorrer(ruta, encontrados);
    } else if (/\.(jsx|js)$/.test(entrada.name) && !/\.test\./.test(entrada.name)) {
      const marcas = codigoDe(ruta).match(MARCA);
      if (marcas) encontrados[path.relative(FRONT_SRC, ruta).replace(/\\/g, "/")] = marcas.length;
    }
  }
  return encontrados;
}

test.describe.configure({ mode: "default" });

test.describe("BL-112 — inventario de campos con teclado numérico", () => {
  let encontrados = {};

  test.beforeAll(() => {
    expect(fs.existsSync(FRONT_SRC), `no encuentro el código del front en ${FRONT_SRC} (usa $env:FRONT_SRC)`).toBe(true);
    encontrados = recorrer(FRONT_SRC);
  });

  test("caso 1 — ningún archivo fuera del inventario pide teclado numérico", () => {
    const nuevos = Object.keys(encontrados).filter((archivo) => !(archivo in INVENTARIO)).sort();
    expect(
      nuevos,
      `Archivos con teclado numérico que no están revisados: ${nuevos.join(", ")}. ` +
        "Confirma en un celular que el campo debe abrir el teclado numérico y agrégalo al inventario.",
    ).toEqual([]);
  });

  test("caso 2 — en cada archivo del inventario la cantidad de campos numéricos no cambió", () => {
    const distintos = Object.entries(INVENTARIO)
      .filter(([archivo, [cantidad]]) => archivo in encontrados && encontrados[archivo] !== cantidad)
      .map(([archivo, [cantidad, campos]]) => `${archivo}: esperaba ${cantidad} (${campos}), hay ${encontrados[archivo]}`);
    expect(distintos, `Cambió la cantidad de campos numéricos:\n${distintos.join("\n")}`).toEqual([]);
  });

  test("caso 3 — el inventario no trae archivos que ya no existen o ya no tienen campos numéricos", () => {
    const sobrantes = Object.keys(INVENTARIO).filter((archivo) => !(archivo in encontrados)).sort();
    expect(sobrantes, `Quitar del inventario (ya no aplican): ${sobrantes.join(", ")}`).toEqual([]);
  });

  test("caso 4 — los formularios armados por lista no fijan un teclado numérico", () => {
    for (const relativo of FORMULARIOS_POR_LISTA) {
      const archivo = path.join(FRONT_SRC, relativo);
      expect(fs.existsSync(archivo), `no existe ${relativo}: revisar si se movió y actualizar este spec`).toBe(true);
      const codigo = codigoDe(archivo);
      expect(
        codigo.match(MARCA) || [],
        `${relativo} fija un teclado numérico para sus campos de texto`,
      ).toEqual([]);
      // El teléfono va por el campo homologado, que trae su propio teclado.
      expect(codigo, `${relativo} debe usar PhoneField para el teléfono`).toContain("PhoneField");
    }
  });
});
