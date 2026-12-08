"""Descarga los últimos datos de todas las estaciones automáticas de AEMET (sin clave).

Fuente: aemet.es, «Hoy y últimos días» → «Descarga de datos georreferenciados»
(https://www.aemet.es/es/eltiempo/observacion/ultimosdatos). AEMET actualiza ese fichero
cada diez minutos. Su nota legal permite reutilizar la información citando a AEMET.

El fichero (.tar.gz) trae, para Península y Baleares (PB) y Canarias (CN):
  horarios/<variable>/  -> 24 capas horarias (temp, prec, vien, rach…)
  diarios/<variable>/   -> 8 capas diarias (tmax, tmin, pre-0024…)
Los nombres de las estaciones salen de la propia página.

Uso:  python3 scripts/descargar_aemet.py
"""
import io
import json
import re
import tarfile
from collections import defaultdict
from datetime import datetime, timedelta

import comun

PAGINA = "https://www.aemet.es/es/eltiempo/observacion/ultimosdatos"
BASE = "https://www.aemet.es"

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


def main():
    pagina = comun.texto(comun.descargar(PAGINA))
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
        salida.append({
            "id": e["id"], "nombre": e["nombre"], "lat": e["lat"], "lon": e["lon"], "alt": None, "prov": prov,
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
        })

    n = comun.escribir_red("aemet", "AEMET", "AEMET", salida)
    comun.escribir_series("aemet", series)
    print(f"AEMET: {n} estaciones ({len(nombres)} nombres en la página)")


if __name__ == "__main__":
    main()
