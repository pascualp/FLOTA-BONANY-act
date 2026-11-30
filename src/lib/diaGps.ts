import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';
import type { GpsDia } from '../types';
import { esCuotaAgotada, AVISO_CUOTA } from '../documentos';
import { idDiaGps } from '../gps';

// El reparto de UN día según el GPS (config/gps-dia-AAAA-MM-DD, lo sube el PC de pedidos cada 30 min de 6:00 a 21:30).
// Lo usan la vista «Reparto» (el día que se elija) y la lista de Vehículos («En reparto hoy»). 1 documento, en vivo.
// dia: undefined = cargando; null = no hay datos de ese día (o no se ha podido leer: entonces viene «error»).
export function useDiaGps(fecha: Date, demo?: boolean) {
  const [dia, setDia] = useState<GpsDia | null | undefined>(undefined);
  const [error, setError] = useState('');
  const clave = idDiaGps(fecha);

  useEffect(() => {
    setDia(undefined); setError('');
    if (demo) {   // modo prueba (solo en local): copias de flota-facturas/gps/dias en public/demo-gps (fuera de GitHub)
      let vivo = true;
      fetch(`/demo-gps/${clave}.json`).then(x => (x.ok ? x.json() : null)).catch(() => null)
        .then(d => { if (vivo) setDia(d); });
      return () => { vivo = false; };
    }
    return onSnapshot(doc(db, 'config', clave),
      (d) => setDia(d.exists() ? (d.data() as GpsDia) : null),
      (e) => { setDia(null); setError(esCuotaAgotada(e) ? AVISO_CUOTA : `No se ha podido leer el reparto de ese día (${e.message}).`); });
  }, [clave, demo]);

  return { dia, error };
}
