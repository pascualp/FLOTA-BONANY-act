import { useEffect, useState, type ReactNode } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { CalendarDays, Clock, MoveRight, Route, UserX, Wrench } from 'lucide-react';
import { db } from '../lib/firebase';
import type { GpsDia, Vehicle } from '../types';
import { esCuotaAgotada, AVISO_CUOTA } from '../documentos';
import { fechaIso, idDiaGps, KM_MINIMO_REPARTO, repartoDelDia, textoKmDia, textoMinutos, type FilaDia } from '../gps';

// «Reparto»: quién llevó cada vehículo cada día, a qué hora salió y volvió y cuántos km hizo (30/11/2026, Facu: «hay que
// hacer una conexión con el GPS para así poder tener quiénes están en reparto cada día»). Sale del «Resumen de rutas
// diario» del GPS (solo se LEE), que el PC de pedidos sube cada 30 min de 6:00 a 21:30 a config/gps-dia-AAAA-MM-DD.
// Lee 1 documento por día que se mira (la base tiene un tope diario de lecturas).

const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const sinHora = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const masDias = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const ddmm = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;

const Seccion = ({ icono, titulo, nota, children }: { icono: ReactNode; titulo: string; nota?: string; children: ReactNode }) => (
  <div>
    <h4 className="font-bold text-slate-700 flex items-center gap-2">{icono}{titulo}</h4>
    {nota && <p className="text-xs text-slate-400 mt-0.5">{nota}</p>}
    <div className="mt-3">{children}</div>
  </div>
);

