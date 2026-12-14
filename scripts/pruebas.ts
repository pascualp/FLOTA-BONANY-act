// Pruebas automáticas de lo que más se rompe sin que se note: leer fechas escritas a mano, el estado de cada
// vencimiento, qué cuenta como «por mirar», quién puede entrar, importes de reparaciones y el planificador.
// Uso: npm test   (no toca la base ni Internet). Si algo falla, sale el caso y termina con error.
import assert from 'node:assert/strict';
import { getAlertStatus, getVehicleAlerts, noAplica, papelesCaducados, parseEsDate, problemasDe, aFechaInput, deFechaInput, normalizarMatricula, conCambio, nuevoCambio, HISTORIAL_MAX, fechaEnPantalla, fraseVencimiento, type AlertaVehiculo } from '../src/utils.ts';
import { tieneAcceso } from '../src/acceso.ts';
import { leerImporte, gastoPorAnio, diaDe, refReparacion, ultimaDe, corteFacturas, textoCorte, anteriorAlCorte, avisoCorte } from '../src/reparaciones.ts';
import { arregladaPor, queArregla } from '../src/incidencias.ts';
import { copiaDe, fechaCopiaMal, textoCopia } from '../src/copiaCamion.ts';
import { esFestivo, planificar, tareasPendientes } from '../src/planificador.ts';
import { kilos, modeloDe, MODELOS } from '../src/modelos.ts';
import { estadoAceite, leerKm, textoKm } from '../src/aceite.ts';
import { enRepartoDelDia, sinChoferGps, fechaSenal, tallerDe, diasSinSenal, repartoDelDia, textoMinutos, idDiaGps } from '../src/gps.ts';
import { existsSync, readFileSync } from 'node:fs';
import type { Vehicle } from '../src/types.ts';

let n = 0;
const prueba = (nombre: string, fn: () => void) => {
  try { fn(); n++; } catch (e: any) { console.error(`✗ ${nombre}\n  ${e.message}`); process.exitCode = 1; }
};
const f = (d: Date | null) => (d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : null);
const HOY = new Date(2026, 10, 25, 11, 0);   // 25/11/2026
const v = (x: Partial<Vehicle>): Vehicle => ({ matricula: 'TEST', marca: '', tipo: 'CAMION', tipoCaja: '', capacidad: '', fechaMatriculacion: '', bastidor: '', chofer: '', aseguradora: '', poliza: '', proximaITV: '', vencimientoATP: '', revisionTacografo: '', ...x });

// ---------- Fechas escritas a mano (valores reales de la flota) ----------
prueba('fechas que se entienden', () => {
  const casos: [string, string][] = [
    ['23/03/27', '23/03/2027'], ['20/08/2026', '20/08/2026'], ['05/30', '31/05/2030'], ['03-2027', '31/03/2027'],
    ['sep/2026', '30/09/2026'], ['septiembre de 2026', '30/09/2026'], ['11/26', '30/11/2026'], ['02/28', '29/02/2028'],
    ['15 de mayo de 2027', '15/05/2027'], ['15.05.2027', '15/05/2027'], ['maig 2027', '31/05/2027'], ['nov/26', '30/11/2026'],
    ['15/05/27 (renovar)', '15/05/2027'],
  ];
  for (const [txt, esperado] of casos) assert.equal(f(parseEsDate(txt)), esperado, `«${txt}»`);
});
prueba('fechas que NO se entienden (no se adivina)', () => {
  for (const txt of ['00/00/00', '31/02/27', 'FALTA', 'N/A', 'ITV 23/03/27', '13/2026', '']) assert.equal(parseEsDate(txt), null, `«${txt}»`);
});
prueba('calendario del formulario', () => {
  assert.equal(aFechaInput('sep/2026'), '2026-09-30');
  assert.equal(deFechaInput('2027-03-23'), '23/03/2027');
  assert.equal(aFechaInput('FALTA'), '');
});

