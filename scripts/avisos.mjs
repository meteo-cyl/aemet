/* Avisos por Telegram, cada persona con lo que elige en el panel «🔔 Avisos» del visor (sitio, qué avisos y umbrales):
 *
 *   ⛈️ Tormentas: el «tipo de peligro» del sondeo de AROME o de ARPEGE (Open-Meteo), hora a hora, con las mismas
 *      reglas que el visor (su js/sondeo.js: TSTM, 1/5 MRGL, 2/5 SLGT, 3/5 ENH, 4/5 MDT, 5/5 HIGH), hoy (lo que queda) y
 *      mañana. Cada uno elige: AROME (y ARPEGE donde AROME no llega), solo ARPEGE, o los dos (cuenta el peor). Cada
 *      sitio y modelo se mira una vez por hora.
 *   ⚡ Rayos previstos por el HARMONIE-AROME de AEMET (rama «hrayos»; lo mismo que el meteograma del visor):
 *      rayos/km² en 1 h y en 3 h, hoy y mañana, en los 11 tramos de AEMET.
 *   ❄️ Nieve mañana con ensembles: la parte de los escenarios en que CUAJA la nieve elegida (1 cm o más…), con el
 *      algoritmo propio del visor (Sondeo.nieveEnSuelo de js/sondeo.js, el mismo que MeteoHacinas; ver cuajaManana). Cada uno elige: PE-AROME (rama «pearome», 25 escenarios, solo Castilla y León;
 *      si falla o no llega, ECMWF ENS), ECMWF ENS (51), los dos, o los tres (y GFS ENS, 31; los de Open-Meteo, cada
 *      sitio como mucho cada 3 h). Con varios, avisa si cualquiera llega al umbral.
 *   💨 Rachas de viento (pedido por él, 19/12/2026): la racha a 10 m de AROME o de ARPEGE (la misma descarga que la
 *      tormenta: no gasta más cupo), hoy (lo que queda) y mañana, desde los km/h elegidos (50 a 90). Y, si se elige,
 *      también los 51 escenarios del ECMWF ENS: avisa si el % elegido de escenarios pasa de esos km/h aunque el
 *      determinista no llegue (cada sitio como mucho cada 3 h). El aviso trae los dos.
 *
 * Avisa cuando un día llega al umbral de esa persona, y lo repite en cada pasada nueva de los modelos mientras siga
 * llegando (lo pidió él el 17/12/2026: antes solo se repetía si empeoraba); y, dentro de una misma pasada, si empeora
 * (nieve: si llega al 80 %). Pasadas: rayos, la del HARMONIE; nieve con PE-AROME, la suya; lo de Open-Meteo (AROME,
 * ARPEGE, ECMWF ENS, GFS ENS), por tramos de 6 h (las de 00, 06, 12 y 18 UTC, que llegan unas 4 h después): como mucho
 * cuatro veces al día cada cosa. Con «silencio de noche», de 23 a 8 h llegan sin sonido.
 *
 * Enlazar: el panel abre t.me/<bot>?start=<código de esa persona>; al pulsar «Iniciar», el bot recibe
 * «/start <código>» y aquí (getUpdates) se apunta su chat. «/parar» lo desenlaza. Cada chat, con un solo código: el
 * último con el que ha pulsado «Enlazar» (cada navegador tiene el suyo; con varios, los avisos llegarían repetidos).
 *
 * Ficheros (en <AVISOS_DIR>, los baja y sube scripts/avisos_hosting.py del hosting del visor; nunca a este
 * repositorio público, y el registro no escribe ni sitios ni avisos):
 *   .avisos_config.json  {sha256(código): {activo, lugares: [1 o 2 sitios], tormenta, rayos, nieve, viento, noche, prueba}}
 *                        (lo escribe avisos.php; los de antes tienen «lugar», uno solo)
 *   .avisos_estado.json  bot, enlaces (código -> chat), lo ya avisado y lo calculado por sitio
 *   sondeo.js            el del visor
 *
 * Secreto: TELEGRAM_TOKEN (el del bot, de @BotFather).
 * Uso:  node scripts/avisos.mjs [--prueba]   (--prueba: escribe los mensajes en pantalla y no manda ni guarda nada)
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const PRUEBA = process.argv.includes('--prueba');
const DIR = process.env.AVISOS_DIR || '/tmp/avisos';
const TOKEN = process.env.TELEGRAM_TOKEN || '';
const PEAROME = process.env.AVISOS_PEAROME || 'https://raw.githubusercontent.com/meteo-cyl/aemet/pearome/datos/pearome';
const HRAYOS = process.env.AVISOS_HRAYOS || 'https://raw.githubusercontent.com/meteo-cyl/aemet/hrayos/datos/hrayos';   // o una carpeta, para probar
const VISOR = process.env.AVISOS_VISOR || 'https://rainwatchers.es/visorcyl/';   // el enlace al sondeo de los avisos de tormenta
const NPM = process.env.AVISOS_NPM || '/tmp/avisos_npm';   // @napi-rs/canvas, para la imagen del sondeo (fuera de AVISOS_DIR: eso se sube al hosting)
const MAX_SITIOS = 15;   // sitios distintos que se miran (Open-Meteo, una vez por hora cada uno)
const H = 3600e3;
const TODOS = [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100];
const SUPERFICIE = ['temperature_2m', 'dew_point_2m', 'relative_humidity_2m', 'precipitation', 'snowfall', 'cloud_cover_low', 'cloud_cover_mid',
  'cloud_cover_high', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl', 'surface_pressure', 'cape'];
const ENS = { pearome: 'PE-AROME', ecmwf: 'ECMWF ENS', gfs: 'GFS ENS' };
const ENS_ID = { ecmwf: 'ecmwf_ifs025', gfs: 'gfs_seamless' };
const ENS_DE = { pearome: ['pearome'], ecmwf: ['ecmwf'], ambos: ['pearome', 'ecmwf'], todos: ['pearome', 'ecmwf', 'gfs'] };
const MODELOS = { arome: ['AROME', 'meteofrance_arome_france'], arpege: ['ARPEGE', 'meteofrance_arpege_europe'] };
const NIVELES = ['', 'TSTM (tormentas no severas)', '1/5 MRGL (riesgo marginal)', '2/5 SLGT (riesgo leve)', '3/5 ENH (riesgo aumentado)', '4/5 MDT (riesgo moderado)', '5/5 HIGH (riesgo alto)'];
/* Las mismas categorías para el aviso: el código y el nombre en inglés del SPC (como en el visor) y la traducción. */
const CATEGORIAS = ['', ['TSTM', 'General Thunderstorms', 'Tormentas no severas'], ['1/5 MRGL', 'Marginal', 'Riesgo marginal'],
  ['2/5 SLGT', 'Slight', 'Riesgo leve'], ['3/5 ENH', 'Enhanced', 'Riesgo aumentado'], ['4/5 MDT', 'Moderate', 'Riesgo moderado'], ['5/5 HIGH', 'High', 'Riesgo alto']];

const TZ = 'Europe/Madrid';
const dia = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const horaDe = ms => Number(new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(ms));
const hhmm = ms => new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(ms);
const nombreDia = d => new Intl.DateTimeFormat('es-ES', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
  .format(Date.parse(`${d}T12:00:00Z`)).replace(',', '');
/* La pasada de los modelos de Open-Meteo de la que salen los datos de ahora, por tramos de 6 h: la de 00, 06, 12 o 18
 * UTC, que llega unas 4 h después («2026-12-17T06»). Para repetir los avisos en cada pasada nueva. */
const pasada6h = ms => { const t = new Date(ms - 4 * H); return `${t.toISOString().slice(0, 11)}${String(Math.floor(t.getUTCHours() / 6) * 6).padStart(2, '0')}`; };
const diaSiguiente = d => new Date(Date.parse(`${d}T12:00:00Z`) + 24 * H).toISOString().slice(0, 10);
const f0 = x => Math.round(x).toLocaleString('es-ES');
const f1 = x => x.toFixed(1).replace('.', ',');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const leerJSON = (f, def) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || def; } catch { return def; } };

async function bajar(url, binario = false) {
  if (url.startsWith('/')) return binario ? fs.readFileSync(url) : JSON.parse(fs.readFileSync(url, 'utf8'));
  const r = await fetch(url, { headers: { 'User-Agent': 'visor-meteo-cyl (proyecto personal sin animo de lucro)' } });
  if (!r.ok) {
    // Open-Meteo, fuera de la zona de un modelo (AROME al sur de ~38° N): 400 «No data is available for this location».
    const motivo = (await r.json().catch(() => ({}))).reason || '';
    const e = new Error(`HTTP ${r.status}`);
    e.fuera = r.status === 400 && /no data is available/i.test(motivo);
    throw e;
  }
  return binario ? Buffer.from(await r.arrayBuffer()) : r.json();
}