export const RepartoDias = ({ vehicles, setSelectedVehicle, demo }: {
  vehicles: Vehicle[];                         // la flota que SÍ tenemos (sin los de «fuera»)
  setSelectedVehicle: (v: Vehicle) => void;
  demo?: boolean;
}) => {
  const hoy = sinHora(new Date());
  const [fecha, setFecha] = useState<Date>(hoy);
  const [dia, setDia] = useState<GpsDia | null | undefined>(undefined);   // undefined = cargando; null = no hay datos de ese día
  const [error, setError] = useState('');

  useEffect(() => {
    setDia(undefined); setError('');
    if (demo) {   // modo prueba (solo en local): copias de flota-facturas/gps/dias en public/demo-gps (fuera de GitHub)
      let vivo = true;
      fetch(`/demo-gps/${idDiaGps(fecha)}.json`).then(x => (x.ok ? x.json() : null)).catch(() => null)
        .then(d => { if (vivo) setDia(d); });
      return () => { vivo = false; };
    }
    return onSnapshot(doc(db, 'config', idDiaGps(fecha)),
      (d) => setDia(d.exists() ? (d.data() as GpsDia) : null),
      (e) => { setDia(null); setError(esCuotaAgotada(e) ? AVISO_CUOTA : `No se ha podido leer el reparto de ese día (${e.message}).`); });
  }, [fecha.getTime(), demo]);

  const esHoy = fecha.getTime() === hoy.getTime();
  const r = repartoDelDia(dia, vehicles);
  const leido = dia?.leido ? new Date(dia.leido) : null;

  // Una línea por vehículo: matrícula, chófer, horas, km y tiempos. Toca → su ficha.
  const fila = (f: FilaDia<Vehicle>) => {
    const propias = f.rutas.filter(x => !x.taller);
    const rutas = propias.length ? propias : f.rutas;
    const quien = [...new Set(rutas.map(x => x.taller ? `Taller ${x.taller}` : x.conductor).filter(Boolean))];
    return (
      <button key={f.matricula} onClick={() => f.vehiculo && setSelectedVehicle(f.vehiculo)} disabled={!f.vehiculo}
        className="w-full text-left bg-white border border-slate-200 rounded-2xl px-4 py-3 hover:border-blue-300 hover:shadow-sm transition-all disabled:cursor-default">
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-bold text-slate-900">{f.matricula}</span>
          <span className="text-sm font-bold text-slate-700 whitespace-nowrap">{textoKmDia(f.km)}</span>
        </div>
        {quien.length ? (
          <p className="text-sm text-slate-700 truncate">{quien.join(' · ')}</p>
        ) : (
          <p className="text-sm text-amber-700 flex items-center gap-1.5 truncate">
            <UserX className="w-3.5 h-3.5 shrink-0" />Sin chófer puesto en el GPS{f.vehiculo?.chofer ? ` (en la ficha: ${f.vehiculo.chofer})` : ''}
          </p>
        )}
        {rutas.map((x, i) => (
          <p key={i} className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className="flex items-center gap-1 font-semibold text-slate-600"><Clock className="w-3 h-3" />{x.salida}<MoveRight className="w-3 h-3" />{x.vuelta}</span>
            {rutas.length > 1 && <span>{x.taller ? `Taller ${x.taller}` : x.conductor || 'sin chófer'} · {textoKmDia(x.km ?? 0)}</span>}
            <span>en marcha {textoMinutos(x.enMarchaMin)}</span>
            <span>parado con el motor en marcha {textoMinutos(x.ralentiMin)}</span>
          </p>
        ))}
        {!f.vehiculo && <p className="text-xs text-slate-400 mt-1">No está en la flota de la app.</p>}
      </button>
    );
  };

  const chip = (d: Date, texto: string) => {
    const activo = d.getTime() === fecha.getTime();
    return (
      <button key={d.getTime()} onClick={() => setFecha(d)}
        className={`px-3 py-1.5 rounded-xl text-sm font-semibold border whitespace-nowrap ${activo ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>
        {texto}
      </button>
    );
  };

  return (
    <div className="flex-1 min-w-0 bg-white rounded-3xl border border-slate-200 overflow-hidden flex flex-col">
      <div className="p-4 md:p-6 border-b border-slate-100 space-y-3">
        <div>
          <h4 className="font-bold text-slate-800">Quién salió a repartir</h4>
          <p className="text-xs text-slate-500">
            Según el GPS (solo se lee): lo pasa el ordenador de pedidos cada media hora, de 6:00 a 21:30. Toca un vehículo para ver su ficha.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {chip(hoy, 'Hoy')}
          {chip(masDias(hoy, -1), 'Ayer')}
          {[2, 3, 4, 5, 6].map(n => { const d = masDias(hoy, -n); return chip(d, `${DIAS[d.getDay()]} ${ddmm(d)}`); })}
          <label className="flex items-center gap-1.5 text-sm text-slate-500">
            <CalendarDays className="w-4 h-4" />
            <input type="date" max={fechaIso(hoy)} value={fechaIso(fecha)}
              onChange={(e) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e.target.value); if (m) setFecha(new Date(+m[1], +m[2] - 1, +m[3])); }}
              className="border border-slate-200 rounded-xl px-2 py-1 text-sm" />
          </label>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-8 bg-slate-50/60">
        {error && <p className="bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl p-3 text-sm">{error}</p>}
        {dia === undefined ? (
          <p className="text-sm text-slate-500">Cargando…</p>
        ) : dia === null ? (
          !error && (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500 text-center">
              <Route className="w-12 h-12 mb-4 opacity-50" />
              <p>{demo ? 'Modo prueba: no hay copia de ese día en public/demo-gps.' : esHoy ? 'Todavía no hay nada del GPS de hoy (se lee cada media hora desde las 6:00).' : 'No hay datos del GPS de ese día.'}</p>
            </div>
          )
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {[
                ['Salieron a repartir', String(r.reparto.length)],
                ['Km entre todos', textoKmDia(r.kmReparto)],
                [esHoy ? 'Todavía no han salido' : 'No salieron', String(r.noSalieron.length)],
                ['Leído del GPS', leido ? leido.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) + (esHoy ? '' : ` del ${ddmm(leido)}`) : '—'],
              ].map(([t, v]) => (
                <div key={t} className="bg-white border border-slate-200 rounded-2xl px-4 py-3">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{t}</p>
                  <p className="text-xl font-bold text-slate-800">{v}</p>
                </div>
              ))}
            </div>

            <Seccion icono={<Route className="w-5 h-5 text-emerald-600" />} titulo={`Salieron a repartir (${r.reparto.length})`}
              nota={`Por hora de salida.${esHoy ? ' Hoy, la vuelta es la última señal: si todavía está fuera, aún no ha vuelto.' : ''}`}>
              {r.reparto.length ? <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{r.reparto.map(fila)}</div>
                : <p className="text-sm text-slate-500">Ninguno.</p>}
            </Seccion>

            {r.taller.length > 0 && (
              <Seccion icono={<Wrench className="w-5 h-5 text-orange-600" />} titulo={`Movidos a nombre de un taller (${r.taller.length})`}>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{r.taller.map(fila)}</div>
              </Seccion>
            )}

            {r.poco.length > 0 && (
              <Seccion icono={<MoveRight className="w-5 h-5 text-slate-500" />} titulo={`Solo se movieron un poco (${r.poco.length})`}
                nota={`Menos de ${KM_MINIMO_REPARTO} km en todo el día: no cuenta como reparto.`}>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{r.poco.map(fila)}</div>
              </Seccion>
            )}

            <Seccion icono={<CalendarDays className="w-5 h-5 text-slate-500" />} titulo={`${esHoy ? 'Todavía no han salido' : 'No salieron'} (${r.noSalieron.length})`}>
              {r.noSalieron.length ? (
                <div className="flex flex-wrap gap-2">
                  {r.noSalieron.map(v => (
                    <button key={v.id || v.matricula} onClick={() => setSelectedVehicle(v)}
                      className="px-3 py-1 rounded-full bg-white border border-slate-200 text-sm text-slate-600 hover:border-blue-300">
                      {v.matricula}{v.gps?.taller ? ` · en el taller (${v.gps.taller})` : ''}
                    </button>
                  ))}
                </div>
              ) : <p className="text-sm text-slate-500">Salieron todos.</p>}
            </Seccion>
          </>
        )}
      </div>
    </div>
  );
};
