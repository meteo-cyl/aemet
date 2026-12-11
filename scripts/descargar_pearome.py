"""Descarga el ensemble de AROME (PE-AROME, Météo-France) para Castilla y León, para la pestaña «Ensembles»
del visor: 25 miembros (el control y 24 perturbados), 2,5 km, unas 48 h, cuatro pasadas al día (03, 09, 15
y 21 UTC).

Fuente: API «Modèle AROME Prévision d'Ensemble» del portal de Météo-France (https://portail-api.meteofrance.fr),
servicio WCS. Datos abiertos (Licence Ouverte Etalab 2.0): se cita «Météo-France» y la hora de la pasada.
Hace falta una cuenta gratuita y su clave: el secreto METEOFRANCE_CLAVE es el «APPLICATION_ID» de OAuth2 (lo
que va detrás de «Basic» en la orden curl de «Générer Token»); con él se pide un token que dura una hora.

Qué se guarda: temperatura a 2 m, lluvia (toda la precipitación, mm en las 6 h anteriores) y nieve (cm en las 6 h
anteriores, con 7 cm por cada 10 mm de agua, como Open-Meteo), CADA 6 HORAS (0, 6, 12… 48 h), para cada miembro, en una rejilla de 0,1° (unos
10 km; se coge el punto de AROME que cae justo en cada nudo) que cubre Castilla y León. Como pesa (unos
2.000 puntos × 25 miembros × 52 horas × 3 variables), va en bloques de 5 × 5 puntos y el visor solo baja el
del sitio que se mira:

  datos/pearome/indice.json       pasada, horas y cómo es la rejilla
  datos/pearome/b_<fila>_<col>.bin   un bloque, JSON comprimido con gzip (.bin y no .gz, para que el hosting
                                  no lo sirva como «ya comprimido»): por punto y variable, 25 listas de valores
                                  (enteros: décimas de °C, de mm y de cm; null si falta)

Cada petición a la API es un miembro, una variable y una hora (no deja pedir un tramo de horas, y pedir un
pueblo cuesta lo mismo que el recuadro entero). Cada hora serían unas 3.900 por pasada, y la clave se quedó sin
cupo el 8/12 (es por minuto); cada 6 h son unas 650 (25 miembros × 3 variables × 9 horas), a LIMITE por
segundo: algo más de una hora.

Solo se bajan las pasadas de PASADAS_UTC (desde el 11/12/2026, las de 21 y 09 UTC). Si la más reciente ya está
descargada (la de --anterior), no se hace nada.

Lo bajado a medias (--parcial): cada GUARDAR_CADA peticiones se guarda en ese fichero lo que ya ha llegado. Si la
descarga se corta (Météo-France sin cupo o caída, o se acaba el tiempo), la Action lo deja en la caché de GitHub y
la siguiente vez, SI ES LA MISMA PASADA, solo pide lo que falta. Si ya hay una pasada más nueva, se tira y se
empieza de cero con la nueva (no tiene sentido completar una vieja).

Uso:  METEOFRANCE_CLAVE=... python3 scripts/descargar_pearome.py [--anterior <indice.json de la vez anterior>]
                                                                  [--parcial <fichero .json.gz>]
"""
import gzip
import json
import os
import re
import socket
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from datetime import datetime, timedelta, timezone

import comun

BASE = "https://public-api.meteofrance.fr/public/pearome/1.0/wcs/MF-NWP-HIGHRES-PEARO{m:03}-0025-FRANCE-WCS/"
TOKEN = "https://portail-api.meteofrance.fr/token"
SALIDA = comun.DATOS / "pearome"
MIEMBROS = 25
# Rejilla: nudos cada 0,1° de LAT0 a LAT1 y de LON0 a LON1 (Castilla y León con un poco de margen).
LAT0, LAT1, LON0, LON1, PASO = 40.0, 43.3, -7.1, -1.7, 0.1
BLOQUE = 5
HORAS_MIN = 48        # una pasada con menos horas que esto se da por incompleta (aún saliendo; enteras llegan a 51 h)
HILOS = 4             # Météo-France tarda en contestar (el 9/12, ~12 s cada una): con 2 no se llegaba al límite
                      # de LIMITE y la descarga pasaba de la hora (se cortaba). LIMITE sigue mandando.
