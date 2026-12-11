/* Previsión automática de Hacinas para Meteohacinas (/prediccion y la cajita de «Datos actuales»): riesgo de tormenta, de
 * nieve (con la cota de nieve eficiente, donde cuaja), helada y rachas, por franjas de 6 h, de hoy a 4 días.
 *
 * Cada día, de un solo modelo (decisión del 10/12/2026: nada de mezclar dos modelos dentro del mismo día). Hoy y
 * mañana, los de alta resolución; el tercer día (TERCERO), entero, los de escala mayor.
 *   - Sondeo: AROME 2,5 km hoy y mañana; ARPEGE el tercer día. De Météo-France por Open-Meteo, con niveles de presión: cada hora,
 *     el sondeo previsto se analiza con el js/sondeo.js del visor (el mismo «tipo de peligro» que los avisos por
 *     Telegram y la cota de nieve del termómetro húmedo).
 *   - Rayos previstos del HARMONIE-AROME de AEMET (rama «hrayos» de este repositorio).
 *   - Temperatura: AROME HD (1,3 km) hoy y mañana; el tercer día, el europeo determinista (ECMWF IFS), corregidos con
 *     config/correccion_hacinas.json según la noche o el día que se espera (nubes y viento del ECMWF IFS): noches
 *     despejadas y en calma, bastante más frías de lo que da el modelo (inversión); noches cubiertas, sin tocar;
 *     máximas, algo más altas casi siempre. La tabla sale de scripts/calibrar_hacinas.py.
 *   - Nubosidad (bajas, medias, altas): AROME HD hoy y mañana (ve bien las nieblas del valle); el tercer día, el ECMWF IFS.
 *     Niebla: nubes bajas del 80 % o más con la humedad a 2 m del 97 % o más. Con ella, las probabilidades de lluvia y
 *     nieve y la tormenta, un icono y un texto por día («cielo»).
 *   - Rachas y su dirección: AROME HD hoy y mañana (la racha más fuerte del día o de la franja); el tercer día, el
 *     ensemble del ECMWF (lo normal y lo alto de los 51 escenarios). Si el AROME HD no cubre el día entero, el ensemble.
 *   - Lluvia, nieve (y las rachas del tercer día) con el ensemble del ECMWF (51 escenarios): cuántos dan nieve que cuaja en Hacinas (con la
 *     cota eficiente de cada escenario), lo normal y lo alto de lluvia, nieve y rachas. Solo 3 días: corto plazo.
 *
 * Escala propia (0 nada, 1 bajo, 2 moderado, 3 alto), distinta de los avisos de AEMET:
 *   tormenta  1 TSTM, 2 MRGL, 3 SLGT o más (sondeo.js); los rayos previstos suben al menos a 1 (desde el tramo 1 de
 *             11), 2 (desde el 3) o 3 (desde el 6). Además va «sondeo» (0-5: nada, TSTM, MRGL, SLGT, ENH, MDT, la escala
 *             del SPC que da sondeo.js) y «rayos» (tramo 0-11 del HARMONIE), para enseñarlos por separado.
 *   nieve     con el ensemble (cm de nieve que cuaja en Hacinas): 3 si P(>5 cm) ≥ 30 % o P(>10 cm) ≥ 10 %; 2 si
 *             P(>1 cm) ≥ 30 % o P(>5 cm) ≥ 10 %; 1 si P(>1 cm) ≥ 10 % o el 10 % de escenarios dan algo que cuaja. Sin ensemble, con el determinista: 1 si precipita con la cota eficiente a menos de
 *             300 m sobre Hacinas o cae algo de nieve; 2 desde 1 cm; 3 desde 5 cm
 *   helada    1 mínima de 0 °C o menos, 2 de −3 °C o menos, 3 de −6 °C o menos
 *   rachas    1 desde 50 km/h, 2 desde 70, 3 desde 90 (la racha normal del ensemble; la alta, un nivel menos)
 *
 * Se rehace como mucho cada ~3 h (mira la hora de la que hay publicada) y se publica en la rama «hacinas»
 * (hacinas.json, sin historial). Meteohacinas lo lee de ahí: no gasta cupo de Open-Meteo por visita.
 *
 * Uso:  node scripts/prevision_hacinas.mjs --toca                         sale bien (0) si toca rehacerla, si no 1
 *       node scripts/prevision_hacinas.mjs <sondeo.js> <carpeta de salida>  la hace y deja <carpeta>/hacinas.json
 * Para probar sin gastar cupo: PREV_AROME, PREV_ARPEGE, PREV_HD, PREV_IFS, PREV_ENS, PREV_NUB_HD y PREV_NUB_IFS con ficheros
 * de respuesta de Open-Meteo.
 */
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';

const [, , SONDEO, SALIDA] = process.argv;
const PUBLICADO = 'https://raw.githubusercontent.com/meteo-cyl/aemet/hacinas/hacinas.json';
const HRAYOS = process.env.PREV_HRAYOS || 'https://raw.githubusercontent.com/meteo-cyl/aemet/hrayos/datos/hrayos';
const LAT = 41.98514, LON = -3.28709, ALTITUD = 1000;   // la estación de Hacinas
const CADA = 170 * 60e3;   // ~3 h
const TZ = 'Europe/Madrid', H = 3600e3, DIAS = 4;
const TODOS = [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100];
const SUPERFICIE = ['temperature_2m', 'dew_point_2m', 'relative_humidity_2m', 'precipitation', 'snowfall', 'wind_speed_10m',
  'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl', 'surface_pressure', 'cape'];
const CORR = JSON.parse(fs.readFileSync(new URL('../config/correccion_hacinas.json', import.meta.url), 'utf8'));
const ENS_NIV = [1000, 925, 850, 700, 600, 500];
const MODELOS = [['AROME', 'meteofrance_arome_france', 60, 'PREV_AROME'], ['ARPEGE', 'meteofrance_arpege_europe', 102, 'PREV_ARPEGE']];

const dia = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const horaDe = ms => Number(new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(ms));
// El tercer día (fecha AAAA-MM-DD, hora de España): desde él, los modelos de escala mayor, el día entero
const TERCERO = dia(Date.now() + 2 * 24 * 3600e3);
const esTercero = t => dia(t * 1000) >= TERCERO;
const r1 = x => Math.round(x * 10) / 10;