// ---------- Estado de cada vencimiento ----------
prueba('estado según la fecha', () => {
  assert.equal(getAlertStatus('24/11/2026', 'medium', HOY).status, 'danger');
  assert.equal(getAlertStatus('25/11/2026', 'medium', HOY).text, 'Vence HOY');
  assert.equal(getAlertStatus('11/26', 'medium', HOY).text, 'Vence en 5 días');   // «hasta noviembre» vale todo el mes
  assert.equal(getAlertStatus('26/12/2026', 'medium', HOY).status, 'success');
  assert.equal(getAlertStatus('26/12/2026', 'high', HOY).status, 'warning');     // prioridad alta: avisa 60 días antes
  assert.equal(getAlertStatus('FALTA', 'medium', HOY).text, 'Falta la fecha');
  assert.equal(getAlertStatus('00/00/00', 'medium', HOY).text, 'Fecha que no entiendo');
});
prueba('en pantalla: fechas siempre dd/mm/aaaa y dichas con una frase', () => {
  assert.equal(fechaEnPantalla('02/29'), '28/02/2029');
  assert.equal(fechaEnPantalla('23/10/24'), '23/10/2024');
  assert.equal(fechaEnPantalla('FALTA'), 'FALTA');
  const a = (date: string, extra: Partial<AlertaVehiculo> = {}): AlertaVehiculo =>
    ({ label: 'ITV', clave: 'itv', date, ...getAlertStatus(date, 'medium', HOY), ...extra });
  assert.equal(fraseVencimiento(a('18/04/2026'), HOY), 'Caducó el 18/04/2026, hace 7 meses');
  assert.equal(fraseVencimiento(a('29/11/2026'), HOY), 'Caduca el 29/11/2026, en 4 días');
  assert.equal(fraseVencimiento(a('25/11/2026'), HOY), 'Caduca HOY (25/11/2026)');
  assert.equal(fraseVencimiento(a('14/05/28'), HOY), 'En regla hasta el 14/05/2028');
  assert.equal(fraseVencimiento(a('sin fecha', { status: 'unknown', text: 'Falta la fecha' }), HOY), 'Falta apuntar la fecha');
  assert.equal(fraseVencimiento(a('18/04/2026', { cita: { fecha: '02/12/2026', hora: '16:30', lugar: 'Inca' } }), HOY),
    'Cita el 02/12/2026 a las 16:30 en Inca · caducó el 18/04/2026, hace 7 meses');
});
prueba('«N/A» = no le toca', () => {
  for (const s of ['N/A', 'n/a', 'No aplica', 'NO TIENE', '-']) assert.ok(noAplica(s), s);
  assert.ok(!noAplica('FALTA'));
});

// ---------- Qué cuenta como «por mirar» (el fallo de las «3 alertas» del 4666HWY) ----------
prueba('lo que está en regla NO es alerta', () => {
  const todoBien = v({ proximaITV: '23/03/30', vencimientoATP: '05/30', revisionTacografo: '15/05/30', tipoCaja: 'FRIGO', capacidad: '6.500 Kg', vencimientoSeguro: '30/04/2030' });
  assert.deepEqual(problemasDe(todoBien), { vencidos: 0, pronto: 0, revisar: 0, conCita: 0 });
});
prueba('falta la fecha que le toca → a revisar (no «Al día»)', () => {
  const coche = v({ tipo: 'COCHE' });   // sin ITV ni seguro
  const p = problemasDe(coche);
  assert.equal(p.revisar, 2);   // ITV y seguro (a un coche no le toca ATP ni tacógrafo)
  const iso = v({ tipoCaja: 'ISO', proximaITV: '01/01/2030', vencimientoSeguro: '01/01/2030', capacidad: '1.940 Kg' });
  assert.ok(getVehicleAlerts(iso).some((a) => a.clave === 'atp' && a.text === 'Falta la fecha'));   // isotermo → ATP
  assert.ok(!getVehicleAlerts(iso).some((a) => a.clave === 'tacografo'));                          // ≤ 3.500 kg → sin tacógrafo
});
prueba('ATP «sep/2026» vencida y su papel caducado', () => {
  const x = v({ matricula: '4666HWY', tipoCaja: 'FRIGO', capacidad: '6.500 Kg', proximaITV: '23/03/30', vencimientoATP: 'sep/2026', revisionTacografo: '15/05/30', vencimientoSeguro: '30/04/2030' });
  assert.equal(problemasDe(x).vencidos, 1);
  assert.deepEqual(papelesCaducados(x), ['ATP']);
});
prueba('con cita sacada no cuenta como vencido', () => {
  const x = v({ proximaITV: '01/01/2020', vencimientoSeguro: '01/01/2030', citas: { itv: { fecha: '02/12/2026' } } });
  const p = problemasDe(x);
  assert.equal(p.vencidos, 0);
  assert.equal(p.conCita, 1);
});