LIMITE = 5 / 60       # (desde el 10/12, 5 por minuto: a 10 por minuto Météo-France frenaba tanto con «sin cupo»
                      # que se quedaba en ~2 por minuto y la pasada no cabía en las 3 h; a 5, ~650 peticiones son
                      # algo más de 2 h si no frena, y lo que no quepa lo sigue el intento siguiente) peticiones por segundo como mucho: el cupo es POR MINUTO y más bajo que los 900 de la
                      # suscripción (lo pone un servidor interno de Météo-France). El 8/12, a 2 por segundo, la mitad
                      # dio «You have exceeded your quota… after <el minuto siguiente>», y a 45 por minuto salieron
                      # de media 21 (esperando al minuto siguiente): unas 21 por minuto, y si salta, se espera (pedir)
ESPERA_429 = 45 * 60  # segundos seguidos de «sin cupo» (429) que se aguantan antes de rendirse (la Action dura hasta 340 min)
GUARDAR_CADA = 20     # peticiones nuevas entre cada guardado de lo bajado a medias (--parcial)
# Qué pasadas se bajan (hora UTC). Desde el 11/12/2026, solo la de las 21 y la de las 09 UTC: Météo-France deja pasar
# unas 2 peticiones por minuto (con «sin cupo» y «no deja conectar» todo el rato), una pasada tarda unas 5 h y cuatro al
# día no caben (se cortaban al 40-88 % y lo bajado se tiraba). La de las 21 UTC está en el visor hacia las 8 de la
# mañana (hora española) y la de las 09 UTC hacia las 8 de la tarde, cuando más se mira; las de 03 y 15 UTC
# saldrían a mediodía y de madrugada. Tienen que coincidir con PEAROME_HORAS de lanzar_aemet.php (visor_cyl).
# Para volver a las cuatro: (3, 9, 15, 21) y las horas de allí.
PASADAS_UTC = (9, 21)
MITAD = 0.5           # lo bajado a medias de una pasada más vieja se termina (en vez de tirarlo) si ya va por aquí
PASO_H = 6            # cada cuántas horas (la lluvia y la nieve, acumuladas en esas horas: cobertura _PT6H)
VARIABLES = {
    # clave: (cobertura, sufijo de la pasada, altura, convertir, primera hora)
    "t": ("TEMPERATURE__SPECIFIC_HEIGHT_LEVEL_ABOVE_GROUND", "", "height(2)", lambda v: (v - 273.15) * 10, 0),
    "p": ("TOTAL_PRECIPITATION__GROUND_OR_WATER_SURFACE", f"_PT{PASO_H}H", None, lambda v: max(v, 0) * 10, PASO_H),
    "n": ("TOTAL_SNOW_PRECIPITATION__GROUND_OR_WATER_SURFACE", f"_PT{PASO_H}H", None, lambda v: max(v, 0) * 0.7 * 10, PASO_H),
}


