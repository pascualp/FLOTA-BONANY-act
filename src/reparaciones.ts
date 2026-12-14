// Reparaciones de los vehículos: cuentas y textos que usan la web y el bot de Telegram (25/11/2026).
import type { Reparacion } from './types';
import { parseEsDate } from './utils.js';

// dd/mm/aaaa → aaaa-mm-dd (para ordenar y filtrar por año). '' si no se entiende.
export const diaDe = (fecha: string) => {
  const d = parseEsDate(fecha);
  return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
};

// Facturas de taller: SOLO las del año en curso (Facu, 14/12/2026: «todo lo que sea anterior a este año quítalo, solo
// dejamos lo de este año, y del año que viene a mediados de año se quita lo de este año»). Primer día que se guarda
// (aaaa-mm-dd): de enero a junio, el 1 de enero del año PASADO; desde el 1 de julio, el 1 de enero del año en curso.
// Las de antes no se aceptan (web, bot, importador) y el cron diario quita las que se quedan atrás (api/_lib/
// limpiezaFacturas.ts). scripts/facturas-anio.cjs e importar-reparaciones.cjs la copian: si cambias una, cambia las otras
// (npm test comprueba que sean iguales).
export const corteFacturas = (hoy = new Date()) => `${hoy.getMonth() >= 6 ? hoy.getFullYear() : hoy.getFullYear() - 1}-01-01`;
export const textoCorte = (corte: string) => corte.split('-').reverse().join('/');
// ¿La factura de esa fecha (dd/mm/aaaa) es de antes del corte? (Si la fecha no se entiende, no: eso lo avisa otro sitio.)
export const anteriorAlCorte = (fecha: string, hoy = new Date()) => { const d = diaDe(fecha); return !!d && d < corteFacturas(hoy); };
export const avisoCorte = (hoy = new Date()) =>
  `Solo se guardan las facturas de taller desde el ${textoCorte(corteFacturas(hoy))}: las anteriores ya no van en la app.`;

// «1.234,56 €», «1234.56», 1234.56 → 1234.56. null si no es un importe.
export const leerImporte = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  let s = String(v ?? '').replace(/[€\s]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');   // formato español: 1.234,56
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

// Clave de una factura para no apuntarla dos veces, venga por Telegram, por la web o por el importador
// (scripts/importar-reparaciones.cjs repite esta misma regla). El nombre del taller no entra: se escribe de mil formas.
export const refReparacion = (matricula: string, fecha: string, factura: string) =>
  [matricula, fecha, factura].map((x) => String(x || '').toUpperCase().replace(/[^A-Z0-9/]/g, '')).join('|');

export const euros = (n: number) => n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });

// Las más nuevas primero.
export const ordenar = (rs: Reparacion[]) => [...rs].sort((a, b) => (b.dia || '').localeCompare(a.dia || ''));

// Gasto por año: { 2026: { total, n }, 2025: … }
export function gastoPorAnio(rs: Reparacion[]) {
  const r: Record<string, { total: number; n: number }> = {};
  for (const x of rs) {
    const anio = (x.dia || '').slice(0, 4) || 'sin fecha';
    r[anio] ||= { total: 0, n: 0 };
    r[anio].total += x.importe || 0;
    r[anio].n++;
  }
  return r;
}

// La fecha de la reparación más reciente (dd/mm/aaaa), '' si no hay ninguna. Para «ultimaReparacion»: apuntar una
// factura vieja (p. ej. de septiembre) no puede hacer que la última pase a ser esa.
export const ultimaDe = (rs: { fecha?: string }[]) =>
  rs.reduce((u, x) => (x.fecha && diaDe(x.fecha) > diaDe(u) ? x.fecha : u), '');

// Primero CUÁNDO y QUÉ (Facu 26/11: «no me des tanta información, sino cuándo fue la reparación de algo»); lo demás,
// entre paréntesis, por si lo preguntan.
export const textoReparacion = (x: Reparacion) => {
  const resto = [x.taller, x.importe != null ? euros(x.importe) : '', x.km ? `${x.km.toLocaleString('es-ES')} km` : '', x.factura ? 'factura ' + x.factura : ''].filter(Boolean);
  return `${x.fecha}: ${x.que}${resto.length ? ` (${resto.join(' · ')})` : ''}`;
};
