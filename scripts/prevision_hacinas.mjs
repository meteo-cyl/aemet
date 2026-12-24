/* Previsión automática de Hacinas para Meteohacinas (/prediccion y la cajita de «Datos actuales»): riesgo de tormenta, de
 * nieve (con la cota de nieve eficiente, donde cuaja), helada y rachas, por franjas de 6 h, de hoy a 4 días.
 *
 * Cada día, de un solo modelo, menos las nubes (decisión del 10/12/2026: nada de mezclar dos modelos dentro del mismo día). Hoy y
 * mañana, los de alta resolución; el tercer día (TERCERO), entero, los de escala mayor.
 *   - Sondeo: AROME 2,5 km hoy y mañana; ARPEGE el tercer día. De Météo-France por Open-Meteo, con niveles de presión: cada hora,
 *     el sondeo previsto se analiza con el js/sondeo.js del visor (el mismo «tipo de peligro» que los avisos por
 *     Telegram y la cota de nieve del termómetro húmedo).
 *   - Rayos previstos del HARMONIE-AROME de AEMET (rama «hrayos» de este repositorio).
 *   - Temperatura: el europeo determinista (ECMWF IFS), corregido (sin pasarse: CORRIGE) con
 *     config/correccion_hacinas.json según la noche o el día que se espera (nubes y viento del ECMWF IFS): noches
 *     despejadas y en calma, bastante más frías de lo que da el modelo (inversión); noches cubiertas, sin tocar;
 *     máximas, algo más altas casi siempre: cuanto más viento (sobre todo del sur) y más nubes, menos. Todo eso sale
 *     de scripts/calibrar_hacinas.py.
 *   - Nubosidad (bajas, medias, altas): la media de cuatro modelos (nubes(); decidido el 12/12/2026). Niebla, solo si su
 *     porcentaje llega al 25 %. Con ella, las probabilidades de lluvia y nieve y la tormenta, un icono y un texto por
 *     día («cielo»).
 *   - Rachas y su dirección: el ensemble del ECMWF (lo normal y lo alto de los 51 escenarios).
 * Reparto suyo (13/12/2026): niebla, el europeo (50 %), AROME HD y HARMONIE (25 % cada uno); rayos, HARMONIE; tormentas, AROME y ARPEGE; cielo, media de cinco; lo demás, europeo.
 *   - Lluvia, nieve y rachas con el ensemble del ECMWF (51 escenarios): cuántos dan nieve que cuaja en Hacinas (con la
 *     cota eficiente de cada escenario), lo normal y lo alto de lluvia, nieve y rachas. Solo 3 días: corto plazo.
 *
 * Escala propia (0 nada, 1 bajo, 2 moderado, 3 alto), distinta de los avisos de AEMET:
 *   tormenta  1 TSTM, 2 MRGL, 3 SLGT o más (sondeo.js); los rayos previstos suben al menos a 1 (desde el tramo 1 de
 *             11), 2 (desde el 3) o 3 (desde el 6). Además va «sondeo» (0-5: nada, TSTM, MRGL, SLGT, ENH, MDT, la escala
 *             del SPC que da sondeo.js) y «rayos» (tramo 0-11 del HARMONIE), para enseñarlos por separado.
 *             El TSTM del sondeo es «Posibles tormentas» todo el año, dé o no rayos el HARMONIE (lo pidió él, 19/12/2026:
 *             ese día hubo rayos en Burgos y en Soria con TSTM y el HARMONIE sin rayos). Del 17 al 19/12/2026, de
 *             noviembre a febrero el TSTM se tomaba por chubascos; quitado.
 *   nieve     con el ensemble (cm de nieve nueva que cuaja en Hacinas, con S.nieveEnSuelo del visor): 3 si P(≥5 cm) ≥ 30 %
 *             o P(≥10 cm) ≥ 10 %; 2 si P(≥1 cm) ≥ 30 % o P(≥5 cm) ≥ 10 %; 1 si P(≥1 cm) ≥ 10 % o el 10 % de escenarios dan algo que cuaja. Sin ensemble, con el determinista: 1 si precipita con la cota eficiente a menos de
 *             300 m sobre Hacinas o cae algo de nieve; 2 desde 1 cm; 3 desde 5 cm
 *   helada    1 mínima de 0 °C o menos, 2 de −3 °C o menos, 3 de −6 °C o menos
 *   rachas    1 desde 50 km/h, 2 desde 70, 3 desde 90 (la racha normal del ensemble; la alta, un nivel menos)
 *
 * Se rehace cuando sale una pasada nueva del europeo (4 al día), en cuanto está también la del HARMONIE que le toca, y
 * tras la medianoche (toca), y se publica en la rama «hacinas»
 * (hacinas.json, sin historial). Meteohacinas lo lee de ahí: no gasta cupo de Open-Meteo por visita.
 *
 * Uso:  node scripts/prevision_hacinas.mjs --toca                         sale bien (0) si toca rehacerla, si no 1
 *       node scripts/prevision_hacinas.mjs <sondeo.js> <carpeta de salida>  la hace y deja <carpeta>/hacinas.json
 * Para probar sin gastar cupo: PREV_AROME, PREV_ARPEGE, PREV_IFS, PREV_IFS9, PREV_ENS y PREV_NUB con ficheros
 * de respuesta de Open-Meteo.
 */
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';

const [, , SONDEO, SALIDA] = process.argv;
const PUBLICADO = process.env.PREV_PUBLICADO || 'https://raw.githubusercontent.com/meteo-cyl/aemet/hacinas/hacinas.json';
const HRAYOS = process.env.PREV_HRAYOS || 'https://raw.githubusercontent.com/meteo-cyl/aemet/hrayos/datos/hrayos';
const LAT = 41.98514, LON = -3.28709, ALTITUD = 1000;   // la estación de Hacinas
const MAXIMO = 8 * 3600e3;    // sin noticias del europeo (o si no se puede mirar), se rehace igualmente: la web la quita a las 12 h
const ESPERA = 2.5 * 3600e3;  // lo que se espera al HARMONIE desde que sale el europeo (llega ~1 h después; si falla, se repite a las 2 h)
const META_EUROPEO = process.env.PREV_META || 'https://api.open-meteo.com/data/ecmwf_ifs025/static/meta.json';
// El último ensemble que llegó, guardado junto a hacinas.json: si un día no llega el nuevo, se rehace con este (lo pidió él,
// 18/12/2026), con su pasada, y en cuanto llegue uno nuevo se rehace otra vez (toca() ve que ensemble_pasada es vieja)
const ENS_GUARDADO = process.env.PREV_ENS_GUARDADO || 'https://raw.githubusercontent.com/meteo-cyl/aemet/hacinas/ensemble.json.gz';
const ENS_GUARDADO_MAX = 36 * 3600e3;   // más viejo, ya no cubre los días que se enseñan
let ensCrudo = null;   // {pasada, d}: el ensemble con el que se ha hecho, para guardarlo con la predicción
// El ensemble llega unas horas después que la determinista de la misma pasada: también rehace la predicción (16/12/2026)
const META_ENS = process.env.PREV_META_ENS || 'https://ensemble-api.open-meteo.com/data/ecmwf_ifs025_ensemble/static/meta.json';
const AGUANTA = 9 * 3600e3;   // si falta la temperatura de un modelo, se deja la publicada mientras no pase de 9 h
const VERSION = 52;
const LLUVIA_ABUNDANTE = 15;   // l/m², mediana del ensemble (ver cieloDelDia)        // subirla cuando cambie el cálculo: así se rehace en el siguiente pase, sin esperar a un europeo nuevo
const VERSION_TEMP = 49;   // la primera VERSION con el cálculo de temperatura de ahora: ponerla igual a VERSION solo si cambia ese cálculo
const TZ = 'Europe/Madrid', H = 3600e3, DIAS = 4;
const TODOS = [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100];
const SUPERFICIE = ['temperature_2m', 'dew_point_2m', 'relative_humidity_2m', 'precipitation', 'snowfall', 'wind_speed_10m',
  'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl', 'surface_pressure', 'cape'];
const CORR = JSON.parse(fs.readFileSync(new URL('../config/correccion_hacinas.json', import.meta.url), 'utf8'));

/* La nieve, solo con los escenarios del europeo: cada uno, con su temperatura a 2 m y su precipitación (lo pidió él,
 * 22/12/2026: «usar ensembles para todo»). Pasos:
 *   1. tEscenario: mientras precipita, la temperatura del escenario tal cual; en seco, con la corrección de la estación.
 *   2. aguaNieve: qué parte de lo que cae es nieve, por el termómetro húmedo de esa temperatura (no por el reparto del
 *      europeo, que el 22/12/2026 daba como nieve el 29 % con 43 de 51 escenarios a −1 °C o menos).
 *   3. Lo que cuaja y las cotas, con el visor (parteCuaja, nieveEnSuelo, cotasNieve), como siempre.
 *   4. DUDA: la temperatura prevista falla ~1 °C y los escenarios se parecen demasiado entre sí: las probabilidades de nieve
 *      se cuentan con cada escenario un poco más frío y un poco más templado.
 * Del 21 al 22/12/2026 (v46-48) la temperatura iba a medias con la que sale de bajar desde los 850 hPa a 0,6 °C/100 m, si la
 * T850 era menor de +1. Quitado: con 226 días de nov-abr de 2024-2026 con precipitación prevista la víspera, 20 con nieve
 * anotada, acierta lo mismo sin él (18 de 20; falsas, 28 en vez de 26; Brier 0,067 en vez de 0,069). Sin la DUDA, 15 de 20.
 * Tampoco hay corrección de frente cálido: cuando se ve venir (T850 +1 °C en 6 h y gradiente previsto de menos de
 * 0,5 °C/100 m; 57 h) el europeo ya va 1,1 °C frío. Ni AROME ni tope con la T850 (el de +1,8 lo quitó él el 21/12). */
const DUDA = [-1.55, -1, -0.67, -0.39, -0.13, 0.13, 0.39, 0.67, 1, 1.55];   // °C: diez partes iguales de una campana de 1 °C
// Litros que caen como nieve: todo con el húmedo a 0,5 °C o menos, nada desde 1,5
const aguaNieve = (pr, tw) => (tw === null ? 0 : pr * Math.max(0, Math.min(1, 1.5 - tw)));
const CM = 0.7;   // cm de nieve por litro, como los da Open-Meteo (nieveEnSuelo los pasa otra vez a litros)
/* La corrección del europeo (°C) en cada hora, con su tabla, para los escenarios y su determinista: Map t (s) → °C. La
 * rellena temperaturas(). Solo en las horas secas del escenario (cuenta para lo que se funde); si precipita, su temperatura tal cual. */
const corrEu = new Map();
const tEscenario = (t2, t, pr) => (t2 === null || t2 === undefined || pr >= 0.1 ? t2 : t2 + (corrEu.get(t) ?? 0));
const CNIEBLA = JSON.parse(fs.readFileSync(new URL('../config/niebla_hacinas.json', import.meta.url), 'utf8'));
const ENS_NIV = [1000, 925, 850, 700, 600, 500];
const MODELOS = [['AROME', 'meteofrance_arome_france', 60, 'PREV_AROME'], ['ARPEGE', 'meteofrance_arpege_europe', 102, 'PREV_ARPEGE']];

