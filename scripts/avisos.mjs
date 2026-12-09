/* Avisos por Telegram para un sitio (el del secreto AVISOS_LUGAR: «nombre;latitud;longitud»):
 *
 *   ⛈️ Tormentas: el «tipo de peligro» del sondeo de AROME (Open-Meteo), hora a hora, con las mismas reglas que el
 *      visor (js/sondeo.js: TSTM, 1/5 MRGL, 2/5 SLGT, 3/5 ENH, 4/5 MDT). Se mira una vez por hora. Avisa si hoy (lo
 *      que queda) o mañana hay algún nivel, y otra vez solo si ese día sube de nivel.
 *   ❄️ Nieve: probabilidad de 1 cm o más de nieve mañana con el ensemble de AROME (PE-AROME, los 25 escenarios de
 *      la rama «pearome» de este repositorio; lo mismo que «❄️ ≥1 cm» de la tabla por días del visor). Se mira en
 *      cada pasada nueva. Avisa si pasa del 50 % (una vez por día; otra si llega al 80 %).
 *   ⚡ Rayos caídos a menos de RADIO_KM km (los del satélite, EUMETSAT, y los de AEMET, ya descargados en datos/).
 *      Avisa al empezar a caer y, si siguen, como mucho una vez por hora.
 *
 * Los avisos de previsión llegan sin sonido de 23 a 8 h. Lo ya avisado se guarda en datos/avisos.json (rama
 * «datos»). El registro de GitHub es público: aquí no se escribe ni el sitio ni el texto de los avisos.
 *
 * Secretos: TELEGRAM_TOKEN (el del bot, de @BotFather), TELEGRAM_CHAT_ID (tu número de Telegram) y AVISOS_LUGAR.
 * Para el sondeo hace falta el js/sondeo.js del visor: lo baja y descifra scripts/sondeo_del_visor.py.
 *
 * Uso:  node scripts/avisos.mjs            (manda los avisos)
 *       node scripts/avisos.mjs --prueba   (los escribe en pantalla, no manda nada ni guarda lo avisado)
 */
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const PRUEBA = process.argv.includes('--prueba');
const ESTADO = process.env.AVISOS_ESTADO || 'datos/avisos.json';
const SONDEO_JS = process.env.SONDEO_JS || '/tmp/sondeo.js';
const PEAROME = 'https://raw.githubusercontent.com/meteo-cyl/aemet/pearome/datos/pearome';
const RADIO_KM = 30;
const UMBRAL_NIEVE = Number(process.env.AVISOS_UMBRAL_NIEVE ?? 50);   // % (cambiable solo para probar)
const H = 3600e3;
const TODOS = [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100];
const SUPERFICIE = ['temperature_2m', 'dew_point_2m', 'relative_humidity_2m', 'precipitation', 'snowfall', 'cloud_cover_low', 'cloud_cover_mid',
  'cloud_cover_high', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl', 'surface_pressure', 'cape'];

const [NOMBRE, LAT, LON] = (() => {
  const p = (process.env.AVISOS_LUGAR || '').split(';').map(s => s.trim());
  return [p[0], Number(p[1]), Number(p[2])];
})();

const TZ = 'Europe/Madrid';
const dia = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const horaDe = ms => Number(new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(ms));
const hhmm = ms => new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(ms);
const nombreDia = d => new Intl.DateTimeFormat('es-ES', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
  .format(Date.parse(`${d}T12:00:00Z`)).replace(',', '');
const diaSiguiente = d => new Date(Date.parse(`${d}T12:00:00Z`) + 24 * H).toISOString().slice(0, 10);
const f0 = x => Math.round(x).toLocaleString('es-ES');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function json(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'visor-meteo-cyl (proyecto personal sin animo de lucro)' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/* Horas seguidas en «de-a h»: [15, 16, 17, 20] -> «de 15 a 18 h y de 20 a 21 h». */
function tramos(horas) {
  const t = [];
  for (const h of horas) {
    const u = t[t.length - 1];
    if (u && h === u[1]) u[1] = h + 1; else t.push([h, h + 1]);
  }
  return t.map(([a, b]) => `de ${a} a ${b % 24} h`).join(' y ');
}

/* ---------------------------------------------------------------- tormentas (sondeo de AROME) */
function cargarSondeo() {
  if (!fs.existsSync(SONDEO_JS)) execFileSync('python3', ['scripts/sondeo_del_visor.py', SONDEO_JS], { stdio: 'ignore', timeout: 90e3 });
  const ctx = vm.createContext({ console, window: { devicePixelRatio: 1 } });
  vm.runInContext(`${fs.readFileSync(SONDEO_JS, 'utf8')}\n;globalThis.Sondeo = Sondeo;`, ctx);
  return ctx.Sondeo;
}

async function tormentas(estado, ahora, salida) {
  const e = estado.tormenta ||= { mirado: 0, avisado: {} };
  if (!PRUEBA && ahora - e.mirado < 55 * 60e3) return;
  const Sondeo = cargarSondeo();
  const niveles = TODOS.flatMap(p => ['temperature', 'dew_point', 'wind_speed', 'wind_direction', 'geopotential_height'].map(v => `${v}_${p}hPa`));
  const q = new URLSearchParams({
    latitude: LAT, longitude: LON, models: 'meteofrance_arome_france', hourly: [...SUPERFICIE, ...niveles].join(','),
    timeformat: 'unixtime', forecast_hours: 60, past_hours: 0,
  });
  // AVISOS_OPENMETEO: un fichero con la respuesta, para probar sin gastar cupo de Open-Meteo.
  const d = process.env.AVISOS_OPENMETEO ? JSON.parse(fs.readFileSync(process.env.AVISOS_OPENMETEO, 'utf8')) : await json(`https://api.open-meteo.com/v1/forecast?${q}`);
  // Como el visor: solo las horas con dato, y desde la hora de ahora.
  const h = d.hourly, desde = Math.floor(ahora / H) * 3600;
  const validas = h.time.map((_, i) => i).filter(i => h.temperature_2m[i] !== null && h.time[i] >= desde);
  const hh = {};
  for (const k of Object.keys(h)) hh[k] = validas.map(i => (h[k] ? h[k][i] : null));
  const hoy = dia(ahora), manana = diaSiguiente(hoy);
  const porDia = { [hoy]: [], [manana]: [] };
  hh.time.forEach((s, i) => {
    const k = dia(s * 1000);
    if (!porDia[k]) return;
    let ind = null;
    try { ind = Sondeo.analizar(Sondeo.perfil(hh, i, TODOS, d.elevation)); } catch { /* hora sin perfil */ }
    if (ind) porDia[k].push({ hora: horaDe(s * 1000), p: ind.peligro, cape: ind.mu.cape });
  });
  e.mirado = ahora;
  const lineas = [];
  let sube = false;
  for (const [k, etiqueta] of [[hoy, 'Hoy'], [manana, 'Mañana']]) {
    const horas = porDia[k];
    const max = horas.reduce((m, x) => Math.max(m, x.p.n), 0);
    console.log(`Tormenta: ${etiqueta.toLowerCase()} nivel ${max} (${horas.length} h)`);
    if (!max) continue;
    const pico = horas.filter(x => x.p.n === max);
    const cape = Math.max(...horas.map(x => x.cape || 0));
    const p = pico[0].p;
    lineas.push(`<b>${etiqueta}, ${nombreDia(k)}:</b> ${esc(p.texto)}, ${esc(p.desc)}, ${tramos(pico.map(x => x.hora))}.` +
      (cape >= 50 ? ` CAPE hasta ${f0(cape)} J/kg.` : ''));
    if (max > (e.avisado[k] || 0)) { sube = true; e.avisado[k] = max; }
  }
  for (const k of Object.keys(e.avisado)) if (k < hoy) delete e.avisado[k];
  if (sube) {
    salida.push({
      tipo: 'tormenta', silencio: true,
      texto: `⛈️ <b>Riesgo de tormenta en ${esc(NOMBRE)}</b> (sondeo de AROME)\n${lineas.join('\n')}\n` +
        '<i>Reglas automáticas del visor sobre el sondeo previsto: orientativo, no es un aviso oficial.</i>',
    });
  }
}

/* ---------------------------------------------------------------- nieve (PE-AROME) */
async function nieve(estado, ahora, salida) {
  const e = estado.nieve ||= { pasada: null, avisado: {} };
  const ind = await json(`${PEAROME}/indice.json`);
  if (!PRUEBA && ind.pasada === e.pasada) return;
  const r = ind.rejilla;
  const fi = Math.round((LAT - r.lat0) / r.paso), co = Math.round((LON - r.lon0) / r.paso);
  const res = await fetch(`${PEAROME}/b_${Math.floor(fi / r.bloque)}_${Math.floor(co / r.bloque)}.bin`);
  if (!res.ok) throw new Error(`PE-AROME: HTTP ${res.status}`);
  const b = JSON.parse(zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8'));
  if (b.pasada !== ind.pasada) return;   // a medio actualizar: la próxima vez
  const p = b.puntos[`${fi % r.bloque}_${co % r.bloque}`];
  if (!p || !p.n) throw new Error('PE-AROME: el sitio no está en la rejilla');
  // Como la tabla por días del visor: suma por día (hora de Madrid) y escenario; el día cuenta si cubre 20 h o más.
  const manana = diaSiguiente(dia(ahora));
  const suma = p.n.map(() => 0), con = p.n.map(() => false);
  let horas = 0;
  for (let i = 0; i <= ind.horas; i++) {
    const t = (ind.inicio + i * 3600) * 1000;
    if (dia(t) !== manana) continue;
    let alguno = false;
    p.n.forEach((m, j) => { if (m[i] !== null && m[i] !== undefined) { suma[j] += m[i] / 10; con[j] = true; alguno = true; } });
    if (alguno) horas += 6;
  }
  e.pasada = ind.pasada;
  for (const k of Object.keys(e.avisado)) if (k < dia(ahora)) delete e.avisado[k];
  const vals = suma.filter((_, j) => con[j]);
  if (horas < 20 || !vals.length) { console.log('Nieve: el ensemble aún no cubre mañana'); return; }
  const si = vals.filter(v => v >= 1).length, prob = 100 * si / vals.length;
  const media = vals.reduce((a, v) => a + v, 0) / vals.length;
  console.log(`Nieve: mañana ${f0(prob)} % de 1 cm o más`);
  const antes = e.avisado[manana] || 0;
  if (prob > UMBRAL_NIEVE && (!antes || (antes < 80 && prob >= 80))) {
    e.avisado[manana] = prob;
    const orden = [...vals].sort((a, z) => a - z), mediana = orden[Math.floor(orden.length / 2)];
    salida.push({
      tipo: 'nieve', silencio: true,
      texto: `❄️ <b>Nieve en ${esc(NOMBRE)} mañana, ${nombreDia(manana)}</b>\n` +
        `Probabilidad de 1 cm o más: <b>${f0(prob)} %</b> (${si} de ${vals.length} escenarios del ensemble de AROME).\n` +
        `Lo normal entre los escenarios: ${mediana.toFixed(1).replace('.', ',')} cm; media ${media.toFixed(1).replace('.', ',')} cm; el que más, ${orden[orden.length - 1].toFixed(0)} cm.\n` +
        `<i>PE-AROME, pasada del ${nombreDia(dia(Date.parse(ind.pasada)))}, ${hhmm(Date.parse(ind.pasada))}.</i>`,
    });
  }
}

/* ---------------------------------------------------------------- rayos caídos */
function distancia(lat, lon) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat - LAT) * rad, dLon = (lon - LON) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(LAT * rad) * Math.cos(lat * rad) * Math.sin(dLon / 2) ** 2;
  const km = 2 * R * Math.asin(Math.sqrt(a));
  const rumbo = (Math.atan2(dLon * Math.cos(LAT * rad), dLat) / rad + 360) % 360;
  const hacia = ['norte', 'nordeste', 'este', 'sudeste', 'sur', 'suroeste', 'oeste', 'noroeste'][Math.round(rumbo / 45) % 8];
  return { km, hacia };
}

function rayos(estado, ahora, salida) {
  const e = estado.rayos ||= { visto: {}, avisado: 0 };
  const halladas = [];
  for (const [fichero, nombre] of [['datos/rayos_eumetsat.json', 'el satélite (EUMETSAT)'], ['datos/rayos.json', 'AEMET']]) {
    let d;
    try { d = JSON.parse(fs.readFileSync(fichero, 'utf8')); } catch { continue; }
    if (!d.bloques || !d.bloques.length) continue;
    const paso = (d.paso_min || 60) * 60e3;
    const visto = e.visto[fichero] || '';
    const nuevos = d.bloques.filter(b => b.inicio > visto && Date.parse(b.inicio) > ahora - 3 * H);
    const cerca = [];
    for (const b of nuevos) for (const [la, lo] of b.rayos) {
      const x = distancia(la, lo);
      if (x.km <= RADIO_KM) cerca.push({ ...x, t: Date.parse(b.inicio) });
    }
    e.visto[fichero] = d.bloques[d.bloques.length - 1].inicio;
    if (cerca.length) {
      const de = Math.min(...cerca.map(c => c.t)), a = Math.max(...cerca.map(c => c.t)) + paso;
      const cerc = cerca.reduce((m, c) => (c.km < m.km ? c : m));
      halladas.push(`${cerca.length} rayo${cerca.length === 1 ? '' : 's'} según ${nombre}, de ${hhmm(de)} a ${hhmm(a)}; el más cercano, a ${f0(cerc.km)} km al ${cerc.hacia}.`);
    }
  }
  console.log(`Rayos cerca: ${halladas.length ? 'sí' : 'no'}`);
  if (halladas.length && ahora - e.avisado >= 60 * 60e3) {
    e.avisado = ahora;
    salida.push({ tipo: 'rayos', silencio: false, texto: `⚡ <b>Rayos a menos de ${RADIO_KM} km de ${esc(NOMBRE)}</b>\n${halladas.join('\n')}` });
  }
}

/* ---------------------------------------------------------------- Telegram */
async function mandar(texto, silencio) {
  const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: texto, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: silencio }),
  });
  if (!r.ok) throw new Error(`Telegram: HTTP ${r.status}${r.status === 401 ? ' (TELEGRAM_TOKEN no vale)' : r.status === 400 || r.status === 403 ? ' (revisa TELEGRAM_CHAT_ID y que le hayas escrito al bot)' : ''}`);
}

