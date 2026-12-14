// Facturas de taller (reparaciones) de la flota: SOLO EL AÑO EN CURSO (14/12/2026, Facu: «todo lo que sea anterior a
// este año quítalo, solo dejamos lo de este año, y del año que viene a mediados de año se quita lo de este año»).
// Regla (la misma que corteFacturas() de src/reparaciones.ts; si cambias una, cambia la otra):
//   de enero a junio se guardan el año pasado y el actual; desde el 1 de julio, solo el actual.
//
// Uso (desde la carpeta del proyecto):
//   node scripts/facturas-anio.cjs <clave.json> datos <salida.json>   → SOLO LEE: vehículos y reparaciones (para el informe)
//   node scripts/facturas-anio.cjs <clave.json> limpiar               → SIMULACRO de quitar las de antes del corte
//   node scripts/facturas-anio.cjs <clave.json> limpiar hacer         → las quita (antes guarda copia en _copias)
//
// Al quitar una reparación se hace lo mismo que el botón «Borrar» de la web (ReparacionesVehiculo.tsx): se recalcula
// «ultimaReparacion» y se quita su incidencia si sigue pendiente (repId). Su PDF («Factura de taller») NO se toca: se
// queda en Documentación, igual que en la web. Una sola línea de historial por vehículo.
// Lecturas: ~30 fichas (campos pequeños) + las reparaciones (campos pequeños): unas 550 unidades. Nunca archivos.
const fs = require('fs');
const path = require('path');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const BASE = 'ai-studio-fleetflow-d05cc4cc-ab71-46f2-9a22-2419c0f125f8';
const HISTORIAL_MAX = 15;
const [, , clave, modo, extra] = process.argv;
if (!clave || !['datos', 'limpiar'].includes(modo)) { console.error('Uso: facturas-anio.cjs <clave.json> datos <salida.json> | limpiar [hacer]'); process.exit(1); }