/* Horas seguidas en «de-a h»: [15, 16, 17, 20] -> «de 15 a 18 h y de 20 a 21 h». */
function tramos(horas) {
  const t = [];
  for (const h of [...new Set(horas)].sort((a, z) => a - z)) {
    const u = t[t.length - 1];
    if (u && h === u[1]) u[1] = h + 1; else t.push([h, h + 1]);
  }
  return t.map(([a, b]) => `de ${a} a ${b % 24} h`).join(' y ');
}

/* ---------------------------------------------------------------- Telegram */
async function telegram(metodo, datos = {}) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.ok) throw Object.assign(new Error(`Telegram ${metodo}: ${r.status}${r.status === 401 ? ' (TELEGRAM_TOKEN no vale)' : ''}`), { codigo: r.status });
  return d.result;
}
/* Con fotos (lista de PNG): las fotos con el texto debajo (pie de foto, como mucho 1024 letras; si no cabe, las fotos y luego
 * el texto). Si son varias, en un álbum: un solo mensaje, con el pie en la primera. */
async function mandarFotos(chat, fotos, pie, silencio) {
  const f = new FormData(), album = fotos.length > 1;
  f.append('chat_id', String(chat)); f.append('disable_notification', String(silencio));
  const texto = pie ? { caption: pie, parse_mode: 'HTML' } : {};
  if (album) {
    f.append('media', JSON.stringify(fotos.map((_, i) => ({ type: 'photo', media: `attach://foto${i}`, ...(i ? {} : texto) }))));
    fotos.forEach((b, i) => f.append(`foto${i}`, new Blob([b], { type: 'image/png' }), `sondeo${i + 1}.png`));
  } else {
    for (const [k, v] of Object.entries(texto)) f.append(k, v);
    f.append('photo', new Blob([fotos[0]], { type: 'image/png' }), 'sondeo.png');
  }
  const metodo = album ? 'sendMediaGroup' : 'sendPhoto';
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${metodo}`, { method: 'POST', body: f });
  const d = await r.json().catch(() => ({}));
  if (!d.ok) throw Object.assign(new Error(`Telegram ${metodo}: ${r.status}`), { codigo: r.status });
}
const cabeDePie = t => t.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot);/g, '_').length <= 1024;
let pruebas = 0;
async function mandar(chat, texto, silencio = false, fotos = null) {
  if (PRUEBA) {
    let f = '';
    for (const b of fotos || []) { const n = `${DIR}/prueba_sondeo_${++pruebas}.png`; fs.writeFileSync(n, b); f += ` [imagen: ${n}]`; }
    console.log(`\n--- a ${chat}${silencio ? ' (sin sonido)' : ''}${f} ---\n${texto}`);
    return;
  }
  if (fotos?.length) {
    try {
      if (cabeDePie(texto)) return await mandarFotos(chat, fotos, texto, silencio);
      await mandarFotos(chat, fotos, '', silencio);
    } catch (e) { if (e.codigo === 403) throw e; console.log(`Avisos: sin imagen (${e.message})`); }   // si falla la foto, el texto solo
  }
  return telegram('sendMessage', { chat_id: chat, text: texto, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: silencio });
}

/* ---------------------------------------------------------------- cálculos por sitio */
let Sondeo = null;
function cargarSondeo() {
  if (Sondeo) return Sondeo;
  const ctx = vm.createContext({ console, window: { devicePixelRatio: 2 } });   // 2: la imagen del sondeo, más nítida
  vm.runInContext(`${fs.readFileSync(process.env.SONDEO_JS || `${DIR}/sondeo.js`, 'utf8')}\n;globalThis.Sondeo = Sondeo;`, ctx);
  return (Sondeo = ctx.Sondeo);
}

/* Tormenta en un sitio con un modelo (arome o arpege), hoy y mañana: {fecha: {max, horas, cape, rachas}}, o null si el
 * modelo no llega ahí (AROME solo cubre el norte de la Península). Se guarda y se rehace como mucho cada hora.
 * rachas: [[hora, racha a 10 m (km/h), dirección del viento (°)], …], para el aviso de viento. */
const PICOS = new Map();   // `${modelo}|${lat},${lon}|${t}` -> {perf, ind}: el sondeo de la hora más severa de cada día (para la imagen)
async function tormentaEn(lugar, cache, ahora, modelo, forzar = false) {
  const guardado = cache[`tormenta_${modelo}`];
  // Lo guardado antes de que hubiera aviso de viento (sin «rachas»): se rehace
  const conRachas = !guardado?.dias || Object.values(guardado.dias).every(x => x.rachas);
  if (guardado && conRachas && ahora - guardado.mirado < 55 * 60e3 && !PRUEBA && !forzar) return guardado.dias;
  const S = cargarSondeo();
  const niveles = TODOS.flatMap(p => ['temperature', 'dew_point', 'wind_speed', 'wind_direction', 'geopotential_height'].map(v => `${v}_${p}hPa`));
  const q = new URLSearchParams({
    latitude: lugar.lat, longitude: lugar.lon, models: MODELOS[modelo][1], hourly: [...SUPERFICIE, ...niveles].join(','),
    timeformat: 'unixtime', forecast_hours: 60, past_hours: 0,
  });
  // AVISOS_OPENMETEO: un fichero con la respuesta, para probar sin gastar cupo de Open-Meteo.
  const fichero = process.env[`AVISOS_OPENMETEO_${modelo.toUpperCase()}`] || process.env.AVISOS_OPENMETEO;
  let d;
  try {
    d = fichero ? leerJSON(fichero, null) : await bajar(`https://api.open-meteo.com/v1/forecast?${q}`);
  } catch (e) {
    if (!e.fuera) throw e;
    d = null;
  }
  if (!d) {   // el modelo no llega aquí
    cache[`tormenta_${modelo}`] = { mirado: ahora, dias: null };
    return null;
  }
  const h = d.hourly, desde = Math.floor(ahora / H) * 3600;   // como el visor: horas con dato, desde ahora
  const validas = h.time.map((_, i) => i).filter(i => h.temperature_2m[i] !== null && h.time[i] >= desde);
  const hh = {};
  for (const k of Object.keys(h)) hh[k] = validas.map(i => (h[k] ? h[k][i] : null));
  if (!validas.length || validas.every(i => h.temperature_850hPa?.[i] == null)) {   // el modelo no llega aquí
    cache[`tormenta_${modelo}`] = { mirado: ahora, dias: null };
    return null;
  }
  const hoy = dia(ahora), dias = { [hoy]: { max: 0, horas: [], cape: 0, scp: 0, rachas: [] }, [diaSiguiente(hoy)]: { max: 0, horas: [], cape: 0, scp: 0, rachas: [] } };
  hh.time.forEach((s, i) => {
    const x = dias[dia(s * 1000)];
    if (!x) return;
    const ra = hh.wind_gusts_10m?.[i];
    if (ra !== null && ra !== undefined) x.rachas.push([horaDe(s * 1000), Math.round(ra), hh.wind_direction_10m?.[i] ?? null]);
    let ind = null, perf = null;
    try { perf = S.perfil(hh, i, TODOS, d.elevation); ind = S.analizar(perf); } catch { /* hora sin perfil */ }
    if (!ind) return;
    const n = ind.peligro.n, hr = horaDe(s * 1000), mu = ind.mu.cape || 0;
    if (n > x.max) { x.max = n; x.horas = [hr]; } else if (n && n === x.max) x.horas.push(hr);
    // La hora más severa del día (la de la imagen y el enlace): la categoría más alta y, a igualdad, más CAPE MU.
    if (n && (n > (x.picoN || 0) || (n === x.picoN && mu > x.picoCape))) {
      x.picoN = n; x.picoCape = mu; x.pico = s;
      PICOS.set(`${modelo}|${lugar.lat},${lugar.lon}|${s}`, { perf, ind, ctx: { xs: hh.time, i, t2: hh.temperature_2m } });
    }
    x.cape = Math.max(x.cape, Math.round(ind.mu.cape || 0));
    x.scp = Math.max(x.scp, ind.scp || 0);
  });
  cache[`tormenta_${modelo}`] = { mirado: ahora, dias };
  return dias;
}

