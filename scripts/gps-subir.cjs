// Sube a la app lo que se lee del GPS ControlGPS (30/11/2026, Facu: «hay que hacer una conexión con el GPS para así poder
// tener quiénes están en reparto cada día»). Del GPS SOLO se lee: las páginas las descarga flota-facturas/gps_tarea.ps1 y
// aquí solo se leen esos archivos guardados.
//
// Uso (desde la carpeta del proyecto):
//   node scripts/gps-subir.cjs ../claves/sa-reporte-flota.json --tabla <tabla.html> [--dia AAAA-MM-DD=<resumen.html> …]
//        [--sin-vivo] [--prueba]
//     --tabla     la tabla en vivo de Inicio (webCtl.php?comp=terminales&acc=mostrarTablaTerminales)
//     --dia       el «Resumen de rutas diario» de ese día (webCtl.php?comp=terminales&acc=obtenerTablaResumenRutasDiario)
//     --sin-vivo  no tocar el gps de los vehículos (para cargar días pasados)
//     --prueba    no escribe nada: dice lo que escribiría
//
// Qué escribe (la base tiene un tope de cuota diario: ver la memoria flota-firestore-cuota-gratis; cada ficha pesa ~2 KB):
//   - vehicles/{id}.gps = { leido, conductor, taller?, senal, motor, velocidad } (lo que ya usa src/gps.ts), SOLO si cambia el
//     chófer, el taller o el día de la señal, o la señal avanzó 60 min o más (con la vuelta de cada 30 min sería escribir
//     cada camión que se mueve en cada vuelta). Sin línea en el historial, igual que aplicar-correcciones.cjs.
//   - config/gps-dia-AAAA-MM-DD = quién llevó cada vehículo ese día, salida, vuelta, km y tiempos; SOLO si cambió algo.
//     Va en config/ porque las reglas (compartidas con Abonos) ya dejan leerlo a la oficina: una colección nueva obligaría
//     a publicar a mano las reglas de las dos apps.
//   - En local (no gasta base): ../flota-facturas/gps/dias/AAAA-MM-DD.json (copia de cada día) y ../flota-facturas/gps/estado.json
//     (lo último escrito, para saber qué cambió sin leer la base). Las fichas (matrícula → id) se leen 1 vez al día con select().
const fs = require('fs');
const path = require('path');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const BASE = 'ai-studio-fleetflow-d05cc4cc-ab71-46f2-9a22-2419c0f125f8';
const DIR = path.resolve(__dirname, '../../flota-facturas/gps');
const ESTADO = path.join(DIR, 'estado.json');
// En el GPS sale 1768JYL y en la app 1768JYC (Renault Maxity, bastidor VF6SXTF24H7199976): el 27/11 se emparejaron así.
// Sin resolver cuál es la buena (preguntar a Facu); mientras, lo del GPS va a la ficha de la app.
const ALIAS = { '1768JYL': '1768JYC' };
// Igual que TALLERES_GPS / tallerDe() de src/gps.ts (los «00 TALLER …» del GPS: el vehículo está en el taller)
const TALLERES_GPS = ['ISUZU', 'MEDSEA', 'ANTICH - ST JOAN', 'BALCAR', 'MEBASA', 'NEURETEC', 'REFRICAR', 'TM ALCUDIA'];
const tallerDe = (conductor) => {
  const sinNumero = String(conductor ?? '').toUpperCase().replace(/^\d+\s+/, '').trim();
  const c = sinNumero.replace(/^TALLER\s+/, '').trim();
  if (!c) return undefined;
  return TALLERES_GPS.includes(c) || /^TALLER\b/.test(sinNumero) ? c : undefined;
};

// ── Argumentos
const args = process.argv.slice(2);
const clave = args[0];
const op = (k) => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : undefined; };
const tablaArch = op('--tabla');
const dias = args.flatMap((a, i) => (a === '--dia' ? [args[i + 1]] : [])).map((x) => {
  const m = /^(\d{4}-\d{2}-\d{2})=(.+)$/.exec(x || '');
  if (!m) throw new Error(`--dia tiene que ser AAAA-MM-DD=archivo («${x}»)`);
  return { fecha: m[1], arch: m[2] };
});
const SIN_VIVO = args.includes('--sin-vivo');
const PRUEBA = args.includes('--prueba');
if (!clave || !tablaArch) {
  console.error('Uso: node scripts/gps-subir.cjs <clave.json> --tabla <tabla.html> [--dia AAAA-MM-DD=<resumen.html> …] [--sin-vivo] [--prueba]');
  process.exit(2);
}

// ── Leer el HTML del GPS
const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó',
  uacute: 'ú', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç' };
