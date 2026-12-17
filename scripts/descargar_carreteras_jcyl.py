"""Descarga las estaciones meteorológicas de carreteras de la Junta de Castilla y León.

Fuente: Junta de Castilla y León, Datos Abiertos — «API de consulta de estaciones meteorológicas
en carreteras» (proyecto Territorio Rural Inteligente). Licencia CC BY 4.0: citar a la Junta.
https://datosabiertos.jcyl.es/web/jcyl/set/es/ciencia-tecnologia/cosultas-estaciones-meteorologicas-carreteras/1285325194636

  - Dos tipos de estación: en silos de sal / centros de conservación («SaltsiloRaw») y a pie de
    carretera para detectar heladas («RoadfrostsensorRaw»).
  - Un registro cada 10 minutos: temperatura, viento medio (km/h), racha de los 10 min, lluvia de
    los 10 min, y en las de carretera también la temperatura del asfalto.
  - El usuario y la contraseña de la API (sc_jcyl_publico) son públicos: vienen en el manual.
  - Las coordenadas no vienen en la API: salen del listado oficial de estaciones, pasado a
    config/carreteras_jcyl_estaciones.csv.

Desde el 9/12/2026 se descarga aquí cada 10 minutos, con AEMET (antes, en la actualización del visor, dos veces
al día). En cada ejecución se piden solo los últimos ~70 minutos; el historial (26 h) se guarda para la
máxima y mínima del día y la racha máxima de la última hora.

LLUVIA: activada desde el 7/12/2026 a petición del usuario. «rainlevel» NO son los mm de los 10 min sino la
intensidad en mm/h (sale de 0,6 en 0,6: 1,2 · 1,8 · 3,0…); hasta el 17/12/2026 se sumaba tal cual y el día
salía 6 veces mayor que en AEMET al lado. En el historial se guarda la intensidad («pi», mm/h) y en cada
ejecución se calcula «p» (mm) con los minutos desde el dato anterior de esa estación: 10 en casi todas, 14-15
en dos de Zamora (ZA_HEDRL, ZA_PUESA); si falta algún dato y el hueco es mayor, se cuentan 10. La marca
"lluvia" del historial dice cómo está guardado ("pi"; antes, "mm" = mm/h ÷ 6, o nada = mm/h) y lo viejo se pasa
una sola vez. Cuando no llueve no manda nada.
Para quitarla: USAR_LLUVIA = False y PODAR_DIAS = 26 / 24.

Uso:  python3 scripts/descargar_carreteras_jcyl.py
"""
import base64
import csv
import json
import urllib.parse
from datetime import datetime, timedelta

import comun

API = "https://bi.territoriointeligente.jcyl.es/pentaho/plugin/cda/api/doQuery"
CDA = "/public/sc_jcyl/verticals/sql/carreteras.cda"
TIPOS = ("SaltsiloRaw", "RoadfrostsensorRaw")
CREDENCIALES = base64.b64encode(b"sc_jcyl_publico:sc_jcyl_publico").decode()   # públicas
LISTADO = comun.RAIZ / "config" / "carreteras_jcyl_estaciones.csv"
HISTORIAL = comun.DATOS / "historial" / "carreteras_jcyl.json"
PROVINCIAS = {"avila": "ES-AV", "burgos": "ES-BU", "leon": "ES-LE", "palencia": "ES-P", "salamanca": "ES-SA",
              "segovia": "ES-SG", "soria": "ES-SO", "valladolid": "ES-VA", "zamora": "ES-ZA"}
USAR_LLUVIA = True    # activada el 7/12/2026 a petición del usuario, aunque los datos sean dudosos
PODAR_DIAS = 8


def num(v, minimo, maximo):
    """Número dentro de un rango creíble, o None."""
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    return v if minimo <= v <= maximo else None


def calcular_lluvia(obs):
    """«p» (mm) de cada lectura de una estación: su intensidad («pi», mm/h) por los minutos desde la anterior."""
    anterior = None
    for h in sorted(obs, key=comun.leer_iso):
        momento, v = comun.leer_iso(h), obs[h]
        minutos = (momento - anterior).total_seconds() / 60 if anterior else 10
        if not 10 <= minutos <= 15:
            minutos = 10
        v["p"] = None if v.get("pi") is None else round(v["pi"] * minutos / 60, 3)
        anterior = momento


def consultar(tipo, desde):
    q = urllib.parse.urlencode({
        "path": CDA, "dataAccessId": tipo, "paramstart": desde.strftime("%Y-%m-%d %H:%M:%S"),
        "paramfinish": "", "paramentityid": "", "paramprovince": "", "outputType": "json",
    })
    d = json.loads(comun.descargar(f"{API}?{q}", {"Authorization": f"Basic {CREDENCIALES}"}, tiempo=120))
    cols = [m["colName"] for m in d["metadata"]]
    return [dict(zip(cols, fila)) for fila in d["resultset"]]


