"""Descarga los últimos datos de todas las estaciones automáticas de AEMET (sin clave).

Fuente: aemet.es, «Hoy y últimos días» → «Descarga de datos georreferenciados»
(https://www.aemet.es/es/eltiempo/observacion/ultimosdatos). AEMET actualiza ese fichero
cada diez minutos. Su nota legal permite reutilizar la información citando a AEMET.

El fichero (.tar.gz) trae, para Península y Baleares (PB) y Canarias (CN):
  horarios/<variable>/  -> 24 capas horarias (temp, prec, vien, rach…)
  diarios/<variable>/   -> 8 capas diarias (tmax, tmin, pre-0024…)
Los nombres de las estaciones salen de la propia página.

Y, si hay clave (AEMET_API_KEY), lo de cada 10 minutos de AEMET OpenData (observacion/convencional/diezminutal/
todas, que no sale en su documentación pero funciona; trae solo la última hora): la temperatura, humedad y
viento actuales pasan a ser los de hace 10-20 minutos en vez de los de la última hora en punto, la lluvia de la
última hora sale de sumar sus seis tramos y la máxima y la mínima de hoy cuentan también esos valores. La
clave de AEMET caduca a los 3 meses: si no hay clave, no vale o AEMET no responde, se queda todo como antes
(horario) y se deja aviso en CLAVE_MAL (el workflow abre con ello una issue en GitHub, que llega por
correo). Lo de cada 10 minutos se va guardando (48 h, en datos/series/aemet_10min.json) y entra también en la
serie de las gráficas, que así tiene un punto cada 10 minutos donde lo hay (ver serie_con_diez).

Uso:  python3 scripts/descargar_aemet.py
"""
import io
import json
import os
import re
import urllib.error
import urllib.request
import tarfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import comun

PAGINA = "https://www.aemet.es/es/eltiempo/observacion/ultimosdatos"
BASE = "https://www.aemet.es"

DIEZ = "https://opendata.aemet.es/opendata/api/observacion/convencional/diezminutal/todas"
CLAVE_MAL = Path("/tmp/aemet_clave_mal.txt")
# Lo de cada 10 minutos de las últimas 48 h, para las gráficas (OpenData solo da la última hora: se va juntando).
# Va en la rama «datos» con las series, pero no se sube al visor: lo que se sube es la serie ya unida.
DIEZ_GUARDADO = comun.DATOS / "series" / "aemet_10min.json"
# Lo de cada 10 minutos: nuestro nombre -> (campo, su bandera de calidad, factor). El viento viene en m/s.
CAMPOS10 = {"t": ("TA", "QTA", 1), "hr": ("HR", "QHR", 1), "vv": ("VV10m", "QVV10m", 3.6),
            "racha": ("VMAX10m", "QVMAX10m", 3.6), "dv": ("DV10m", "QDV10m", 1), "p": ("PREC", "QPREC", 1)}

# Rumbos de la descarga (de donde viene el viento) a grados. «c» = calma.
RUMBOS = {"N": 0, "NE": 45, "E": 90, "SE": 135, "S": 180, "SW": 225, "W": 270, "NW": 315}


def num(v):
    """Número o None. «Ip» (lluvia inapreciable, menos de 0,1 mm) cuenta como 0."""
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        if v.strip().lower() == "ip":
            return 0.0
        try:
            return float(v.replace(",", "."))
        except ValueError:
            return None
    return None


def leer_capas(tar_bytes):
    """Devuelve {(tipo, variable, ambito): [(fecha_del_nombre, features), ...]} ordenado por fecha."""
    capas = defaultdict(list)
    with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:gz") as tar:
        for m in tar.getmembers():
            if not m.isfile() or not m.name.endswith(".geojson"):
                continue
            # udat_HH_PB_LOCL_temp_20261207T120000+0100_1796644457.geojson
            partes = m.name.rsplit("/", 1)[-1].split("_")
            if len(partes) < 7:
                continue
            tipo, ambito, variable, fecha = partes[1], partes[2], partes[4], partes[5]
            datos = json.load(tar.extractfile(m))
            capas[(tipo, variable, ambito)].append((fecha, datos.get("features", [])))
    for lista in capas.values():
        lista.sort(key=lambda x: x[0])
    return capas


def fecha10(f):
    """«2026-12-08T21:10:00» (UTC, a veces con zona) -> datetime UTC."""
    f = f.replace("Z", "")
    m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)([+-]\d\d:?\d\d)?$", f)
    if not m:
        return None
    d = datetime.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S")
    if m.group(2):
        z = m.group(2).replace(":", "")
        d -= timedelta(hours=int(z[:3]), minutes=int(z[0] + z[3:]))
    return d.replace(tzinfo=timezone.utc)