const entidades = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (t, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? t));
const limpio = (s) => entidades(String(s ?? '').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const normMat = (s) => { const m = String(s).toUpperCase().replace(/[^0-9A-Z]/g, ''); return ALIAS[m] || m; };
const leer = (arch) => fs.readFileSync(arch, 'utf8');

// «2026-11-30 12:25:44» → «30/11/26 12:25» (el formato que espera fechaSenal() de src/gps.ts)
const senalDe = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(s || ''); return m ? `${m[3]}/${m[2]}/${m[1].slice(2)} ${m[4]}:${m[5]}` : ''; };
const senalMin = (s) => { // «30/11/26 12:25» → minutos desde 1970 (hora de aquí) | null
  const m = /^(\d{2})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})$/.exec(s || '');
  return m ? new Date(2000 + +m[3], +m[2] - 1, +m[1], +m[4], +m[5]).getTime() / 60000 : null;
};

// Tabla en vivo de Inicio: una fila por aparato (id), con la matrícula en <div ordenacion="3956 FDZ" id="nombreTerminalOrdenacionTabla102222">
function leerTabla(html) {
  const out = {};
  for (const m of html.matchAll(/<div\s+ordenacion="([^"]*)"\s+id="nombreTerminalOrdenacionTabla(\d+)"/g)) {
    const n = m[2];
    const campo = (k) => { const x = new RegExp(`id="${k}Terminal${n}"[^>]*>([\\s\\S]*?)</`).exec(html); return x ? limpio(x[1]) : ''; };
    const visible = (k) => new RegExp(`id="${k}Terminal${n}"\\s+style=['"]display:\\s*block`).test(html);
    const conductor = campo('conductor');
    const taller = tallerDe(conductor);
    const vel = parseFloat(campo('velocidad'));
    out[normMat(m[1])] = {
      aparato: n,
      conductor,
      ...(taller ? { taller } : {}),
      senal: senalDe(campo('fechaVisto')),
      motor: visible('motorEncendido') ? 'Motor encendido' : visible('motorApagado') ? 'Motor apagado' : 'Indefinido',
      ...(Number.isFinite(vel) ? { velocidad: vel } : {}),
    };
  }
  return out;
}

// «2h 8' 15"» / «41' 25"» / «1h 35"» → minutos (redondeados)
const minutos = (t) => {
  const h = /(\d+)\s*h/.exec(t), m = /(\d+)\s*'/.exec(t), s = /(\d+)\s*"/.exec(t);
  if (!h && !m && !s) return null;
  return Math.round((h ? +h[1] * 60 : 0) + (m ? +m[1] : 0) + (s ? +s[1] / 60 : 0));
};
const numero = (t) => { const x = parseFloat(String(t).replace(/\./g, '').replace(',', '.')); return Number.isFinite(x) ? x : null; };