async function bajar(url, binario = false) {
  const r = await fetch(url, { headers: { 'User-Agent': 'visor-meteo-cyl (proyecto personal sin animo de lucro)' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} (${url.split('?')[0]})`);
  return binario ? Buffer.from(await r.arrayBuffer()) : r.json();
}

/* Hora a hora con un modelo: {t (s): {...}}, o {} si falla. */
async function horas(S, [nombre, id, n, prueba]) {
  const niveles = TODOS.flatMap(p => ['temperature', 'dew_point', 'wind_speed', 'wind_direction', 'geopotential_height'].map(v => `${v}_${p}hPa`));
  const q = new URLSearchParams({ latitude: LAT, longitude: LON, models: id, hourly: [...SUPERFICIE, ...niveles].join(','),
    timeformat: 'unixtime', forecast_hours: n, past_hours: 0 });
  let d;
  try {
    d = process.env[prueba] ? JSON.parse(fs.readFileSync(process.env[prueba], 'utf8')) : await bajar(`https://api.open-meteo.com/v1/forecast?${q}`);
  } catch (e) { console.log(`${nombre}: ${e.message}`); return {}; }
  const h = d.hourly, out = {};
  h.time.forEach((t, i) => {
    if (h.temperature_2m[i] === null) return;
    let ind = null;
    try { ind = S.analizar(S.perfil(h, i, TODOS, d.elevation)); } catch { /* hora sin perfil */ }
    out[t] = {
      modelo: nombre, t: h.temperature_2m[i], lluvia: h.precipitation[i] ?? 0, nieve: h.snowfall[i] ?? 0, racha: h.wind_gusts_10m[i] ?? 0,
      tormenta: ind ? ind.peligro.n : 0, cape: ind ? Math.round(ind.mu.cape || 0) : 0,
      cotaEf: ind && ind.cotaEficiente !== null ? Math.round(d.elevation + ind.cotaEficiente) : null,
    };
  });
  console.log(`${nombre}: ${Object.keys(out).length} horas`);
  return out;
}

/* Respuesta de Open-Meteo (o el fichero de prueba de la variable de entorno), o null si falla. */
async function pedir(nombre, url, prueba) {
  try { return process.env[prueba] ? JSON.parse(fs.readFileSync(process.env[prueba], 'utf8')) : await bajar(url); }
  catch (e) { console.log(`${nombre}: ${e.message}`); return null; }
}

/* Temperatura hora a hora corregida: {t (s): {t, modelo}} y, por fecha, el tipo de noche y de día y la corrección.
 * AROME HD hoy y mañana; el tercer día, ECMWF IFS. Nubes y viento siempre del ECMWF IFS (con ellos se hizo la tabla). */
const epoca = m => ([12, 1, 2].includes(m) ? 'invierno' : [3, 4, 5].includes(m) ? 'primavera' : [6, 7, 8].includes(m) ? 'verano' : 'otoño');
const cielo = c => (c < 25 ? 'despejado' : c >= 70 ? 'cubierto' : 'nubes');
async function temperaturas() {
  const base = { latitude: LAT, longitude: LON, timeformat: 'unixtime' };
  const hd = await pedir('AROME HD', `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...base, models: 'meteofrance_arome_france_hd',
    // Desde las 0 h de hoy (no desde ahora), para que la mínima y la máxima de hoy sean las del día entero
    hourly: 'temperature_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m', forecast_hours: 60, past_hours: horaDe(Date.now()) + 1 })}`, 'PREV_HD');
  const ifs = await pedir('ECMWF IFS', `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...base, models: 'ecmwf_ifs025',
    hourly: 'temperature_2m,cloud_cover,wind_speed_10m,wind_direction_10m', forecast_days: 4, past_days: 1 })}`, 'PREV_IFS');
  const crudo = {}, tipo = {}, ifsT = {};
  const viento = {};   // viento medio (no racha) a 10 m: AROME HD hoy y mañana; el tercer día, ECMWF IFS. {t: {v, dir}}
  if (ifs) ifs.hourly.time.forEach((t, i) => {
    if (ifs.hourly.wind_speed_10m[i] != null) viento[t] = { v: ifs.hourly.wind_speed_10m[i], dir: ifs.hourly.wind_direction_10m?.[i] ?? null };
    const v = ifs.hourly.temperature_2m[i];
    if (v !== null) { crudo[t] = { t: v, modelo: 'ecmwf' }; ifsT[t] = v; }
    const d = dia(t * 1000), hr = horaDe(t * 1000), per = hr <= 8 ? 'noche' : hr >= 11 && hr <= 17 ? 'dia' : null;
    if (!per || ifs.hourly.cloud_cover[i] === null) return;
    (tipo[d] ??= { noche: { c: [], v: [] }, dia: { c: [], v: [] } })[per].c.push(ifs.hourly.cloud_cover[i]);
    tipo[d][per].v.push(ifs.hourly.wind_speed_10m[i] ?? 0);
  });
  const racha = {};   // rachas del AROME HD, hoy y mañana: {t: {r, dir}}
  if (hd) hd.hourly.time.forEach((t, i) => {
    if (esTercero(t)) return;
    if (hd.hourly.temperature_2m[i] !== null) crudo[t] = { t: hd.hourly.temperature_2m[i], modelo: 'arome_hd' };
    if (hd.hourly.wind_gusts_10m?.[i] != null) racha[t] = { r: hd.hourly.wind_gusts_10m[i], dir: hd.hourly.wind_direction_10m?.[i] ?? null };
    if (hd.hourly.wind_speed_10m?.[i] != null) viento[t] = { v: hd.hourly.wind_speed_10m[i], dir: hd.hourly.wind_direction_10m?.[i] ?? null };
  });
  const media = a => a.reduce((s, x) => s + x, 0) / a.length;
  const clase = {};
  for (const [d, x] of Object.entries(tipo)) {
    const ep = epoca(Number(d.slice(5, 7))), c = {};
    for (const [per, v, calma] of [['noche', 'min', 7], ['dia', 'max', 12]]) {
      if (!x[per].c.length) continue;
      const k = `${cielo(media(x[per].c))}|${media(x[per].v) < calma ? 'calma' : 'viento'}`;
      c[per] = { tipo: k, arome_hd: CORR.arome_hd[v][ep][k] ?? 0, ecmwf: CORR.ecmwf[v][ep][k] ?? 0 };
    }
    clase[d] = c;
  }
  // La corrección se reparte por las 24 horas sin escalones: la de la noche entera de 0 a 8 h, la del día entera
  // de 11 a 17 h, y entre medias pasa poco a poco de una a otra (de 8 a 11 h, a la del día; de 17 a 24 h, a la de
  // la noche siguiente). Así la curva hora a hora no pega saltos y la mínima y la máxima llevan su corrección entera.
  const out = {};
  for (const [t, x] of Object.entries(crudo)) {
    const ms = t * 1000, d = dia(ms), hr = horaDe(ms), sig = dia(ms + 24 * H);
    const cn = clase[d]?.noche?.[x.modelo] ?? 0, cd = clase[d]?.dia?.[x.modelo] ?? cn;
    const cn2 = clase[sig]?.noche?.[x.modelo] ?? cn;
    const c = hr <= 8 ? cn : hr < 11 ? cn + (cd - cn) * (hr - 8) / 3 : hr <= 17 ? cd : cd + (cn2 - cd) * (hr - 17) / 7;
    out[t] = { t: r1(x.t + c), crudo: x.t, modelo: x.modelo, c };
  }
  // El cambio de modelo (AROME HD hasta el final del segundo día, el europeo el tercero) tampoco puede dar un
  // escalón: de 17 a 24 h del segundo día se pasa poco a poco del AROME HD al europeo, los dos ya corregidos.
  for (const [t, x] of Object.entries(out)) {
    const ms = t * 1000, hr = horaDe(ms);
    if (x.modelo !== 'arome_hd' || hr <= 17 || dia(ms + 24 * H) !== TERCERO || ifsT[t] === undefined) continue;
    const d = dia(ms), cn = clase[d]?.noche?.ecmwf ?? 0, cd = clase[d]?.dia?.ecmwf ?? cn, cn2 = clase[TERCERO]?.noche?.ecmwf ?? cn;
    const ce = cd + (cn2 - cd) * (hr - 17) / 7, w = (hr - 17) / 7;
    x.t = r1((1 - w) * x.t + w * (ifsT[t] + ce));
  }
  console.log(`Temperatura: ${Object.values(out).filter(x => x.modelo === 'arome_hd').length} h de AROME HD y ${Object.values(out).filter(x => x.modelo === 'ecmwf').length} h de ECMWF IFS, corregidas`);
  return { h: out, clase, racha, viento };
}

/* Ensemble del ECMWF (51 escenarios), para lluvia, nieve y rachas. Devuelve resumir(horas): con esas horas (s),
 * cuántos escenarios dan lluvia, nieve que cuaja en Hacinas (con la cota eficiente de cada escenario) y rachas; o null. */
async function ensemble(S) {
  const vars = ['temperature_2m', 'dew_point_2m', 'precipitation', 'snowfall', 'wind_gusts_10m', 'wind_direction_10m', 'surface_pressure',
    ...ENS_NIV.flatMap(p => [`temperature_${p}hPa`, `relative_humidity_${p}hPa`, `geopotential_height_${p}hPa`])];
  const d = await pedir('ECMWF ENS', `https://ensemble-api.open-meteo.com/v1/ensemble?${new URLSearchParams({ latitude: LAT, longitude: LON,
    models: 'ecmwf_ifs025', hourly: vars.join(','), forecast_days: 4, timeformat: 'unixtime' })}`, 'PREV_ENS');
  if (!d) return null;
  const h = d.hourly, elev = d.elevation;
  const suf = ['', ...Array.from({ length: 50 }, (_, i) => `_member${String(i + 1).padStart(2, '0')}`)].filter(m => h[`precipitation${m}`]);
  const v = (k, m, i) => (h[k + m] ? h[k + m][i] : null);
  // Las dos cotas (js/sondeo.js): la de nieve (caen copos: termómetro húmedo +1 °C) y la eficiente (cuaja: +0,5 °C)
  const cotaEf = (m, i) => {
    const ps = v('surface_pressure', m, i), t2 = v('temperature_2m', m, i), td2 = v('dew_point_2m', m, i);
    if (ps === null || t2 === null || td2 === null) return null;
    const pts = [{ z: 0, tw: S.bulboHumedo(t2, Math.min(td2, t2), ps) }];
    for (const p of ENS_NIV) {
      if (p >= ps - 3) continue;
      const t = v(`temperature_${p}hPa`, m, i), rh = v(`relative_humidity_${p}hPa`, m, i), z = v(`geopotential_height_${p}hPa`, m, i);
      if (t === null || rh === null || z === null) continue;
      pts.push({ z: z - elev, tw: S.bulboHumedo(t, S.tdDeHr(t, Math.max(1, rh)), p) });
    }
    const c = S.cotasNieve(pts);
    return { ef: c.eficiente === null ? null : elev + c.eficiente, nv: c.cota === null ? null : elev + c.cota };
  };
  // Isoterma de 0 °C (m sobre el mar): la más alta a la que se pasa de positivo a negativo subiendo, interpolando
  // entre el suelo (2 m) y los niveles de presión; si hiela ya en el suelo y por encima, la altura del suelo del modelo.
  // Con inversión puede haber otra más abajo: si en el suelo está bajo cero y más arriba hay una capa sobre cero, inv
  // es hasta dónde llega el aire bajo cero pegado al suelo, y calida la temperatura más alta de esa capa templada
  // (con más de +1 °C la nieve se funde al cruzarla y, si cae al suelo helado, se congela: lluvia engelante)
  const iso0 = (m, i) => {
    const t2 = v('temperature_2m', m, i);
    if (t2 === null) return null;
    const pts = [{ z: elev, t: t2 }];
    for (const p of ENS_NIV) {
      const t = v(`temperature_${p}hPa`, m, i), z = v(`geopotential_height_${p}hPa`, m, i);
      if (t !== null && z !== null && z > elev) pts.push({ z, t });
    }
    pts.sort((a, z) => a.z - z.z);
    let iso = pts[0].t < 0 ? elev : null;   // todo bajo cero: en el suelo; todo por encima de cero: más alta que 500 hPa
    for (let k = pts.length - 1; k > 0; k--) {
      const lo = pts[k - 1], hi = pts[k];
      if (lo.t >= 0 && hi.t < 0) { iso = lo.z + (hi.z - lo.z) * lo.t / (lo.t - hi.t); break; }
    }
    let inv = null, calida = null;
    if (t2 < 0) {
      for (let k = 1; k < pts.length; k++) {
        const lo = pts[k - 1], hi = pts[k];
        if (lo.t < 0 && hi.t >= 0) { inv = lo.z + (hi.z - lo.z) * (0 - lo.t) / (hi.t - lo.t); break; }
      }
      if (inv !== null) calida = Math.max(...pts.filter(q => q.z > inv && (iso === null || q.z <= iso)).map(q => q.t));
    }
    return { iso, inv, calida };
  };
  // Hora a hora y escenario a escenario: lluvia, nieve, lo que cae como nieve que cuaja en Hacinas, racha, cota
  const pos = new Map(h.time.map((t, i) => [t, i]));
  const hora = suf.map(m => h.time.map((t, i) => {
    const pr = v('precipitation', m, i) ?? 0, cs = pr >= 0.1 ? cotaEf(m, i) : null, cota = cs ? cs.ef : null;
    const cuaja = cota !== null && cota <= ALTITUD;                    // a esa hora la nieve cuaja en Hacinas
    const nieva = cuaja || (cs !== null && cs.nv !== null && cs.nv <= ALTITUD);   // caen copos, cuajen o no
    return { pr, sn: v('snowfall', m, i) ?? 0, cuaja: cuaja ? pr : 0, nieva: nieva ? pr : 0, ncuaja: cuaja ? v('snowfall', m, i) ?? 0 : 0,
      racha: v('wind_gusts_10m', m, i) ?? 0, dir: v('wind_direction_10m', m, i), cota,
      ...(z => ({ iso: z ? z.iso : null, inv: z ? z.inv : null,
        // Lluvia engelante: precipitación con el suelo bajo cero y una capa de más de +1 °C por encima
        eng: !!(z && z.inv !== null && z.calida !== null && z.calida > 1 && pr >= 0.1) }))(iso0(m, i)) };
  }));
  const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
  console.log(`ECMWF ENS: ${suf.length} escenarios`);
  // A qué hora empieza a llover o nevar en un periodo: la primera hora en que lo hace el 40 % de los escenarios o más
  // (0,1 mm en la hora). {t, nieve: si la mayoría de los que dan algo dan nieve}, o null.
  const inicio = ts => {
    for (const t of [...ts].sort((a, z) => a - z)) {
      const i = pos.get(t);
      if (i === undefined) continue;
      const con = hora.filter(hs => hs[i].pr >= 0.1);
      if (con.length >= 0.4 * hora.length) return { t, nieve: con.filter(hs => hs[i].nieva > 0).length > con.length / 2 };
    }
    return null;
  };
  // um: umbral de lluvia y nieve (mm) para «que llueva» o «que nieve»; sin él, 1 mm en el día y medio en 6 h
  const resumir = function (ts, um = null) {
    const ix = ts.map(t => pos.get(t)).filter(i => i !== undefined);
    if (!ix.length || ix.length < ts.length / 2) return null;
    const por = hora.map(hs => {
      const x = ix.map(i => hs[i]), cotas = x.map(y => y.cota).filter(c => c !== null);
      const fuerte = x.reduce((a, y) => (y.racha > a.racha ? y : a), x[0]);   // la hora de su racha más fuerte
      return { dir: fuerte.dir, nieva: x.reduce((s, y) => s + y.nieva, 0), lluvia: x.reduce((s, y) => s + y.pr, 0), nieve: x.reduce((s, y) => s + y.ncuaja, 0), cuaja: x.reduce((s, y) => s + y.cuaja, 0),
        racha: Math.max(...x.map(y => y.racha)), cota: cotas.length ? Math.min(...cotas) : null,
        iso: (is => (is.length ? Math.min(...is) : null))(x.map(y => y.iso).filter(c => c !== null)),
        inv: (is => (is.length ? Math.max(...is) : null))(x.map(y => y.inv).filter(c => c !== null)),   // hasta dónde llega, lo más
        eng: x.some(y => y.eng) };
    });
    const n = por.length, prob = f => Math.round(100 * por.filter(f).length / n), cotas = por.map(x => x.cota).filter(c => c !== null);
    const umbral = um ?? (ix.length > 8 ? 1 : 0.5);   // en el día, 1 mm; en una franja de 6 h, medio
    const out = {
      p_lluvia: prob(x => x.lluvia >= umbral), lluvia_p50: r1(pct(por.map(x => x.lluvia), 50)), lluvia_p90: r1(pct(por.map(x => x.lluvia), 90)),
      p_cuaja: prob(x => x.cuaja >= umbral),
      // Que nieve en Hacinas (caigan copos, cuajen o no): medio litro de precipitación como nieve en el día (0,3 en 6 h)
      p_nieva: prob(x => x.nieva >= (um ?? (ix.length > 8 ? 0.5 : 0.3))), nieve_p50: r1(pct(por.map(x => x.nieve), 50)), nieve_p90: r1(pct(por.map(x => x.nieve), 90)),
      // Probabilidad (% de escenarios) de pasar de cada umbral: lluvia en l/m², nieve que cuaja en Hacinas en cm
      p_ll: Object.fromEntries([5, 10, 20].map(u => [u, prob(x => x.lluvia > u)])),
      p_nv: Object.fromEntries([1, 5, 10].map(u => [u, prob(x => x.nieve > u)])),
      // Cota donde cuaja (la más baja de cada escenario en ese rato, solo de los que dan precipitación): la mediana
      // (cota, para la nieve del día), la media de los escenarios, la del más optimista (la más baja) y la del menos
      // optimista (la más alta), y cuántos escenarios de cuántos dan precipitación (con los que se calcula)
      cota: cotas.length >= 5 ? Math.round(pct(cotas, 50) / 50) * 50 : null,
      cota_media: cotas.length >= 5 ? Math.round(cotas.reduce((s, c) => s + c, 0) / cotas.length / 50) * 50 : null,
      cota_min: cotas.length >= 5 ? Math.round(Math.min(...cotas) / 50) * 50 : null,
      cota_max: cotas.length >= 5 ? Math.round(Math.max(...cotas) / 50) * 50 : null,
      cota_n: cotas.length, cota_de: n,
      // Isoterma de 0 °C: la más baja de ese rato en cada escenario; la media, la más baja y la más alta de los
      // escenarios, y de cuántos
      ...(isos => (isos.length >= 5 ? { iso_media: Math.round(isos.reduce((s2, c) => s2 + c, 0) / isos.length / 50) * 50,
        iso_min: Math.round(Math.min(...isos) / 50) * 50, iso_max: Math.round(Math.max(...isos) / 50) * 50, iso_n: isos.length } : {}))(por.map(x => x.iso).filter(c => c !== null)),
      // Inversión (bajo cero en el suelo y sobre cero más arriba): en cuántos escenarios y hasta dónde llega el aire
      // bajo cero, de media; y en cuántos hay lluvia engelante
      ...(invs => ({ inv_n: invs.length, inv_media: invs.length ? Math.round(invs.reduce((s2, c) => s2 + c, 0) / invs.length / 50) * 50 : null }))(por.map(x => x.inv).filter(c => c !== null)),
      eng_n: por.filter(x => x.eng).length,
      racha_p50: Math.round(pct(por.map(x => x.racha), 50)), racha_p90: Math.round(pct(por.map(x => x.racha), 90)),
      ...dirRacha(por),
    };
    // Que cuaje (y más de 1, 5 o 10 cm) nunca puede ser más probable que que nieve, ni 5 cm más que 1 cm: si por
    // la nieve que da el modelo saliera al revés, se recorta
    out.p_cuaja = Math.min(out.p_cuaja, out.p_nieva);
    let tope = out.p_nieva;
    for (const u of [1, 5, 10]) { out.p_nv[u] = Math.min(out.p_nv[u], tope); tope = out.p_nv[u]; }
    return out;
  };
  resumir.inicio = inicio;
  // Una hora: la racha mediana de los escenarios y su dirección (para el tercer día, hora a hora)
  resumir.racha = t => {
    const i = pos.get(t);
    if (i === undefined) return null;
    const x = hora.map(hs => hs[i]);
    return { r: Math.round(pct(x.map(y => y.racha), 50)), ...dirRacha(x) };
  };
  return resumir;
}

/* Lluvia, nieve y rachas con el ensemble, encima de lo del determinista (si no hay ensemble, se queda lo del determinista). */
const nivProb = p => (p >= 60 ? 3 : p >= 30 ? 2 : p >= 10 ? 1 : 0);
// Nieve con el ensemble: alto si es fácil pasar de 5 cm, moderado si es fácil pasar de 1 cm (o posible de 5), bajo si es posible algo
const nivNieveEns = e => (e.p_nv[5] >= 30 || e.p_nv[10] >= 10 ? 3 : e.p_nv[1] >= 30 || e.p_nv[5] >= 10 ? 2 : e.p_nv[1] >= 10 || e.p_cuaja >= 10 ? 1 : 0);
/* De dónde viene la racha: media (de vectores, pesada por la racha) de la dirección de cada escenario a la hora de su
 * racha más fuerte. racha_dir en grados (de dónde sopla, 0 = norte); racha_acuerdo de 0 a 1 (1: todos igual). Con
 * poco acuerdo (< 0,5), la dirección no se da (null): «variable». */
function dirRacha(por) {
  let x = 0, y = 0, w = 0;
  for (const p of por) {
    if (p.dir === null || p.dir === undefined) continue;
    const a = p.dir * Math.PI / 180;
    x += p.racha * Math.sin(a); y += p.racha * Math.cos(a); w += p.racha;
  }
  if (!w) return { racha_dir: null, racha_acuerdo: null };
  const acuerdo = Math.hypot(x, y) / w;
  return { racha_dir: acuerdo >= 0.5 ? (Math.round(Math.atan2(x, y) * 180 / Math.PI) + 360) % 360 : null, racha_acuerdo: Math.round(acuerdo * 100) / 100 };
}

function conEnsemble(r, e) {
  if (!e || r.vacia) return r;
  const x = { ...r, ens: e, lluvia: e.lluvia_p50, nieve: nivNieveEns(e), nieve_cm: e.nieve_p50, cota: e.cota };
  if (r.racha_hd) return { ...x, racha_fuente: 'AROME HD' };   // hoy y mañana: la del AROME HD, tal cual
  return { ...x, racha_fuente: 'ECMWF ENS', racha: e.racha_p50, racha_max: e.racha_p90, racha_dir: e.racha_dir,
    viento: Math.max(nivRacha(e.racha_p50), nivRacha(e.racha_p90) - 1) };
}

/* Nubosidad hora a hora: AROME HD hoy y mañana; el tercer día, ECMWF IFS. {t (s): {baja, media, alta, niebla, m}} */
async function nubes() {
  const vars = 'cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m';
  const base = { latitude: LAT, longitude: LON, timeformat: 'unixtime', hourly: vars, past_hours: 0 };
  const out = {};
  for (const [nombre, id, n, prueba, tercero] of [['AROME HD', 'meteofrance_arome_france_hd', 72, 'PREV_NUB_HD', false], ['ECMWF IFS', 'ecmwf_ifs025', 96, 'PREV_NUB_IFS', true]]) {
    const d = await pedir(`Nubes ${nombre}`, `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...base, models: id, forecast_hours: n })}`, prueba);
    if (!d) continue;
    const h = d.hourly;
    h.time.forEach((t, i) => {
      if (esTercero(t) !== tercero) return;   // cada día, de un solo modelo
      const [b, m, a, hr] = [h.cloud_cover_low[i], h.cloud_cover_mid[i], h.cloud_cover_high[i], h.relative_humidity_2m[i]];
      if (b === null || m === null || a === null) return;   // más allá de donde llega
      out[t] = { baja: Math.round(b), media: Math.round(m), alta: Math.round(a), niebla: b >= 80 && (hr ?? 0) >= 97 ? 1 : 0, m: tercero ? 'ecmwf' : 'hd' };
    });
  }
  console.log(`Nubes: ${Object.values(out).filter(x => x.m === 'hd').length} h de AROME HD y ${Object.values(out).filter(x => x.m === 'ecmwf').length} h de ECMWF IFS (el tercer día)`);
  return out;
}

/* El cielo de un día (o de lo que queda de él): icono y texto. De día (8 a 19 h) si quedan horas; si no, lo que queda.
 * Manda, por este orden: tormenta probable, nieve (la mitad de escenarios pasa de 1 cm), lluvia (60 % de escenarios
 * con 1 mm o más; del 30 %, «posible lluvia»), niebla (la mitad de las horas) y, si no, las nubes. */
// nocheF: para una franja de 6 h (no un día): true la madrugada y la noche (iconos de luna), false la mañana y la tarde
function cieloDelDia(D, nub, ens, tormenta, viento, nocheF) {   // tormenta: 0 no se esperan, 1 posibles, 2 probables; viento: nivel 0-3
  const ts = D.franjas.flat().map(h => h.ts);
  const dia = nocheF === undefined ? ts.filter(t => { const hr = horaDe(t * 1000); return hr >= 8 && hr <= 19; }) : (nocheF ? [] : ts);
  const hs = (dia.length ? dia : ts).map(t => nub[t]).filter(Boolean);
  const noche = !dia.length;
  const pocas = hs.length < Math.min(6, (dia.length ? dia : ts).length);   // el modelo no cubre bastante del día
  // Lo que tapa el sol: nubes bajas y medias (capas que se solapan al azar). Las altas no cuentan: suelen ser cirros
  // que dejan el día soleado (10/12/2026: cirros al 100 % en el modelo, día de sol en Hacinas). Solo se nombran.
  const tot = hs.map(x => 100 - (100 - x.baja) * (100 - x.media) / 100);
  const media = tot.reduce((s, x) => s + x, 0) / tot.length;
  const altas = hs.reduce((s, x) => s + x.alta, 0) / (hs.length || 1);
  const niebla = hs.filter(x => x.niebla).length, nieblaMan = ts.filter(t => { const hr = horaDe(t * 1000); return hr >= 5 && hr <= 11 && nub[t]?.niebla; }).length;
  // Si el AROME HD no llega al final del día, se dice hasta qué hora es (las precipitaciones, del ensemble, sí llegan)
  const cubiertas = (dia.length ? dia : ts).filter(t => nub[t]);
  // (va aparte, «hasta»: pegado al texto, «Niebla (hasta las 14 h)» parecía que la niebla se iba a las 14 h)
  const hasta = cubiertas.length < (dia.length ? dia : ts).length && cubiertas.length ? horaDe(Math.max(...cubiertas) * 1000) + 1 : null;
  const modelo = hs[0]?.m === 'ecmwf' ? 'europeo' : 'AROME HD';
  const c = (icono, txt, conHasta = true) => ({ icono, txt, modelo, hasta: conHasta ? hasta : null, nubes: pocas ? null : Math.round(media), altas: pocas ? null : Math.round(altas), niebla_h: niebla });
  // Por orden: tormenta probable, nevada, nieve, tormenta posible, lluvia y nieve, lluvia (abundante), posible nieve,
  // posible lluvia; después, niebla y nubes (con viento fuerte, el icono del viento). Las probabilidades, del ensemble.
  const e = ens || {}, nv = e.p_nv || {}, ll = e.p_ll || {};
  if (tormenta >= 2) return c('tormenta', 'Tormentas', false);
  if (nv[5] >= 50) return c('nieve_fuerte', 'Nevada', false);
  if (nv[1] >= 50) return c('nieve', 'Nieve', false);
  // Posibles (el sondeo o los rayos, no los dos): manda sobre la lluvia y el sol; el tercer día solo puede ser esto
  if (tormenta === 1) return c(noche ? 'tormenta' : 'tormenta_posible', 'Posibles tormentas', false);
  // Nieve, poco probable que cuaje (siempre en probabilidades): es probable que nieve (50 %) y poco que cuaje más de 1 cm (menos del 20 %)
  if (e.p_nieva >= 50 && (nv[1] ?? 0) < 20) return c('aguanieve', 'Nieve, poco probable que cuaje', false);
  if (ll[10] >= 50) return c('lluvia_fuerte', 'Lluvia abundante', false);
  if (e.p_lluvia >= 60) return c('lluvia', 'Lluvia', false);
  if (nv[1] >= 20) return c('nieve_posible', 'Posible nieve', false);
  if (pocas) return null;
  if (e.p_lluvia >= 30) return c(noche ? 'nube' : 'chubasco', 'Posible lluvia');
  if (niebla >= hs.length / 2) return c('niebla', 'Niebla');   // solo las barras, haya o no nubes por encima
  if (viento >= 2) {   // rachas de 70 km/h o más: el viento manda sobre el cielo
    const media2 = hs.reduce((s, x) => s + 100 - (100 - x.baja) * (100 - x.media) / 100, 0) / hs.length;
    return c('viento', 'Viento fuerte' + (media2 < 20 ? ', despejado' : media2 < 50 ? ', poco nuboso' : media2 < 80 ? ', nuboso' : ', cubierto'));
  }
  const nb = nieblaMan >= 3 ? ', nieblas por la mañana' : '';
  // Sin nubes bajas (fuera de las horas de niebla, que ya van en «nieblas por la mañana») el sol se ve, más o menos
  // velado: con nubes medias, más tapado; con solo altas, un velo fino (decidido el 10/12/2026)
  const sinNiebla = hs.filter(x => !x.niebla);
  const prom = k => sinNiebla.reduce((s, x) => s + x[k], 0) / (sinNiebla.length || 1);
  if (sinNiebla.length && prom('baja') < 20) {
    if (prom('media') >= 40) return c(noche ? 'luna_nube' : 'sol_velo2', (noche ? 'Nubes medias' : 'Sol velado por nubes medias') + nb);
    if (altas >= 40) return c(noche ? 'luna' : 'sol_velo', (noche ? 'Despejado, con nubes altas' : 'Sol con nubes altas') + nb);
    return c(noche ? 'luna' : 'sol', 'Despejado' + nb);
  }
  if (media < 20) return c(noche ? 'luna' : 'sol', 'Despejado' + nb);
  if (media < 50) return c(noche ? 'luna_nube' : 'sol_nube', 'Poco nuboso' + nb);
  if (media < 80) return c('nube', 'Nuboso' + nb);
  return c('cubierto', 'Cubierto' + nb);
}

/* Rayos previstos en Hacinas, en la hora que empieza en t: {t (s): tramo 1-11}. */
async function rayos() {
  try {
    const ind = await bajar(`${HRAYOS}/indice.json`);
    const b = JSON.parse(zlib.gunzipSync(await bajar(`${HRAYOS}/rayos.bin`, true)).toString('utf8'));
    if (b.pasada !== ind.pasada) throw new Error('a medio actualizar');
    const R = b.rejilla, q = Math.round((LAT - R.lat0) / R.paso) * R.cols + Math.round((LON - R.lon0) / R.paso), out = {};
    b.h1.t.forEach((t, i) => {
      const r = b.h1.r[i] || [];
      for (let j = 0; j < r.length; j += 3) if (q >= r[j] && q < r[j] + r[j + 1]) out[t - 3600] = r[j + 2];
    });
    return { pasada: ind.pasada, h: out, hasta: Math.max(...b.h1.t) - 3600 };   // la última hora (empieza en) que cubre
  } catch (e) { console.log(`Rayos previstos: ${e.message}`); return { pasada: null, h: {}, hasta: null }; }
}

const nivTormenta = (n, k) => Math.max(n >= 3 ? 3 : n, k >= 6 ? 3 : k >= 3 ? 2 : k >= 1 ? 1 : 0);
const nivRacha = v => (v >= 90 ? 3 : v >= 70 ? 2 : v >= 50 ? 1 : 0);
const nivHelada = v => (v <= -6 ? 3 : v <= -3 ? 2 : v <= 0 ? 1 : 0);
const nivNieve = (cm, fria) => (cm >= 5 ? 3 : cm >= 1 ? 2 : cm > 0 || fria ? 1 : 0);

function resumen(hs) {
  if (!hs.length) return { vacia: true };
  const precip = hs.filter(h => h.lluvia >= 0.2), cotas = precip.map(h => h.cotaEf).filter(v => v !== null);
  const cm = hs.reduce((s, h) => s + h.nieve, 0), tmin = Math.min(...hs.map(h => h.t)), racha = Math.max(...hs.map(h => h.racha));
  const tn = Math.max(...hs.map(h => h.tormenta)), rk = Math.max(...hs.map(h => h.rayos));
  const fuerte = hs.reduce((a, h) => (h.racha > a.racha ? h : a), hs[0]);   // la hora de la racha más fuerte
  return {
    modelo: [...new Set(hs.map(h => h.modelo))].join('+'),
    tormenta: nivTormenta(tn, rk), sondeo: tn, rayos: rk, cape: Math.max(...hs.map(h => h.cape)),
    nieve: nivNieve(cm, precip.some(h => h.cotaEf !== null && h.cotaEf <= ALTITUD + 300)), nieve_cm: r1(cm),
    cota: cotas.length ? Math.round(Math.min(...cotas) / 50) * 50 : null,
    lluvia: r1(hs.reduce((s, h) => s + h.lluvia, 0)),
    helada: nivHelada(tmin), tmin: r1(tmin), tmax: r1(Math.max(...hs.map(h => h.t))),
    racha: Math.round(racha), viento: nivRacha(racha),
    // Viento medio de esas horas y de dónde sopla (media de vectores; null si cambia tanto que no hay una dirección clara)
    ...(vs => {
      if (!vs.length) return { viento_medio: null, viento_dir: null };
      let a = 0, b = 0;
      for (const h of vs) if (h.vdir != null) { a += h.vmed * Math.sin(h.vdir * Math.PI / 180); b += h.vmed * Math.cos(h.vdir * Math.PI / 180); }
      const vm = vs.reduce((s2, h) => s2 + h.vmed, 0) / vs.length, acuerdo = vm ? Math.hypot(a, b) / vs.length / vm : 0;
      return { viento_medio: Math.round(vm), viento_dir: acuerdo >= 0.5 ? (Math.round(Math.atan2(a, b) * 180 / Math.PI) + 360) % 360 : null };
    })(hs.filter(h => h.vmed != null)),
    // Rachas del AROME HD si cubre todas las horas (hoy y mañana); si no, las pone el ensemble (conEnsemble)
    racha_hd: hs.every(h => h.rhd), racha_dir: fuerte.rdir ?? null,
  };
}

/* ¿Toca rehacerla? Si la publicada tiene menos de ~3 h, no (así no se baja sondeo.js ni se gasta cupo cada 10 min). */
async function toca() {
  const antes = await bajar(PUBLICADO).catch(() => null);
  if (antes && Date.now() - Date.parse(antes.generado) < CADA) { console.log(`Previsión de Hacinas: la publicada es de ${antes.generado}; todavía no toca`); return false; }
  return true;
}

async function main() {
  const ahora = Date.now();
  const ctx = vm.createContext({ console, window: { devicePixelRatio: 1 } });
  vm.runInContext(`${fs.readFileSync(SONDEO, 'utf8')}\n;globalThis.Sondeo = Sondeo;`, ctx);
  const S = ctx.Sondeo;
  const [ar, ap] = [await horas(S, MODELOS[0]), await horas(S, MODELOS[1])], ry = await rayos();
  const tc = await temperaturas(), ens = await ensemble(S), nub = await nubes();
  const desde = Math.floor(ahora / H) * 3600;
  const todas = [...new Set([...Object.keys(ar), ...Object.keys(ap)].map(Number))].filter(t => t >= desde).sort((a, z) => a - z);
  if (todas.length < 24) throw new Error('ni AROME ni ARPEGE: no se publica');
  const dias = new Map();
  for (const t of todas) {
    const x = { ...(esTercero(t) ? ap[t] : (ar[t] || ap[t])) }, ms = t * 1000, d = dia(ms), hr = horaDe(ms);
    if (!x.modelo) continue;   // el tercer día sin ARPEGE: esa hora no sale
    if (tc.h[t]) { x.t = tc.h[t].t; x.tcrudo = tc.h[t].crudo; x.tfuente = tc.h[t].modelo; }   // temperatura: AROME HD / ECMWF IFS corregidos
    if (tc.racha[t]) { x.racha = tc.racha[t].r; x.rdir = tc.racha[t].dir; x.rhd = true; }       // racha: AROME HD hoy y mañana
    if (tc.viento[t]) { x.vmed = tc.viento[t].v; x.vdir = tc.viento[t].dir; }                     // viento medio
    if (!dias.has(d)) dias.set(d, { fecha: d, franjas: [[], [], [], []] });
    dias.get(d).franjas[Math.floor(hr / 6)].push({ ...x, hr, ts: t, rayos: ry.h[t] || 0 });
  }
  const salida = {
    sitio: 'Hacinas', altitud: ALTITUD, generado: new Date(ahora).toISOString(), rayos: ry.pasada,
    rayos_hasta: ry.hasta ? new Date(ry.hasta * 1000).toISOString() : null,
    fuentes: 'AROME, AROME HD y ARPEGE de Météo-France y ECMWF (IFS y ensemble) por Open-Meteo (CC BY 4.0); rayos previstos del HARMONIE-AROME, © AEMET',
    correccion: { desde: CORR.desde, hasta: CORR.hasta },
    dias: [...dias.values()].slice(0, DIAS).map(D => {
      const hs = D.franjas.flat();
      const crudos = hs.map(h => h.tcrudo).filter(v => v !== undefined), c = tc.clase[D.fecha] || {};
      const temp = { fuente: [...new Set(hs.map(h => h.tfuente).filter(Boolean))].join('+'), noche: c.noche?.tipo ?? null, dia: c.dia?.tipo ?? null,
        tmin_modelo: crudos.length ? r1(Math.min(...crudos)) : null, tmax_modelo: crudos.length ? r1(Math.max(...crudos)) : null };
      const e = f => (ens && f.length ? ens(f.map(h => h.ts)) : null);
      const r = conEnsemble(resumen(hs), e(hs));
      // Hoy, la mínima y la máxima son las previstas para el día entero (desde las 0 h), no las de lo que queda:
      // a media mañana no puede pasar a ser mínima la temperatura de ahora
      const entero = D.fecha === dia(ahora) ? Object.entries(tc.h).filter(([t]) => dia(t * 1000) === D.fecha).map(([, x]) => x) : [];
      if (entero.length > hs.length) {
        r.tmin = r1(Math.min(...entero.map(x => x.t))); r.tmax = r1(Math.max(...entero.map(x => x.t))); r.helada = nivHelada(r.tmin);
        temp.tmin_modelo = r1(Math.min(...entero.map(x => x.crudo))); temp.tmax_modelo = r1(Math.max(...entero.map(x => x.crudo)));
        temp.entero = true;
      }
      const tor = x => (x.sondeo >= 1 ? 1 : 0) + (x.rayos > 0 ? 1 : 0);
      // Hora (de España) en que empieza a llover o nevar, si empieza ya avanzado el periodo (2 h o más después de su
      // comienzo): «desde las 20 h, aprox.», para que no se lea «lluvia» en todo el día
      const empieza = f => {
        const ini = ens && f.length && ens.inicio ? ens.inicio(f.map(h => h.ts)) : null;
        if (!ini) return null;
        const hr = horaDe(ini.t * 1000);
        return hr - Math.min(...f.map(h => h.hr)) >= 2 ? { hora: hr, nieve: ini.nieve } : null;
      };
      return { fecha: D.fecha, desde: Math.min(...hs.map(h => h.hr)), ...r, temp,
        cielo: cieloDelDia(D, nub, r.ens, tor(r), r.viento), empieza: empieza(hs),
        // El cielo por la mañana (8 a 14 h) y por la tarde (14 a 20 h), para la cabecera de la tabla; hoy, solo lo que
        // queda (si quedan 2 horas o más de esa mitad)
        mitades: [[8, 14, 'Mañana'], [14, 20, 'Tarde']].map(([de, a, nombre]) => {
          const f = hs.filter(h => h.hr >= de && h.hr < a);
          if (f.length < 2) return null;
          const rf = conEnsemble(resumen(f), e(f)), ci = cieloDelDia({ franjas: [f] }, nub, rf.ens, tor(rf), rf.viento, false);
          return ci ? { de, a, nombre, ...ci, txt: ci.txt.replace(', nieblas por la mañana', de === 8 ? ', nieblas' : '') } : null;
        }).filter(Boolean),
        franjas: D.franjas.map((f, k) => {
          const rf = conEnsemble(resumen(f), e(f));
          return { de: k * 6, a: k * 6 + 6, ...rf,
            cielo: f.length ? cieloDelDia({ franjas: [f] }, nub, rf.ens, tor(rf), rf.viento, k === 0 || k === 3) : null,
            empieza: empieza(f) };
        }) };
    }),
    ensemble: ens ? 'ECMWF ENS (lluvia, nieve y rachas)' : null,
    // Hora a hora (la línea de debajo de la tabla): [t, temperatura corregida, tormenta 0-2 (sondeo y rayos de esa hora),
    // tramo de rayos de AEMET, racha (km/h), dirección de la racha (o null)]. Hoy y mañana, rachas del AROME HD; el
    // tercer día, la mediana del ensemble.
    horas: [...dias.values()].slice(0, DIAS).flatMap(D => D.franjas.flat()).map(h => {
      const er = !h.rhd && ens && ens.racha ? ens.racha(h.ts) : null;
      return [h.ts, r1(h.t), (h.tormenta >= 1 ? 1 : 0) + (h.rayos > 0 ? 1 : 0), h.rayos,
        Math.round(er ? er.r : h.racha), er ? er.racha_dir ?? null : h.rdir ?? null];
    }),
    // Cada 3 horas: el icono del cielo y la probabilidad (% de escenarios del europeo) de que llueva o nieve en ese
    // rato (0,2 mm o más), de que cuaje, y la lluvia normal y alta (mm)
    bloques: [...dias.values()].slice(0, DIAS).flatMap(D => {
      const hs = D.franjas.flat(), grupos = new Map();
      hs.forEach(h => { const k = Math.floor(h.hr / 3); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(h); });
      return [...grupos.entries()].map(([k, f]) => {
        const e = ens ? ens(f.map(h => h.ts), 0.2) : null;
        const rf = conEnsemble(resumen(f), e);
        const ci = cieloDelDia({ franjas: [f] }, nub, rf.ens, (rf.sondeo >= 1 ? 1 : 0) + (rf.rayos > 0 ? 1 : 0), rf.viento, k * 3 + 1.5 < 8 || k * 3 + 1.5 >= 19);
        return { t: Math.min(...f.map(h => h.ts)), de: k * 3, icono: ci ? ci.icono : null, txt: ci ? ci.txt : null,
          ...(e ? { p_lluvia: e.p_lluvia, p_nieva: e.p_nieva, p_cuaja: e.p_cuaja, ll50: e.lluvia_p50, ll90: e.lluvia_p90,
            iso_media: e.iso_media, iso_min: e.iso_min, iso_max: e.iso_max, iso_n: e.iso_n, inv_n: e.inv_n, inv_media: e.inv_media, eng_n: e.eng_n } : {}) };
      });
    }),
    // Nubosidad hora a hora (desde ahora, 4 días): [t, baja, media, alta, niebla, 1 si es del ECMWF IFS]
    nubes: Object.entries(nub).map(([t, x]) => [Number(t), x.baja, x.media, x.alta, x.niebla, x.m === 'ecmwf' ? 1 : 0]).filter(([t]) => t >= desde).sort((a, z) => a[0] - z[0]),
  };
  fs.mkdirSync(SALIDA, { recursive: true });
  fs.writeFileSync(`${SALIDA}/hacinas.json`, JSON.stringify(salida));
  console.log(`Previsión de Hacinas: ${salida.dias.map(d => `${d.fecha} T${d.tormenta} N${d.nieve} H${d.helada} R${d.viento} `
    + `mín ${d.tmin} (modelo ${d.temp.tmin_modelo}, ${d.temp.noche}) máx ${d.tmax} (modelo ${d.temp.tmax_modelo}, ${d.temp.dia}) ${d.cielo?.txt}`).join(' · ')}`);
}

(process.argv[2] === '--toca' ? toca().then(si => { process.exitCode = si ? 0 : 1; }) : main()).catch(e => { console.log(`Previsión de Hacinas: ${e.message}`); process.exitCode = 1; });