const dia = ms => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const horaDe = ms => Number(new Intl.DateTimeFormat('es-ES', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(ms));
// El tercer día (fecha AAAA-MM-DD, hora de España): desde él, los modelos de escala mayor, el día entero
const TERCERO = dia(Date.now() + 2 * 24 * 3600e3);
const esTercero = t => dia(t * 1000) >= TERCERO;
const r1 = x => Math.round(x * 10) / 10;

/* Hasta 3 intentos: el 13/12/2026 a las 0:20 falló un momento la descarga de la temperatura y salió sin corregir. */
// Open-Meteo frena a veces las máquinas de GitHub, que comparten muchos (HTTP 429, «demasiadas peticiones»): el 21/12/2026
// a las 14:20 no llegó casi nada y se quedó la predicción anterior. A la primera vez se espera un minuto entero (su límite
// más corto es por minuto) y se repite; si después sigue diciendo 429, ya no se espera más (el paso tiene 3 minutos)
let pausa429 = 0;   // 0: no ha hecho falta; 1: ya se esperó
async function bajar(url, binario = false) {
  for (let k = 1; ; k++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'visor-meteo-cyl (proyecto personal sin animo de lucro)' }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} (${url.split('?')[0]})`), { status: r.status });
      return binario ? Buffer.from(await r.arrayBuffer()) : await r.json();
    } catch (e) {
      if (e.status === 429) {
        if (pausa429) throw e;
        pausa429 = 1;
        console.log(`${e.message}: se espera un minuto y se repite`);
        await new Promise(f => setTimeout(f, 61000));
        k--;
        continue;
      }
      if (k === 3) throw e;
      await new Promise(f => setTimeout(f, k * 4000));
    }
  }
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
    const nt = ind ? ind.peligro.n : 0;   // TSTM, también en invierno: posibles tormentas (19/12/2026)
    out[t] = {
      modelo: nombre, t: h.temperature_2m[i], lluvia: h.precipitation[i] ?? 0, nieve: h.snowfall[i] ?? 0, racha: h.wind_gusts_10m[i] ?? 0,
      tormenta: nt, cape: ind ? Math.round(ind.mu.cape || 0) : 0,
      cotaEf: ind && ind.cotaEficiente !== null ? Math.round(d.elevation + ind.cotaEficiente) : null,   // la del perfil del sondeo
      presion: h.pressure_msl[i] ?? null, capa: capaBaja(h, i, d.elevation),
    };
  });
  console.log(`${nombre}: ${Object.keys(out).length} horas`);
  return out;
}

/* La temperatura más alta del aire entre 150 y 1.200 m por encima del suelo (para ver si hay inversión), o null. */
function capaBaja(h, i, suelo) {
  const ts = TODOS.filter(p => { const z = h[`geopotential_height_${p}hPa`]?.[i]; return z != null && z >= suelo + 150 && z <= suelo + 1200; })
    .map(p => h[`temperature_${p}hPa`]?.[i]).filter(v => v != null);
  return ts.length ? Math.max(...ts) : null;
}

/* Lo que necesita el resumen escrito (classes/PrevisionResumen.php de la web) y no está en la tabla, de las horas que
 * quedan del día:
 *   presion  la media, al nivel del mar (hPa)
 *   inv      inversión térmica al amanecer (4 a 9 h): cuántos grados más hace arriba que en Hacinas, si pasa de 3 °C en
 *            3 horas o más; inv_dia, si de 12 a 16 h sigue habiendo 1 °C o más (no se rompe)
 *   niebla_m, niebla_t  horas de niebla de 5 a 13 h y de 13 a 20 h; gris_t, si la tarde sigue tapada (80 % o más) */
function ambiente(hs, nub) {
  const inv = h => (h.capa === null || h.capa === undefined ? -99 : h.capa - h.t);
  const alba = hs.filter(h => h.hr >= 4 && h.hr <= 9 && inv(h) >= 3), tarde = hs.filter(h => h.hr >= 12 && h.hr <= 16);
  const ps = hs.map(h => h.presion).filter(v => v != null);
  const niebla = (de, a) => hs.filter(h => h.hr >= de && h.hr < a && nub[h.ts]?.niebla).length;
  const nt = hs.filter(h => h.hr >= 13 && h.hr < 18).map(h => nub[h.ts]).filter(Boolean).map(x => x.tapa);
  return { presion: ps.length ? Math.round(ps.reduce((s, x) => s + x, 0) / ps.length) : null,
    inv: alba.length >= 3 ? r1(Math.max(...alba.map(inv))) : 0, inv_dia: alba.length >= 3 && tarde.filter(h => inv(h) >= 1).length >= 3,
    niebla_m: niebla(5, 13), niebla_t: niebla(13, 20), gris_t: nt.length >= 3 && nt.reduce((s, x) => s + x, 0) / nt.length >= 80 };
}

/* Respuesta de Open-Meteo (o el fichero de prueba de la variable de entorno), o null si falla. */
async function pedir(nombre, url, prueba) {
  try { return process.env[prueba] ? JSON.parse(fs.readFileSync(process.env[prueba], 'utf8')) : await bajar(url); }
  catch (e) { console.log(`${nombre}: ${e.message}`); return null; }
}

/* Temperatura hora a hora corregida: {t (s): {t, modelo}} y, por fecha, el tipo de noche y de día y la corrección.
 * La temperatura es la del europeo (ECMWF IFS) todos los días (él, 21/12/2026).
 * Con 1.025 días (previsión de la víspera) acierta igual: error de la mínima, 1,4 °C los dos; de la máxima, 0,9 los dos.
 * Se corrige «sin pasarse», con tres cuartas partes de la tabla (CORRIGE): 1,5 y 1,0 °C; sin corregir serían 2,3 y 1,8.
 * Las nubes y el viento que eligen la corrección, también del europeo (con ellos se hizo la tabla). */
const CORRIGE = 0.75;
/* Máxima de verano (1 de junio a 22 de septiembre). La regla es suya, de experiencia (21/12/2026): «con una ISO 20, 29 y pico;
 * con una 25, 34; con una 31, 40», o sea, la T850 de 14 a 17 h más 9,3 °C. Con 276 días de jun-ago de 2024-2026 sale
 * 1,01·T850 + 9,1. La máxima es la media entre la del europeo, con su corrección entera (sin CORRIGE ni apagarla con nubes:
 * se quedaba 0,6 °C corta, y 2,1 con más del 70 % de nubes), y la de la regla; y nunca fuera de T850 + min … T850 + max («42 °C
 * con una ISO 30 o 32 con una ISO 20 no se puede dar»; el 95 % de los días reales no pasa de +11,1). */
const VERANO = { suma: 9.3, peso: 0.5, min: 7, max: 11 };
const esVerano = d => d.slice(5) >= '06-01' && d.slice(5) <= '09-22';   // d: AAAA-MM-DD
const maximaVerano = (m, t850) => Math.max(t850 + VERANO.min, Math.min(t850 + VERANO.max, m + VERANO.peso * (t850 + VERANO.suma - m)));
// Con nubes altas, la corrección de la mínima un poco rebajada (un 10 % con todo el cielo de cirros): lo pidió él, 14/12/2026.
// No subirla: en 78 noches rasas con altas la mínima prevista ya se queda 1,0 °C por encima de la real sin rebajar (1,4 con un 20 %).
const REBAJA_ALTAS = 0.1;
const epoca = m => ([12, 1, 2].includes(m) ? 'invierno' : [3, 4, 5].includes(m) ? 'primavera' : [6, 7, 8].includes(m) ? 'verano' : 'otoño');
// La mínima, gradual con las nubes (bajas y medias) de la noche, sin escalones: hasta el 15 % la corrección de «despejado», en
// el 47 % la de «nubes» y desde el 80 % ninguna; entre medias, en proporción. Con escalones, un 31 % de nubes ya era «nubes» y
// perdía casi 3 °C de golpe (14/12/2026). En 94 noches en calma con un 20-40 %, el error baja de 1,75 a 1,63 °C.
const minimaNoche = (T, c, aire) => {
  const d = T[`despejado|${aire}`] ?? 0, n = T[`nubes|${aire}`] ?? 0;
  return c <= 15 ? d : c <= 47 ? d + (n - d) * (c - 15) / 32 : c < 80 ? n * (80 - c) / 33 : 0;
};
const cielo = c => (c < 25 ? 'despejado' : c >= 70 ? 'cubierto' : 'nubes');
async function temperaturas() {
  const base = { latitude: LAT, longitude: LON, timeformat: 'unixtime' };
  // Repuesto (lo pidió él, 13/12/2026): si falla el europeo de 25 km, el de 9 km
  const europeo = (id, prueba) => pedir(id, `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...base, models: id,
    // Desde las 0 h de ayer, para que la mínima y la máxima de hoy sean las del día entero
    hourly: 'temperature_2m,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_speed_10m,wind_direction_10m,pressure_msl,precipitation,temperature_850hPa', forecast_days: 4, past_days: 1 })}`, prueba);
  const ifs = await europeo('ecmwf_ifs025', 'PREV_IFS') || await europeo('ecmwf_ifs', 'PREV_IFS9');
  // Todo del europeo, también lo que se enseña (lo pidió él, 21/12/2026 por la noche: si la nieve y la cota salen del europeo,
  // la temperatura también); unas horas antes la base de hoy y mañana era el AROME HD.
  const ec = new Map();   // t (s) → precipitación y T850 del europeo
  const crudo = {}, tipo = {};
  const viento = {}, presion = {};   // viento medio (no racha) a 10 m, {t: {v, dir}}, y presión al nivel del mar (hPa)
  if (ifs) ifs.hourly.time.forEach((t, i) => {
    if (ifs.hourly.wind_speed_10m[i] != null) viento[t] = { v: ifs.hourly.wind_speed_10m[i], dir: ifs.hourly.wind_direction_10m?.[i] ?? null };
    if (ifs.hourly.pressure_msl?.[i] != null) presion[t] = ifs.hourly.pressure_msl[i];
    const v = ifs.hourly.temperature_2m[i];
    if (v !== null) crudo[t] = { t: v, modelo: 'ecmwf' };
    ec.set(t, { pr: ifs.hourly.precipitation?.[i] ?? 0, t850: ifs.hourly.temperature_850hPa?.[i] ?? null });
    const d = dia(t * 1000), hr = horaDe(t * 1000), per = hr <= 8 ? 'noche' : hr >= 11 && hr <= 17 ? 'dia' : null;
    if (!per || ifs.hourly.cloud_cover[i] === null) return;
    const x = (tipo[d] ??= { noche: { c: [], v: [], s: [], o: [], a: [] }, dia: { c: [], v: [], s: [], o: [], a: [] } })[per];
    const w = ifs.hourly.wind_speed_10m[i] ?? 0, g = (ifs.hourly.wind_direction_10m?.[i] ?? 0) * Math.PI / 180;
    // De noche solo abrigan las bajas y las medias: con un cielo de cirros la helada sigue como si estuviera raso (el 14/12/2026
    // daba 75 % de nubes, casi todas altas, no se corrigió y a la 1 h ya había 1,3 °C menos que la mínima prevista). En 17
    // noches así de 2024-26, el error baja de 3,2 a 1,0 °C; en las demás, igual. La máxima sigue con las nubes totales.
    const nb = ifs.hourly.cloud_cover_low?.[i], nm = ifs.hourly.cloud_cover_mid?.[i];
    x.c.push(per === 'noche' && nb != null && nm != null ? 100 - (100 - nb) * (100 - nm) / 100 : ifs.hourly.cloud_cover[i]);
    x.a.push(ifs.hourly.cloud_cover_high?.[i] ?? 0);
    x.v.push(w); x.s.push(-w * Math.cos(g)); x.o.push(-w * Math.sin(g));   // del sur y del oeste, en positivo
  });
  const media = a => a.reduce((s, x) => s + x, 0) / a.length;
  const clase = {};
  for (const [d, x] of Object.entries(tipo)) {
    const ep = epoca(Number(d.slice(5, 7))), c = {};
    for (const [per, calma] of [['noche', 7], ['dia', 12]]) {
      if (!x[per].c.length) continue;
      const k = `${cielo(media(x[per].c))}|${media(x[per].v) < calma ? 'calma' : 'viento'}`;
      if (per === 'noche') {
        const cn = mod => CORRIGE * minimaNoche(CORR[mod].min[ep], media(x.noche.c), k.split('|')[1]) * (1 - REBAJA_ALTAS * media(x.noche.a) / 100);
        c[per] = { tipo: k, ecmwf: cn('ecmwf') };
        continue;
      }
      // La máxima, gradual: baja con las nubes y con el viento, y algo más si es del sur
      const nub = media(x.dia.c) / 100, w = Math.min(media(x.dia.v), 25) / 10, s = media(x.dia.s), o = media(x.dia.o);
      const sur = s || o ? Math.max(0, s / Math.hypot(s, o)) : 0;
      const inv = ep === 'invierno' ? 1 : 0;   // en invierno, nubes y viento pesan distinto
      const ver = esVerano(d), em = ver ? 'verano' : ep;
      const sube = k => Math.max(0, k[em] + (k.nubes + inv * k.invierno_nubes) * nub + (k.viento + inv * k.invierno_viento) * w + k.viento_sur * w * sur);
      // Solo si hay sol: con el cielo tapado del todo no se sube (él, 21/12/2026). Entera hasta el 70 % de nubes (11-17 h),
      // nada desde el 90 %, y entre medias en proporción. En verano no se apaga (ver VERANO)
      const sol = Math.max(0, Math.min(1, (90 - media(x.dia.c)) / 20));
      c.dia = { tipo: k, ecmwf: (ver ? 1 : sol * CORRIGE) * sube(CORR.ecmwf.max) };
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
    let c = hr <= 8 ? cn : hr < 11 ? cn + (cd - cn) * (hr - 8) / 3 : hr <= 17 ? cd : cd + (cn2 - cd) * (hr - 17) / 7;
    {   // la del europeo, para los escenarios (corrEu)
      const en = clase[d]?.noche?.ecmwf ?? 0, ed = clase[d]?.dia?.ecmwf ?? en, en2 = clase[sig]?.noche?.ecmwf ?? en;
      corrEu.set(+t, hr <= 8 ? en : hr < 11 ? en + (ed - en) * (hr - 8) / 3 : hr <= 17 ? ed : ed + (en2 - ed) * (hr - 17) / 7);
    }
    // En las horas con precipitación (del europeo) no se sube nunca: con el cielo cubierto y lloviendo, el
    // modelo ya da la temperatura alta, no baja (él, 21/12/2026). Con 546 horas de día (11-17 h) lloviendo de 2024-2026, el
    // AROME HD de la víspera ya iba +0,5 °C por encima de la real, con cualquier T850 (el europeo, +0,2 a +0,8)
    // La precipitación, la más alta de esa hora y las de al lado: una hora seca suelta en medio de la lluvia no puede saltar
    // 2-3 °C por encima de las otras (el 22/12/2026 salían 1,7 · 4,3 · 1,7 °C a las 15, 16 y 17 h)
    const mf = ec.get(+t), pr = Math.max(...[-3600, 0, 3600].map(d => ec.get(+t + d)?.pr ?? 0));
    if (mf && pr >= 0.1 && c > 0) c = 0;
    out[t] = { t: r1(x.t + c), crudo: x.t, modelo: x.modelo, c };
  }
  // En verano, la máxima con la regla de la T850 (VERANO): lo que hay que subir o bajar, entero de 11 a 17 h y poco a poco antes y
  // después, para no cortar la curva. Las horas con precipitación, como siempre, no se suben
  const porDia = {};
  for (const t of Object.keys(out)) (porDia[dia(t * 1000)] ??= []).push(+t);
  for (const [d, ts] of Object.entries(porDia)) {
    if (!esVerano(d)) continue;
    const de = (a, z) => ts.filter(t => { const hr = horaDe(t * 1000); return hr >= a && hr <= z; });
    const iso = de(14, 17).map(t => ec.get(t)?.t850).filter(v => v != null);
    if (iso.length < 4 || de(11, 17).length < 7) continue;   // sin la tarde entera, se queda la del europeo
    const t850 = media(iso), m = Math.max(...ts.map(t => out[t].t)), cambio = maximaVerano(m, t850) - m;
    for (const t of ts) {
      const hr = horaDe(t * 1000), w = hr <= 8 ? 0 : hr < 11 ? (hr - 8) / 3 : hr <= 17 ? 1 : (24 - hr) / 7;
      const llueve = [-3600, 0, 3600].some(k => (ec.get(t + k)?.pr ?? 0) >= 0.1);
      if (!(llueve && cambio > 0)) out[t].t = r1(Math.min(out[t].t + w * cambio, t850 + VERANO.max));
    }
    console.log(`Máxima de verano del ${d}: T850 ${r1(t850)}; de ${m} (europeo) a ${Math.max(...ts.map(t => out[t].t))}`);
  }
  console.log(`Temperatura: ${Object.keys(out).length} h del europeo, corregidas`);
  const lluvia = {};   // precipitación del europeo (mm), {t: mm}
  for (const [t, x] of ec) lluvia[t] = x.pr;
  return { h: out, clase, viento, presion, lluvia };
}

/* Termómetro húmedo (°C) con la temperatura t (la del escenario, o con la DUDA); el rocío se mueve lo mismo que ella (misma humedad). Null si no cae nada. */
function humedo(S, t, t0, td, ps, pr) {
  if (!(pr > 0) || t === null || t === undefined) return null;
  return td === null || td === undefined || ps === null || ps === undefined ? t : S.bulboHumedo(t, Math.min(td + t - t0, t), ps);
}

/* La nieve que ya hay en el suelo a la hora t0 (s): el mismo cálculo con lo que ha dado el europeo los 10 días de antes.
 * {swe (mm de agua), cm} o null si no hay datos (entonces se empieza sin nieve). */
async function nieveDeAntes(S, t0) {
  // Del europeo, como los escenarios (21/12/2026)
  const q = m => `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ latitude: LAT, longitude: LON, models: m,
    hourly: 'temperature_2m,dew_point_2m,surface_pressure,precipitation', past_days: 10, forecast_days: 1, timeformat: 'unixtime' })}`;
  // Primero, la misma malla que los escenarios (24/12/2026); si falla, la otra
  const orden = [['ECMWF, nieve de antes', 'ecmwf_ifs025'], ['ECMWF 9 km, nieve de antes', 'ecmwf_ifs']];
  if (ensKm === 9) orden.reverse();
  const d = await pedir(orden[0][0], q(orden[0][1]), 'PREV_NIEVE') || await pedir(orden[1][0], q(orden[1][1]), 'PREV_NIEVE');
  if (!d) return null;
  const h = d.hourly, ix = h.time.map((_, i) => i).filter(i => h.time[i] < t0), de = k => ix.map(i => (h[k] ? h[k][i] : null));
  const t0s = de('temperature_2m'), td = de('dew_point_2m'), ps = de('surface_pressure'), pr = de('precipitation'), t = t0s;
  const tw = t.map((x, i) => humedo(S, x, t0s[i], td[i], ps[i], pr[i])), sn = tw.map((x, i) => aguaNieve(pr[i] ?? 0, x) * CM);
  const { fin } = S.nieveEnSuelo(de('time'), t, sn, pr, { tw });
  console.log(`Nieve en el suelo al empezar: ${fin.cm.toFixed(1)} cm`);
  return fin;
}

/* La lluvia de la línea determinista, con los cuadros de 9 km (lo pidió él, 22/12/2026: a 25 km, Hacinas, Salas, Palacios y Huerta
 * caen en el mismo cuadro). Solo hace falta si los escenarios se han quedado a 25 km (ver a9km): entonces la nieve y la
 * temperatura de la línea siguen a 25, como ellos. En 425 días de 2025-2026, el error de la víspera es de 1,16 l/m² (1,21 a 25 km). De la misma
 * pasada que los escenarios; de 0 h a la hora de la pasada, la anterior, como en determinista(). horas: las que tienen dato a
 * 25 km. Map t (s) → l/m², o null si falta alguna: entonces la línea se queda entera con la de 25. */
let detKm = 25;   // con qué cuadros va la lluvia de la línea (va al JSON publicado)
async function lluvia9km(pasada, horas) {
  if (process.env.PREV_DET && !process.env.PREV_DET9) return null;
  const q = { latitude: LAT, longitude: LON, models: 'ecmwf_ifs', hourly: 'precipitation', forecast_days: 5, timeformat: 'unixtime', timezone: TZ };
  const [d, normal] = await Promise.all([
    pedir('ECMWF 9 km, pasada suelta', `https://single-runs-api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...q, run: new Date(pasada * 1000).toISOString().slice(0, 16) })}`, 'PREV_DET9'),
    pedir('ECMWF 9 km, la anterior para la madrugada', `https://api.open-meteo.com/v1/forecast?${new URLSearchParams(q)}`, 'PREV_DET9')]);
  const out = new Map(), pon = (x, vale) => x?.hourly?.time?.forEach((t, i) => { if (vale(t) && x.hourly.precipitation[i] != null) out.set(t, x.hourly.precipitation[i]); });
  pon(normal, t => t <= pasada); pon(d, t => t > pasada);
  const faltan = horas.filter(t => !out.has(t)).length;
  console.log(faltan ? `Lluvia determinista: faltan ${faltan} h a 9 km, se queda la de 25` : 'Lluvia determinista: a 9 km');
  return faltan ? null : out;
}