class Cliente:
    """Peticiones a la API con el token de OAuth2 (se renueva solo si caduca) y sin pasar de LIMITE por segundo."""

    def __init__(self, clave):
        self.clave = clave
        self.token = None
        self.cerrojo = threading.Lock()
        self.turno = threading.Lock()
        self.siguiente = 0.0
        self.avisado = 0.0
        self.explicado = False   # el texto del «sin cupo» de Météo-France, solo la primera vez

    def renovar(self, viejo=None):
        with self.cerrojo:
            if self.token and self.token != viejo:
                return   # otro hilo ya lo ha renovado
            req = urllib.request.Request(TOKEN, data=b"grant_type=client_credentials", method="POST", headers={
                "Authorization": "Basic " + self.clave, "User-Agent": comun.USER_AGENT,
                "Content-Type": "application/x-www-form-urlencoded"})
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    self.token = json.loads(r.read())["access_token"]
            except urllib.error.HTTPError as e:
                sys.exit(f"Météo-France no da el token ({e.code}): ¿está bien el secreto METEOFRANCE_CLAVE?")

    def esperar_turno(self):
        with self.turno:
            ahora = time.monotonic()
            if ahora < self.siguiente:
                time.sleep(self.siguiente - ahora)
            self.siguiente = max(ahora, self.siguiente) + 1 / LIMITE

    def frenar(self, segundos):
        """Que esperen TODOS los hilos (Météo-France ha dicho «sin cupo»): nadie pide nada antes de esa hora."""
        with self.turno:
            self.siguiente = max(self.siguiente, time.monotonic() + segundos)

    def pedir(self, url):
        """Bytes de la respuesta, o None si no existe (404). Reintenta los fallos pasajeros.

        «Sin cupo» (429) no gasta intentos: se espera a la hora que dice Météo-France (el minuto siguiente) y se
        vuelve a probar, todos los hilos a la vez, hasta ESPERA_429 seguidos. El 9/12 (02:50 y 13:50 UTC) nos dijo
        «sin cupo» 5 minutos seguidos nada más empezar, con muy pocas peticiones, y con 5 intentos se rendía.

        «Caída» (no deja ni conectar, o 502/503/504) tampoco gasta intentos: se espera medio minuto y se vuelve a
        probar, todos a la vez, y cuenta en el mismo tiempo de espera que el «sin cupo». El 9/12 (19:50 UTC),
        tras 7 min de «sin cupo», contestó «Connection refused» y con 5 intentos (unos 40 s) se rendía."""
        if not self.token:
            self.renovar()
        ultimo = "?"
        intento = 0
        bloqueado = None   # desde cuándo (monotonic) dura el «sin cupo» o la caída

        def esperar(motivo, segundos):
            """True si hay que seguir esperando (y frena a todos), False si ya se ha esperado demasiado."""
            nonlocal bloqueado
            ahora = time.monotonic()
            if bloqueado is None:
                bloqueado = ahora
            if ahora - bloqueado > ESPERA_429:
                return False
            if ahora - bloqueado >= 120 and ahora - self.avisado >= 300:   # solo los bloqueos largos, y poco
                self.avisado = ahora
                print(f"  Météo-France: {motivo} desde hace {int(ahora - bloqueado) // 60} min; se sigue esperando", flush=True)
                if not self.explicado:   # qué cupo es (por minuto, por hora…): lo dice su respuesta
                    self.explicado = True
                    print(f"    (lo que contesta: {ultimo[:300]})", flush=True)
            self.frenar(segundos)
            return True

        while intento < 5:
            self.esperar_turno()
            token = self.token
            req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token, "User-Agent": comun.USER_AGENT})
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code == 401:
                    self.renovar(token)
                    ultimo = "401 (token)"
                elif e.code == 404:
                    return None
                elif e.code == 429:
                    cuerpo = e.read()[:1500].decode("utf-8", "replace")
                    ultimo = f"429 (demasiadas peticiones): {cuerpo[cuerpo.find('You have'):][:400] if 'You have' in cuerpo else cuerpo[:400]}"
                    if not esperar("sin cupo", 61 - time.time() % 60 + 1):   # al minuto siguiente (y 1 s de margen)
                        break
                    continue                                                  # no gasta intento
                elif e.code in (502, 503, 504):
                    ultimo = f"{e.code} (caída)"
                    if not esperar("caída", 30):
                        break
                    continue
                elif e.code < 500:
                    raise RuntimeError(f"la API respondió {e.code}: {e.read()[:200]!r}") from None
                else:
                    ultimo = f"{e.code} {e.read()[:200]!r}"
                    time.sleep(2 + 3 * intento)
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                ultimo = f"{type(e).__name__}: {e}"
                if isinstance(getattr(e, "reason", e), (ConnectionRefusedError, socket.gaierror)):   # no deja ni conectar
                    if not esperar("caída (no deja conectar)", 30):
                        break
                    continue
                time.sleep(5 + 10 * intento)   # algo que tarda o se corta: reintento normal
            intento += 1
        raise RuntimeError(f"la API no responde ({ultimo}): {url.split('?')[0]}")


def wcs(m, operacion, **campos):
    q = [("service", "WCS"), ("version", "2.0.1")]
    for k, v in campos.items():
        for x in (v if isinstance(v, list) else [v]):
            q.append((k, x))
    return BASE.format(m=m) + operacion + "?" + urllib.parse.urlencode(q)