ALTITUDES = {}   # IDEMA -> altitud (m), del diezminutal de OpenData (17/12/2026); sin clave, la ficha la saca del relieve


def diezminutal():
    """{IDEMA: [(datetime UTC, {t, hr, vv, racha, dv, p}), …]} de la última hora, en orden; o {} si no se puede."""
    clave = os.environ.get("AEMET_API_KEY", "").strip()
    if not clave:
        return {}
    try:
        meta = json.loads(comun.texto(comun.descargar(DIEZ, {"api_key": clave, "Accept": "application/json"})))
        estado = meta.get("estado")
        if estado in (401, 403) or "api key" in str(meta.get("descripcion", "")).lower():
            CLAVE_MAL.write_text(f"AEMET OpenData: {meta.get('descripcion')} ({estado})")
            print(f"AEMET cada 10 min: la clave no vale ({meta.get('descripcion')}): se queda lo horario")
            return {}
        if estado != 200 or not meta.get("datos"):
            print(f"AEMET cada 10 min: no hay datos ahora ({estado} {meta.get('descripcion')}): se queda lo horario")
            return {}
        filas = json.loads(comun.texto(comun.descargar(meta["datos"], tiempo=90)))
    except (RuntimeError, ValueError, urllib.error.URLError) as e:
        print(f"AEMET cada 10 min: {e}: se queda lo horario")
        return {}
    por = {}
    for fila in filas:
        # Altitud de la estación (m), la de AEMET. No se ha visto el fichero con la clave: se prueban los nombres
        # posibles y el registro dice cuántas salen (si ninguna, la ficha del visor la saca del relieve, con «≈»).
        alt = next((num(fila.get(k)) for k in ("ALT", "alt", "ALTITUD", "altitud") if num(fila.get(k)) is not None), None)
        if fila.get("IDEMA") and alt is not None:
            ALTITUDES[fila["IDEMA"]] = alt
        idema, cuando = fila.get("IDEMA"), fecha10(str(fila.get("Fecha") or ""))
        if not idema or not cuando:
            continue
        v = {}
        for nombre, (campo, bandera, factor) in CAMPOS10.items():
            x = num(fila.get(campo))
            q = fila.get(bandera)
            if x is not None and not (isinstance(q, (int, float)) and q >= 3):   # 3 o más: dato dudoso o malo
                v[nombre] = round(x * factor, 1)
        if v:
            por.setdefault(idema, []).append((cuando, v))
    for lista in por.values():
        lista.sort(key=lambda x: x[0])
    print(f"AEMET cada 10 min: {sum(len(x) for x in por.values())} datos de {len(por)} estaciones, {len(ALTITUDES)} con altitud"
          + ("" if ALTITUDES else f" (campos: {sorted(filas[0])[:40] if filas else []})"))
    return por