/* La salida principal del europeo, la determinista (HRES), en la misma malla que los escenarios, para dibujarla con ellos
 * en la web (lo pidió él, 15/12/2026): la lluvia y la nieve en el suelo de cada hora, con el mismo cálculo. Map por hora, o
 * null. No entra en ningún porcentaje. Tiene que ser SIEMPRE de la misma pasada que los escenarios (él, 16/12/2026): se
 * pide esa pasada concreta (pasada, en segundos, la del ensemble) a la API de pasadas sueltas de Open-Meteo. Antes iba
 * aparte con la última, que a veces era 6 h más nueva y se salía del abanico. El control del ensemble NO vale: la
 * lluvia sale igual, pero la temperatura cambia hasta 1,7 °C. Sin pasada conocida o si falla, sin línea. */
let detFallo = null;   // por qué no hay línea determinista (va al JSON publicado: el registro de GitHub no se ve sin sesión)
async function determinista(S, previa, pasada, ultima) {
  if (!pasada) { detFallo = 'no se sabe la pasada del ensemble'; return null; }
  const q = { latitude: LAT, longitude: LON, models: ensKm === 9 ? 'ecmwf_ifs' : 'ecmwf_ifs025', hourly: 'temperature_2m,dew_point_2m,surface_pressure,precipitation', forecast_days: 5, timeformat: 'unixtime', timezone: TZ };
  let d = null;
  try { d = process.env.PREV_DET ? JSON.parse(fs.readFileSync(process.env.PREV_DET, 'utf8')) : await bajar(`https://single-runs-api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...q, run: new Date(pasada * 1000).toISOString().slice(0, 16) })}`); }
  catch (e) { detFallo = `pasada suelta: ${e.message}`; console.log(`ECMWF HRES, pasada suelta: ${e.message}`); }
  // Si esa API falla y la última determinista es justo la de los escenarios, vale la normal: es la misma pasada
  let normal = null;   // la de la API normal (desde las 0 h de hoy): antes de la pasada guarda la determinista anterior
  const pedirNormal = async () => (normal ??= await bajar(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams(q)}`));
  if (!d?.hourly && ultima === pasada) {
    try { d = await pedirNormal(); detFallo = null; }
    catch (e) { detFallo += ` · normal: ${e.message}`; }
  }
  if (!d?.hourly?.precipitation?.some(x => x !== null)) { detFallo ??= 'sin datos'; return null; }
  detFallo = null;
  // Hoy se pinta desde las 0 h (lo pidió él, 17/12/2026), y la pasada suelta empieza a su hora, sin lluvia en la primera:
  // hasta su hora va la determinista anterior, la que guarda la API normal (lo eligió él; es lo mismo que hace Open-Meteo
  // con los 51 escenarios en esas horas). Si no se puede bajar, la línea de hoy no sale entera y no se pinta
  if (!process.env.PREV_DET) await pedirNormal().catch(e => console.log(`ECMWF HRES, la anterior para la madrugada: ${e.message}`));
  const V = ['temperature_2m', 'dew_point_2m', 'surface_pressure', 'precipitation'], filas = new Map();
  for (const [x, antes] of [[normal?.hourly, true], [d.hourly, false]]) {
    if (x?.time) x.time.forEach((t, i) => { if (antes ? t <= pasada : t > pasada || !filas.has(t)) filas.set(t, V.map(k => x[k]?.[i] ?? null)); });
  }
  const ts = [...filas.keys()].sort((a, z) => a - z), col = k => ts.map(t => filas.get(t)[V.indexOf(k)]);
  const h = { time: ts, ...Object.fromEntries(V.map(k => [k, col(k)])) };
  // Todo del europeo, como los escenarios: su temperatura (tEscenario)
  const td = h.dew_point_2m, pp = h.surface_pressure, pr = h.precipitation;
  const t = h.temperature_2m.map((x, i) => tEscenario(x, h.time[i], pr[i]));
  const tw = t.map((x, i) => humedo(S, x, h.temperature_2m[i], td[i], pp[i], pr[i])), sn = tw.map((x, i) => aguaNieve(pr[i] ?? 0, x) * CM);
  const suelo = S.nieveEnSuelo(h.time, t, sn, h.precipitation, { tw, inicio: previa });
  // Con los escenarios a 9 km, la línea entera va ya a 9
  const fina = ensKm === 9 ? null : await lluvia9km(pasada, h.time.filter((_, i) => h.precipitation[i] !== null));
  detKm = fina || ensKm === 9 ? 9 : 25;
  return new Map(h.time.map((x, i) => [x, { pr: (fina ? fina.get(x) : h.precipitation[i]) ?? null, suelo: suelo[i] }]));
}

/* Los mismos 51 escenarios del europeo, a 9 km y hora a hora (24/12/2026; «ecmwf_ifs_europe_ensemble» de Open-Meteo, solo Europa).
 * De ahí salen la temperatura, el rocío, la precipitación y las rachas en Hacinas. A 9 km no hay niveles de altura ni la presión
 * en el suelo: la isoterma, la inversión y las cotas siguen con el de 25 km, escenario a escenario. Por eso los dos tienen
 * que ser de la MISMA pasada y con los escenarios en el mismo orden: se comprueba con la presión (lo que se aparta cada
 * escenario de la media, a partir de 24 h; de la misma pasada es casi igual, de otra no). Si no cuadran, falla o no llega, todo
 * se queda a 25 km, como antes. Cambia d (los datos de 25 km) y devuelve con qué malla va: 9 o 25. */
const ENS9 = 'ecmwf_ifs_europe_ensemble', ENS9_VARS = ['temperature_2m', 'dew_point_2m', 'precipitation', 'wind_gusts_10m', 'wind_direction_10m'];
const PARECIDO = 0.8;   // correlación mínima de la presión para dar por buena la misma pasada (1: iguales)
let ensKm = 25;         // con qué malla van los escenarios (va al JSON publicado)
const sufijos = h => ['', ...Array.from({ length: 50 }, (_, i) => `_member${String(i + 1).padStart(2, '0')}`)].filter(m => h[`precipitation${m}`]);
function mismaPasada(h, h9, ms) {
  const pos9 = new Map(h9.time.map((t, i) => [t, i])), hay = x => x !== null && x !== undefined;
  let sab = 0, saa = 0, sbb = 0;
  h.time.forEach((t, i) => {
    const j = pos9.get(t);
    if (j === undefined || i < 24 || i % 6) return;
    const a = ms.map(m => h[`surface_pressure${m}`]?.[i]), b = ms.map(m => h9[`pressure_msl${m}`]?.[j]);
    if (!a.every(hay) || !b.every(hay)) return;
    const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length;
    a.forEach((x, k) => { sab += (x - ma) * (b[k] - mb); saa += (x - ma) ** 2; sbb += (b[k] - mb) ** 2; });
  });
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
}
async function a9km(d) {
  const x = await pedir('ECMWF ENS 9 km', `https://ensemble-api.open-meteo.com/v1/ensemble?${new URLSearchParams({ latitude: LAT, longitude: LON,
    models: ENS9, hourly: [...ENS9_VARS, 'pressure_msl'].join(','), forecast_days: 5, timeformat: 'unixtime', timezone: TZ })}`, 'PREV_ENS9');
  const h = d.hourly, h9 = x?.hourly;
  if (!h9?.time) return 25;
  const ms = sufijos(h), faltan = ms.filter(m => !ENS9_VARS.every(k => h9[k + m]?.some(v => v !== null)));
  if (faltan.length) { console.log(`ECMWF ENS 9 km: faltan ${faltan.length} escenarios, se queda a 25`); return 25; }
  const c = mismaPasada(h, h9, ms);
  if (c < PARECIDO) { console.log(`ECMWF ENS 9 km: no es la misma pasada que el de 25 (parecido ${c.toFixed(2)}), se queda a 25`); return 25; }
  const pos9 = new Map(h9.time.map((t, i) => [t, i]));
  let n = 0;
  // Cada hora de cada escenario, entera de una malla o de la otra. Antes de la hora de la pasada el de 9 km no trae nada: ahí, el de 25
  for (const m of ms) h.time.forEach((t, i) => {
    const j = pos9.get(t);
    if (j === undefined || ENS9_VARS.some(k => h9[k + m][j] === null || h9[k + m][j] === undefined)) return;
    for (const k of ENS9_VARS) h[k + m][i] = h9[k + m][j];
    n++;
  });
  console.log(`ECMWF ENS: a 9 km ${Math.round(n / ms.length)} de ${h.time.length} h (parecido con el de 25: ${c.toFixed(2)})`);
  return n ? 9 : 25;
}

/* Ensemble del ECMWF (51 escenarios), para lluvia, nieve y rachas. Devuelve resumir(horas): con esas horas (s),
 * cuántos escenarios dan lluvia, nieve que cuaja en Hacinas (con la cota eficiente de cada escenario) y rachas; o null. */
async function ensemble(S, pasadaNueva, ultima) {
  if (!S.nieveEnSuelo) throw new Error('al js/sondeo.js del visor le falta nieveEnSuelo: hay que publicar antes el visor');
  const vars = ['temperature_2m', 'dew_point_2m', 'precipitation', 'snowfall', 'wind_gusts_10m', 'wind_direction_10m', 'surface_pressure',
    ...ENS_NIV.flatMap(p => [`temperature_${p}hPa`, `relative_humidity_${p}hPa`, `geopotential_height_${p}hPa`])];
  let d = await pedir('ECMWF ENS', `https://ensemble-api.open-meteo.com/v1/ensemble?${new URLSearchParams({ latitude: LAT, longitude: LON,
    // Con la zona de España empieza a las 0 h de hoy, también en verano: el día de hoy, entero (17/12/2026). 5 días: con 4
    // acabaría a las 23 h del cuarto, y a ese le faltaría su última hora
    models: 'ecmwf_ifs025', hourly: vars.join(','), forecast_days: 5, timeformat: 'unixtime', timezone: TZ })}`, 'PREV_ENS');
  let pasada = pasadaNueva;
  if (d) {
    d.km = await a9km(d).catch(e => { console.log(`ECMWF ENS 9 km: ${e.message}`); return 25; });
    ensCrudo = { pasada, d };   // el guardado lleva ya los de 9 km
  }
  else {
    const g = await bajar(ENS_GUARDADO, true).then(x => JSON.parse(zlib.gunzipSync(x).toString('utf8'))).catch(e => { console.log(`ECMWF ENS guardado: ${e.message}`); return null; });
    if (g?.d?.hourly && g.pasada && Date.now() - g.pasada * 1000 < ENS_GUARDADO_MAX) {
      ({ d, pasada } = g); ensCrudo = g;
      console.log(`ECMWF ENS: no llega el nuevo; se usa el anterior, el de la pasada ${new Date(pasada * 1000).toISOString()}`);
    }
  }
  if (!d) return null;
  ensKm = d.km ?? 25;
  const h = d.hourly, elev = d.elevation;
  const suf = sufijos(h);
  const v = (k, m, i) => (h[k + m] ? h[k + m][i] : null);
  const previa = await nieveDeAntes(S, h.time[0]);   // la que ya hay en el suelo al empezar
  const hres = await determinista(S, previa, pasada, ultima);   // la de la misma pasada que los escenarios
  // Las dos cotas (js/sondeo.js): la de nieve (caen copos: termómetro húmedo +1 °C) y la eficiente (cuaja: +0,5 °C)
  const cotaEf = (m, i, tw) => {   // tw: el húmedo en el suelo, ya ajustado
    const ps = v('surface_pressure', m, i);
    if (ps === null || tw === null) return null;
    const pts = [{ z: 0, tw }];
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
  // Hora a hora y escenario a escenario: lluvia, nieve, lo que cuaja en Hacinas, racha, cota. Lo que cuaja va poco a poco
  // con el termómetro húmedo, la temperatura, la intensidad y si es de día (S.parteCuaja, del visor), sin cortes: con +0,8 °C
  // una nevada fuerte deja nieve (lo pidió él, 14/12/2026; antes, con más de +0,5 °C no contaba nada)
  // Cada hora t (en punto) es lo que pasa de t a t + 1 h: el dato de Open-Meteo de las t + 1 h, porque la lluvia, la nieve y la
  // racha de cada dato son las de la hora anterior. Antes se cogía el de las t y el día contaba desde las 23 h de la víspera:
  // el jueves 17/12/2026 empezaba con la lluvia del miércoles de 23 a 24 h (lo vio él, 15/12/2026)
  const pos = new Map(h.time.map((t, i) => [t - 3600, i]));
  // Todo de cada escenario del europeo (él, 21/12/2026: el AROME no tiene escenarios): su temperatura
  // (tEscenario) y con ella la nieve, lo que cuaja y la cota
  const nieveA = (pr, t2, t0, td2, ps, t) => {   // con esa temperatura en el suelo
    const tw = humedo(S, t2, t0, td2, ps, pr), agua = aguaNieve(pr, tw);
    return { tw, sn: agua * CM, cuaja: agua > 0 ? agua * S.parteCuaja(tw, t2, agua, t - 1800) : 0, nieva: tw !== null && tw < 2 ? pr : 0 };   // con el húmedo por debajo de 2 °C se ven caer copos, cuajen o no
  };
  const hora = suf.map(m => h.time.map((t, i) => {
    const pr = v('precipitation', m, i) ?? 0;
    const t0 = v('temperature_2m', m, i), td2 = v('dew_point_2m', m, i), ps = v('surface_pressure', m, i);
    const t2 = tEscenario(t0, t, pr), n = nieveA(pr, t2, t0, td2, ps, t);
    const cs = pr >= 0.1 ? cotaEf(m, i, n.tw) : null, cota = cs ? cs.ef : null;
    return { pr, sn: n.sn, t: t2, tw: n.tw, cuaja: n.cuaja, nieva: n.nieva,
      duda: DUDA.map(k => (pr > 0 && t2 !== null ? { t: t2 + k, ...nieveA(pr, t2 + k, t0, td2, ps, t) } : { t: t2 === null ? null : t2 + k, tw: null, sn: 0, cuaja: 0, nieva: 0 })),
      racha: v('wind_gusts_10m', m, i) ?? 0, dir: v('wind_direction_10m', m, i), cota,
      ...(z => ({ iso: z ? z.iso : null, inv: z ? z.inv : null,
        // Lluvia engelante: precipitación con el suelo bajo cero y una capa de más de +1 °C por encima
        eng: !!(z && z.inv !== null && z.calida !== null && z.calida > 1 && pr >= 0.1) }))(iso0(m, i)) };
  }));
  // La nieve en el suelo (cm), hora a hora, en las horas ix de un escenario: desde cero o, con inicio, desde la que hay
  const suelo = (hs, ix, inicio = null) => S.nieveEnSuelo(ix.map(i => h.time[i]), ix.map(i => hs[i].t), ix.map(i => hs[i].sn), ix.map(i => hs[i].pr),
    { tw: ix.map(i => hs[i].tw), inicio });
  const conDuda = hora.flatMap(hs => DUDA.map((_, k) => hs.map(x => ({ pr: x.pr, ...x.duda[k] }))));   // cada escenario, más frío y más templado
  const todas = h.time.map((_, i) => i);
  hora.forEach(hs => suelo(hs, todas, previa).forEach((cm, i) => { hs[i].suelo = cm; }));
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
  const hay = x => x.some(y => y.sn > 0);
  // um: umbral de lluvia y nieve (mm) para «que llueva» o «que nieve»; sin él, 1 mm en el día y medio en 6 h
  const resumir = function (ts, um = null) {
    const ix = ts.map(t => pos.get(t)).filter(i => i !== undefined);
    if (!ix.length || ix.length < ts.length / 2) return null;
    const por = hora.map(hs => {
      const x = ix.map(i => hs[i]), cotas = x.map(y => y.cota).filter(c => c !== null);
      const fuerte = x.reduce((a, y) => (y.racha > a.racha ? y : a), x[0]);   // la hora de su racha más fuerte
      return { dir: fuerte.dir, nieva: x.reduce((s, y) => s + y.nieva, 0), lluvia: x.reduce((s, y) => s + y.pr, 0), nieve: hay(x) ? Math.max(...suelo(hs, ix).map(c => c ?? 0)) : 0,   // la nueva que cuaja: lo más que llega a haber, empezando sin nada
        suelo: Math.max(...x.map(y => y.suelo ?? 0)),   // y con la que ya hubiera de antes
        cuaja: x.reduce((s, y) => s + y.cuaja, 0),
        racha: Math.max(...x.map(y => y.racha)), cota: cotas.length ? Math.min(...cotas) : null,
        iso: (is => (is.length ? Math.min(...is) : null))(x.map(y => y.iso).filter(c => c !== null)),
        inv: (is => (is.length ? Math.max(...is) : null))(x.map(y => y.inv).filter(c => c !== null)),   // hasta dónde llega, lo más
        eng: x.some(y => y.eng) };
    });
    // La nieve, con la duda de la temperatura: 51 escenarios × 10
    const nv = conDuda.map(hs => { const x = ix.map(i => hs[i]); return { cuaja: x.reduce((s, y) => s + y.cuaja, 0), nieva: x.reduce((s, y) => s + y.nieva, 0),
      nieve: hay(x) ? Math.max(...suelo(hs, ix).map(c => c ?? 0)) : 0 }; });
    const probN = f => Math.round(100 * nv.filter(f).length / nv.length);
    const n = por.length, prob = f => Math.round(100 * por.filter(f).length / n), cotas = por.map(x => x.cota).filter(c => c !== null);
    const umbral = um ?? (ix.length > 8 ? 1 : 0.5);   // en el día, 1 mm; en una franja de 6 h, medio
    const out = {
      p_lluvia: prob(x => x.lluvia >= umbral), lluvia_p50: r1(pct(por.map(x => x.lluvia), 50)), lluvia_p90: r1(pct(por.map(x => x.lluvia), 90)),
      p_cuaja: probN(x => x.cuaja >= umbral),
      // Que nieve en Hacinas (caigan copos, cuajen o no): con 0,2 litros como nieve ya se ve nevar (antes, medio en el día)
      p_nieva: probN(x => x.nieva >= (um ?? 0.2)), nieve_p50: r1(pct(por.map(x => x.nieve), 50)), nieve_p90: r1(pct(por.map(x => x.nieve), 90)),
      // Probabilidad (% de escenarios) de llegar a cada umbral: lluvia en l/m², nieve nueva que cuaja en Hacinas en cm
      // (las dos, «o más»; la lluvia, 1, 10 y 20 en la web; la de 5 ya no se enseña. Lo pidió él, 14/12/2026)
      p_ll: Object.fromEntries([1, 5, 10, 20].map(u => [u, prob(x => x.lluvia >= u)])),
      lluvia_media: r1(por.reduce((s, x) => s + x.lluvia, 0) / n),   // la media (la web enseña la mediana, lluvia_p50, desde el 15/12/2026), el que menos da y el que más
      lluvia_min: r1(Math.min(...por.map(x => x.lluvia))), lluvia_max: r1(Math.max(...por.map(x => x.lluvia))),
      p_nv: Object.fromEntries([1, 5, 10].map(u => [u, probN(x => x.nieve >= u)])),
      // Nieve en el suelo (cm), lo más de ese rato, con la que ya hubiera: la media, la mediana, el que menos y el que más
      suelo_media: r1(por.reduce((s, x) => s + x.suelo, 0) / n), suelo_p50: r1(pct(por.map(x => x.suelo), 50)), suelo_min: r1(Math.min(...por.map(x => x.suelo))), suelo_max: r1(Math.max(...por.map(x => x.suelo))),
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
      racha_p10: Math.round(pct(por.map(x => x.racha), 10)), racha_p50: Math.round(pct(por.map(x => x.racha), 50)), racha_p90: Math.round(pct(por.map(x => x.racha), 90)),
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
  // Los 51 escenarios, para las gráficas de la web, hora a hora en las horas ts. ll: la precipitación acumulada (l/m²),
  // que acaba en el total con el que se calculan los porcentajes, la media, el mínimo y el máximo de la tabla. nv: el
  // espesor de nieve en el suelo (cm), con la que ya hubiera; lo más alto de cada escenario es lo de la tabla. Cada una,
  // solo si algún escenario da algo (nv, medio centímetro: lo mismo que pide la tabla). det: lo mismo con la determinista
  // Un punto en cada hora en punto, de la primera a la siguiente de la última (de 0 a 24 h en un día entero): en el primero
  // todavía no ha llovido nada y la nieve es la que ya había
  resumir.escenarios = ts => {
    const ix = ts.map(t => pos.get(t)), i0 = pos.get(ts[0] - 3600) ?? ix[0];
    if (ix.length < 2 || ix.some(i => i === undefined)) return null;
    const r2 = v => Math.round(v * 100) / 100;
    const ll = hora.map(hs => { let s = 0; return [0, ...ix.map(i => r2(s += hs[i].pr))]; });
    const nv = hora.map(hs => [hs[i0].suelo ?? 0, ...ix.map(i => hs[i].suelo ?? 0)]), da = (m, u) => m.some(x => x.some(y => y >= u));
    if (!da(ll, 0.1) && !da(nv, 0.5)) return null;
    const x = hres ? ts.map(t => hres.get(t + 3600)) : [], x0 = hres?.get(ts[0]) ?? x[0], entera = k => x.length > 0 && [x0, ...x].every(y => y && y[k] !== null);
    let s = 0;
    const det = { ...(da(ll, 0.1) && entera('pr') ? { ll: [0, ...x.map(y => r2(s += y.pr))] } : {}), ...(da(nv, 0.5) && entera('suelo') ? { nv: [x0, ...x].map(y => y.suelo) } : {}) };
    return { h: [...ts.map(t => horaDe(t * 1000)), horaDe(ts.at(-1) * 1000) + 1], ...(da(ll, 0.1) ? { ll } : {}), ...(da(nv, 0.5) ? { nv } : {}), ...(det.ll || det.nv ? { det } : {}) };
  };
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
  return { ...x, racha_fuente: 'ECMWF ENS', racha: e.racha_p50, racha_min: e.racha_p10, racha_max: e.racha_p90, racha_dir: e.racha_dir,
    viento: Math.max(nivRacha(e.racha_p50), nivRacha(e.racha_p90) - 1) };
}

/* Nubosidad del HARMONIE-AROME de AEMET en Hacinas (scripts/descargar_harmonie_rayos.py), la última pasada y la de antes:
 * [{t (s): %}, {…}]. Es el único HARMONIE que se usa: el holandés (KNMI), que es el que da
 * Open-Meteo, lo quitó él el 13/12/2026 (ese día abría la tarde y el de AEMET la dejaba cerrada). */
let aemet = null, aemetT = {};   // aemetT: su temperatura en Hacinas, {t (s): °C}
async function nubesAemet() {
  if (aemet) return aemet;
  const serie = x => (x?.t ? Object.fromEntries(x.t.map((t, i) => [t, x.v[i]])) : {});
  try {
    const ruta = `${HRAYOS}/indice.json`, ind = /^https?:/.test(ruta) ? await bajar(ruta) : JSON.parse(fs.readFileSync(ruta, 'utf8')), n = ind.nubes_hacinas;
    // Con más de un día, no vale
    aemet = n && Date.now() - Date.parse(ind.pasada) < 24 * H ? [serie(n), serie(n.antes)] : [{}, {}];
    if (Date.now() - Date.parse(ind.pasada) < 24 * H) aemetT = serie(ind.temp_hacinas);
    console.log(`HARMONIE de AEMET: pasada de ${ind.pasada}, ${Object.keys(aemet[0]).length} h de nubes (y ${Object.keys(aemet[1]).length} de la anterior)`);
  } catch (e) { console.log(`HARMONIE de AEMET: ${e.message}`); aemet = [{}, {}]; }
  return aemet;
}
/* AEMET da las nubes en total, sin separar. Valen por las bajas si hay pocas (las bajas no pueden ser más) o si no hay
 * medias ni altas, según el AROME HD y, donde no llega, el europeo. Si las hay, no se sabe (null): esa hora no cuenta. */
const bajaHarmonie = (total, media, alta) => (total == null ? null : total < 30 || (media ?? 0) + (alta ?? 0) < 30 ? total : null);

/* Nubosidad hora a hora. Las bajas, con los pesos de la niebla (abajo); las medias y las altas, la media de cinco modelos: AROME HD y HARMONIE de AEMET (no el tercer día: no llegan enteros), ARPEGE, ICON y ECMWF IFS.
 * {t (s): {baja, media, alta, tapa (bajas y medias, lo que tapa el sol), niebla, n (modelos)}}. Hasta el 12/12/2026 salía solo
 * del AROME HD; con el sol medido de abril a noviembre de 2026, el error de la mañana siguiente baja de 13,5 a 8,7 puntos.
 * niebla: 0 no, 1 posible, 2 probable. Solo si lo dice su porcentaje (nie), para que el cielo y el porcentaje no se
 * contradigan; y si unos modelos dan nubes bajas cerradas y otros nada con alta presión, «duda» vale 1: «Nubes y claros». Ese día se
 * puso antes el sol, con la nubosidad de los despejados, y era un error: en 74 horas así de 29 tardes (abril a noviembre de
 * 2026) hubo sol en 32 y tapado en 31, y lo que acierta es la media de los cinco (quien.py, 12/12/2026). Hasta las 14 h, el de la mañana; hasta las 18 UTC (19 h en invierno), el de la tarde; después, el de la noche, con las mismas horas que niebla(). Las horas: con más del 50 % de nubes bajas de media. */
// El cielo es lo único, con niebla, rayos y tormentas, que no sale del europeo solo (13/12/2026): contra el sol medido
// (soloeu.py, abril a noviembre de 2026) falla más que la media de los cinco: 12,2 frente a 8,4 por la mañana y 16,7 frente
// a 12,3 por la tarde. Las horas de niebla, en cambio, salen del europeo, AROME HD y HARMONIE con los pesos de su porcentaje: así no se contradicen.
const NUBES = ['meteofrance_arome_france_hd', 'harmonie_aemet', 'meteofrance_arpege_europe', 'icon_eu', 'ecmwf_ifs025'], NUBES_CORTOS = 2;   // «harmonie_aemet» no es de Open-Meteo
// %: el icono de niebla, desde 45 (ya se escribe «50 %»); «Niebla» a secas, desde 65 («70 %»)
const NIEBLA_MINIMA = 45, NIEBLA_PROBABLE = 65;
// El reparto de la niebla: el europeo, su peso; lo demás, los otros dos a medias (si falta el europeo, todo para ellos)
const pesar = (eu, resto) => (eu == null ? resto : (CNIEBLA.europeo * eu + (100 - CNIEBLA.europeo) * resto) / 100);
async function nubes(nie) {
  const vars = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high'], out = {}, pn = Object.fromEntries((nie || []).map(x => [x.fecha, x]));
  const d = await pedir('Nubes', `https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ latitude: LAT, longitude: LON, timeformat: 'unixtime',
    hourly: [...vars, 'pressure_msl'].join(','), past_hours: 0, models: NUBES.filter(m => m !== 'harmonie_aemet').join(','), forecast_hours: 96 })}`, 'PREV_NUB');
  if (!d) return out;
  const [deAemet] = await nubesAemet();
  d.hourly.time.forEach((t, i) => {
    const todos = NUBES.map(m => {
      // Las medias y las altas del HARMONIE, las del AROME HD: AEMET solo da el total
      const x = vars.map(v => d.hourly[`${v}_${m === 'harmonie_aemet' ? NIEBLA_MODELOS['AROME HD'] : m}`]?.[i]);
      if (m === 'harmonie_aemet') x[0] = bajaHarmonie(deAemet[t], x[1], x[2]);
      return Object.assign(x, { m });
    }).filter(x => x.every(v => v != null));
    // El tercer día, AROME HD y HARMONIE no llegan enteros: solo cuentan para las horas de niebla
    const xs = esTercero(t) ? todos.filter(x => NUBES.indexOf(x.m) >= NUBES_CORTOS) : todos;
    if (xs.length < 2) return;
    const pr = d.hourly.pressure_msl_ecmwf_ifs025?.[i] ?? 0, f = pn[dia(t * 1000)], hr = horaDe(t * 1000), alta = pr >= CNIEBLA.presion[1];
    // Sin porcentaje (pasado el tercer día o sin los modelos de alta resolución) no hay niebla
    const p = (hr < 14 ? f?.p : new Date(t * 1000).getUTCHours() < 18 ? f?.tarde : f?.noche) ?? 0;
    const med = a => a.reduce((s, x) => s + x, 0) / a.length;
    const bs = xs.map(x => x[0]), ar = todos.filter(x => x.m === NIEBLA_MODELOS['AROME HD'] || x.m === 'harmonie_aemet').map(x => x[0]);
    // Icono de niebla: con alta presión, si la niebla llega al 50 % y a esa hora las nubes bajas también, con los mismos pesos
    // (donde no llegan AROME HD ni HARMONIE, el otro 50 % es de ARPEGE e ICON)
    const eu = todos.find(x => x.m === NIEBLA_MODELOS.europeo)?.[0], otros = xs.filter(x => x.m !== NIEBLA_MODELOS.europeo).map(x => x[0]);
    const con = pesar(eu, med(ar.length ? ar : otros));
    const hay = alta && humeda(t) && ar.length > 0 && p >= NIEBLA_MINIMA && con >= NIEBLA_MINIMA;
    // Nubes bajas: siempre los pesos de la niebla, y por debajo del 50 % no salen (lo pidió él, 13/12/2026, sin mirar la
    // presión). Contra el sol medido, los pesos dan igual; el corte, con menos de 1015 hPa, falla algo más (bajas50.py)
    const baja = con >= NIEBLA_MINIMA ? con : 0, medias = med(xs.map(x => x[1])), altas = med(xs.map(x => x[2]));
    const duda = alta && Math.max(...bs) >= 85 && Math.min(...bs) <= 20;
    // pr_: las nubes de cada capa que pinta la web, las mismas que deciden el icono, de diez en diez y como mucho 90
    const prob = v => Math.min(90, Math.round(v / 10) * 10);
    out[t] = { pr_: [prob(baja), prob(medias), prob(altas)], baja: Math.round(baja), media: Math.round(medias), alta: Math.round(altas),
      tapa: 100 - (100 - baja) * (100 - medias) / 100,
      niebla: hay ? (p >= NIEBLA_PROBABLE ? 2 : 1) : 0, duda: duda && !hay ? 1 : 0, n: xs.length };
  });
  console.log(`Nubes: ${Object.keys(out).length} h, ${Object.values(out).filter(x => x.n === NUBES.length).length} de ellas con los cinco modelos; en duda, ${Object.values(out).filter(x => x.duda).length} h; niebla, ${Object.values(out).filter(x => x.niebla).length} h`);
  return out;
}

/* Probabilidad de niebla de hoy, de mañana y de pasado mañana, en %, por la mañana (5 a 8 UTC), la tarde (12 a 17) y la noche (18 a 22),
 * comparando seis salidas: AROME HD, HARMONIE y el europeo, la última y la anterior de cada uno, el europeo con el 50 % del peso y los otros dos con el 25 % (lo pidió él, 13/12/2026): la parte de ellas que dan nubes bajas con
 * alta presión (regla suya, 12/12/2026: de octubre a marzo, cerrado con alta presión es niebla, toque o no el suelo; el
 * resto del año, con viento no). Los límites, en config/niebla_hacinas.json, con lo que acertó contra el sol medido.
 * Cada salida cuenta hora a hora (no la media del rato): así se ve si la niebla levanta o vuelve. La de la noche no está
 * comprobada: la cámara no la ve. La web lo redondea de diez en diez. */
const NIEBLA_MODELOS = { 'AROME HD': 'meteofrance_arome_france_hd', europeo: 'ecmwf_ifs025' };   // los de Open-Meteo; el HARMONIE, de AEMET
async function salidasNiebla(ahora) {
  const porModelo = await Promise.all(Object.entries(NIEBLA_MODELOS).map(async ([nombre, id]) => {
    // La última, de la previsión normal (el archivo de salidas va por detrás). La anterior, del archivo.
    const out = [], cada = nombre === 'europeo' ? 6 * H : 3 * H, vars = { latitude: LAT, longitude: LON, models: id, hourly: 'cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_speed_10m,pressure_msl,temperature_2m,relative_humidity_2m', timeformat: 'unixtime', forecast_days: 4 };
    const traer = async url => {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) }).catch(() => null), h = r && r.ok ? (await r.json()).hourly : null;
      return h && h.cloud_cover_low.some(v => v != null) ? h : null;
    };
    const ult = await traer(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams(vars)}`);
    if (ult) out.push({ nombre: `${nombre} última`, h: ult });
    // ¿Es la misma salida? Se comparan las nubes bajas de las horas que tienen las dos, de ahora en adelante
    const igual = h => ult && h.time.every((t, i) => { const k = ult.time.indexOf(t); return t * 1000 < ahora || k < 0 || h.cloud_cover_low[i] == null || ult.cloud_cover_low[k] == null || h.cloud_cover_low[i] === ult.cloud_cover_low[k]; });
    for (let t = Math.floor(ahora / cada) * cada, k = 0; k < 8 && out.length < 2; t -= cada, k++) {
      const run = new Date(t).toISOString().slice(0, 16), h = await traer(`https://single-runs-api.open-meteo.com/v1/forecast?${new URLSearchParams({ ...vars, run })}`);
      if (h && !igual(h)) out.push({ nombre: `${nombre} ${run.slice(11, 13)}`, h });
    }
    return out;
  }));
  // El HARMONIE de AEMET, la última pasada y la de antes: las nubes, suyas; para saber si son bajas, las medias y altas del
  // AROME HD o, donde no llega, del europeo, y de ellos también el viento
  const S = porModelo.flat(), ref = ['AROME HD última', 'europeo última'].map(n => S.find(x => x.nombre === n)?.h).filter(Boolean);
  const de = (v, t) => { for (const h of ref) { const y = h[v]?.[h.time.indexOf(t)]; if (y != null) return y; } return null; };
  (await nubesAemet()).forEach((serie, k) => {
    const time = Object.keys(serie).map(Number);
    if (time.length) S.push({ nombre: k ? 'HARMONIE anterior' : 'HARMONIE última', h: { time, cloud_cover_low: time.map(t => bajaHarmonie(serie[t], de('cloud_cover_mid', t), de('cloud_cover_high', t))),
      wind_speed_10m: time.map(t => de('wind_speed_10m', t)) } });
  });
  return S;
}
/* Regla suya (13/12/2026): si por la tarde AROME HD y HARMONIE ven niebla y el europeo no, la máxima no puede ser la del
 * europeo, que cuenta con sol: es la de los tres, con los pesos de la niebla (el europeo corregido, 50 %; los otros, tal cual, 25 % cada uno; lo pidió él el 13/12/2026: ese día la media a partes iguales dio 7 °C y a las 15:10 había ya 9,1). La curva de ese día pasa
 * poco a poco a esa mezcla de 8 a 11 h y vuelve de 17 a 21 h. En 209 tardes de 2026 (maxniebla.py) hubo solo 2 así: error
 * con estos pesos, 0,2 °C; de la media a partes iguales, 0,4; del europeo, 1,6. El HARMONIE, si llega a toda la tarde; si no, se queda la del europeo. */