// ---------- Matrículas, historial y acceso ----------
prueba('matrículas iguales escritas distinto', () => {
  assert.equal(normalizarMatricula(' 9151-kwj '), '9151KWJ');
});
prueba('historial: lo nuevo delante y como mucho 15', () => {
  let h = undefined as any;
  for (let i = 0; i < 20; i++) h = conCambio(h, nuevoCambio('prueba', `cambio ${i}`));
  assert.equal(h.length, HISTORIAL_MAX);
  assert.equal(h[0].que, 'cambio 19');
});
prueba('solo entran las dos cuentas, con correo verificado', () => {
  assert.ok(tieneAcceso('porteousfacundo@gmail.com', true));
  assert.ok(tieneAcceso('FruitesBonany20@gmail.com', true));
  assert.ok(!tieneAcceso('otro@gmail.com', true));
  assert.ok(!tieneAcceso('porteousfacundo@gmail.com', false));
  assert.ok(!tieneAcceso(null, undefined));
});

// ---------- Reparaciones ----------
prueba('importes y gasto por año', () => {
  assert.equal(leerImporte('1.234,56 €'), 1234.56);
  assert.equal(leerImporte('1234.5'), 1234.5);
  assert.equal(leerImporte('abc'), null);
  assert.equal(diaDe('05/03/2026'), '2026-03-05');
  const g = gastoPorAnio([{ fecha: '', dia: '2026-02-01', que: 'a', importe: 100 }, { fecha: '', dia: '2026-03-01', que: 'b', importe: 23.5 }]);
  assert.deepEqual(g['2026'], { total: 123.5, n: 2 });
});
prueba('un aviso del taller que arregla una factura posterior NO queda como incidencia', () => {
  const reps = [
    { fecha: '28/09/2026', que: '2 neumáticos delanteros 195/75 R16 Falken, válvulas y equilibrado' },
    { fecha: '31/10/2026', que: 'Frenos: pérdida de líquido, discos, pastillas, sensores y pinza nuevos' },
  ];
  assert.equal(arregladaPor('Pastillas de freno delanteras para cambiar', '28/09/2026', reps)?.fecha, '31/10/2026');
  assert.equal(arregladaPor('Embrague patina', '28/09/2026', reps), undefined);          // nada que ver
  assert.equal(arregladaPor('Frenos', '01/11/2026', reps), undefined);                    // la reparación es ANTERIOR
});
prueba('una reparación nueva dice qué incidencia pendiente arregla (y no la suya propia)', () => {
  const incs = [
    { id: 'a', texto: 'Pastillas de freno delanteras para cambiar', fecha: '28/09/2026', origen: 'Neuretec', repId: 'r1' },
    { id: 'b', texto: 'Embrague patina', fecha: '01/10/2026', origen: 'Telegram' },
    { id: 'c', texto: 'Ruido en los frenos', fecha: '05/11/2026', origen: 'Telegram' },   // POSTERIOR a la reparación
  ];
  assert.deepEqual(queArregla({ fecha: '31/10/2026', que: 'Frenos: discos, pastillas y pinza nuevos' }, incs).map((i) => i.id), ['a']);
  assert.deepEqual(queArregla({ fecha: '28/09/2026', que: 'Pastillas', id: 'r1' }, incs), []);   // su propio aviso
});
prueba('la «última reparación» no retrocede al apuntar una factura vieja', () => {
  assert.equal(ultimaDe([{ fecha: '31/10/2026' }, { fecha: '25/09/2026' }]), '31/10/2026');
  assert.equal(ultimaDe([{ fecha: '22/10/2026' }, { fecha: '' }, { fecha: '31/10/2026' }]), '31/10/2026');
  assert.equal(ultimaDe([]), '');
});
prueba('facturas de taller: solo las del año en curso, y el año pasado hasta el 30 de junio', () => {
  assert.equal(corteFacturas(new Date(2026, 11, 14)), '2026-01-01');          // 14/12/2026: fuera todo lo de antes de 2026
  assert.equal(corteFacturas(new Date(2027, 0, 15)), '2026-01-01');           // enero-junio 2027: 2026 y 2027
  assert.equal(corteFacturas(new Date(2027, 5, 30, 23, 59)), '2026-01-01');
  assert.equal(corteFacturas(new Date(2027, 6, 1, 0, 0)), '2027-01-01');      // desde el 1 de julio: solo 2027
  assert.equal(textoCorte('2027-01-01'), '01/01/2027');
  const hoy = new Date(2026, 11, 14);
  assert.equal(anteriorAlCorte('31/12/2025', hoy), true);
  assert.equal(anteriorAlCorte('01/01/2026', hoy), false);
  assert.equal(anteriorAlCorte('', hoy), false);                              // sin fecha: lo avisa otro sitio
  assert.equal(anteriorAlCorte('31/12/2026', new Date(2027, 6, 1)), true);
  assert.match(avisoCorte(hoy), /desde el 01\/01\/2026/);
});
prueba('la regla del corte de facturas es la misma en los scripts .cjs', () => {
  const regla = '`${hoy.getMonth() >= 6 ? hoy.getFullYear() : hoy.getFullYear() - 1}-01-01`';
  for (const a of ['src/reparaciones.ts', 'scripts/facturas-anio.cjs', 'scripts/importar-reparaciones.cjs']) {
    assert.ok(readFileSync(a, 'utf8').includes(regla), `${a} no tiene la misma regla que corteFacturas()`);
  }
});
prueba('la misma factura por Telegram y por el importador da la misma clave', () => {
  const bot = refReparacion('8031 MHJ', '25/09/2026', '#2026/002316');
  const limpio = (x: string) => String(x || '').toUpperCase().replace(/[^A-Z0-9/]/g, '');   // la del importador (.cjs)
  const importador = ['8031MHJ', '25/09/2026', '2026/002316'].map(limpio).join('|');
  assert.equal(bot, importador);
});