/* Rayos previstos (una vez por pasada para todos): el tramo en cada sitio, hoy y mañana, en 1 y en 3 h. */
async function cargarHrayos() {
  const ind = await bajar(`${HRAYOS}/indice.json`);
  const b = JSON.parse(zlib.gunzipSync(await bajar(`${HRAYOS}/rayos.bin`, true)).toString('utf8'));
  if (b.pasada !== ind.pasada) throw new Error('rayos previstos a medio actualizar');
  return { ind, b };
}
function hrayosEn(lugar, hr, ahora) {
  const { b } = hr, R = b.rejilla;
  const fi = Math.round((lugar.lat - R.lat0) / R.paso), co = Math.round((lugar.lon - R.lon0) / R.paso);
  if (fi < 0 || co < 0 || fi >= R.filas || co >= R.cols) return null;
  const q = fi * R.cols + co;
  const tramo = r => { for (let i = 0; i < r.length; i += 3) if (q >= r[i] && q < r[i] + r[i + 1]) return r[i + 2]; return 0; };
  const hoy = dia(ahora), dias = {};
  for (const d of [hoy, diaSiguiente(hoy)]) dias[d] = { h1: { k: 0, horas: [] }, h3: { k: 0, horas: [] } };
  for (const [per, largo] of [['h1', 1], ['h3', 3]]) {
    b[per].t.forEach((t, i) => {
      const empieza = (t - largo * 3600) * 1000;   // cada dato es lo de la hora (o las 3) que acaba en t
      const x = dias[dia(empieza)];
      if (t * 1000 <= ahora || !x) return;
      const k = tramo(b[per].r[i] || []);
      if (k) { x[per].k = Math.max(x[per].k, k); x[per].horas.push(...Array.from({ length: largo }, (_, j) => horaDe(empieza + j * H))); }
    });
  }
  return dias;
}
const textoTramo = (ind, k) => {
  const [a, z] = ind.tramos[k - 1], n = v => String(v).replace('.', ',');
  return z === null ? `más de ${n(a)}` : `${n(a)}–${n(z)}`;
};

/* La nieve nueva que CUAJA mañana en cada escenario (cm), con el algoritmo propio del visor: Sondeo.nieveEnSuelo (y
 * parteCuaja, con la tabla NIEVE de js/sondeo.js: el termómetro húmedo, la temperatura, lo fuerte que cae y si es de día),
 * el mismo que la previsión de MeteoHacinas (scripts/prevision_hacinas.mjs, «ensemble»). En cada escenario, lo más que
 * llega a haber en el suelo a lo largo de mañana empezando sin nieve. Antes (hasta el 17/12/2026) se sumaba la nieve que
 * da el modelo, cuajara o no: con 1-2 °C daba avisos de nieve que luego no cuajaba.
 * xs: segundos (cada dato es lo del paso que acaba ahí; el paso es mañana si su mitad lo es); es: por escenario,
 * {t (°C), n (cm de nieve del modelo), p (mm), tw (°C o null)}, listas como xs. {dia, vals} o null si no llega a 20 h. */
function cuajaManana(xs, es, manana) {
  const S = cargarSondeo();
  if (!S.nieveEnSuelo) throw new Error('al sondeo.js del visor le falta nieveEnSuelo');
  const ix = xs.map((_, i) => i).filter(i => i > 0 && dia((xs[i] + xs[i - 1]) / 2 * 1000) === manana);
  if (!ix.length) return null;
  // El dato de antes de mañana va delante sin nieve: solo para que el primer paso tenga su duración y su temperatura
  const sel = [ix[0] - 1, ...ix], de = (a, k0 = null) => sel.map((i, k) => (k === 0 && k0 !== null ? k0 : a ? a[i] ?? null : null));
  const hay = v => v !== null && v !== undefined;
  let horas = 0;
  for (const i of ix) if (es.some(e => hay(e.t[i]))) horas += (xs[i] - xs[i - 1]) / 3600;
  const vals = es.filter(e => ix.some(i => hay(e.t[i]))).map(e => {
    const suelo = S.nieveEnSuelo(sel.map(i => xs[i]), de(e.t), de(e.n, 0), de(e.p, 0), { tw: e.tw ? de(e.tw) : null });
    return Math.max(0, ...suelo.filter(hay));
  });
  return horas >= 20 && vals.length ? { dia: manana, vals } : null;
}

/* Nieve que cuaja mañana en un sitio con el PE-AROME (cada 6 h; sin punto de rocío: va con la temperatura). */
async function cargarPearome() { return { ind: await bajar(`${PEAROME}/indice.json`), bloques: new Map() }; }
async function nieveEn(lugar, pe, ahora) {
  const { ind } = pe, r = ind.rejilla;
  const fi = Math.round((lugar.lat - r.lat0) / r.paso), co = Math.round((lugar.lon - r.lon0) / r.paso);
  if (fi < 0 || co < 0 || fi >= r.filas || co >= r.cols) return null;
  const nombre = `b_${Math.floor(fi / r.bloque)}_${Math.floor(co / r.bloque)}.bin`;
  if (!pe.bloques.has(nombre)) pe.bloques.set(nombre, JSON.parse(zlib.gunzipSync(await bajar(`${PEAROME}/${nombre}`, true)).toString('utf8')));
  const b = pe.bloques.get(nombre);
  const p = b.pasada === ind.pasada ? b.puntos[`${fi % r.bloque}_${co % r.bloque}`] : null;
  if (!p || !p.n || !p.t) return null;
  const hay = v => v !== null && v !== undefined, d10 = v => (hay(v) ? v / 10 : null);
  const ii = Array.from({ length: ind.horas + 1 }, (_, i) => i).filter(i => p.t.some(m => hay(m[i])));
  const n = cuajaManana(ii.map(i => ind.inicio + i * 3600),
    p.t.map((m, j) => ({ t: ii.map(i => d10(m[i])), n: ii.map(i => d10(p.n[j]?.[i])), p: ii.map(i => d10(p.p?.[j]?.[i])), tw: null })),
    diaSiguiente(dia(ahora)));
  return n && { ...n, pasada: ind.pasada };
}

/* Nieve que cuaja mañana con un ensemble de Open-Meteo (ecmwf, gfs): como nieveEn, cada hora y con el termómetro húmedo
 * (como MeteoHacinas). Se guarda 3 h por sitio. */
async function nieveEnsemble(lugar, cache, ahora, id) {
  delete cache[`nieve_${id}`];   // lo guardado antes del 17/12/2026: la nieve del modelo, sin mirar si cuaja
  const guardado = cache[`cuaja_${id}`];
  if (guardado && ahora - guardado.mirado < 3 * H && !PRUEBA) return guardado.n;
  const q = new URLSearchParams({ latitude: lugar.lat, longitude: lugar.lon, models: ENS_ID[id], timeformat: 'unixtime', forecast_days: 3, timezone: TZ,
    hourly: 'temperature_2m,dew_point_2m,surface_pressure,precipitation,snowfall' });
  const fichero = process.env[`AVISOS_ENS_${id.toUpperCase()}`];
  const d = fichero ? leerJSON(fichero, null) : await bajar(`https://ensemble-api.open-meteo.com/v1/ensemble?${q}`);
  const h = d.hourly, S = cargarSondeo(), hay = v => v !== null && v !== undefined;
  const suf = Object.keys(h).filter(k => k === 'snowfall' || k.startsWith('snowfall_member')).map(k => k.slice('snowfall'.length));
  const col = (k, m) => h[k + m] || h[k] || [];   // si un escenario no trae algo, el del control (no debería pasar)
  const n = cuajaManana(h.time, suf.map(m => {
    const t = col('temperature_2m', m), td = col('dew_point_2m', m), ps = col('surface_pressure', m), sn = h[`snowfall${m}`];
    return { t, n: sn, p: col('precipitation', m),
      tw: t.map((x, i) => (sn[i] > 0 && hay(x) ? (hay(td[i]) && hay(ps[i]) ? S.bulboHumedo(x, Math.min(td[i], x), ps[i]) : x) : null)) };
  }), diaSiguiente(dia(ahora)));
  cache[`cuaja_${id}`] = { mirado: ahora, n };
  return n;
}

/* Rachas con los 51 escenarios del ECMWF ENS: la racha más fuerte de cada escenario hoy (desde ahora) y mañana,
 * {fecha: [km/h por escenario]}. Se guarda 3 h por sitio. */
async function rachasEnsemble(lugar, cache, ahora) {
  const guardado = cache.rachas_ecmwf;
  if (guardado && ahora - guardado.mirado < 3 * H && !PRUEBA) return guardado.dias;
  const q = new URLSearchParams({ latitude: lugar.lat, longitude: lugar.lon, models: ENS_ID.ecmwf, timeformat: 'unixtime', forecast_days: 3, timezone: TZ,
    hourly: 'wind_gusts_10m' });
  const fichero = process.env.AVISOS_ENS_RACHAS;
  const d = fichero ? leerJSON(fichero, null) : await bajar(`https://ensemble-api.open-meteo.com/v1/ensemble?${q}`);
  const h = d.hourly, desde = Math.floor(ahora / H) * 3600, hoy = dia(ahora), dias = {};
  const cols = Object.keys(h).filter(k => k === 'wind_gusts_10m' || k.startsWith('wind_gusts_10m_member'));
  for (const fecha of [hoy, diaSiguiente(hoy)]) {
    // cada dato es lo de la hora que acaba en t: la hora es de ese día si empieza en él
    const ix = h.time.map((_, i) => i).filter(i => h.time[i] > desde && dia((h.time[i] - 3600) * 1000) === fecha);
    const vals = cols.map(k => Math.max(-1, ...ix.map(i => h[k][i] ?? -1))).filter(v => v >= 0).map(Math.round);
    if (vals.length) dias[fecha] = vals;
  }
  cache.rachas_ecmwf = { mirado: ahora, dias };
  return dias;
}