const tempAlta = { 'AROME HD': {} };
function maximaConNiebla(nie, h) {
  for (const { fecha, media3 } of nie || []) {
    if (!media3) continue;
    const ts = Object.keys(h).map(Number).filter(t => dia(t * 1000) === fecha), centro = ts.filter(t => { const hr = horaDe(t * 1000); return hr >= 11 && hr <= 17; });
    const llega = x => centro.length > 0 && centro.every(t => x[t] != null);
    const har = aemetT, hd = tempAlta['AROME HD'];
    if (!llega(har) || !llega(hd)) { console.log(`Máxima con niebla del ${fecha}: falta un modelo, se queda la del europeo`); continue; }
    const antes = Math.max(...ts.map(t => h[t].t));
    for (const t of ts) {
      const hr = horaDe(t * 1000), w = hr <= 8 || hr >= 21 ? 0 : hr < 11 ? (hr - 8) / 3 : hr <= 17 ? 1 : (21 - hr) / 4;
      if (w && har[t] != null && hd[t] != null) h[t].t = r1(h[t].t + w * (pesar(h[t].t, (har[t] + hd[t]) / 2) - h[t].t));
    }
    console.log(`Máxima con niebla del ${fecha}: de ${antes} (europeo) a ${Math.max(...ts.map(t => h[t].t))}`);
  }
}
// Desde qué % de escenarios se quita la niebla del día: donde la tabla ya dice «posible lluvia» o «posible nieve»
// Y también con poca, desde «mm» en total según el europeo, pero solo en su franja: mañana, tarde o noche, las de la tabla
// (lo pidió él, 23/12/2026). Contra la cámara, sumando de día, de octubre a
// marzo, con 1015 hPa o más y nubes bajas: con 0,4 mm o más, niebla 4 de 20 días; con menos, 9 de 17
const MOJADO = { lluvia: 30, nieve: 20, mm: 0.5 }, FRANJAS = { p: [8, 14], tarde: [14, 20], noche: [20, 24] };
const mojados = new Set();   // «fecha franja» a las que se les ha quitado
const estaMojado = t => { const hr = horaDe(t * 1000); return mojados.has(`${dia(t * 1000)} ${hr < 14 ? 'p' : hr < 20 ? 'tarde' : 'noche'}`); };
// Sin humedad no hay niebla (lo pidió él, 23/12/2026: salió niebla con un 80 %): a cada hora, la humedad prevista a 2 m, media del
// europeo y el AROME HD (última salida; si solo hay uno, la suya), tiene que llegar a «humedad» %. El europeo solo se queda
// corto. Contra la cámara, mañanas de octubre a marzo (humedad4.py): con el 95 %, de 9 nieblas quedan 8 o 9, y de 36 falsas, 24-27
const HUMEDAD = {};   // {t (s): %}
const humeda = t => HUMEDAD[t] == null || HUMEDAD[t] >= CNIEBLA.humedad;
async function niebla(ahora) {
  const S = await salidasNiebla(ahora), K = CNIEBLA, med = a => a.reduce((s, x) => s + x, 0) / a.length;
  const hum = Object.keys(NIEBLA_MODELOS).map(m => S.find(s => s.nombre === `${m} última`)?.h).filter(h => h?.relative_humidity_2m);
  for (const t of new Set(hum.flatMap(h => h.time))) {
    const v = hum.map(h => h.relative_humidity_2m[h.time.indexOf(t)]).filter(x => x != null);
    if (v.length) HUMEDAD[t] = med(v);
  }
  for (const m of Object.keys(tempAlta)) {
    const u = S.find(s => s.nombre === `${m} última`)?.h;
    if (u?.temperature_2m) tempAlta[m] = Object.fromEntries(u.time.map((t, i) => [t, u.temperature_2m[i]]));
  }
  const rampa = (x, a, b) => Math.max(0, Math.min(1, (x - a) / (b - a)));
  return [0, 1, 2].map(i => {
    const fecha = dia(Date.parse(`${dia(ahora)}T12:00Z`) + i * 24 * H), cerrado = K.cerrado.includes(Number(fecha.slice(5, 7))), m0 = Date.parse(`${fecha}T00:00Z`) / 1000;
    let media3 = false;   // por la tarde, niebla en AROME HD y en HARMONIE y en el europeo no
    const calc = (horasUTC, cuando) => {
      // Las horas que tiene cada salida: pueden faltar las primeras (la pasada del HARMONIE empieza a media mañana), pero no las
      // últimas: si no llega al final del rato, no cuenta (un día salía un 70 % por dos horas de madrugada)
      const xs = S.map(s => {
        const hs = horasUTC.map(k => s.h.time.indexOf(m0 + k * 3600)).filter(k => k >= 0 && s.h.cloud_cover_low[k] != null), de = v => hs.map(k => s.h[v]?.[k]).filter(y => y != null);
        const fin = s.h.time.includes(m0 + horasUTC.at(-1) * 3600);
        return { nombre: s.nombre, n: fin ? hs.length : 0, ts: hs.map(k => s.h.time[k]), nb: de('cloud_cover_low'), v: hs.map(k => s.h.wind_speed_10m?.[k] ?? 0), pr: de('pressure_msl') };
      }).filter(x => 2 * x.n >= horasUTC.length);
      const votan = xs.filter(x => !x.nombre.startsWith('europeo'));   // con menos de dos salidas de AROME HD y HARMONIE no hay porcentaje
      if (votan.length < 2) return null;
      const prs = xs.filter(x => x.pr.length).map(x => med(x.pr));   // la presión solo la da el europeo: vale para todas
      const pr = prs.length ? med(prs) : null, fp = pr === null ? 1 : rampa(pr, ...K.presion);
      xs.forEach(x => {
        const h = x.nb.map((b, i) => rampa(b, ...K.nubes) * (cerrado ? 1 : 1 - rampa(x.v[i], ...K.viento)) * fp);
        x.voto = med(h.map((y, i) => (humeda(x.ts[i]) ? y : 0)));
        x.tapado = med(h);   // sin mirar la humedad: para la máxima, unas nubes bajas tapan el sol lo mismo que la niebla
      });
      // Cada modelo, la media de sus salidas. El europeo, siempre con su peso; el resto, a medias entre AROME HD y
      // HARMONIE, o todo para el que haya (el AROME HD no llega a la noche de mañana)
      const voto = (m, que = 'voto') => { const v = xs.filter(x => x.nombre.startsWith(m)).map(x => x[que]); return v.length ? med(v) : null; };
      const los2 = que => ['AROME HD', 'HARMONIE'].map(m => voto(m, que)).filter(v => v !== null), de1 = los2('voto'), eu = voto('europeo');
      const total = pesar(eu, med(de1));
      if (cuando === 'tarde') { const n2 = los2('tapado'), ne = voto('europeo', 'tapado'); media3 = n2.length === 2 && n2.every(v => v >= 0.5) && ne !== null && ne < 0.5; }
      const p = Math.max(Math.min(K.techo, 100 * total), votan.some(x => med(x.nb) >= K.nubes[1]) ? K.pocas : 0);
      console.log(`Niebla del ${fecha}, ${cuando}: ${p.toFixed(1)} % · ${pr === null ? 'sin presión' : Math.round(pr) + ' hPa'} · humedad ${horasUTC.map(k => Math.round(HUMEDAD[m0 + k * 3600] ?? NaN)).join(' ')} · ${xs.map(x => `${x.nombre}: nubes ${Math.round(med(x.nb))} %, viento ${Math.round(med(x.v))}`).join('; ')}`);
      return r1(p);
    };
    const m = calc([5, 6, 7, 8], 'mañana'), t = calc([12, 13, 14, 15, 16, 17], 'tarde'), n = calc([18, 19, 20, 21, 22], 'noche');
    return m !== null || t !== null || n !== null ? { fecha, p: m, tarde: t, noche: n, ...(media3 ? { media3 } : {}) } : null;
  }).filter(Boolean);
}