def main():
    pagina = comun.texto(comun.descargar_fresca(PAGINA))
    enlace = re.search(r'/es/geojson/download/udat/udat_descarga_\d+\.tar\.gz', pagina)
    if not enlace:
        raise SystemExit("No se encontró el enlace de descarga en la página de AEMET.")
    nombres = dict(re.findall(r'\{"id":"([0-9A-Z]+)","nombre":"([^"]*)"\}', pagina))

    capas = leer_capas(comun.descargar(BASE + enlace.group(0)))
    est = {}  # IDEMA -> dict

    def ficha(f):
        p = f["properties"]
        idema = p.get("IDEMA")
        if not idema:
            return None, p
        if idema not in est:
            lon, lat = f["geometry"]["coordinates"][:2]
            est[idema] = {"id": idema, "nombre": nombres.get(idema, idema), "lat": lat, "lon": lon,
                          "alt": None, "horas": defaultdict(dict), "dias": defaultdict(dict)}
        return est[idema], p

    for ambito in ("PB", "CN"):
        for variable, campo in (("temp", "TA"), ("prec", "PREC"), ("vien", "VV10m"), ("rach", "VMAX10m"),
                                ("hume", "HR")):
            for _, features in capas.get(("HH", variable, ambito), []):
                for f in features:
                    e, p = ficha(f)
                    if not e or not p.get("FINT"):
                        continue
                    h = e["horas"][comun.iso(comun.leer_iso(p["FINT"]))]
                    h[variable] = num(p.get(campo))
                    if variable == "vien":
                        h["dv"] = RUMBOS.get(p.get("DV10m"))
        for variable in ("tmax", "tmin", "pre-0024"):
            for fecha, features in capas.get(("DD", variable, ambito), []):
                for f in features:
                    e, p = ficha(f)
                    if e:
                        e["dias"][fecha[:8]][variable] = num(p.get(variable))

    diez = diezminutal()
    provincias = comun.Provincias()
    ahora = comun.ahora_utc()
    salida = []
    series = {}
    for e in est.values():
        prov = provincias.de(e["lat"], e["lon"])
        if not prov or not e["horas"]:
            continue
        series[e["id"]] = {h: {"t": v.get("temp"), "p": v.get("prec"), "vv": v.get("vien"), "racha": v.get("rach"), "dv": v.get("dv")}
                           for h, v in e["horas"].items()}
        horas = sorted(e["horas"])
        con_t = [h for h in horas if e["horas"][h].get("temp") is not None]
        ultima = con_t[-1] if con_t else horas[-1]
        act = e["horas"][ultima]
        reciente = (ahora - comun.leer_iso(ultima)).total_seconds() <= 90 * 60
        lluvias = [e["horas"][h].get("prec") for h in horas]
        lluvias = [x for x in lluvias if x is not None]
        dias = sorted(e["dias"])
        hoy = e["dias"][dias[-1]] if dias else {}
        semana = [e["dias"][d].get("pre-0024") for d in dias[-7:]]
        semana = [x for x in semana if x is not None]
        # Lluvia de hoy: las horas desde las 00:00 peninsulares (el fichero trae las 24 últimas); si no
        # llegan a la medianoche, la capa diaria de hoy.
        medianoche = datetime.combine(ahora.astimezone(comun.HORA_LOCAL).date(), datetime.min.time(), comun.HORA_LOCAL)
        de_hoy = [e["horas"][h].get("prec") for h in horas if comun.leer_iso(h) > medianoche]
        de_hoy = [x for x in de_hoy if x is not None]
        if horas and comun.leer_iso(horas[0]) <= medianoche + timedelta(hours=1) and de_hoy:
            phoy = comun.redondear(sum(de_hoy))
        else:
            phoy = e["dias"].get(ahora.astimezone(comun.HORA_LOCAL).strftime("%Y%m%d"), {}).get("pre-0024")
        fila = {
            "id": e["id"], "nombre": e["nombre"], "lat": e["lat"], "lon": e["lon"], "alt": ALTITUDES.get(e["id"]), "prov": prov,
            "hora": ultima,
            "t": act.get("temp"),
            "tmax": hoy.get("tmax"), "tmin": hoy.get("tmin"),
            "p1h": act.get("prec") if reciente else None,
            "p24h": comun.redondear(sum(lluvias)) if len(lluvias) >= 20 else None,
            "p7d": comun.redondear(sum(semana)) if semana else None,
            "p7d_h": len(semana) * 24 if len(semana) < 7 else None,
            "phoy": phoy,
            "vv": act.get("vien"), "dv": act.get("dv"), "racha": act.get("rach"),
            **comun.humedad(act.get("hume"), t=act.get("temp")),
        }
        salida.append(fila)

    guardado = guardar_diez(diez, series, ahora)
    # Lo de cada 10 minutos, con todo lo guardado y no solo con lo de esta vez: la respuesta de AEMET no siempre
    # trae la última lectura que ya dio en la anterior, y la estación volvía atrás (a la hora en punto).
    medianoche = datetime.combine(ahora.astimezone(comun.HORA_LOCAL).date(), datetime.min.time(), comun.HORA_LOCAL)
    for fila in salida:
        obs = guardado.get(fila["id"])
        if obs:
            mejorar_con_diez(fila, sorted((c, v) for c, v in obs.items() if ahora - c <= timedelta(hours=26)), ahora, medianoche)
    series = {sid: serie_con_diez(horas, guardado.get(sid)) for sid, horas in series.items()}
    n = comun.escribir_red("aemet", "AEMET", "AEMET", salida)
    comun.escribir_series("aemet", series)
    print(f"AEMET: {n} estaciones ({len(nombres)} nombres en la página)")


