// Lo que se lee del GPS ControlGPS (27/11/2026, Facu: «podemos ver quiénes están en el taller» y «saber si los coches
// de los chóferes que están en reparto están en regla o qué falta»). Del GPS SOLO se lee: nunca se cambia nada allí.
// Lo usan la web, las funciones de Vercel y las pruebas: sin nada del navegador.
import type { Gps, GpsDia, GpsRuta } from './types.js';
import { normalizarMatricula } from './utils.js';

type ConGps = { gps?: Gps };

// «27/11/26 09:12» → Date (hora de aquí). null si no se entiende.
export const fechaSenal = (s: unknown): Date | null => {
  const m = /^(\d{2})\/(\d{2})\/(\d{2,4})\s+(\d{1,2}):(\d{2})/.exec(String(s ?? '').trim());
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(y, Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]));
  return Number.isNaN(d.getTime()) ? null : d;
};

// En el GPS el taller se marca poniendo de «conductor» uno de los «00 TALLER …» (en la tabla salen recortados: «TALLER
// ISUZU», «MEBASA», «TM ALCUDIA»). La lista es la de Configuración → conductores/empleados del 27/11/2026.
export const TALLERES_GPS = ['ISUZU', 'MEDSEA', 'ANTICH - ST JOAN', 'BALCAR', 'MEBASA', 'NEURETEC', 'REFRICAR', 'TM ALCUDIA'];
export const tallerDe = (conductor: unknown): string | undefined => {
  const sinNumero = String(conductor ?? '').toUpperCase().replace(/^\d+\s+/, '').trim();   // «00 TALLER ISUZU» → «TALLER ISUZU»
  const c = sinNumero.replace(/^TALLER\s+/, '').trim();
  if (!c) return undefined;
  // Uno de la lista, o cualquier otro que empiece por «TALLER» (si mañana dan de alta otro taller en el GPS).
  return TALLERES_GPS.includes(c) || /^TALLER\b/.test(sinNumero) ? c : undefined;
};

export const enTaller = (v: ConGps): string | undefined => v.gps?.taller || undefined;

// Días sin señal (para avisar de un GPS que no da señal, p. ej. el 6221LJM desde el 12/11).
export const diasSinSenal = (v: ConGps, hoy = new Date()): number | null => {
  const s = fechaSenal(v.gps?.senal);
  if (!s) return null;
  const a = new Date(s.getFullYear(), s.getMonth(), s.getDate()).getTime();
  const b = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()).getTime();
  return Math.round((b - a) / 86400000);
};

// «leído el 27/11/2026 a las 09:20»
export const cuandoLeido = (v: ConGps) => {
  if (!v.gps?.leido) return '';
  const d = new Date(v.gps.leido);
  return Number.isNaN(d.getTime()) ? '' : `leído el ${d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' })} a las ${d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
};

// ───────────── Reparto de cada día (30/11/2026, Facu: «poder tener quiénes están en reparto cada día») ─────────────
// Sale del «Resumen de rutas diario» del GPS, que lee cada 30 min la tarea de Windows «Arreglador - GPS flota» del PC de
// pedidos (flota-facturas/gps_tarea.ps1 → scripts/gps-subir.cjs) y deja en la base config/gps-dia-AAAA-MM-DD.
export const fechaIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const idDiaGps = (d: Date) => `gps-dia-${fechaIso(d)}`;

// Menos km que esto en todo el día = solo lo han movido (por la base, a lavar…): no ha salido a repartir.
// El 30/11/2026 el 6830MFW hizo 0,8 km en 2 min y el 2187KRC 7 km en 12 min.
export const KM_MINIMO_REPARTO = 3;

export type EstadoDia = 'reparto' | 'poco' | 'taller';
export interface FilaDia<V> { matricula: string; vehiculo?: V; rutas: GpsRuta[]; km: number; estado: EstadoDia }

const kmDe = (rs: GpsRuta[]) => Math.round(rs.reduce((s, r) => s + (r.km ?? 0), 0) * 100) / 100;

// Lo de ese día por vehículo, con su ficha de la app al lado (si la tiene):
//  - reparto: salió (sin contar lo hecho a nombre de un taller) y sumó KM_MINIMO_REPARTO km o más; por hora de salida;
//  - poco:    se movió menos de eso;
//  - taller:  todo lo que hizo fue a nombre de un «00 TALLER …»;
//  - noSalieron: los de la flota que ese día no se movieron (o que no están en el GPS).
export function repartoDelDia<V extends { matricula: string }>(dia: GpsDia | null | undefined, flota: V[]) {
  const porMat = new Map(flota.map(v => [normalizarMatricula(v.matricula), v] as const));
  const filas: FilaDia<V>[] = Object.entries(dia?.vehiculos || {}).map(([mat, rutas]) => {
    const propias = rutas.filter(r => !r.taller);
    const km = kmDe(propias);
    const estado: EstadoDia = !propias.length ? 'taller' : km >= KM_MINIMO_REPARTO ? 'reparto' : 'poco';
    return { matricula: mat, vehiculo: porMat.get(normalizarMatricula(mat)), rutas, km: estado === 'taller' ? kmDe(rutas) : km, estado };
  });
  const salida = (f: FilaDia<V>) => f.rutas.filter(r => !r.taller).map(r => r.salida).sort()[0] || '99:99';
  const de = (e: EstadoDia) => filas.filter(f => f.estado === e).sort((a, b) => salida(a).localeCompare(salida(b)) || a.matricula.localeCompare(b.matricula));
  const movidos = new Set(filas.map(f => normalizarMatricula(f.matricula)));
  const reparto = de('reparto');
  return {
    reparto, poco: de('poco'), taller: de('taller'),
    noSalieron: flota.filter(v => !movidos.has(normalizarMatricula(v.matricula))),
    kmReparto: Math.round(reparto.reduce((s, f) => s + f.km, 0)),
  };
}

// «En reparto hoy» de la lista de Vehículos: los MISMOS que «Salieron a repartir» en la vista Reparto (3 km o más, sin
// contar lo hecho a nombre de un taller), TENGAN O NO chófer puesto en el GPS. Ficha de la app → su fila del día.
// Antes (27/11) hacía falta el chófer puesto en el GPS y señal de hoy: el 30/11 se quedaban fuera 5 que sí salieron
// (1111KDV, 1886HTY, 2187KRC, 8855JCY, 9151KWJ). Facu, 30/11: «hazlo como veas mejor».
export const enRepartoDelDia = <V extends { matricula: string }>(dia: GpsDia | null | undefined, flota: V[]) =>
  new Map(repartoDelDia(dia, flota).reparto.flatMap(f => (f.vehiculo ? [[f.vehiculo, f] as const] : [])));

// Salió sin chófer puesto en el GPS: ninguna de sus rutas (sin contar las de un taller) lo tenía.
export const sinChoferGps = (f: FilaDia<unknown>) => f.rutas.every(r => r.taller || !String(r.conductor ?? '').trim());

// 128 → «2 h 8 min»; 41 → «41 min»
export const textoMinutos = (min: number | null | undefined) =>
  min == null ? '—' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;

// «12,3 km»
export const textoKmDia = (km: number) => `${km.toLocaleString('es-ES', { maximumFractionDigits: 1 })} km`;