async function main() {
  if (!NOMBRE || !Number.isFinite(LAT) || !Number.isFinite(LON)) { console.log('Falta AVISOS_LUGAR («nombre;latitud;longitud»): no se avisa'); return; }
  if (!PRUEBA && (!process.env.TELEGRAM_TOKEN || !process.env.TELEGRAM_CHAT_ID)) { console.log('Faltan TELEGRAM_TOKEN o TELEGRAM_CHAT_ID: no se avisa'); return; }
  const ahora = Date.now();
  let estado = {};
  try { estado = JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch { /* la primera vez */ }
  const salida = [];
  if (!estado.saludo) {
    salida.push({ tipo: 'saludo', silencio: false, texto: `✅ <b>Avisos para ${esc(NOMBRE)} activados</b>\n` +
      '⛈️ Riesgo de tormenta del sondeo de AROME (hoy y mañana; se mira cada hora).\n' +
      `❄️ Nieve: si mañana hay más del ${UMBRAL_NIEVE} % de probabilidad de 1 cm o más (ensemble de AROME).\n` +
      `⚡ Rayos caídos a menos de ${RADIO_KM} km.\nLos de previsión llegan sin sonido de 23 a 8 h.` });
  }
  const pasos = [['tormenta', () => tormentas(estado, ahora, salida)], ['nieve', () => nieve(estado, ahora, salida)], ['rayos', () => rayos(estado, ahora, salida)]];
  // Si un aviso no se puede mirar 3 veces seguidas, el bot lo dice (una vez, hasta que vuelva a ir bien).
  const NOMBRES = { tormenta: 'el riesgo de tormenta', nieve: 'la nieve', rayos: 'los rayos' };
  const fallan = estado.fallan ||= {};
  let fallos = 0;
  for (const [nombre, f] of pasos) {
    try { await f(); fallan[nombre] = 0; } catch (err) {
      fallos++;
      console.log(`Aviso de ${nombre}: no se ha podido mirar (${err.message})`);
      fallan[nombre] = (fallan[nombre] || 0) + 1;
      if (fallan[nombre] === 3) {
        salida.push({ tipo: 'fallo', silencio: true, texto: `⚠️ No he podido mirar ${NOMBRES[nombre]} las 3 últimas veces (${esc(err.message)}). Sigo intentándolo; te escribo si vuelve a fallar después de ir bien.` });
      }
    }
  }
  const noche = (hr => hr >= 23 || hr < 8)(horaDe(ahora));
  for (const m of salida) {
    if (PRUEBA) { console.log(`\n--- ${m.tipo}${m.silencio && noche ? ' (sin sonido)' : ''} ---\n${m.texto}`); continue; }
    await mandar(m.texto, m.silencio && noche);
    if (m.tipo === 'saludo') estado.saludo = new Date(ahora).toISOString();
  }
  console.log(`Avisos: ${salida.length} ${PRUEBA ? 'de prueba' : 'mandados'}${salida.length ? ` (${salida.map(m => m.tipo).join(', ')})` : ''}`);
  if (!PRUEBA) { fs.mkdirSync('datos', { recursive: true }); fs.writeFileSync(ESTADO, JSON.stringify(estado)); }
  if (fallos === pasos.length) process.exitCode = 1;
}

main();