const app = initializeApp({ credential: cert(require(path.resolve(clave))) });
const db = getFirestore(app, BASE);
const diaDe = (f) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(f || '').trim()); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''; };
// Primer día que se guarda (aaaa-mm-dd).
const corteFacturas = (hoy = new Date()) => `${hoy.getMonth() >= 6 ? hoy.getFullYear() : hoy.getFullYear() - 1}-01-01`;
const ultimaDe = (rs) => rs.reduce((u, x) => (x.fecha && diaDe(x.fecha) > diaDe(u) ? x.fecha : u), '');
const euros = (n) => (n == null ? '' : n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' }));

(async () => {
  const vehs = (await db.collection('vehicles').select('matricula', 'marca', 'modelo', 'baja', 'chofer', 'ultimaReparacion', 'incidencias', 'historial').get()).docs;
  const todo = [];
  for (const v of vehs) {
    const rs = (await v.ref.collection('reparaciones').select('fecha', 'dia', 'taller', 'factura', 'que', 'importe', 'km', 'documentoId', 'origen', 'ref', 'notas').get()).docs;
    todo.push({ v, rs });
  }

  if (modo === 'datos') {
    const salida = todo.map(({ v, rs }) => ({
      id: v.id, matricula: v.get('matricula') || '', marca: v.get('marca') || '', modelo: v.get('modelo') || '', baja: !!v.get('baja'),
      chofer: v.get('chofer') || '', ultimaReparacion: v.get('ultimaReparacion') || '',
      reparaciones: rs.map((d) => ({ id: d.id, fecha: d.get('fecha') || '', dia: d.get('dia') || diaDe(d.get('fecha')), taller: d.get('taller') || '',
        factura: d.get('factura') || '', que: d.get('que') || '', importe: d.get('importe') ?? null, documentoId: d.get('documentoId') || '',
        origen: d.get('origen') || '', ref: d.get('ref') || '' })),
    }));
    fs.writeFileSync(extra, JSON.stringify({ leido: new Date().toISOString(), corte: corteFacturas(), vehiculos: salida }, null, 1));
    console.log(`Guardado ${extra}: ${salida.length} vehículos, ${salida.reduce((n, x) => n + x.reparaciones.length, 0)} reparaciones (corte ${corteFacturas()})`);
    return;
  }

  // limpiar
  const HACER = extra === 'hacer';
  const corte = corteFacturas();
  console.log(`Corte: se guardan las facturas desde el ${corte.split('-').reverse().join('/')}.\n`);
  const copia = [];
  let nQuitar = 0, nIncid = 0, importeQuitado = 0;
  for (const { v, rs } of todo) {
    const fuera = rs.filter((d) => { const dia = d.get('dia') || diaDe(d.get('fecha')); return dia && dia < corte; });
    if (!fuera.length) continue;
    const quedan = rs.filter((d) => !fuera.includes(d)).map((d) => ({ fecha: d.get('fecha') }));
    const idsFuera = new Set(fuera.map((d) => d.id));
    const inc = Array.isArray(v.get('incidencias')) ? v.get('incidencias') : [];
    const incFuera = inc.filter((i) => i.repId && idsFuera.has(i.repId));
    const nuevaUltima = ultimaDe(quedan);
    const imp = fuera.reduce((s, d) => s + (typeof d.get('importe') === 'number' ? d.get('importe') : 0), 0);
    const anios = [...new Set(fuera.map((d) => (d.get('dia') || diaDe(d.get('fecha'))).slice(0, 4)))].sort().join(', ');
    const conPdf = fuera.filter((d) => d.get('documentoId')).length;
    console.log(`-  ${v.get('matricula')}: ${fuera.length} de ${rs.length} (${anios}, ${euros(imp)})${conPdf ? ` · ${conPdf} con PDF (se queda en Documentación)` : ''}` +
      ` · última reparación ${v.get('ultimaReparacion') || '—'} → ${nuevaUltima || '—'}` +
      (incFuera.length ? `\n     y sus incidencias pendientes: ${incFuera.map((i) => `«${i.texto}» (${i.fecha})`).join('; ')}` : ''));
    nQuitar += fuera.length; nIncid += incFuera.length; importeQuitado += imp;
    if (!HACER) continue;
    // Copia ENTERA de lo que se quita (todos los campos), antes de tocar nada.
    const llenas = await db.getAll(...fuera.map((d) => d.ref));
    copia.push({ vehiculo: v.id, matricula: v.get('matricula'), reparaciones: llenas.map((d) => ({ id: d.id, ...d.data() })), incidencias: incFuera });
  }
  console.log(`\n${HACER ? 'Se quitan' : 'Se quitarían'}: ${nQuitar} reparaciones (${euros(importeQuitado)}) y ${nIncid} incidencias que salían de ellas.`);
  if (!HACER || !nQuitar) return;

  const dir = path.resolve(__dirname, '..', '..', '_copias', 'flota-reparaciones-quitadas');
  fs.mkdirSync(dir, { recursive: true });
  const archivoCopia = path.join(dir, `reparaciones-antes-de-${corte}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`);
  fs.writeFileSync(archivoCopia, JSON.stringify(copia, null, 1));
  const comprobada = JSON.parse(fs.readFileSync(archivoCopia, 'utf8'));
  if (comprobada.reduce((n, x) => n + x.reparaciones.length, 0) !== nQuitar) throw new Error('La copia no cuadra: no se quita nada');
  console.log(`Copia guardada: ${archivoCopia}`);

  for (const { v, rs } of todo) {
    const c = copia.find((x) => x.vehiculo === v.id);
    if (!c) continue;
    const ids = new Set(c.reparaciones.map((r) => r.id));
    // De 400 en 400 (límite de un lote de Firestore).
    const fuera = rs.filter((d) => ids.has(d.id));
    for (let i = 0; i < fuera.length; i += 400) {
      const lote = db.batch();
      fuera.slice(i, i + 400).forEach((d) => lote.delete(d.ref));
      await lote.commit();
    }
    const quedan = rs.filter((d) => !ids.has(d.id)).map((d) => ({ fecha: d.get('fecha') }));
    const inc = Array.isArray(v.get('incidencias')) ? v.get('incidencias') : [];
    const anios = [...new Set(c.reparaciones.map((r) => (r.dia || diaDe(r.fecha)).slice(0, 4)))].sort().join(', ');
    const cambio = { cuando: new Date().toISOString(), por: 'Limpieza de facturas (Claude)',
      que: `Quitadas ${ids.size} ${ids.size === 1 ? 'reparación' : 'reparaciones'} de ${anios}: solo se guardan las facturas desde el ${corte.split('-').reverse().join('/')} (Facu, 14/12/2026)` };
    await v.ref.update({
      ultimaReparacion: ultimaDe(quedan),
      ...(c.incidencias.length ? { incidencias: inc.filter((i) => !(i.repId && ids.has(i.repId))) } : {}),
      historial: [cambio, ...(v.get('historial') || [])].slice(0, HISTORIAL_MAX),
    });
    console.log(`OK ${v.get('matricula')}: ${cambio.que}`);
  }
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