/* El texto de una parte del día, sin lo de cuajar si el día entero ya dice que cuaja o podría (o siempre, con todo): que no
 * salga «Nevada» en el día y «no se espera que cuaje» por la mañana. */
const sinCuajar = (ci, e, todo = false) => (ci && (todo || (e?.p_nv?.[1] ?? 0) >= 20) ? { ...ci, txt: ci.txt.replace(/, (no se espera que cuaje|podría cuajar)/, '') } : ci);

/* El cielo de un día (o de lo que queda de él): icono y texto. De día (8 a 19 h) si quedan horas; si no, lo que queda.
 * Manda, por este orden: tormenta probable, nieve (la mitad de escenarios con 1 cm o más, o que nieve aunque no cuaje), lluvia (60 % de escenarios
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
  const tot = hs.map(x => x.tapa);
  const media = tot.reduce((s, x) => s + x, 0) / tot.length;
  const altas = hs.reduce((s, x) => s + x.alta, 0) / (hs.length || 1);
  const niebla = hs.filter(x => x.niebla).length, nieblaMan = ts.filter(t => { const hr = horaDe(t * 1000); return hr >= 5 && hr <= 11 && nub[t]?.niebla; }).length;
  // Si los modelos no llegan al final del día, se dice hasta qué hora es (las precipitaciones, del ensemble, sí llegan)
  const cubiertas = (dia.length ? dia : ts).filter(t => nub[t]);
  // (va aparte, «hasta»: pegado al texto, «Niebla (hasta las 14 h)» parecía que la niebla se iba a las 14 h)
  const hasta = cubiertas.length < (dia.length ? dia : ts).length && cubiertas.length ? horaDe(Math.max(...cubiertas) * 1000) + 1 : null;
  const modelo = 'media de modelos', posible = !hs.some(x => x.niebla === 2);
  const c = (icono, txt, conHasta = true) => ({ icono, txt, modelo, hasta: conHasta ? hasta : null, nubes: pocas ? null : Math.round(media), altas: pocas ? null : Math.round(altas), niebla_h: niebla });
  // Por orden: tormenta probable, nevada, nieve, tormenta posible, lluvia y nieve, lluvia (abundante), posible nieve,
  // posible lluvia; después, niebla y nubes (con viento fuerte, el icono del viento). Las probabilidades, del ensemble.
  const e = ens || {}, nv = e.p_nv || {};
  // «Lluvia abundante»: la mediana de los escenarios, 15 l/m² o más (la mitad dan eso o más). Hasta el 17/12/2026 era
  // la mitad con 10 o más; lo subió él a 15, como «lluvia abundante» en los iconos de la tabla mensual (IconosDia).
  const mucha = (e.lluvia_p50 ?? 0) >= LLUVIA_ABUNDANTE;
  if (tormenta >= 2) return c('tormenta', 'Tormentas', false);
  if (nv[5] >= 50) return c('nieve_fuerte', 'Nevada', false);
  if (nv[1] >= 50) return c('nieve', 'Nieve', false);
  // Posibles (el sondeo o los rayos, no los dos): manda sobre la lluvia y el sol; el tercer día solo puede ser esto
  if (tormenta === 1) return c(noche ? 'tormenta' : 'tormenta_posible', 'Posibles tormentas', false);
  // Si es probable que nieve (50 %) siempre se dice, cuaje o no: que nadie vea nevar habiendo leído «Lluvia» (lo pidió él,
  // 14/12/2026). Con menos del 20 % de que cuaje 1 cm, «no se espera que cuaje». Ojo: p_lluvia es toda la precipitación.
  // Con lluvia abundante a la vez (la mitad de los escenarios, 10 l/m² o más), las dos cosas (lo pidió él, 17/12/2026)
  const abundante = mucha ? 'Lluvia abundante y nieve' : 'Nieve';
  if (e.p_nieva >= 50) return nv[1] >= 20 ? c('nieve', `${abundante}, podría cuajar`, false) : c('aguanieve', `${abundante}, no se espera que cuaje`, false);
  const algoNieve = e.p_nieva >= 20 || nv[1] >= 20;
  if (algoNieve && e.p_lluvia >= 60) return c('aguanieve', (mucha ? 'Lluvia abundante' : 'Lluvia') + ' y posible nieve', false);
  if (mucha) return c('lluvia_fuerte', 'Lluvia abundante', false);
  if (e.p_lluvia >= 60) return c('lluvia', 'Lluvia', false);
  if (algoNieve) return c('nieve_posible', e.p_lluvia >= 30 && e.p_nieva < e.p_lluvia ? 'Posible lluvia o nieve' : 'Posible nieve', false);
  if (pocas) return null;
  if (e.p_lluvia >= 30) return c(noche ? 'nube' : 'chubasco', 'Posible lluvia');
  // El día entero, solo si es casi todo niebla: con la mañana de niebla y la tarde de sol, va en «nieblas por la mañana»
  if (niebla >= hs.length * (nocheF === undefined && dia.length ? 0.7 : 0.5)) {   // haya o no nubes por encima
    // «Posible» (50 o 60 %): el sol (o la luna) entre la niebla; las barras solas, desde el 70 % (lo pidió él, 13/12/2026)
    return posible ? c(noche ? 'luna_niebla' : 'sol_niebla', 'Posible niebla') : c('niebla', 'Niebla');
  }
  if (viento >= 2) {   // rachas de 70 km/h o más: el viento manda sobre el cielo
    return c('viento', 'Viento fuerte' + (media < 20 ? ', despejado' : media < 50 ? ', poco nuboso' : media < 80 ? ', nuboso' : ', cubierto'));
  }
  const nb = nieblaMan >= 3 ? (posible && !ts.some(t => nub[t]?.niebla === 2) ? ', posibles nieblas por la mañana' : ', nieblas por la mañana') : '';
  // Modelos divididos entre tapado y sol (duda), media parte del rato o más: lo mismo sale una cosa que la otra
  const cerrado = ts.length > 0 && !ts.some(estaMojado) && 2 * ts.filter(humeda).length >= ts.length && CNIEBLA.cerrado.includes(new Date(ts[0] * 1000).getUTCMonth() + 1);
  const dudosas = hs.filter(x => x.duda).length >= hs.length / 2;
  if (dudosas && media >= 40 && media < 80) return c(noche ? 'luna_nube' : 'sol_nube', (cerrado ? 'Nieblas y claros' : 'Nubes y claros') + nb);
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
    // Las rachas las pone el ensemble (conEnsemble); estas, del AROME, solo si falta
    racha_dir: fuerte.rdir ?? null,
  };
}

/* La última pasada del europeo en Open-Meteo (pasada y sale, la hora a la que la puso, en segundos). Recién puesta no está
 * aún en todos sus servidores: se espera 10 min. null si no se puede saber. */