// ---------- Copia de los papeles en el camión ----------
prueba('copia en el camión: fecha válida, que no sea futura, y el texto de cada caso', () => {
  assert.equal(fechaCopiaMal('25/11/2026', '26/11/2026'), null);
  assert.equal(fechaCopiaMal(' 26/11/2026 ', '26/11/2026'), null);              // hoy vale (con espacios)
  assert.match(fechaCopiaMal('27/11/2026', '26/11/2026')!, /posterior/);        // mañana, no
  assert.match(fechaCopiaMal('31/02/2026', '26/11/2026')!, /no existe/);
  assert.match(fechaCopiaMal('25/11/26', '26/11/2026')!, /así/);                // año con 4 cifras
  assert.match(fechaCopiaMal('ayer', '26/11/2026')!, /así/);
  assert.equal(fechaCopiaMal('31/12/2025', '01/01/2026'), null);                // cambio de año
  assert.equal(copiaDe(v({})), undefined);
  assert.equal(copiaDe(v({ copiaCamion: { fecha: '', por: 'x' } })), undefined);
  assert.equal(copiaDe(v({ copiaCamion: { fecha: '25/11/2026', por: 'x' } }))?.fecha, '25/11/2026');
  assert.match(textoCopia(v({ copiaCamion: { fecha: '25/11/2026', por: 'x' } })), /desde el 25\/11\/2026/);
  assert.match(textoCopia(v({})), /Todavía no/);
});

// ---------- Planificador de revisiones ----------
prueba('festivos y un vehículo al día, de lunes a viernes', () => {
  assert.ok(esFestivo(new Date(2026, 11, 25)));   // Navidad
  const flota = [
    v({ matricula: 'A', proximaITV: '01/11/2026' }) as Vehicle, v({ matricula: 'B', proximaITV: '10/12/2026' }) as Vehicle,
  ].map((x, i) => ({ ...x, id: 'id' + i }));
  const plan = planificar(tareasPendientes(flota, HOY), new Set(), HOY);
  assert.equal(plan.length, 2);
  for (const d of plan) {
    const dia = parseEsDate(d.fecha)!.getDay();   // en el plan la fecha va como texto dd/mm/aaaa
    assert.ok(dia >= 1 && dia <= 5, `${d.fecha} cae en fin de semana`);
  }
  assert.notEqual(plan[0].fecha, plan[1].fecha);
  assert.equal(plan[0].matricula, 'A');   // primero lo vencido
});