def mejorar_con_diez(fila, lista, ahora, medianoche):
    """Pone en la fila lo de cada 10 minutos, si es más nuevo que lo horario."""
    if not lista:
        return
    ultimo = max((c for c, v in lista if v.get("t") is not None), default=None)
    if not ultimo or ultimo <= comun.leer_iso(fila["hora"]) or (ahora - ultimo).total_seconds() > 90 * 60:
        return
    v = dict(lista)[ultimo]
    fila["hora"] = comun.iso(ultimo)
    fila["t"] = v["t"]
    if v.get("vv") is not None:
        fila["vv"], fila["dv"] = round(v["vv"]), v.get("dv")
    hora = [x for c, x in lista if ultimo - c < timedelta(hours=1)]
    rachas = [x["racha"] for x in hora if x.get("racha") is not None]
    if rachas:
        fila["racha"] = round(max(rachas))
    lluvias = [x["p"] for x in hora if x.get("p") is not None]
    if len(lluvias) == 6:
        fila["p1h"] = comun.redondear(sum(lluvias))
    if v.get("hr") is not None:
        fila.update(comun.humedad(v["hr"], t=v["t"]))
    de_hoy = [x["t"] for c, x in lista if c > medianoche and x.get("t") is not None]
    if de_hoy:
        fila["tmax"] = max([x for x in (fila["tmax"], *de_hoy) if x is not None])
        fila["tmin"] = min([x for x in (fila["tmin"], *de_hoy) if x is not None])


def guardar_diez(diez, series, ahora):
    """Une lo de cada 10 minutos de esta vez con lo guardado, se queda con las últimas 48 h de las estaciones
    de la serie y lo guarda. Devuelve {IDEMA: {datetime UTC: {t, p, vv, racha, dv}}}."""
    campos = ["t", "p", "vv", "racha", "dv", "hr"]   # los de la serie (sin «tc», que es solo de carreteras) y la humedad
    todas = {}
    previo = comun.leer_json(DIEZ_GUARDADO, None)
    if previo and isinstance(previo.get("campos"), list) and set(previo["campos"]) <= set(campos):   # uno anterior sin «hr», también
        campos_previos = previo["campos"]
        base = comun.leer_iso(previo["base"])
        for sid, filas in previo["estaciones"].items():
            todas[sid] = {base + timedelta(minutes=f[0]): dict(zip(campos_previos, f[1:])) for f in filas}
    for sid, lista in diez.items():
        destino = todas.setdefault(sid, {})
        for cuando, v in lista:
            destino[cuando.replace(second=0)] = {c: v.get(c) for c in campos}
    limite = ahora - timedelta(hours=comun.SERIES_HORAS)
    base = limite.replace(second=0, microsecond=0)
    todas = {sid: {c: v for c, v in obs.items() if limite < c <= ahora + timedelta(minutes=30)}
             for sid, obs in todas.items() if sid in series}
    todas = {sid: obs for sid, obs in todas.items() if obs}
    comun.escribir_json(DIEZ_GUARDADO, {
        "generado": comun.iso(ahora), "base": comun.iso(base), "campos": campos,
        "estaciones": {sid: [[int((c - base).total_seconds() // 60)] + [obs[c].get(x) for x in campos] for c in sorted(obs)]
                       for sid, obs in todas.items()}})
    return todas


def serie_con_diez(horas, diez):
    """La serie de una estación para la gráfica: lo horario ({hora ISO: valores}, las últimas 24 h) con lo de
    cada 10 minutos ({datetime: valores}) donde lo hay.

    En la serie, «p» es la lluvia desde la lectura anterior y la gráfica la va sumando, así que cada hora va
    entera de una forma o de otra: si están sus seis tramos de 10 minutos con lluvia, van esos seis (y no el
    dato horario); si falta alguno y ya está el dato horario, los tramos que haya van sin lluvia (temperatura
    y viento sí) y la lluvia de la hora la pone el dato horario; la hora que aún no tiene dato horario (la que
    está en curso) va con sus tramos tal cual. Las horas de hace más de 24 h que ya no trae el fichero horario
    se quedan como estaban en la serie guardada."""
    if not diez:
        return horas
    ultima = max((comun.leer_iso(h) for h in horas), default=None)

    def fin(c):   # la hora en punto en que termina su hora: 23:10 … 00:00 -> 00:00
        return c if c.minute == 0 else c.replace(minute=0) + timedelta(hours=1)

    vistas = {}

    def completa(f):
        if f not in vistas:
            vistas[f] = all((diez.get(f - timedelta(minutes=m)) or {}).get("p") is not None for m in range(0, 60, 10))
        return vistas[f]

    salida = {}
    for c, v in diez.items():
        f = fin(c)
        if completa(f) or ultima is None or f > ultima:
            salida[comun.iso(c)] = v
        elif c != f:
            salida[comun.iso(c)] = {**v, "p": None}
    for h, v in horas.items():
        if not completa(comun.leer_iso(h)):
            salida[h] = v
    return salida


if __name__ == "__main__":
    try:
        main()
    except (Exception, SystemExit) as e:   # el motivo, a la vista en el resumen de la ejecución
        print(f"::error::AEMET: {type(e).__name__}: {e}")
        raise