async function pasadaEuropeo(meta = META_EUROPEO) {
  const m = await bajar(meta).catch(() => null);
  return m?.last_run_initialisation_time && Date.now() - m.last_run_availability_time * 1000 > 10 * 60e3 ? { pasada: m.last_run_initialisation_time, sale: m.last_run_availability_time } : null;
}

/* ¿Toca rehacerla? Solo cuando sale una pasada del europeo posterior a la que usó la publicada (lo pidió
 * él, 13/12/2026; antes, cada ~3 h), y esperando a que llegue el HARMONIE de AEMET que le toca, el de 6 h más tarde (con el
 * europeo de las 12 va el HARMONIE de las 18). De los demás se coge lo último que haya. Y pasada la medianoche, que es cuando
 * se fija la temperatura del día que empieza. */
async function toca() {
  const antes = await bajar(PUBLICADO).catch(() => null);
  // Recién pasada la medianoche, siempre: la temperatura del día que empieza se calcula entonces y ya no cambia
  const edad = antes ? Date.now() - Date.parse(antes.generado) : Infinity;
  if (!antes || antes.version !== VERSION || antes.incompleta || antes.corta || !antes.ensemble || !(antes.dias?.length >= 3) || dia(Date.parse(antes.generado)) !== dia(Date.now()) || edad >= MAXIMO) return true;
  const eu = await pasadaEuropeo();
  if (eu && eu.pasada > (antes.europeo ?? 0)) {
    const ha = Date.parse((await bajar(`${HRAYOS}/indice.json`).catch(() => null))?.pasada) / 1000;   // NaN si no se puede mirar
    if (ha >= eu.pasada + 6 * 3600) { console.log('Previsión de Hacinas: hay un europeo nuevo, y su HARMONIE'); return true; }
    if (Date.now() - eu.sale * 1000 > ESPERA) { console.log('Previsión de Hacinas: hay un europeo nuevo; el HARMONIE no llega y no se espera más'); return true; }
    console.log('Previsión de Hacinas: hay un europeo nuevo; se espera al HARMONIE');
    return false;
  }
  const en = await pasadaEuropeo(META_ENS);
  if (en && antes.ensemble_pasada != null && en.pasada > antes.ensemble_pasada) { console.log('Previsión de Hacinas: hay un ensemble nuevo del europeo'); return true; }
  console.log(`Previsión de Hacinas: la publicada es de ${antes.generado} y no hay un europeo nuevo; todavía no toca`);
  return false;
}