// ---------- Foto de muestra del modelo (datos reales de la flota el 26/11/2026) ----------
prueba('cada vehículo de la flota sale con su modelo', () => {
  const flota: [string, string, string, string, string, string][] = [
    // matrícula, marca, tipo, capacidad, bastidor, modelo esperado
    ['0313HBK', 'IVECO DAILY 35S13', 'FURGONETA', '3.500 Kg', 'ZCF359300D437874', 'daily-furgon'],
    ['1886HTY', 'IVECO DAILY 35S13', 'FURGONETA', '1940 Kg', 'ZCFC359200D456920', 'daily-furgon'],
    ['8031MHJ', 'IVECO', 'FURGONETA', '3.500 Kg', 'ZCFCE35B10D737011', 'daily-furgon'],
    ['2218KKT', 'IVECO', 'CAMION', '3.500 Kg', 'ZCFCD35A60D602794', 'daily-caja'],
    ['5254JWZ', 'IVECO', 'CAMION', '7.200 Kg', 'ZCFC170D90D577696', 'daily-caja'],
    ['5849HDH', 'IVECO DAILY 70C18', 'CAMION', '6.500 Kg', 'ZCFC70D000D442255', 'daily-caja'],
    ['9785MSD', 'IVECO', 'CAMION', '3.500 Kg', 'ZCFCE35B30D756448', 'daily-caja'],   // caja frigo de Liderkit
    ['1415LVM', 'IVECO', 'CAMION', '12.000 Kg', 'ZCFA71ADX02667890', 'eurocargo'],
    ['8855JCY', 'IVECO', 'CAMION', '12.000 Kg', 'ZFFAF1EF702633775', 'eurocargo'],   // bastidor mal escrito en la app: sale por el peso
    ['3956FDZ', 'ISUZU NPR', 'CAMION', '6.200 Kg', 'JAANPR70P47102029', 'isuzu-n'],
    ['5875NDS', 'ISUZU', 'S/D', '', '', 'isuzu-n'],
    ['1768JYC', 'RENAULT MAXITY', 'CAMION', '3.500 Kg', 'VF6SXTF24H7199976', 'maxity'],
    ['7695LXK', 'RENAULT', 'CAMION', '3.500 Kg', 'VF6V000068984562', 'master'],
    ['1111KDV', 'PEUGEOT PARTNER', 'COMERCIAL', '1.940 kg', 'VF37ABHW6HN530055', 'partner'],
    ['3161JJW', 'CITROEN', 'COMERCIAL', '1.940 Kg', 'VF77A9HN0FN526323', 'berlingo'],
    ['2187KRC', 'VW', 'COCHE', '', '', 'polo'],
  ];
  for (const [mat, marca, tipo, capacidad, bastidor, esperado] of flota) {
    assert.equal(modeloDe(v({ matricula: mat, marca, tipo, capacidad, bastidor }))?.clave, esperado, mat);
  }
  assert.equal(modeloDe(v({ marca: 'MERCEDES SPRINTER' })), null);   // no se adivina: sale el dibujo de siempre
  assert.equal(modeloDe(v({ marca: undefined as any, bastidor: undefined as any })), null);
  assert.equal(kilos('12.000 Kg'), 12000);
  assert.equal(kilos(''), 0);
});
prueba('las fotos de muestra existen y llevan autor y licencia', () => {
  for (const m of Object.values(MODELOS)) {
    assert.ok(existsSync(`public${m.img}`), `falta public${m.img}`);
    assert.ok(m.autor && m.licencia && m.pagina.startsWith('https://commons.wikimedia.org/wiki/File:'), m.clave);
  }
});