// Resumen de rutas diario: un bloque por vehículo (nombre en mostrarResumenRutasDiarioTerminal('id')) y una fila por ruta:
// [fecha, conductor «23 JOSE CARLOS MAGAN TORRES», inicio, fin, km «26,82», T. Mov, T. Ralentí, €]
function leerDia(html, fecha) {
  const nombres = {};
  for (const m of html.matchAll(/mostrarResumenRutasDiarioTerminal\('(\d+)'\)">([\s\S]*?)<\/td>/g)) nombres[m[1]] = normMat(limpio(m[2]));
  const vehiculos = {}, sinRuta = [];
  const [a, mes, d] = fecha.split('-');
  for (const m of html.matchAll(/<table id="ResumenRutasDiarioTerminal(\d+)"[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/g)) {
    const mat = nombres[m[1]] || m[1];
    const rutas = [];
    for (const f of m[2].matchAll(/<tr>\s*<td valign="middle" title="Mostrar ruta">[\s\S]*?<\/table>\s*<\/td>([\s\S]*?)<\/tr>/g)) {
      const c = [...f[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((x) => limpio(x[1]));
      if (c[0] && c[0] !== `${d}/${mes}/${a}`) throw new Error(`el resumen de ${fecha} trae una fila del ${c[0]} (${mat})`);
      const quien = /^(\d+)\s+(.*)$/.exec(c[1] || '');
      const conductor = quien ? quien[2] : (c[1] || '');
      const taller = tallerDe(c[1]);
      rutas.push({
        conductor,
        ...(quien ? { numero: quien[1] } : {}),
        ...(taller ? { taller } : {}),
        salida: c[2] || '', vuelta: c[3] || '',
        km: numero(c[4]), enMarchaMin: minutos(c[5] || ''), ralentiMin: minutos(c[6] || ''),
      });
    }
    if (rutas.length) vehiculos[mat] = rutas; else sinRuta.push(mat);
  }
  if (!Object.keys(nombres).length) throw new Error(`el resumen de ${fecha} no trae ningún vehículo (¿sesión caducada?)`);
  return { fecha, vehiculos, sinRuta: sinRuta.sort() };
}

// ── Principal
(async () => {
  const ahora = new Date();
  const hoy = `${ahora.getFullYear()}-${String(ahora.getMonth() + 1).padStart(2, '0')}-${String(ahora.getDate()).padStart(2, '0')}`;
  fs.mkdirSync(path.join(DIR, 'dias'), { recursive: true });
  const estado = fs.existsSync(ESTADO) ? JSON.parse(fs.readFileSync(ESTADO, 'utf8')) : {};
  estado.gps = estado.gps || {};
  const app = initializeApp({ credential: cert(require(path.resolve(clave))) });
  const db = getFirestore(app, BASE);
  const lote = db.batch();
  const resumen = [];

  // 1. Estado en vivo → vehicles/{id}.gps
  const tabla = leerTabla(leer(tablaArch));
  if (Object.keys(tabla).length < 10) throw new Error(`la tabla en vivo solo trae ${Object.keys(tabla).length} vehículos (¿sesión caducada?)`);
  if (!SIN_VIVO) {
    if (!estado.fichas || estado.fichas.fecha !== hoy) { // 1 vez al día: matrícula → id, y el gps que hay de verdad en la base
      const snap = await db.collection('vehicles').select('matricula', 'baja', 'gps').get();
      estado.fichas = { fecha: hoy, porMatricula: {} };
      estado.gps = {};
      snap.forEach((d) => {
        const mat = normMat(d.get('matricula') || '');
        if (!mat || d.get('baja')) return;
        estado.fichas.porMatricula[mat] = d.id;
        if (d.get('gps')) estado.gps[mat] = d.get('gps');
      });
    }
    const escritos = [], sinFicha = [];
    for (const [mat, g] of Object.entries(tabla)) {
      const id = estado.fichas.porMatricula[mat];
      if (!id) { sinFicha.push(mat); continue; }
      const { aparato, ...nuevo } = g;
      const antes = estado.gps[mat];
      const a = senalMin(antes?.senal), b = senalMin(nuevo.senal);
      const cambia = !antes || (antes.conductor || '') !== nuevo.conductor || (antes.taller || '') !== (nuevo.taller || '')
        || (antes.senal || '').slice(0, 8) !== nuevo.senal.slice(0, 8) || (a !== null && b !== null && b - a >= 60);
      if (!cambia) continue;
      const gps = { leido: ahora.toISOString(), ...nuevo };
      lote.update(db.collection('vehicles').doc(id), { gps });
      estado.gps[mat] = gps;
      escritos.push(PRUEBA ? `${mat} ${JSON.stringify(gps)}` : mat);
    }
    resumen.push(`vivo ${Object.keys(tabla).length}: ${escritos.length} escritos${escritos.length ? ` (${escritos.join(PRUEBA ? '\n   ' : ' ')})` : ''}`
      + (sinFicha.length ? `; SIN FICHA en la app: ${sinFicha.join(' ')}` : ''));
  }

  // 2. Reparto de cada día → config/gps-dia-AAAA-MM-DD
  for (const { fecha, arch } of dias) {
    const dia = leerDia(leer(arch), fecha);
    const local = path.join(DIR, 'dias', `${fecha}.json`);
    const previo = fs.existsSync(local) ? JSON.parse(fs.readFileSync(local, 'utf8')) : null;
    const igual = previo && JSON.stringify({ v: previo.vehiculos, s: previo.sinRuta }) === JSON.stringify({ v: dia.vehiculos, s: dia.sinRuta });
    const n = Object.keys(dia.vehiculos).length;
    if (igual) { resumen.push(`día ${fecha}: ${n} con ruta, sin cambios`); continue; }
    const doc = { ...dia, leido: ahora.toISOString(), fuente: 'GPS ControlGPS, Resumen de rutas diario (solo lectura)' };
    lote.set(db.collection('config').doc(`gps-dia-${fecha}`), doc);
    if (!PRUEBA) fs.writeFileSync(local, JSON.stringify(doc, null, 1));
    resumen.push(`día ${fecha}: ${n} con ruta, ESCRITO` + (PRUEBA ? `\n   ${JSON.stringify(doc.vehiculos)}` : ''));
  }

  if (PRUEBA) { console.log('PRUEBA (no se escribe nada) — ' + resumen.join(' | ')); return; }
  try { await lote.commit(); } catch (e) {
    // p. ej. una ficha borrada: la próxima vuelta vuelve a leer las fichas en vez de repetir el mismo fallo todo el día
    delete estado.fichas; fs.writeFileSync(ESTADO, JSON.stringify(estado, null, 1));
    throw e;
  }
  fs.writeFileSync(ESTADO, JSON.stringify(estado, null, 1));
  console.log(resumen.join(' | '));
})().catch((e) => { console.error('ERROR ' + (e.message || e)); process.exit(1); });