async function main() {
  const ahora = Date.now();
  const ctx = vm.createContext({ console, window: { devicePixelRatio: 1 } });
  vm.runInContext(`${fs.readFileSync(SONDEO, 'utf8')}\n;globalThis.Sondeo = Sondeo;`, ctx);
  const S = ctx.Sondeo;
  const europeo = (await pasadaEuropeo())?.pasada;   // antes de bajar nada: si sale otra mientras tanto, se rehace en el pase siguiente
  const ensPasada = (await pasadaEuropeo(META_ENS))?.pasada;
  const [ar, ap] = [await horas(S, MODELOS[0]), await horas(S, MODELOS[1])], ry = await rayos();
  const nie = await niebla(ahora).catch(e => { console.log(`Niebla: ${e.message}`); return null; });
  const tc = await temperaturas();
  // Lo publicado antes, para fijar la temperatura de hoy (ver más abajo)
  const antes = await bajar(PUBLICADO).catch(() => null);
  const hoy = dia(ahora), deHoy = antes && !antes.incompleta && antes.version >= VERSION_TEMP && dia(Date.parse(antes.generado)) === hoy ? antes.dias?.find(x => x.fecha === hoy) : null;
  const fija = /^(ecmwf|arome_hd)(\+(ecmwf|arome_hd))?$/.test(deHoy?.temp?.fuente || '') ? deHoy : null;
  const ens = await ensemble(S, ensPasada, europeo);
  // Sin escenarios del europeo no se publica nunca (ni el nuevo ni el anterior guardado): se deja la que había y se prueba
  // otra vez en el pase siguiente (10 min). El 18/12/2026 a las 11:10 UTC no llegó y salió una sin escenarios ni gráficas
  if (!ens) throw new Error('no ha llegado el ensemble del europeo: se deja la publicada');
  // Los días con precipitación no hay niebla que valga (lo pidió él, 14/12/2026): la niebla, solo con tiempo estable (la
  // presión ya cuenta en su porcentaje). Fuera el porcentaje de todo el día, y con él los iconos y los textos.
  // Con poca (MOJADO.mm), solo el de la franja en la que cae
  if (ens) for (const x of nie || []) {
    const t0 = Date.parse(`${x.fecha}T00:00Z`) / 1000, ts = [];
    for (let t = t0 - 3 * 3600; t < t0 + 25 * 3600; t += 3600) if (dia(t * 1000) === x.fecha && t >= Math.floor(ahora / H) * 3600) ts.push(t);
    const e = ts.length ? ens(ts) : null;
    const todo = e && (e.p_lluvia >= MOJADO.lluvia || e.p_nieva >= MOJADO.nieve);
    if (todo) console.log(`Sin niebla el ${x.fecha}: precipitación ${e.p_lluvia} %, nieve ${e.p_nieva} %`);
    for (const [franja, [de, a]] of Object.entries(FRANJAS)) {
      // Cada dato es lo caído en la hora anterior: el de las 9 h es de 8 a 9
      const mm = r1(Object.entries(tc.lluvia).reduce((s, [t, v]) => { const ms = (t - 3600) * 1000, hr = horaDe(ms); return dia(ms) === x.fecha && hr >= de && hr < a ? s + Math.max(0, v) : s; }, 0));
      if (!todo && mm < MOJADO.mm) continue;
      if (!todo) console.log(`Sin niebla el ${x.fecha} de ${de} a ${a} h: ${mm} mm`);
      mojados.add(`${x.fecha} ${franja}`);
      x[franja] = null;
    }
  }
  const nub = await nubes(nie);
  // Sin ningún europeo la temperatura saldría sin corregir (sus nubes y su viento deciden la corrección): mejor dejar la
  // publicada, si está bien y no es vieja, y probar otra vez en el pase siguiente (10 min). Si no hay otra, se publica
  // marcada (con el AROME, sin corregir) y también se repite.
  const incompleta = !Object.values(tc.h).some(x => x.modelo === 'ecmwf' || x.modelo === 'arome_hd' || x.c);
  if (incompleta) {
    if (antes && !antes.incompleta && antes.dias?.[0]?.temp?.fuente && ahora - Date.parse(antes.generado) < AGUANTA) throw new Error('no hay temperatura corregida: se deja la publicada');
  }
  maximaConNiebla(nie, tc.h);
  // La temperatura de hoy (mínima, máxima y hora a hora) es la de la primera pasada del día y ya no se toca: que el día en
  // curso cambie en cada pasada no es serio (lo pidió él, 13/12/2026). No se fija la víspera porque la mínima falla más
  // (1,9 °C de media frente a 1,3; fijar.py). Lo demás (cielo, niebla, lluvia, tormenta, viento) sí se actualiza.
  // Solo se rehace si cambia el cálculo de la temperatura (VERSION_TEMP), que es por orden suya.
  if (fija) for (const [t, v] of antes.horas) if (dia(t * 1000) === hoy && tc.h[t]) tc.h[t].t = v;
  console.log(`Temperatura de hoy: ${fija ? `la de la primera pasada del día (${fija.tmin} / ${fija.tmax})` : 'se calcula ahora y queda fija'}`);
  const desde = Math.floor(ahora / H) * 3600;
  const todas = [...new Set([...Object.keys(ar), ...Object.keys(ap)].map(Number))].filter(t => t >= desde).sort((a, z) => a - z);
  if (todas.length < 24) throw new Error('ni AROME ni ARPEGE: no se publica');
  const dias = new Map();
  for (const t of todas) {
    const x = { ...(esTercero(t) ? ap[t] : (ar[t] || ap[t])) }, ms = t * 1000, d = dia(ms), hr = horaDe(ms);
    if (!x.modelo) continue;   // el tercer día sin ARPEGE: esa hora no sale
    if (tc.h[t]) { x.t = tc.h[t].t; x.tcrudo = tc.h[t].crudo; x.tfuente = tc.h[t].modelo; }   // temperatura: el europeo, corregido
    if (tc.viento[t]) { x.vmed = tc.viento[t].v; x.vdir = tc.viento[t].dir; }                     // viento medio
    if (tc.presion[t] !== undefined) x.presion = tc.presion[t];
    if (!dias.has(d)) dias.set(d, { fecha: d, franjas: [[], [], [], []] });
    dias.get(d).franjas[Math.floor(hr / 6)].push({ ...x, hr, ts: t, rayos: ry.h[t] || 0 });
  }
  const salida = {
    sitio: 'Hacinas', altitud: ALTITUD, generado: new Date(ahora).toISOString(), rayos: ry.pasada,
    europeo: europeo ?? antes?.europeo ?? null,   // la pasada del europeo, en segundos: con ella se sabe si toca rehacerla
    ensemble_pasada: ensCrudo?.pasada ?? ensPasada ?? antes?.ensemble_pasada ?? null,   // y la del ensemble (los escenarios y su determinista)
    ...(ensCrudo && ensCrudo.pasada !== ensPasada ? { ensemble_anterior: true } : {}),   // no llegó el nuevo: con los escenarios del anterior
    ensemble_km: ensKm,   // malla de los escenarios: 9, o 25 si el de 9 no ha llegado
    ...(detFallo ? { det_fallo: detFallo } : { det_lluvia_km: detKm }),
    rayos_hasta: ry.hasta ? new Date(ry.hasta * 1000).toISOString() : null,
    fuentes: 'AROME, AROME HD y ARPEGE de Météo-France, ICON del DWD y ECMWF (IFS y ensemble) por Open-Meteo (CC BY 4.0); rayos previstos del HARMONIE-AROME, © AEMET',
    correccion: { desde: CORR.desde, hasta: CORR.hasta },
    version: VERSION,
    ...(incompleta ? { incompleta: true } : {}),   // se rehace en el pase siguiente
    // Sin el ARPEGE (o sin el AROME) falta algún día: el 15/12/2026 falló su descarga y la web se quedó con hoy y mañana hasta
    // el europeo siguiente. Así se repite en el pase siguiente (10 min); la temperatura de hoy sigue fija como siempre.
    ...(!Object.keys(ap).length || !Object.keys(ar).length ? { corta: true } : {}),
    niebla: nie || [],   // hoy, mañana y pasado mañana: [{fecha, p (por la mañana, %), tarde, noche}]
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
      if (entero.length >= hs.length && entero.length) {
        r.tmin = r1(Math.min(...entero.map(x => x.t))); r.tmax = r1(Math.max(...entero.map(x => x.t))); r.helada = nivHelada(r.tmin);
        temp.tmin_modelo = r1(Math.min(...entero.map(x => x.crudo))); temp.tmax_modelo = r1(Math.max(...entero.map(x => x.crudo)));
        temp.entero = true;
      }
      if (fija && D.fecha === hoy) { r.tmin = fija.tmin; r.tmax = fija.tmax; r.helada = nivHelada(r.tmin); Object.assign(temp, fija.temp); }
      // Hoy, los escenarios de lluvia y nieve empiezan a las 0 h aunque sea mediodía (lo pidió él, 17/12/2026: si no, parece
      // que no ha llovido cuando ha llovido por la mañana), y la lluvia y la nieve de la tabla son las del día entero
      // (ens_dia), como la mínima y la máxima. El cielo, los textos y lo demás siguen con lo que queda de día (ens)
      const tsDia = [];
      if (ens && D.fecha === hoy) {
        const t0 = Date.parse(`${D.fecha}T00:00Z`) / 1000;
        for (let t = t0 - 3 * 3600; t < t0 + 25 * 3600; t += 3600) if (dia(t * 1000) === D.fecha) tsDia.push(t);
      }
      const eDia = tsDia.length > hs.length ? ens(tsDia) : null;
      const escDe = eDia ? tsDia : hs.map(h => h.ts);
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
        ...(eDia ? { ens_dia: eDia } : {}),
        ...(r.ens ? (e => (e ? { esc: e } : {}))(ens.escenarios(escDe) || (eDia ? ens.escenarios(hs.map(h => h.ts)) : null)) : {}),
        cielo: cieloDelDia(D, nub, r.ens, tor(r), r.viento), empieza: empieza(hs), ambiente: ambiente(hs, nub),
        // El cielo por la mañana (8 a 14 h) y por la tarde (14 a 20 h), para la cabecera de la tabla; hoy, solo lo que
        // queda (si quedan 2 horas o más de esa mitad)
        mitades: [[8, 14, 'Mañana'], [14, 20, 'Tarde']].map(([de, a, nombre]) => {
          const f = hs.filter(h => h.hr >= de && h.hr < a);
          if (f.length < 2) return null;
          const rf = conEnsemble(resumen(f), e(f)), ci = sinCuajar(cieloDelDia({ franjas: [f] }, nub, rf.ens, tor(rf), rf.viento, false), r.ens);
          return ci ? { de, a, nombre, ...ci, txt: ci.txt.replace(/, (posibles )?nieblas por la mañana/, de === 8 ? ', $1nieblas' : '') } : null;
        }).filter(Boolean),
        franjas: D.franjas.map((f, k) => {
          const rf = conEnsemble(resumen(f), e(f));
          return { de: k * 6, a: k * 6 + 6, ...rf,
            cielo: f.length ? sinCuajar(cieloDelDia({ franjas: [f] }, nub, rf.ens, tor(rf), rf.viento, k === 0 || k === 3), r.ens) : null,
            empieza: empieza(f) };
        }) };
    }),
    ensemble: ens ? 'ECMWF ENS (lluvia, nieve y rachas)' : null,
    // Hora a hora (la línea de debajo de la tabla): [t, temperatura corregida, tormenta 0-2 (sondeo y rayos de esa hora),
    // tramo de rayos de AEMET, racha (km/h), dirección de la racha (o null)]. Las rachas, la mediana del ensemble.
    horas: [...dias.values()].slice(0, DIAS).flatMap(D => D.franjas.flat()).map(h => {
      const er = ens && ens.racha ? ens.racha(h.ts) : null;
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
        const ci = sinCuajar(cieloDelDia({ franjas: [f] }, nub, rf.ens, (rf.sondeo >= 1 ? 1 : 0) + (rf.rayos > 0 ? 1 : 0), rf.viento, k * 3 + 1.5 < 8 || k * 3 + 1.5 >= 19), null, true);   // su % de cuajar va aparte
        return { t: Math.min(...f.map(h => h.ts)), de: k * 3, icono: ci ? ci.icono : null, txt: ci ? ci.txt : null,
          ...(e ? { p_lluvia: e.p_lluvia, p_nieva: e.p_nieva, p_cuaja: e.p_cuaja, ll50: e.lluvia_p50, ll90: e.lluvia_p90,
            iso_media: e.iso_media, iso_min: e.iso_min, iso_max: e.iso_max, iso_n: e.iso_n, inv_n: e.inv_n, inv_media: e.inv_media, eng_n: e.eng_n } : {}) };
      });
    }),
    // Nubosidad hora a hora (desde ahora, 4 días): [t, baja, media, alta, niebla (0, 1 posible, 2), de cuántos modelos]
    nubes: Object.entries(nub).map(([t, x]) => [Number(t), ...x.pr_, x.niebla, x.n]).filter(([t]) => t >= desde).sort((a, z) => a[0] - z[0]),
  };
  fs.mkdirSync(SALIDA, { recursive: true });
  fs.writeFileSync(`${SALIDA}/hacinas.json`, JSON.stringify(salida));
  // La rama se rehace entera en cada pase: el ensemble usado se vuelve a guardar siempre, nuevo o anterior
  if (ensCrudo) fs.writeFileSync(`${SALIDA}/ensemble.json.gz`, zlib.gzipSync(JSON.stringify(ensCrudo)));
  console.log(`Previsión de Hacinas: ${salida.dias.map(d => `${d.fecha} T${d.tormenta} N${d.nieve} H${d.helada} R${d.viento} `
    + `mín ${d.tmin} (modelo ${d.temp.tmin_modelo}, ${d.temp.noche}) máx ${d.tmax} (modelo ${d.temp.tmax_modelo}, ${d.temp.dia}) ${d.cielo?.txt}`).join(' · ')}`);
}

(process.argv[2] === '--toca' ? toca().then(si => { process.exitCode = si ? 0 : 1; }) : main()).catch(e => { console.log(`Previsión de Hacinas: ${e.message}`); process.exitCode = 1; });