// ---------- Kilómetros y aceite (27/11/2026) ----------
prueba('km: leer lo que se teclea y escribirlo', () => {
  assert.equal(leerKm('242.514'), 242514);
  assert.equal(leerKm('242514 km'), 242514);
  assert.equal(leerKm('242 514'), 242514);
  assert.equal(leerKm(89865), 89865);
  for (const x of ['', 'abc', '0', '-', '99999999']) assert.equal(leerKm(x), null, `«${x}»`);
  assert.equal(textoKm(242514), '242.514 km');
  assert.equal(textoKm(5000), '5.000 km');
  assert.equal(textoKm(950), '950 km');
});
prueba('aceite: cuándo toca', () => {
  // Sin nada apuntado → falta el dato.
  assert.equal(estadoAceite(v({}), HOY).status, 'unknown');
  // Solo la fecha (lo de Winclass): cuenta por meses (12 por defecto).
  assert.equal(estadoAceite(v({ aceiteFecha: '06/11/2026' }), HOY).status, 'success');
  assert.equal(estadoAceite(v({ aceiteFecha: '07/07/2023' }), HOY).status, 'danger');
  assert.equal(estadoAceite(v({ aceiteFecha: '10/12/2025' }), HOY).status, 'warning');   // toca el 10/12/2026: en 15 días
  assert.match(estadoAceite(v({ aceiteFecha: '06/11/2026' }), HOY).frase, /cuenta por meses/);
  // Por km: 30.000 por defecto, avisa 2.000 antes.
  assert.equal(estadoAceite(v({ aceiteFecha: '01/10/2026', aceiteKm: 200000, km: 231000 }), HOY).status, 'danger');
  assert.equal(estadoAceite(v({ aceiteFecha: '01/10/2026', aceiteKm: 200000, km: 228500 }), HOY).status, 'warning');
  assert.equal(estadoAceite(v({ aceiteFecha: '01/10/2026', aceiteKm: 200000, km: 210000 }), HOY).corto, 'Faltan 20.000 km');
  // Lo que marca la ficha manda sobre lo general.
  assert.equal(estadoAceite(v({ aceiteFecha: '01/10/2026', aceiteKm: 200000, km: 216000, aceiteCadaKm: 15000 }), HOY).status, 'danger');
  assert.equal(estadoAceite(v({ aceiteFecha: '01/05/2026', aceiteCadaMeses: 6 }), HOY).status, 'danger');
  // Km de ahora menor que el del cambio → se pide revisar, no se adivina.
  assert.equal(estadoAceite(v({ aceiteKm: 200000, km: 150000 }), HOY).status, 'unknown');
  // Km del cambio sin fecha ni km de ahora → falta el dato (antes de esta prueba, esto rompía).
  assert.equal(estadoAceite(v({ aceiteKm: 200000 }), HOY).status, 'unknown');
});

// ---------- GPS (27/11/2026): del GPS solo se lee ----------
prueba('GPS: talleres y días sin señal', () => {
  assert.equal(tallerDe('TALLER ISUZU'), 'ISUZU');
  assert.equal(tallerDe('MEBASA'), 'MEBASA');
  assert.equal(tallerDe('TM ALCUDIA'), 'TM ALCUDIA');
  assert.equal(tallerDe('00 TALLER NEURETEC'), 'NEURETEC');
  assert.equal(tallerDe('MAMADOU DEME'), undefined);
  assert.equal(tallerDe(''), undefined);
  assert.equal(f(fechaSenal('27/11/26 09:12')), '27/11/2026');
  const g = (senal: string) => v({ gps: { leido: '2026-11-25T10:00:00Z', conductor: 'X', senal } });
  assert.equal(diasSinSenal(g('12/11/26 10:41'), HOY), 13);
  assert.equal(diasSinSenal(g('25/11/26 08:48'), HOY), 0);
  assert.equal(diasSinSenal(v({}), HOY), null);
});