def tiempos_pasada(cli, ids, pasada):
    """{variable: [segundos desde la pasada]} si la pasada tiene todas las variables y al menos HORAS_MIN horas;
    si no, None."""
    tiempos = {}
    for clave, (cob, sufijo, *_resto) in VARIABLES.items():
        cid = f"{cob}___{pasada}{sufijo}"
        if cid not in ids:
            hay = sorted({i.split(pasada)[1] for i in ids if i.startswith(f"{cob}___{pasada}")})
            print(f"Pasada {pasada}: no está {cob}{sufijo}; hay {hay or 'nada'}")
            return None
        t = cli.pedir(wcs(0, "DescribeCoverage", coverageid=cid))
        texto = (t or b"").decode("utf-8", "replace")
        ejes = re.findall(r"<gmlrgrid:GeneralGridAxis>.*?</gmlrgrid:GeneralGridAxis>", texto, re.S)
        for eje in ejes:
            if re.search(r"gridAxesSpanned>time<", eje):
                coef = re.search(r"coefficients>([^<]*)<", eje)
                tiempos[clave] = [int(float(x)) for x in coef.group(1).split()] if coef else []
        if not tiempos.get(clave):
            return None
    horas = min(max(s) for s in tiempos.values()) // 3600
    print(f"Pasada {pasada}: {horas} h ({', '.join(f'{k} {len(v)}' for k, v in tiempos.items())})")
    if horas < HORAS_MIN:
        print("  incompleta todavía")
        return None
    return tiempos


def pasada_completa(cli, ids):
    """La pasada más reciente de las de PASADAS_UTC que ya tiene todas las variables y al menos HORAS_MIN horas.
    Devuelve (pasada «2026-12-08T15.00.00Z», {variable: [segundos desde la pasada]})."""
    pasadas = sorted({m.group(1) for i in ids for m in [re.search(r"___(\d{4}-\d\d-\d\dT(\d\d)\.\d\d\.\d\dZ)", i)]
                      if m and int(m.group(2)) in PASADAS_UTC}, reverse=True)
    for pasada in pasadas[:3]:
        tiempos = tiempos_pasada(cli, ids, pasada)
        if tiempos:
            return pasada, tiempos
        print("  se mira la anterior")
    return None, None


def n_tareas(tiempos, horas):
    """Cuántas peticiones tiene una pasada entera."""
    return sum(MIEMBROS for k, (_c, _s, _a, _conv, primera) in VARIABLES.items()
               for h in range(primera, horas + 1, PASO_H) if h * 3600 in set(tiempos[k]))


def leer_grib(datos):
    """{(fila, col) de la rejilla: valor} con los puntos de AROME que caen en los nudos de 0,1°."""
    import eccodes
    with tempfile.NamedTemporaryFile(suffix=".grib") as f:
        f.write(datos)
        f.flush()
        with open(f.name, "rb") as g:
            msg = eccodes.codes_grib_new_from_file(g)
            if msg is None:
                raise ValueError("GRIB vacío")
            try:
                lats = eccodes.codes_get_array(msg, "latitudes")
                lons = eccodes.codes_get_array(msg, "longitudes")
                vals = eccodes.codes_get_values(msg)
                falta = eccodes.codes_get(msg, "missingValue") if eccodes.codes_is_defined(msg, "missingValue") else 9999
            finally:
                eccodes.codes_release(msg)
    import numpy as np
    lons = np.where(lons > 180, lons - 360, lons)
    fi, co = (lats - LAT0) / PASO, (lons - LON0) / PASO
    nudo = (np.abs(fi - np.round(fi)) < 0.01) & (np.abs(co - np.round(co)) < 0.01) & (vals != falta)
    return {(int(a), int(b)): float(v) for a, b, v in zip(np.round(fi[nudo]), np.round(co[nudo]), vals[nudo])}