/* ---------------------------------------------------------------- textos */
function lineaTormenta(d, etiqueta, x, modelo = '') {
  return `${modelo ? `<b>${modelo}</b> · ` : ''}<b>${etiqueta}, ${nombreDia(d)}:</b> ${x.max ? `${NIVELES[x.max]}, ${tramos(x.horas)}${x.cape >= 50 ? `; CAPE hasta ${f0(x.cape)} J/kg` : ''}` : 'sin riesgo'}.`;
}
/* Un día del aviso de tormenta, en líneas: cuándo, la categoría en inglés y en español, la CAPE y el SCP. */
function bloqueTormenta(d, etiqueta, x, modelo = '') {
  const [cod, en, es] = CATEGORIAS[x.max];
  return [`${modelo ? `<b>${modelo}</b> · ` : ''}<b>${etiqueta}, ${nombreDia(d)}</b>, ${tramos(x.horas)}`, `<b>${cod} (${en})</b>`, es,
    x.cape >= 50 ? `CAPE hasta ${f0(x.cape)} J/kg` : '', x.scp != null ? `Índice SCP: ${f1(x.scp).replace(/,0$/, '')}` : ''].filter(Boolean).join('\n');
}
/* Enlace directo al sondeo del visor en ese sitio, con ese modelo y a esa hora (ver abrirDesdeEnlace en js/prevision.js). */
const enlaceSondeo = (lugar, modelo, t) => `${VISOR}#sondeo=${lugar.lat},${lugar.lon}&modelo=${modelo}${t ? `&hora=${t}` : ''}&sitio=${encodeURIComponent(lugar.nombre)}`;

/* Las dos imágenes del sondeo (PNG), en vertical para que en el móvil se lean (22/12/2026; antes, una apaisada con todo
 * junto): el Skew-T, y la hodógrafa con el riesgo y los índices (Sondeo.dibujar, hodografa y tablas, parcela más inestable). Se dibuja con @napi-rs/canvas, que se instala en NPM la primera vez
 * que hace falta; si no se puede, el aviso va sin imagen. */