// ---------- Reparto de cada día según el GPS (30/11/2026; datos reales de ese día) ----------
prueba('reparto del día', () => {
  const ruta = (conductor: string, salida: string, km: number, taller?: string) =>
    ({ conductor, salida, vuelta: '12:00', km, enMarchaMin: 60, ralentiMin: 10, ...(taller ? { taller } : {}) });
  const dia = {
    fecha: '2026-11-30', leido: '2026-11-30T11:34:00Z', sinRuta: ['0313HBK'],
    vehiculos: {
      '3956FDZ': [ruta('JOSE CARLOS MAGAN TORRES', '08:06', 11.19)],
      '7695LXK': [ruta('FELIX BERMUDEZ', '06:18', 124.99)],
      '1111KDV': [ruta('', '00:26', 37.32)],                       // sin chófer en el GPS, pero salió
      '6830MFW': [ruta('', '07:19', 0.8)],                         // solo lo movieron
      '1415LVM': [ruta('TALLER MEBASA', '10:50', 0.26, 'MEBASA')],  // a nombre del taller
      '9999ZZZ': [ruta('X', '09:00', 20)],                         // no está en la app
    },
  };
  const flota = ['3956 FDZ', '7695LXK', '1111KDV', '6830MFW', '1415LVM', '0313HBK', '5875NDS'].map(m => v({ matricula: m }));
  const r = repartoDelDia(dia, flota);
  assert.deepEqual(r.reparto.map(f => f.matricula), ['1111KDV', '7695LXK', '3956FDZ', '9999ZZZ']);   // por hora de salida
  assert.equal(r.reparto[2].vehiculo?.matricula, '3956 FDZ');                                     // la ficha, aunque lleve espacio
  assert.equal(r.reparto[3].vehiculo, undefined);
  assert.deepEqual(r.poco.map(f => f.matricula), ['6830MFW']);
  assert.deepEqual(r.taller.map(f => [f.matricula, f.km]), [['1415LVM', 0.26]]);
  assert.deepEqual(r.noSalieron.map(x => x.matricula), ['0313HBK', '5875NDS']);
  assert.equal(r.kmReparto, 194);                                                                 // 11,19 + 124,99 + 37,32 + 20 = 193,5
  // Un vehículo que fue al taller y además repartió: cuenta como reparto y solo con sus km
  const mixto = repartoDelDia({ ...dia, vehiculos: { '5331KLB': [ruta('TALLER ISUZU', '07:00', 2, 'ISUZU'), ruta('JUAN LUIS REYNOSO', '08:00', 40)] } }, []);
  assert.deepEqual(mixto.reparto.map(f => [f.matricula, f.km]), [['5331KLB', 40]]);
  assert.equal(repartoDelDia(null, flota).noSalieron.length, flota.length);
  // «En reparto hoy» de la lista de Vehículos (30/11): los mismos que «Salieron a repartir», con o sin chófer en el GPS
  const hoy = enRepartoDelDia(dia, flota);
  assert.deepEqual([...hoy.keys()].map(x => x.matricula), ['1111KDV', '7695LXK', '3956 FDZ']);    // el 9999ZZZ no tiene ficha
  assert.equal(hoy.has(flota[3]), false);                                                         // 6830MFW: 0,8 km
  assert.equal(hoy.has(flota[4]), false);                                                         // 1415LVM: a nombre del taller
  assert.equal(sinChoferGps(hoy.get(flota[2])!), true);                                           // 1111KDV
  assert.equal(sinChoferGps(hoy.get(flota[1])!), false);                                          // 7695LXK: FELIX BERMUDEZ
  assert.equal(enRepartoDelDia(null, flota).size, 0);
  assert.equal(enRepartoDelDia(undefined, flota).size, 0);
  const conTaller = (rs: ReturnType<typeof ruta>[]) => [...enRepartoDelDia({ ...dia, vehiculos: { '5331KLB': rs } }, [v({ matricula: '5331KLB' })]).values()][0];
  assert.equal(sinChoferGps(conTaller([ruta('TALLER ISUZU', '07:00', 2, 'ISUZU'), ruta('', '08:00', 40)])), true);    // el taller no cuenta como chófer
  assert.equal(sinChoferGps(conTaller([ruta('', '07:00', 5), ruta('JUAN LUIS REYNOSO', '08:00', 40)])), false);     // en una de sus salidas sí lo tenía
  assert.equal(textoMinutos(128), '2 h 8 min');
  assert.equal(textoMinutos(41), '41 min');
  assert.equal(textoMinutos(60), '1 h');
  assert.equal(textoMinutos(null), '—');
  assert.equal(idDiaGps(new Date(2026, 10, 3)), 'gps-dia-2026-11-03');
});

console.log(process.exitCode ? `\nHAY FALLOS (${n} pruebas bien)` : `✔ ${n} pruebas bien`);
