"""Rayos del satélite Meteosat de Tercera Generación (EUMETSAT, Lightning Imager), cada 10 minutos.

Producto: LI L2 Lightning Flashes (LFL), colección EO:EUM:DAT:0691. Licencia CC BY 4.0.
Atribución: «Contains modified EUMETSAT Meteosat (MTG) data <año>».
EUMETSAT publica un fichero por cada 10 minutos, unos 20 segundos después de que termine.

Necesita una cuenta gratuita de EUMETSAT y sus claves de API (https://api.eumetsat.int/api-key/)
en las variables de entorno EUMETSAT_CONSUMER_KEY y EUMETSAT_CONSUMER_SECRET (nunca en el código).
Necesita netCDF4 (pip install -r requirements.txt).

Guarda:
  datos/historial/rayos_eumetsat.json -> rayos ya descargados de las últimas 24 h
  datos/rayos_eumetsat.json           -> lo que pinta el mapa (bloques de 10 min); los de AEMET van aparte,
                                         en datos/rayos.json (capa «Rayos AEMET»)

Uso:  python3 scripts/descargar_rayos_eumetsat.py
"""
import base64
import io
import json
import os
import sys
import tempfile
import urllib.parse
import urllib.request
import zipfile
from datetime import timedelta, timezone

import comun

COLECCION = "EO:EUM:DAT:0691"
API = "https://api.eumetsat.int"
HISTORIAL = comun.DATOS / "historial" / "rayos_eumetsat.json"
SALIDA = comun.DATOS / "rayos_eumetsat.json"
HORAS = 24
POR_VEZ = 40   # ficheros como mucho en cada pasada (la primera vez, las 24 h se completan en 3-4 pasadas)
# Recuadro de España con Canarias y algo de mar alrededor.
LAT_MIN, LAT_MAX, LON_MIN, LON_MAX = 26.5, 45.5, -19.5, 6.0


def token(clave, secreto):
    auth = base64.b64encode(f"{clave}:{secreto}".encode()).decode()
    req = urllib.request.Request(f"{API}/token", data=b"grant_type=client_credentials",
                                 headers={"Authorization": f"Basic {auth}", "User-Agent": comun.USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)["access_token"]


def buscar(desde, hasta):
    """Productos (id, inicio, fin) entre dos fechas."""
    params = urllib.parse.urlencode({
        "format": "json", "pi": COLECCION, "dtstart": comun.iso(desde), "dtend": comun.iso(hasta),
        "c": 200, "sort": "start,time,1",
    })
    d = json.loads(comun.descargar(f"{API}/data/search-products/1.0.0/os?{params}"))
    salida = []
    for f in d.get("features", []):
        inicio, fin = f["properties"]["date"].split("/")
        salida.append((f["id"], comun.leer_iso(inicio), comun.leer_iso(fin)))
    return salida


def descargar_producto(pid, tok):
    url = (f"{API}/data/download/1.0.0/collections/{urllib.parse.quote(COLECCION, safe='')}"
           f"/products/{urllib.parse.quote(pid, safe='')}")
    return comun.descargar(url, {"Authorization": f"Bearer {tok}"}, tiempo=120)


def rayos_de(zip_bytes):
    """Lista de [lat, lon, segundos UTC] de los rayos dentro del recuadro de España."""
    import netCDF4  # solo hace falta aquí

    salida = []
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
        for nombre in z.namelist():
            if not nombre.endswith(".nc"):
                continue
            with tempfile.NamedTemporaryFile(suffix=".nc") as tmp:
                tmp.write(z.read(nombre))
                tmp.flush()
                with netCDF4.Dataset(tmp.name) as nc:
                    if "latitude" not in nc.variables or "flash_time" not in nc.variables:
                        continue
                    lat = nc.variables["latitude"][:]
                    lon = nc.variables["longitude"][:]
                    t = nc.variables["flash_time"]
                    fechas = netCDF4.num2date(t[:], t.units, only_use_cftime_datetimes=False,
                                              only_use_python_datetimes=True)
                    for la, lo, f in zip(lat, lon, fechas):
                        if la is None or lo is None or getattr(la, "mask", False) is True:
                            continue
                        la, lo = float(la), float(lo)
                        if LAT_MIN <= la <= LAT_MAX and LON_MIN <= lo <= LON_MAX:
                            salida.append([round(la, 3), round(lo, 3), comun.iso(f.replace(tzinfo=timezone.utc))])
    return salida


def main():
    clave = os.environ.get("EUMETSAT_CONSUMER_KEY", "").strip()
    secreto = os.environ.get("EUMETSAT_CONSUMER_SECRET", "").strip()
    if not clave or not secreto:
        sys.exit("Faltan las claves de EUMETSAT (EUMETSAT_CONSUMER_KEY y EUMETSAT_CONSUMER_SECRET).")

    ahora = comun.ahora_utc()
    limite = ahora - timedelta(hours=HORAS)
    hist = comun.leer_json(HISTORIAL, {"productos": {}, "rayos": []})
    hist["productos"] = {k: v for k, v in hist["productos"].items() if comun.leer_iso(v) > limite}
    hist["rayos"] = [r for r in hist["rayos"] if comun.leer_iso(r[2]) > limite]

    nuevos = [(pid, ini, fin) for pid, ini, fin in buscar(limite, ahora) if pid not in hist["productos"]]
    nuevos = sorted(nuevos, key=lambda x: x[2], reverse=True)[:POR_VEZ]   # los más recientes primero
    tok = token(clave, secreto) if nuevos else None
    for pid, ini, fin in nuevos:
        try:
            hist["rayos"] += rayos_de(descargar_producto(pid, tok))
            hist["productos"][pid] = comun.iso(fin)
        except Exception as e:  # un fichero roto no debe parar los demás
            print(f"Aviso: no se pudo leer {pid[-60:]}: {e}")

    # Bloques de 10 minutos, alineados a :00, :10, :20…
    bloques = {}
    for la, lo, t in hist["rayos"]:
        dt = comun.leer_iso(t)
        inicio = dt.replace(minute=dt.minute - dt.minute % 10, second=0)
        bloques.setdefault(comun.iso(inicio), []).append([la, lo, 0])
    # Los bloques ya leídos, aunque no tengan rayos, también cuentan (para saber hasta qué hora hay datos); los que
    # aún no se han bajado no salen (no se pintan como «sin rayos»).
    for v in hist["productos"].values():
        b = comun.leer_iso(v) - timedelta(seconds=1)
        b = b.replace(minute=b.minute - b.minute % 10, second=0, microsecond=0)
        if b > limite:
            bloques.setdefault(comun.iso(b), [])

    comun.escribir_json(HISTORIAL, hist)
    comun.escribir_json(SALIDA, {
        "fuente": "EUMETSAT", "generado": comun.iso(ahora), "paso_min": 10,
        "nota": "Rayos (nube-tierra e intranube) detectados desde el satélite MTG. Sin polaridad.",
        "bloques": [{"inicio": k, "rayos": bloques[k]} for k in sorted(bloques)],
    })
    print(f"Rayos EUMETSAT: {len(nuevos)} ficheros nuevos, {len(hist['productos'])} en total, {len(hist['rayos'])} rayos en {HORAS} h")


if __name__ == "__main__":
    main()