let Lienzo = null;
function cargarLienzo() {
  if (Lienzo !== null) return Lienzo;
  const req = createRequire(`${NPM}/x.js`);
  try { Lienzo = req('@napi-rs/canvas'); } catch {
    try {
      execFileSync('npm', ['install', '--no-save', '--no-audit', '--no-fund', '--prefix', NPM, '@napi-rs/canvas@0'], { stdio: 'ignore', timeout: 120e3 });
      Lienzo = req('@napi-rs/canvas');
    } catch (e) { console.log(`Avisos: sin imagen del sondeo (${String(e.message).split('\n')[0]})`); Lienzo = false; }
  }
  // Una fuente con tildes para todo (la de por defecto puede no tenerlas): DejaVu o Liberation en Linux, Arial en el Mac.
  if (Lienzo) {
    for (const [normal, negrita] of [['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
      ['/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'],
      ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf']]) {
      if (!fs.existsSync(normal)) continue;
      for (const nombre of ['sans-serif', 'system-ui']) {
        Lienzo.GlobalFonts.registerFromPath(normal, nombre);
        if (fs.existsSync(negrita)) Lienzo.GlobalFonts.registerFromPath(negrita, nombre);
      }
      break;
    }
  }
  return Lienzo;
}
/* Las tablas de índices del visor (Sondeo.tablas, en HTML) en trozos para dibujarlas: así salen los mismos
 * parámetros, con los mismos umbrales y colores, que en la página. */
function trozosTablas(html) {
  const limpio = t => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
  const re = /<table class="sd-tabla">|<div class="sd-rejilla">|<tr>|<th(?:\s[^>]*)?>([\s\S]*?)<\/th>|<td(?: class="([^"]*)")?>([\s\S]*?)<\/td>|<div class="sd-kv"><span>([\s\S]*?)<\/span><b class="([^"]*)">([\s\S]*?)<\/b><\/div>/g;
  const trozos = [];
  let m, t = null;
  while ((m = re.exec(html))) {
    if (m[0] === '<table class="sd-tabla">') trozos.push(t = { tabla: true, filas: [] });
    else if (m[0] === '<div class="sd-rejilla">') trozos.push(t = { tabla: false, kv: [] });
    else if (m[0] === '<tr>') t.filas.push([]);
    else if (m[1] !== undefined) t.filas[t.filas.length - 1].push({ txt: limpio(m[1]), th: true, cls: '' });
    else if (m[3] !== undefined) t.filas[t.filas.length - 1].push({ txt: limpio(m[3]), cls: m[2] || '' });
    else if (m[4] !== undefined) t.kv.push({ nom: limpio(m[4]), cls: m[5] || '', txt: limpio(m[6]) });
  }
  return trozos;
}
// Los colores de css/estilo.css del visor (.sd-indices): el punto y el número.
const PUNTO = { v0: '#5d6d7e', v1: '#2ecc71', v2: '#f1c40f', v3: '#e67e22', v4: '#ff4d4d', t0: '#5d6d7e', t1: '#8fc3f0', t2: '#3b8fd9', t3: '#7b5cd6' };
const NUMERO = { v1: '#2ecc71', v2: '#f1c40f', v3: '#e67e22', v4: '#ff4d4d', t1: '#8fc3f0', t2: '#6fb0ec', t3: '#a993f0' };
const NEGRITA = new Set(['v3', 'v4', 't2', 't3']);

function imagenesSondeo(pico, titulo, subtitulo) {
  const L = cargarLienzo();
  if (!L) return null;
  const S = cargarSondeo(), dpr = 2, { perf, ind, ctx } = pico, p = ind.peligro;
  // Un «lienzo» como los del visor: medidas CSS (clientWidth/Height) y el de verdad debajo; sin lectura con el ratón.
  const lienzo = (W, H) => { const cv = L.createCanvas(W * dpr, H * dpr);
    return { cv, clientWidth: W, clientHeight: H, _sdActivo: true, getContext: t => cv.getContext(t),
      get width() { return cv.width; }, set width(v) { cv.width = v; }, get height() { return cv.height; }, set height(v) { cv.height = v; } }; };
  // Las dos hojas, del mismo tamaño y con el mismo título (sueltas también se entienden).
  const W = 600, H = 1010, X = 16, AN = W - 32, Y0 = 82;   // X, AN: lo que ocupa el contenido a lo ancho
  const hoja = () => {
    const cv = L.createCanvas(W * dpr, H * dpr), c = cv.getContext('2d');
    c.scale(dpr, dpr);
    c.fillStyle = '#111'; c.fillRect(0, 0, W, H);
    c.textBaseline = 'top'; c.textAlign = 'left';
    let fs = 23;   // el título, en una línea aunque el nombre del sitio sea largo
    c.fillStyle = '#fff'; do c.font = `bold ${fs}px sans-serif`; while (c.measureText(titulo).width > AN && --fs > 12);
    c.fillText(titulo, X, 13);
    c.fillStyle = p.n ? p.color : '#bbb'; c.font = '17px sans-serif'; c.fillText(subtitulo, X, 46);
    c.fillStyle = '#888'; c.font = '12px sans-serif';
    c.fillText('Meteo CyL · rainwatchers.es/visorcyl · orientativo, no es un aviso oficial', X, H - 24);
    return [cv, c];
  };
  const [cvS, cS] = hoja();
  const SK = [AN, H - Y0 - 34], sk = lienzo(...SK);
  S.dibujar(sk, perf, ind, { sombra: true, parcela: 'mu' });
  cS.drawImage(sk.cv, X, Y0, ...SK);

  const HO = 270, ho = lienzo(HO, HO), [cv, c] = hoja();
  S.hodografa(ho, perf, ind);
  c.drawImage(ho.cv, X, Y0, HO, HO);

  // La caja del riesgo, como en el visor (.sd-peligro)
  const bx = X + HO + 14, bw = W - 16 - bx, by = Y0 + HO / 2 - 60, bh = 120;
  c.beginPath(); c.roundRect(bx, by, bw, bh, 8);
  if (p.n) { c.fillStyle = p.color; c.fill(); }
  c.lineWidth = 2.5; c.strokeStyle = p.oscuro; c.stroke();
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillStyle = p.n ? '#555' : '#aaa'; c.font = '12px sans-serif'; c.fillText('RIESGO (CATEGORÍAS DEL SPC)', bx + bw / 2, by + 22);
  c.fillStyle = p.oscuro; c.font = 'bold 19px sans-serif';
  if (p.n) {
    c.fillText(`${p.num ? `Nivel ${p.num} de 5 · ` : ''}${p.codigo}`, bx + bw / 2, by + 50);
    c.fillText(p.nombre, bx + bw / 2, by + 74);
    let fs = 14;   // en una línea, dentro de la caja
    c.fillStyle = '#333'; do c.font = `${fs}px sans-serif`; while (c.measureText(`${p.es}: ${p.desc}`).width > bw - 14 && --fs > 9);
    c.fillText(`${p.es}: ${p.desc}`, bx + bw / 2, by + 100);
  } else c.fillText('Nivel 0 de 5 · sin tormentas', bx + bw / 2, by + 60);

  // Las tablas de índices
  const FS = 14.5, FIL = 24;
  let y = Y0 + HO + 16;
  const valor = (txt, cls, x, yy) => {   // el número con su color y, delante, el punto
    c.font = `${NEGRITA.has(cls) ? 'bold ' : ''}${FS}px sans-serif`; c.fillStyle = NUMERO[cls] || '#e8e8e8'; c.textAlign = 'right';
    c.fillText(txt, x, yy);
    if (PUNTO[cls]) {
      c.beginPath(); c.arc(x - c.measureText(txt).width - 9, yy, 4.5, 0, 2 * Math.PI); c.fillStyle = PUNTO[cls]; c.fill();
      c.lineWidth = 1; c.strokeStyle = 'rgba(255,255,255,0.15)'; c.stroke();
    }
  };
  c.textBaseline = 'middle';
  for (const t of trozosTablas(S.tablas(ind, perf, ctx))) {
    if (t.tabla) {
      const n = t.filas[0].length, primera = n > 3 ? 160 : 80;
      // La 3.ª columna de la tabla de capas (helicidad y Bunkers), más ancha
      const anchos = n === 3 ? [primera, 130, AN - primera - 130] : [primera, ...Array(n - 1).fill((AN - primera) / (n - 1))];
      for (const fila of t.filas) {
        const yy = y + FIL / 2;
        let x = X;
        fila.forEach((celda, k) => {
          const fin = x + anchos[k];
          if (celda.th) { c.font = `bold ${FS}px sans-serif`; c.fillStyle = k ? '#f1c40f' : '#9ad'; c.textAlign = k ? 'right' : 'left'; c.fillText(celda.txt, k ? fin - 4 : x + 4, yy); }
          else if (!k) { c.font = `${FS}px sans-serif`; c.fillStyle = '#9ad'; c.textAlign = 'left'; c.fillText(celda.txt, x + 4, yy); }
          else valor(celda.txt, celda.cls, fin - 4, yy);
          x = fin;
        });
        y += FIL; c.fillStyle = '#262626'; c.fillRect(X, y - 1, AN, 1);
      }
    } else {
      const col = (AN - 24) / 2;
      t.kv.forEach((e, k) => {
        const x = X + (k % 2) * (col + 24), yy = y + Math.floor(k / 2) * FIL + FIL / 2;
        c.font = `${FS}px sans-serif`; c.fillStyle = '#9ad'; c.textAlign = 'left'; c.fillText(e.nom, x, yy);
        valor(e.txt, e.cls, x + col, yy);
        c.fillStyle = '#262626'; c.fillRect(x, yy + FIL / 2 - 1, col, 1);
      });
      y += Math.ceil(t.kv.length / 2) * FIL;
    }
    y += 12;
  }
  // La leyenda de los puntos (.sd-leyenda-v)
  let lx = X;
  c.font = '13px sans-serif'; c.textAlign = 'left';
  for (const [cls, txt] of [['v0', 'bajo'], ['v1', 'algo'], ['v2', 'moderado'], ['v3', 'alto'], ['v4', 'muy alto'], ['', 'CIN:'], ['t0', 'sin tapa'], ['t1', 'débil'], ['t2', 'fuerte'], ['t3', 'muy fuerte']]) {
    if (!cls) { lx = X - 8; y += 21; }   // la de la CIN, en su propia línea
    if (cls) { c.beginPath(); c.arc(lx + 5, y + 4, 4.5, 0, 2 * Math.PI); c.fillStyle = PUNTO[cls]; c.fill(); lx += 14; } else lx += 8;
    c.fillStyle = '#9ab'; c.fillText(txt, lx, y + 4); lx += c.measureText(txt).width + 12;
  }
  return [cvS.toBuffer('image/png'), cv.toBuffer('image/png')];
}
function lineaRayos(d, etiqueta, x, ind) {
  const partes = [['en 1 h', x.h1], ['en 3 h', x.h3]].filter(([, y]) => y.k)
    .map(([n, y]) => `${n}, hasta <b>${textoTramo(ind, y.k)}</b> rayos/km² (${tramos(y.horas)})`);
  return `<b>${etiqueta}, ${nombreDia(d)}:</b> ${partes.length ? partes.join('; ') : 'ninguno'}.`;
}
function textoNieve(n, cm, nombre) {
  const si = n.vals.filter(v => v >= cm).length, prob = 100 * si / n.vals.length;
  const orden = [...n.vals].sort((a, z) => a - z);
  return { prob, texto: `<b>${nombre}</b>: <b>${f0(prob)} %</b> de ${cm} cm o más (${si} de ${n.vals.length} escenarios); ` +
    `lo normal, ${f1(orden[Math.floor(orden.length / 2)])} cm; el que más, ${f1(orden[orden.length - 1])} cm.` };
}
/* Un ensemble del aviso de nieve, en líneas: la probabilidad, cuántos escenarios, lo normal y el que más. */
function bloqueNieve(n, cm, nombre = '') {
  const si = n.vals.filter(v => v >= cm).length, orden = [...n.vals].sort((a, z) => a - z);
  return [nombre ? `<b>${nombre}</b>` : '', `<b>${f0(100 * si / n.vals.length)} %</b> de ${cm} cm o más`, `${si} de ${n.vals.length} escenarios`,
    `Lo normal: ${f1(orden[Math.floor(orden.length / 2)])} cm`, `El que más: ${f1(orden[orden.length - 1])} cm`].filter(Boolean).join('\n');
}
/* Rachas: de dónde sopla (16 rumbos) y las líneas del aviso. */
const RUMBOS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const rumbo = g => (g === null || g === undefined ? '' : RUMBOS[Math.round(((g % 360) + 360) % 360 / 22.5) % 16]);
const picoRacha = rs => rs.reduce((a, r) => (r[1] > a[1] ? r : a), [null, -1, null]);
/* El determinista de un día: la racha más fuerte, a qué hora y de dónde, y cuándo pasa del umbral. */
function lineaRacha(rs, kmh, nombre) {
  if (!rs?.length) return `<b>${nombre}</b>: no llega a este día.`;
  const [hr, v, g] = picoRacha(rs), por = rs.filter(r => r[1] >= kmh).map(r => r[0]);
  // Un hueco de una sola hora no parte el tramo: «de 1 a 18 h», no «de 1 a 12 h y de 13 a 16 h y de 17 a 18 h»
  for (const h of [...por]) if (!por.includes(h + 1) && por.includes(h + 2)) por.push(h + 1);
  return `<b>${nombre}</b>: hasta <b>${f0(v)} km/h</b> a las ${hr} h${g !== null ? `, del ${rumbo(g)}` : ''}` +
    (por.length ? `; ${kmh} o más ${tramos(por)}` : `; no llega a ${kmh}`) + '.';
}
/* Los escenarios de un día: cuántos pasan del umbral, lo normal y el que más. */
function lineaRachaEns(vals, kmh) {
  const si = vals.filter(v => v >= kmh).length, orden = [...vals].sort((a, z) => a - z);
  return `<b>ECMWF ENS</b>: <b>${f0(100 * si / vals.length)} %</b> de ${kmh} km/h o más (${si} de ${vals.length} escenarios); ` +
    `lo normal, ${f0(orden[Math.floor(orden.length / 2)])} km/h; el que más, ${f0(orden[orden.length - 1])} km/h.`;
}
/* Los deterministas de viento que valen para una persona, como sondeosDe: [[nombre, días], …]. */
function vientosDe(c, t) {
  if (!t) return [];
  const m = c.viento.modelo || 'arome';
  if (m === 'arpege') return t.arpege ? [['ARPEGE', t.arpege]] : [];
  if (m === 'ambos') return [['AROME', t.arome], ['ARPEGE', t.arpege]].filter(([, d]) => d);
  return t.arome ? [['AROME', t.arome]] : t.arpege ? [['ARPEGE (aquí no llega AROME)', t.arpege]] : [];
}
const TXT_ENS = { pearome: 'con el PE-AROME (o el ECMWF ENS si falla)', ecmwf: 'con el ECMWF ENS', ambos: 'con el PE-AROME y el ECMWF ENS', todos: 'con PE-AROME, ECMWF ENS y GFS ENS' };
/* Los ensembles de nieve que valen para una persona: [[id, n], …] según lo que eligió y lo que hay en su sitio. */
function nievesDe(c, nv) {
  if (!nv) return [];
  const m = c.nieve.modelo || 'pearome';
  if (m === 'pearome') return nv.pearome ? [['pearome', nv.pearome]] : nv.ecmwf ? [['ecmwf', nv.ecmwf]] : [];
  return ENS_DE[m].filter(id => nv[id]).map(id => [id, nv[id]]);
}
const TXT_MODELO = { arome: 'con AROME (y ARPEGE donde no llega)', arpege: 'con ARPEGE', ambos: 'con AROME y ARPEGE (el peor de los dos)' };
/* Los sondeos que valen para una persona: [[nombre, días], …] según lo que eligió y lo que hay en su sitio. */
function sondeosDe(c, t) {
  if (!t) return [];
  const m = c.tormenta.modelo || 'arome';
  if (m === 'arpege') return t.arpege ? [['ARPEGE', t.arpege]] : [];
  if (m === 'ambos') return [['AROME', t.arome], ['ARPEGE', t.arpege]].filter(([, d]) => d);
  return t.arome ? [['AROME', t.arome]] : t.arpege ? [['ARPEGE (aquí no llega AROME)', t.arpege]] : [];
}
/* Los sitios de una persona: «lugares» (1 o 2) o, en lo guardado antes, «lugar». */
const lugaresDe = c => (Array.isArray(c.lugares) && c.lugares.length ? c.lugares : [c.lugar]).filter(Boolean).slice(0, 2);
const resumenConfig = c => [
  c.tormenta.on ? `⛈️ riesgo de tormenta desde ${NIVELES[c.tormenta.nivel]}, ${TXT_MODELO[c.tormenta.modelo || 'arome']}${c.tormenta.imagen !== false ? ', con la imagen del sondeo' : ''}` : '',
  c.rayos.on ? `⚡ rayos previstos desde el tramo ${c.rayos.tramo} de 11` : '',
  c.nieve.on ? `❄️ nieve mañana: ${c.nieve.prob} % o más de ${c.nieve.cm} cm, ${TXT_ENS[c.nieve.modelo || 'pearome']}` : '',
  c.viento?.on ? `💨 rachas de ${c.viento.kmh} km/h o más, ${TXT_MODELO[c.viento.modelo || 'arome']}` +
    (c.viento.prob ? `, o el ${c.viento.prob} % de los escenarios del ECMWF ENS` : '') : '',
].filter(Boolean).join('\n') || '(ningún aviso encendido)';

/* ---------------------------------------------------------------- todo junto */
async function main() {
  if (!TOKEN && !PRUEBA) { console.log('Falta TELEGRAM_TOKEN: no se avisa'); return; }
  const ahora = Date.now(), hoy = dia(ahora), manana = diaSiguiente(hoy);
  const noche = (hr => hr >= 23 || hr < 8)(horaDe(ahora));
  const config = leerJSON(`${DIR}/.avisos_config.json`, {});
  const estado = leerJSON(`${DIR}/.avisos_estado.json`, {});
  estado.enlaces ||= {}; estado.personas ||= {}; estado.sitios ||= {};
  let mandados = 0;

  // 1. El bot: su nombre (para el enlace del panel) y lo que le han escrito.
  if (!PRUEBA) {
    const bot = (await telegram('getMe')).username;
    // Bot nuevo (otra clave en TELEGRAM_TOKEN): sus mensajes van numerados desde cero y no puede escribir a quien no
    // le ha dado a «Iniciar»; cada uno vuelve a pulsar «Enlazar con Telegram» en el panel (su configuración se queda).
    if (estado.bot && estado.bot !== bot) {
      console.log('Bot nuevo: se empiezan de cero los enlaces');
      estado.offset = 0; estado.enlaces = {}; estado.personas = {};
    }
    estado.bot = bot;
    const nuevos = await telegram('getUpdates', { offset: (estado.offset || 0) + 1, timeout: 0, allowed_updates: ['message'] });
    for (const u of nuevos) {
      estado.offset = Math.max(estado.offset || 0, u.update_id);
      const m = u.message;
      if (!m || !m.text || !m.chat) continue;
      const chat = m.chat.id, texto = m.text.trim();
      const inicio = texto.match(/^\/start(?:\s+([A-Za-z0-9]{16,40}))?$/);
      if (inicio && inicio[1] && config[sha(inicio[1])]) {
        const k = sha(inicio[1]), c = config[k];
        // Este chat ya estaba enlazado desde otro navegador o móvil: vale este, el último.
        const otro = Object.entries(estado.enlaces).some(([k2, e]) => k2 !== k && e.chat === chat);
        for (const [k2, e] of Object.entries(estado.enlaces)) if (k2 !== k && e.chat === chat) delete estado.enlaces[k2];
        estado.enlaces[k] = { chat, desde: new Date(ahora).toISOString() };
        await mandar(chat, `✅ <b>Enlazado con el visor Meteo CyL</b>\nTe avisaré para <b>${lugaresDe(c).map(l => esc(l.nombre)).join('</b> y <b>')}</b> de:\n${resumenConfig(c)}\n` +
          (otro ? 'Antes estabas enlazado desde otro navegador o móvil: ahora vale este (lo que elegiste allí ya no avisa).\n' : '') +
          'Lo cambias cuando quieras en el visor → «🔔 Avisos por Telegram». Para que deje de escribirte, «/parar».');
      } else if (/^\/(parar|stop)\b/.test(texto)) {
        for (const [k, e] of Object.entries(estado.enlaces)) if (e.chat === chat) delete estado.enlaces[k];
        await mandar(chat, '🔕 Ya no te mando avisos. Para volver: en el visor, «🔔 Avisos por Telegram» → «Enlazar con Telegram».');
      } else {
        await mandar(chat, 'Hola. Soy el bot de avisos del visor Meteo CyL. Para recibir avisos: en el visor, abre «🔔 Avisos por Telegram», ' +
          'elige tu sitio y tus avisos, pulsa «Guardar» y luego «Enlazar con Telegram». Para dejar de recibirlos, «/parar».');
      }
      mandados++;
    }
  }

  // Un solo código por chat (lo enlazado antes de esta regla podía tener varios): se queda el último de los que
  // siguen con avisos en el visor; los demás de ese chat se quitan sin decir nada.
  const ultimo = {};
  for (const [k, e] of Object.entries(estado.enlaces)) {
    if (config[k] && (!ultimo[e.chat] || (e.desde || '') > (estado.enlaces[ultimo[e.chat]].desde || ''))) ultimo[e.chat] = k;
  }
  for (const [k, e] of Object.entries(estado.enlaces)) if (ultimo[e.chat] && ultimo[e.chat] !== k) delete estado.enlaces[k];

  // 2. Quien ha quitado sus avisos en el visor.
  for (const [k, e] of Object.entries(estado.enlaces)) {
    if (config[k]) continue;
    delete estado.enlaces[k];
    try { await mandar(e.chat, '🔕 Has quitado tus avisos en el visor: ya no te escribo. Para volver, «Enlazar con Telegram» en el panel de avisos.'); mandados++; } catch { /* nada */ }
  }
  for (const k of Object.keys(estado.personas)) if (!estado.enlaces[k]) delete estado.personas[k];

  // 3. Quién recibe algo y lo que hay que calcular.
  // Cada persona, una vez por sitio (1 o 2): lo ya avisado se apunta por sitio, en personas[k].sitios[sitio].
  const pidePrueba = x => (x.c.prueba || 0) > (x.p.prueba || 0);
  const clave = l => `${l.lat.toFixed(3)},${l.lon.toFixed(3)}`;
  const quienes = Object.entries(estado.enlaces).flatMap(([k, e]) => {
    const c = config[k];
    if (!c) return [];
    const persona = (estado.personas[k] ||= {}), sitiosDe = (persona.sitios ||= {}), lugares = lugaresDe(c);
    if (persona.tormenta || persona.rayos || persona.nieve || persona.prueba) {   // lo de antes (un solo sitio)
      sitiosDe[clave(lugares[0])] ||= { tormenta: persona.tormenta, rayos: persona.rayos, nieve: persona.nieve, prueba: persona.prueba };
      delete persona.tormenta; delete persona.rayos; delete persona.nieve; delete persona.prueba;
    }
    for (const s of Object.keys(sitiosDe)) if (!lugares.some(l => clave(l) === s)) delete sitiosDe[s];
    return lugares.map(l => ({ k, chat: e.chat, c: { ...c, viento: c.viento || { on: false }, lugar: l }, p: (sitiosDe[clave(l)] ||= {}) }));
  }).filter(x => x.c.activo || pidePrueba(x));
  const sitios = [...new Set(quienes.map(x => clave(x.c.lugar)))].slice(0, MAX_SITIOS);
  const fallos = [];
  let hr = null, pe = null;
  if (quienes.some(x => x.c.rayos.on || pidePrueba(x))) { try { hr = await cargarHrayos(); } catch (e) { fallos.push(`los rayos previstos (${e.message})`); } }
  if (quienes.some(x => x.c.nieve.on || pidePrueba(x))) { try { pe = await cargarPearome(); } catch (e) { console.log(`PE-AROME no disponible (${e.message}): va el ECMWF ENS`); } }
  const calc = {};
  const fotos = new Map();   // las dos imágenes del sondeo, por sitio, modelo y hora (las mismas para todos)
  for (const s of sitios) {
    const delSitio = quienes.filter(x => clave(x.c.lugar) === s), lugar = delSitio[0].c.lugar;
    const cache = (estado.sitios[s] ||= {});
    const r = (calc[s] = {});
    // AROME y ARPEGE sirven para la tormenta y para las rachas (la misma descarga)
    const quieren = [...delSitio.filter(x => x.c.tormenta.on || pidePrueba(x)).map(x => x.c.tormenta.modelo || 'arome'),
      ...delSitio.filter(x => x.c.viento.on || pidePrueba(x)).map(x => x.c.viento.modelo || 'arome')];
    if (quieren.length) {
      // Cada modelo por su lado: si AROME no llega (o falla), se mira ARPEGE igualmente.
      r.tormenta = {};
      if (quieren.some(m => m !== 'arpege')) {
        try { r.tormenta.arome = await tormentaEn(lugar, cache, ahora, 'arome'); } catch (e) { fallos.push(`el AROME (${e.message})`); }
      }
      if (quieren.some(m => m !== 'arome') || (!r.tormenta.arome && quieren.includes('arome'))) {
        try { r.tormenta.arpege = await tormentaEn(lugar, cache, ahora, 'arpege'); } catch (e) { fallos.push(`el ARPEGE (${e.message})`); }
      }
    }
    if (hr) r.rayos = hrayosEn(lugar, hr, ahora);
    if (delSitio.some(x => (x.c.viento.on && x.c.viento.prob) || pidePrueba(x))) {
      try { r.rachasEns = await rachasEnsemble(lugar, cache, ahora); } catch (e) { fallos.push(`las rachas con el ECMWF ENS (${e.message})`); }
    }
    const nieves = delSitio.filter(x => x.c.nieve.on || pidePrueba(x)).map(x => x.c.nieve.modelo || 'pearome');
    if (nieves.length) {
      r.nieve = {};
      // PE-AROME «fallado»: no se descarga, su última pasada tiene más de 18 h (sale cada 6 h: se han perdido 2 o más),
      // el sitio queda fuera de su zona o no cubre 20 h de mañana. Entonces va el ECMWF ENS y el aviso dice por qué.
      if (nieves.some(m => m !== 'ecmwf')) {
        const edad = pe ? (ahora - Date.parse(pe.ind.pasada)) / H : null;
        if (!pe) r.nieve.motivo = 'no se ha podido descargar';
        else if (edad > 18) r.nieve.motivo = `no está al día (su última pasada es de ${nombreDia(dia(Date.parse(pe.ind.pasada))).toLowerCase()} a las ${hhmm(Date.parse(pe.ind.pasada))})`;
        else {
          try { r.nieve.pearome = await nieveEn(lugar, pe, ahora); } catch (e) { r.nieve.pearome = null; }
          if (!r.nieve.pearome) r.nieve.motivo = 'no cubre este sitio o aún no llega a todo mañana';
        }
      }
      const ids = new Set(nieves.flatMap(m => ENS_DE[m]).filter(id => id !== 'pearome'));
      if (nieves.includes('pearome') && !r.nieve.pearome) ids.add('ecmwf');   // el respaldo del PE-AROME
      for (const id of ids) {
        try { r.nieve[id] = await nieveEnsemble(lugar, cache, ahora, id); } catch (e) { fallos.push(`la nieve con ${ENS[id]} (${e.message})`); }
      }
    }
  }
  for (const s of Object.keys(estado.sitios)) if (!sitios.includes(s)) delete estado.sitios[s];

  // 4. Cada persona: lo que pasa de su umbral y aún no se le ha dicho (o ha empeorado).
  for (const x of quienes) {
    const { c, p } = x, r = calc[clave(c.lugar)] || {}, lugar = esc(c.lugar.nombre);
    p.tormenta ||= {}; p.rayos ||= {}; p.nieve ||= {}; p.viento ||= {};
    // De qué pasada de los modelos salió lo último avisado de cada día: con una pasada nueva, se repite.
    const pas = (p.pasadas ||= {}); pas.tormenta ||= {}; pas.rayos ||= {}; pas.nieve ||= {}; pas.viento ||= {};
    for (const a of [p.tormenta, p.rayos, p.nieve, p.viento, pas.tormenta, pas.rayos, pas.nieve, pas.viento]) for (const d of Object.keys(a)) if (d < hoy) delete a[d];
    const p6 = pasada6h(ahora);
    const msjs = [];
    const dias = [[hoy, 'Hoy'], [manana, 'Mañana']];
    const sondeos = sondeosDe(c, r.tormenta);
    /* El aviso de tormenta (texto, imagen del sondeo y enlace) con los días que llegan a umbral; null si ninguno. */
    const avisoTormenta = async umbral => {
      const conNombre = sondeos.length > 1 || sondeos[0][0] !== 'AROME';
      const bloques = sondeos.flatMap(([n, t]) => dias.filter(([d]) => t[d] && t[d].max >= umbral).map(([d, e]) => [n, d, e, t[d]]));
      if (!bloques.length) return null;
      // La imagen y el enlace: el bloque más severo (categoría y, a igualdad, CAPE MU de su hora pico; el primero si empatan).
      const [nP, dP, , xP] = bloques.reduce((a, b) => ((b[3].picoN || 0) > (a[3].picoN || 0) || ((b[3].picoN || 0) === (a[3].picoN || 0) && (b[3].picoCape || 0) > (a[3].picoCape || 0)) ? b : a));
      const mP = nP.split(' ')[0].toLowerCase();
      let foto = null, tP = xP.pico;
      const kP = t => `${mP}|${c.lugar.lat},${c.lugar.lon}|${t}`;
      const quiereFoto = c.tormenta.imagen !== false;   // la casilla «con la imagen del sondeo» del panel (antes no había: sí)
      if (quiereFoto && tP && !PICOS.has(kP(tP))) {   // lo guardado de otra pasada del script (menos de 1 h): se vuelve a mirar
        try { const nd = await tormentaEn(c.lugar, estado.sitios[clave(c.lugar)] || {}, ahora, mP, true); if (nd?.[dP]?.pico) tP = nd[dP].pico; } catch { /* sin imagen */ }
      }
      if (quiereFoto && tP && PICOS.has(kP(tP))) {
        if (!fotos.has(kP(tP))) {
          const pico = PICOS.get(kP(tP)), [cod, en, es] = CATEGORIAS[pico.ind.peligro.n];
          let png = null;
          try { png = imagenesSondeo(pico, `${c.lugar.nombre} · ${mP.toUpperCase()} · ${nombreDia(dP)}, ${horaDe(tP * 1000)} h`, `${cod} (${en}) · ${es}`); }
          catch (e) { console.log(`Avisos: no se ha podido dibujar el sondeo (${e.message})`); }
          fotos.set(kP(tP), png);
        }
        foto = fotos.get(kP(tP));
      }
      return { foto, texto: `⛈️ <b>Riesgo de tormenta en ${lugar}</b>, ${sondeos.length > 1 ? 'sondeos' : 'sondeo'} ${sondeos.map(([n]) => n.split(' ')[0]).join(' y ')}\n\n` +
        bloques.map(([n, d, e, x]) => bloqueTormenta(d, e, x, conNombre ? n : '')).join('\n\n') +
        '\n\n<i>Reglas automáticas del visor sobre el sondeo previsto: orientativo, no es un aviso oficial.</i>' +
        `\n\n🔗 <a href="${esc(enlaceSondeo(c.lugar, mP, tP))}">Ver el sondeo en el visor</a>` };
    };
    if (c.activo && c.tormenta.on && sondeos.length) {
      const peor = d => Math.max(0, ...sondeos.map(([, t]) => (t[d] ? t[d].max : 0)));
      const sube = dias.filter(([d]) => peor(d) >= c.tormenta.nivel && (peor(d) > (p.tormenta[d] || 0) || pas.tormenta[d] !== p6));
      if (sube.length) {
        for (const [d] of sube) { p.tormenta[d] = peor(d); pas.tormenta[d] = p6; }
        const m = await avisoTormenta(c.tormenta.nivel);
        if (m) msjs.push(m);
      }
    }
    if (c.activo && c.rayos.on && r.rayos) {
      const k = d => Math.max(r.rayos[d].h1.k, r.rayos[d].h3.k);
      const sube = dias.filter(([d]) => k(d) >= c.rayos.tramo && (k(d) > (p.rayos[d] || 0) || pas.rayos[d] !== hr.ind.pasada));
      if (sube.length) {
        for (const [d] of sube) { p.rayos[d] = k(d); pas.rayos[d] = hr.ind.pasada; }
        msjs.push(`⚡ <b>Rayos previstos en ${lugar}</b> (HARMONIE-AROME de AEMET)\n` +
          dias.filter(([d]) => k(d) >= c.rayos.tramo).map(([d, e]) => lineaRayos(d, e, r.rayos[d], hr.ind)).join('\n') +
          `\n<i>Pasada de las ${hhmm(Date.parse(hr.ind.pasada))}. En cada punto, lo máximo de unos 30 km alrededor.</i>`);
      }
    }
    const nieves = nievesDe(c, r.nieve);
    if (c.activo && c.nieve.on && nieves.length) {
      const textos = nieves.map(([id, n]) => textoNieve(n, c.nieve.cm, ENS[id]));
      const prob = Math.max(...textos.map(t => t.prob)), d = nieves[0][1].dia, antes = p.nieve[d] || 0;
      const pasN = nieves.map(([, n]) => n.pasada || p6).join('+');   // la del PE-AROME, o el tramo de 6 h
      if (prob >= c.nieve.prob && (!antes || (antes < 80 && prob >= 80) || pas.nieve[d] !== pasN)) {
        p.nieve[d] = prob; pas.nieve[d] = pasN;
        const respaldo = r.nieve.motivo && (c.nieve.modelo || 'pearome') !== 'ecmwf' ? `\n\n<i>El PE-AROME ${r.nieve.motivo}${(c.nieve.modelo || 'pearome') === 'pearome' ? ': va con el ECMWF ENS' : ''}.</i>` : '';
        msjs.push(`❄️ <b>Nieve que cuaja en ${lugar}</b>, ${nieves.map(([id]) => ENS[id]).join(' y ')}\n\n<b>Mañana, ${nombreDia(d)}</b>${nieves.length > 1 ? '\n\n' : '\n'}` +
          nieves.map(([id, n]) => bloqueNieve(n, c.nieve.cm, nieves.length > 1 ? ENS[id] : '')).join('\n\n') + respaldo);
      }
    }
    // Rachas: avisa el día en que el determinista (el peor de los elegidos) llega a los km/h, o, si se eligió, el % de
    // escenarios del ECMWF ENS. Se repite con cada pasada nueva y, dentro de la misma, si la racha sube 10 km/h o el %
    // pasa del 80.
    const vientos = vientosDe(c, r.tormenta), V = c.viento, ensV = r.rachasEns || {};
    // conEns: los escenarios también (en el aviso, solo si se eligieron; en la prueba, siempre que estén)
    const lineasViento = (d, kmh, conEns = V.prob) => [...vientos.map(([n, t]) => lineaRacha(t[d]?.rachas, kmh, n)),
      ...(ensV[d] && conEns ? [lineaRachaEns(ensV[d], kmh)] : [])];
    if (c.activo && V.on && (vientos.length || (V.prob && Object.keys(ensV).length))) {
      const det = d => Math.max(0, ...vientos.map(([, t]) => picoRacha(t[d]?.rachas || [])[1]));
      const prob = d => (V.prob && ensV[d] ? 100 * ensV[d].filter(v => v >= V.kmh).length / ensV[d].length : 0);
      const llega = d => det(d) >= V.kmh || (V.prob && prob(d) >= V.prob);
      const antes = d => p.viento[d] || { det: 0, prob: 0 };
      const peor = d => det(d) >= antes(d).det + 10 || (antes(d).prob < 80 && prob(d) >= 80);
      const sube = dias.filter(([d]) => llega(d) && (!p.viento[d] || peor(d) || pas.viento[d] !== p6));
      if (sube.length) {
        for (const [d] of sube) { p.viento[d] = { det: det(d), prob: Math.round(prob(d)) }; pas.viento[d] = p6; }
        msjs.push(`💨 <b>Rachas fuertes en ${lugar}</b> (${V.kmh} km/h o más)\n\n` +
          dias.filter(([d]) => llega(d)).map(([d, e]) => [`<b>${e}, ${nombreDia(d)}</b>`, ...lineasViento(d, V.kmh)].join('\n')).join('\n\n') +
          '\n\n<i>Racha a 10 m prevista por los modelos: orientativo, no es un aviso oficial.</i>');
      }
    }
    // «Mandarme una prueba» del panel: cómo está ahora todo, pase o no de los umbrales.
    if (pidePrueba(x)) {
      p.prueba = c.prueba;
      const ry = r.rayos;
      msjs.push(`🔔 <b>Prueba: los avisos funcionan</b> (${lugar})\nAhora mismo:\n` +
        (sondeos.length ? sondeos.map(([n, t]) => `⛈️ <b>${n}</b>: ${dias.map(([d, e]) => lineaTormenta(d, e, t[d])).join(' ')}\n`).join('') : '⛈️ Tormenta: no se ha podido mirar.\n') +
        (ry ? `⚡ ${dias.map(([d, e]) => lineaRayos(d, e, ry[d], hr.ind)).join(' ')}\n` : '⚡ Rayos previstos: no hay para este sitio (o no se han podido mirar).\n') +
        (nieves.length ? nieves.map(([id, n]) => `❄️ Mañana: ${textoNieve(n, c.nieve.cm, ENS[id]).texto}\n`).join('') : '❄️ Nieve: no se ha podido mirar (o los ensembles aún no llegan a mañana).\n') +
        (r.nieve?.motivo && c.nieve.modelo !== 'ecmwf' ? `<i>El PE-AROME ${r.nieve.motivo}.</i>\n` : '') +
        (vientos.length || ensV[hoy] || ensV[manana] ? dias.map(([d, e]) => `💨 <b>${e}, ${nombreDia(d)}:</b>\n${lineasViento(d, V.on ? V.kmh : 70, true).join('\n')}\n`).join('')
          : '💨 Rachas: no se han podido mirar.\n') +
        `Tus avisos:\n${c.activo ? resumenConfig(c) : '⏸️ en pausa'}`);
      // Y, si hay algo de riesgo de tormenta (TSTM o más), el aviso tal cual llegaría, con su imagen y su enlace.
      if (sondeos.length) { const m = await avisoTormenta(1); if (m) msjs.push({ ...m, prueba: true }); }
    }
    for (const m of msjs) {
      const t = typeof m === 'string' ? m : m.texto, foto = typeof m === 'string' ? null : m.foto;
      try { await mandar(x.chat, t, c.noche && noche && !t.startsWith('🔔') && !m.prueba, foto); mandados++; } catch (e) {
        if (e.codigo === 403) { delete estado.enlaces[x.k]; break; }   // ha bloqueado al bot
        throw e;
      }
    }
  }

  // 5. Si algo no se puede mirar 3 veces seguidas, se dice (una vez) a quien recibe avisos.
  estado.fallan = fallos.length ? (estado.fallan || 0) + 1 : 0;
  if (estado.fallan === 3) {
    for (const chat of new Set(quienes.map(x => x.chat))) {
      try { await mandar(chat, `⚠️ No he podido mirar ${esc([...new Set(fallos)].join(' ni '))} las 3 últimas veces. Sigo intentándolo.`, true); mandados++; } catch { /* nada */ }
    }
  }
  estado.mirado = new Date(ahora).toISOString();
  console.log(`Avisos: ${Object.keys(estado.enlaces).length} enlazados, ${sitios.length} sitios, ${mandados} mensajes` +
    (fallos.length ? `; no se ha podido mirar: ${[...new Set(fallos.map(f => f.split(' (')[0]))].join(', ')}` : ''));
  if (!PRUEBA) fs.writeFileSync(`${DIR}/.avisos_estado.json`, JSON.stringify(estado));
}

main().catch(e => { console.log(`Avisos: ${e.message}`); process.exitCode = 1; });
