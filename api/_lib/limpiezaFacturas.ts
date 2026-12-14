// Limpieza automática de las facturas de taller que se quedan atrás (Facu, 14/12/2026: «todo lo que sea anterior a este
// año quítalo, solo dejamos lo de este año, y del año que viene a mediados de año se quita lo de este año»).
// La regla está en corteFacturas() de src/reparaciones.ts. La llama cada mañana el cron (api/reporte-diario.ts).
// - Gasta poco: la marca config/limpieza-facturas guarda el último corte hecho. Si coincide con el de hoy, se lee solo
//   esa marca (1 lectura). El corte cambia el 1 de julio, así que la vuelta de verdad pasa una vez al año (~150 lecturas
//   de campos pequeños; nunca archivos).
// - Antes de borrar, guarda en el almacén (bucket privado) una copia ENTERA de lo que quita y comprueba que llegó.
//   Si la copia no cuadra, no borra nada.
// - Hace lo mismo que la limpieza a mano del 14/12/2026 (scripts/facturas-anio.cjs): quita las reparaciones de antes del
//   corte, recalcula la «última reparación», quita las incidencias que salían de ellas y lo apunta en el historial.
//   El PDF de una factura (si lo tenía) se queda en Documentación.
import type { DocumentSnapshot, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { db } from './flota.js';
import { guardar, metadatos } from './archivos.js';
import { corteFacturas, diaDe, euros, textoCorte, ultimaDe } from '../../src/reparaciones.js';
import { conCambio, nuevoCambio } from '../../src/utils.js';
import type { Cambio, Incidencia } from '../../src/types.js';

export interface ResultadoLimpieza {
  corte: string;           // aaaa-mm-dd: primer día que se guarda
  hecha: boolean;          // false = simulacro, o ya estaba hecha con este corte
  quitadas: number;
  importe: number;
  vehiculos: { matricula: string; quitadas: number; anios: string }[];
  copia?: string;          // ruta de la copia en el almacén
  motivo?: string;
}

const MARCA = 'limpieza-facturas';
const POR = 'Limpieza automática de facturas';

const diaRep = (d: DocumentSnapshot) => String(d.get('dia') || diaDe(d.get('fecha')) || '');

export async function limpiarFacturasViejas({ hoy = new Date(), hacer = true } = {}): Promise<ResultadoLimpieza> {
  const corte = corteFacturas(hoy);
  const base = db();
  const marca = base.collection('config').doc(MARCA);
  const m = await marca.get();
  if (m.exists && m.get('corte') === corte) {
    return { corte, hecha: false, quitadas: 0, importe: 0, vehiculos: [], motivo: `ya hecha con este corte (${m.get('cuando') || '?'})` };
  }

  // También los dados de baja: sus facturas tampoco se guardan.
  const vehs = (await base.collection('vehicles').select('matricula', 'ultimaReparacion', 'incidencias', 'historial').get()).docs;
  const todo = await Promise.all(vehs.map(async (v) => ({
    v, rs: (await v.ref.collection('reparaciones').select('fecha', 'dia', 'importe').get()).docs,
  })));

  const quitar: { v: QueryDocumentSnapshot; rs: QueryDocumentSnapshot[]; fuera: QueryDocumentSnapshot[] }[] = [];
  for (const { v, rs } of todo) {
    // Sin fecha que se entienda no se toca (diaRep vacío).
    const fuera = rs.filter((d) => { const dia = diaRep(d); return !!dia && dia < corte; });
    if (fuera.length) quitar.push({ v, rs, fuera });
  }
  const importeDe = (ds: QueryDocumentSnapshot[]) => ds.reduce((s, d) => s + (typeof d.get('importe') === 'number' ? d.get('importe') : 0), 0);
  const aniosDe = (ds: QueryDocumentSnapshot[]) => [...new Set(ds.map((d) => diaRep(d).slice(0, 4)))].sort().join(', ');
  const resultado: ResultadoLimpieza = {
    corte, hecha: false,
    quitadas: quitar.reduce((n, x) => n + x.fuera.length, 0),
    importe: Math.round(quitar.reduce((s, x) => s + importeDe(x.fuera), 0) * 100) / 100,
    vehiculos: quitar.map(({ v, fuera }) => ({ matricula: String(v.get('matricula') || v.id), quitadas: fuera.length, anios: aniosDe(fuera) })),
  };
  if (!hacer) return { ...resultado, motivo: 'simulacro' };

  if (quitar.length) {
    // 1) Copia ENTERA (todos los campos) en el almacén, y comprobar que llegó con su tamaño.
    const copia = [];
    for (const { v, fuera } of quitar) {
      const llenas = await base.getAll(...fuera.map((d) => d.ref));
      const ids = new Set(fuera.map((d) => d.id));
      const inc: Incidencia[] = Array.isArray(v.get('incidencias')) ? v.get('incidencias') : [];
      copia.push({ vehiculo: v.id, matricula: v.get('matricula'), reparaciones: llenas.map((d) => ({ id: d.id, ...d.data() })),
        incidencias: inc.filter((i) => i.repId && ids.has(i.repId)) });
    }
    const datos = Buffer.from(JSON.stringify(copia, null, 1), 'utf8');
    const ruta = `copias/reparaciones-antes-de-${corte}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    await guardar(ruta, datos, 'application/json');
    const meta = await metadatos(ruta);
    const enCopia = copia.reduce((n, x) => n + x.reparaciones.length, 0);
    if (!meta || meta.size !== datos.length || enCopia !== resultado.quitadas) {
      throw new Error(`La copia no cuadra (${meta?.size ?? 'no está'} de ${datos.length} bytes, ${enCopia} de ${resultado.quitadas}): no se quita nada`);
    }
    resultado.copia = ruta;

    // 2) Borrar (lotes de 400, el límite es 500) y dejar cada vehículo al día.
    for (const { v, rs, fuera } of quitar) {
      for (let i = 0; i < fuera.length; i += 400) {
        const lote = base.batch();
        fuera.slice(i, i + 400).forEach((d) => lote.delete(d.ref));
        await lote.commit();
      }
      const ids = new Set(fuera.map((d) => d.id));
      const quedan = rs.filter((d) => !ids.has(d.id)).map((d) => ({ fecha: d.get('fecha') as string | undefined }));
      const inc: Incidencia[] = Array.isArray(v.get('incidencias')) ? v.get('incidencias') : [];
      const incQuedan = inc.filter((i) => !(i.repId && ids.has(i.repId)));
      const historial: Cambio[] = Array.isArray(v.get('historial')) ? v.get('historial') : [];
      await v.ref.update({
        ultimaReparacion: ultimaDe(quedan),
        ...(incQuedan.length !== inc.length ? { incidencias: incQuedan } : {}),
        historial: conCambio(historial, nuevoCambio(POR,
          `Quitadas ${fuera.length} ${fuera.length === 1 ? 'reparación' : 'reparaciones'} de ${aniosDe(fuera)}: solo se guardan las facturas desde el ${textoCorte(corte)} (Facu, 14/12/2026). Copia: ${ruta}`)),
      });
    }
  }

  // 3) Marca: con este corte ya no hace falta volver a mirar hasta el 1 de julio.
  await marca.set({ corte, cuando: new Date().toISOString(), quitadas: resultado.quitadas, importe: resultado.importe, copia: resultado.copia || '' });
  return { ...resultado, hecha: true };
}

// Aviso para Telegram (HTML). Solo si se ha quitado algo.
export const textoLimpieza = (r: ResultadoLimpieza) =>
  `🧹 <b>Facturas de taller</b>: se han quitado ${r.quitadas} de antes del ${textoCorte(r.corte)} (${euros(r.importe)}), ` +
  `porque solo se guardan las del año en curso.\n` +
  r.vehiculos.map((x) => `• ${x.matricula}: ${x.quitadas} (${x.anios})`).join('\n') +
  `\nHay copia en el almacén de la app (${r.copia}). Los PDF siguen en Documentación.`;