def main():
    ahora = comun.ahora_utc()
    hist = comun.leer_json(HISTORIAL, {"ultima": None, "estaciones": {}, "lluvia": "pi"})
    if hist.get("lluvia") != "pi":   # historial de antes: «p» en mm/h (sin marca) o en mm/h ÷ 6 ("mm")
        factor = 6 if hist.get("lluvia") == "mm" else 1
        for obs in hist["estaciones"].values():
            for v in obs.values():
                v["pi"] = None if v.get("p") is None else round(v["p"] * factor, 2)
        hist["lluvia"] = "pi"
    with open(LISTADO, encoding="utf-8") as f:
        listado = {e["id"]: e for e in csv.DictReader(f)}

    # Desde la última lectura guardada (con margen), y como mucho 25 h atrás.
    desde = ahora - timedelta(hours=25)
    if hist["ultima"]:
        desde = max(desde, comun.leer_iso(hist["ultima"]) - timedelta(minutes=70))
    leidos = 0
    for tipo in TIPOS:
        for r in consultar(tipo, desde.replace(tzinfo=None)):
            sid, hora = r.get("entityid"), r.get("timeinstant")
            if not sid or not hora:
                continue
            hora = comun.iso(comun.leer_iso(hora))
            hist["estaciones"].setdefault(sid, {})[hora] = {
                "t": num(r.get("temperature"), -35, 48),
                "vv": num(r.get("windspeed"), 0, 250),
                "dv": num(r.get("winddirection"), 0, 360),
                "racha": num(r.get("windgust"), 0, 300),
                "pi": num(r.get("rainlevel"), 0, 360) if USAR_LLUVIA else None,   # intensidad, mm/h
                "hr": num(r.get("relativehumidity"), 1, 100),
                "td": num(r.get("dewpoint"), -60, 40),
                "tc": num(r.get("roadtemperature"), -40, 70),   # calzada: solo las RoadfrostsensorRaw
            }
            leidos += 1
    hist["ultima"] = comun.iso(ahora)

    medianoche = datetime.combine(ahora.astimezone(comun.HORA_LOCAL).date(), datetime.min.time(), comun.HORA_LOCAL)
    salida = []
    for sid, obs in list(hist["estaciones"].items()):
        obs = comun.podar(obs, ahora, dias=PODAR_DIAS)
        hist["estaciones"][sid] = obs
        calcular_lluvia(obs)
        if not obs:
            del hist["estaciones"][sid]
            continue
        e = listado.get(sid)
        if not e:
            continue
        serie = sorted((comun.leer_iso(h), v) for h, v in obs.items())
        ultima, actual = serie[-1]
        if ahora - ultima > timedelta(hours=3):
            continue

        def valores(campo, desde):
            return [v[campo] for h, v in serie if h > desde and v.get(campo) is not None]

        hoy = valores("t", medianoche)
        # Lluvia de hoy: solo si hay lecturas desde las 00:00 (o casi) hasta ahora.
        cubre_hoy = any(medianoche - timedelta(minutes=20) <= h <= medianoche + timedelta(minutes=40) for h, _ in serie)
        phoy = valores("p", medianoche) if cubre_hoy else []
        rachas = valores("racha", ultima - timedelta(hours=1))
        calzada = valores("tc", ultima - timedelta(hours=1))
        p1, p24 = valores("p", ultima - timedelta(hours=1)), valores("p", ultima - timedelta(hours=24))
        p7 = valores("p", ultima - timedelta(days=7))
        if actual.get("t") is None and actual.get("vv") is None:
            continue
        salida.append({
            "id": sid, "nombre": e["municipio"], "lat": float(e["lat"]), "lon": float(e["lon"]), "alt": None,
            "prov": PROVINCIAS.get(e["provincia"]), "hora": comun.iso(ultima),
            "t": comun.redondear(actual.get("t")),
            "tmax": comun.redondear(max(hoy)) if hoy else None,
            "tmin": comun.redondear(min(hoy)) if hoy else None,
            "p1h": comun.redondear(sum(p1)) if p1 else None,
            "p24h": comun.redondear(sum(p24)) if p24 else None,
            "p7d": comun.redondear(sum(p7)) if p7 else None,
            "p7d_h": len(p7) // 6,
            "phoy": comun.redondear(sum(phoy)) if phoy else None,
            "vv": comun.redondear(actual.get("vv"), 0),
            "dv": comun.redondear(actual.get("dv"), 0),
            "racha": comun.redondear(max(rachas), 0) if rachas else None,
            **({"hr": None, "td": None}
               if comun.humedad_atascada([(v.get("t"), v.get("hr")) for h, v in serie if h > ultima - timedelta(hours=24)])
               else comun.humedad(actual.get("hr"), actual.get("td"), actual.get("t"))),
            "tc": comun.redondear(calzada[-1]) if calzada else None,
        })

    comun.escribir_json(HISTORIAL, hist)
    n = comun.escribir_red("carreteras", "Junta CyL (carreteras)", "©Junta de Castilla y León (CC BY 4.0)", salida)
    comun.escribir_series("carreteras", {e["id"]: hist["estaciones"][e["id"]] for e in salida})
    print(f"Junta CyL (carreteras): {leidos} lecturas nuevas, {n} estaciones en el mapa")


if __name__ == "__main__":
    main()