def main():
    clave = os.environ.get("METEOFRANCE_CLAVE", "").strip()
    if not clave:
        sys.exit("Falta el secreto METEOFRANCE_CLAVE (el APPLICATION_ID del portal de Météo-France).")
    anterior = None
    if "--anterior" in sys.argv:
        anterior = comun.leer_json(sys.argv[sys.argv.index("--anterior") + 1], {}).get("pasada")
    parcial = Path(sys.argv[sys.argv.index("--parcial") + 1]) if "--parcial" in sys.argv else None
    cli = Cliente(clave)
    # La lista de pasadas (GetCapabilities): la del miembro 001, como en la prueba que funcionó; si no responde,
    # la de otros (todos tienen las mismas pasadas). El 8/12 la del 000 no respondía.
    capac = None
    for m in (1, 0, 2, 3):
        try:
            capac = cli.pedir(wcs(m, "GetCapabilities", language="eng")).decode("utf-8", "replace")
            break
        except RuntimeError as e:
            print(f"GetCapabilities del miembro {m:03}: {e}", flush=True)
    if capac is None:
        sys.exit("Météo-France no da la lista de pasadas del PE-AROME (GetCapabilities) de ningún miembro.")
    ids = set(re.findall(r"<(?:wcs:)?CoverageId>([^<]+)</", capac))

    def iso_de(p):
        return comun.iso(datetime.strptime(p, "%Y-%m-%dT%H.%M.%SZ").replace(tzinfo=timezone.utc))

    # Lo bajado a medias la vez anterior (si se cortó).
    viejo = {}
    if parcial and parcial.exists():
        try:
            viejo = json.loads(gzip.decompress(parcial.read_bytes()))
        except (OSError, ValueError):
            viejo = {}
    pasada = tiempos = None
    # Si lo bajado a medias es de una pasada más vieja que la última, pero aún más nueva que la que tiene el visor
    # y ya iba por más de la mitad, se termina esa (y se publica) en vez de tirarlo: la siguiente vez, la nueva.
    p_vieja = viejo.get("pasada")
    if p_vieja and viejo.get("hecho") and (anterior is None or iso_de(p_vieja) > anterior):
        t_vieja = tiempos_pasada(cli, ids, p_vieja)
        if t_vieja:
            total_vieja = n_tareas(t_vieja, min(max(s) for s in t_vieja.values()) // 3600)
            if len(viejo["hecho"]) >= MITAD * total_vieja:
                pasada, tiempos = p_vieja, t_vieja
                print(f"Lo bajado a medias de la {p_vieja} va por {len(viejo['hecho'])} de {total_vieja}: se termina esa")
    if not pasada:
        pasada, tiempos = pasada_completa(cli, ids)
    if not pasada:
        sys.exit("No hay ninguna pasada completa del PE-AROME.")
    inicio = datetime.strptime(pasada, "%Y-%m-%dT%H.%M.%SZ").replace(tzinfo=timezone.utc)
    if anterior == comun.iso(inicio):
        print(f"La pasada {comun.iso(inicio)} ya estaba descargada: nada que hacer.")
        return
    horas = min(max(s) for s in tiempos.values()) // 3600
    filas, cols = round((LAT1 - LAT0) / PASO) + 1, round((LON1 - LON0) / PASO) + 1
    zona = [f"lat({LAT0 - 0.01:.2f},{LAT1 + 0.01:.2f})", f"long({LON0 - 0.01:.2f},{LON1 + 0.01:.2f})"]

    # hecho["t_3_12"] = [[fila, col, valor], …]: lo que ya ha llegado de cada petición (variable, miembro, hora)
    hecho = {}
    if viejo.get("pasada") == pasada:
        hecho = viejo.get("hecho", {})
        print(f"Lo bajado a medias de esta misma pasada: {len(hecho)} peticiones ya hechas; se sigue desde ahí")
    elif viejo:
        print(f"Lo bajado a medias era de otra pasada ({viejo.get('pasada')}): se empieza de cero con la {pasada}")

    def guardar_parcial():
        if parcial:
            parcial.parent.mkdir(parents=True, exist_ok=True)
            tmp = parcial.with_name(parcial.name + ".tmp")
            tmp.write_bytes(gzip.compress(json.dumps({"pasada": pasada, "hecho": hecho}, separators=(",", ":")).encode(), 6))
            tmp.replace(parcial)

    tareas = []
    for k, (cob, sufijo, altura, _conv, primera) in VARIABLES.items():
        segundos = set(tiempos[k])
        for h in range(primera, horas + 1, PASO_H):
            if h * 3600 in segundos:
                tareas += [(k, m, h) for m in range(MIEMBROS)]
    total = len(tareas)
    tareas = [t for t in tareas if "{}_{}_{}".format(*t) not in hecho]
    fallos = []
    nuevas = [0]
    cerrojo = threading.Lock()

    def una(tarea):
        k, m, h = tarea
        cob, sufijo, altura, conv, _ = VARIABLES[k]
        subsets = ([altura] if altura else []) + [f"time({h * 3600})"] + zona
        try:
            datos = cli.pedir(wcs(m, "GetCoverage", coverageid=f"{cob}___{pasada}{sufijo}",
                                  format="application/wmo-grib", subset=subsets))
            if datos is None:
                raise RuntimeError("no existe (404)")
            puntos = leer_grib(datos)
        except Exception as e:   # noqa: BLE001 — se cuentan y, si son muchos, no se publica
            with cerrojo:
                fallos.append(f"{k} m{m:02} +{h} h: {e}")
            return
        with cerrojo:
            hecho[f"{k}_{m}_{h}"] = [[fi, co, round(conv(v))] for (fi, co), v in puntos.items()]
            nuevas[0] += 1
            if nuevas[0] % GUARDAR_CADA == 0:
                guardar_parcial()

    t0 = time.time()
    print(f"{len(tareas)} peticiones ({MIEMBROS} miembros, {horas} h, {len(VARIABLES)} variables"
          + (f"; {total - len(tareas)} ya estaban" if total > len(tareas) else "") + ")…")
    with ThreadPoolExecutor(HILOS) as hilos:
        for i, _ in enumerate(hilos.map(una, tareas), 1):
            if i % 50 == 0:   # unos 10 min a 5 por minuto, para ver cómo va
                hechas = total - len(tareas) + i
                print(f"  {hechas}/{total} ({100 * hechas // total} %) en {(time.time() - t0) / 60:.0f} min"
                      f" ({len(fallos)} fallos)", flush=True)
    print(f"Hecho en {time.time() - t0:.0f} s: {len(fallos)} fallos")
    for f in fallos[:10]:
        print("  ", f)
    guardar_parcial()
    if len(fallos) > 0.05 * total:
        sys.exit(f"Demasiados fallos: no se guarda esta pasada (en el visor sigue la anterior). Lo que sí ha llegado "
                 f"({len(hecho)} de {total}) queda guardado para la próxima vez, si es la misma pasada.")

    # valores[variable][(fila, col)][miembro][hora] (enteros, ya convertidos)
    valores = {k: {} for k in VARIABLES}
    for clave_t, puntos in hecho.items():
        k, m, h = clave_t.split("_")
        m, h = int(m), int(h)
        for fi, co, v in puntos:
            serie = valores[k].setdefault((fi, co), [[None] * (horas + 1) for _ in range(MIEMBROS)])
            if h <= horas:
                serie[m][h] = v
    if not valores["t"]:
        sys.exit("Ningún punto de la rejilla en los datos: ¿ha cambiado la rejilla de AROME?")

    SALIDA.mkdir(parents=True, exist_ok=True)
    for viejo in SALIDA.glob("b_*.bin"):
        viejo.unlink()
    bloques = 0
    for bf in range(0, filas, BLOQUE):
        for bc in range(0, cols, BLOQUE):
            puntos = {}
            for fi in range(bf, min(bf + BLOQUE, filas)):
                for co in range(bc, min(bc + BLOQUE, cols)):
                    if (fi, co) in valores["t"]:
                        puntos[f"{fi - bf}_{co - bc}"] = {k: valores[k].get((fi, co)) for k in VARIABLES}
            if not puntos:
                continue
            datos = {"pasada": comun.iso(inicio), "fila0": bf, "col0": bc, "puntos": puntos}
            nombre = f"b_{bf // BLOQUE}_{bc // BLOQUE}.bin"
            (SALIDA / nombre).write_bytes(gzip.compress(json.dumps(datos, separators=(",", ":")).encode(), 9, mtime=0))
            bloques += 1
    indice = {
        "fuente": "Météo-France, PE-AROME (Licence Ouverte Etalab 2.0)",
        "generado": comun.iso(comun.ahora_utc()),
        "pasada": comun.iso(inicio),
        "inicio": int(inicio.timestamp()), "horas": horas, "miembros": MIEMBROS, "paso_h": PASO_H,
        "variables": {"t": "temperatura a 2 m (décimas de °C)",
                      "p": f"precipitación en las {PASO_H} h anteriores (décimas de mm)",
                      "n": f"nieve en las {PASO_H} h anteriores (décimas de cm)"},
        "rejilla": {"lat0": LAT0, "lon0": LON0, "paso": PASO, "filas": filas, "cols": cols, "bloque": BLOQUE},
    }
    comun.escribir_json(SALIDA / "indice.json", indice)
    tam = sum(f.stat().st_size for f in SALIDA.glob("b_*.bin"))
    print(f"PE-AROME {comun.iso(inicio)}: {len(valores['t'])} puntos en {bloques} bloques ({tam / 1e6:.1f} MB)")
    if parcial and parcial.exists():
        parcial.unlink()   # ya está entera: no hace falta guardarla a medias


if __name__ == "__main__":
    main()
