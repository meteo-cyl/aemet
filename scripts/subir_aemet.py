"""Cifra los ficheros de AEMET (y de las carreteras de la Junta, y los rayos) y los sube por FTP a la carpeta del visor, sin tocar nada más.

  datos/redes/aemet.json   -> datos/redes/aemet.json.enc
  datos/series/aemet.json  -> datos/series/aemet.json.gz.enc  (comprimido: con lo de cada 10 minutos pesa
                                                         unos 6 MB; así, como un quinto)
  datos/redes/carreteras.json, datos/series/carreteras.json  -> lo mismo con .enc (si están: las carreteras
                                                             de la Junta pueden fallar sin parar a AEMET)

Con una carpeta como argumento sube en cambio todos los ficheros de esa carpeta (el ensemble de AROME:
python3 scripts/subir_aemet.py datos/pearome; los rayos previstos del HARMONIE-AROME: datos/hrayos), con su
indice.json el último. Y con uno o varios .json sube solo esos (los rayos, que van en su propia Action:
python3 scripts/subir_aemet.py datos/rayos.json datos/rayos_eumetsat.json).

Se cifran igual que en el visor (AES-256-GCM, clave de la contraseña con PBKDF2-SHA256 y la sal de
config/cifrado_sal.txt, vector inicial derivado del contenido), así que el visor los lee como siempre.

Antes de subir nada, comprueba con el «cifrado.json» publicado que la contraseña es la misma que la del
visor: si no lo es, no sube (para no dejar en el visor ficheros que no se pueden abrir).

Variables de entorno (en GitHub, secretos): VISOR_PASSWORD, FTP_HOST, FTP_USER, FTP_PASSWORD; FTP_DIR
si la cuenta FTP no entra directamente en la carpeta del visor.

Uso:  python3 scripts/subir_aemet.py [carpeta | fichero.json …]
"""
import base64
import gzip
import hashlib
import hmac
import io
import json
import os
import sys
import tempfile
from ftplib import error_perm
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import subir_ftp

RAIZ = Path(__file__).resolve().parent.parent
ITERACIONES = 310_000
FICHEROS = ["datos/redes/aemet.json", "datos/series/aemet.json"]
OPCIONALES = ["datos/redes/carreteras.json", "datos/series/carreteras.json"]
COMPRIMIDOS = {"datos/series/aemet.json"}   # se suben con gzip, como <fichero>.gz.enc (el visor los lee con gz)


def fallar(mensaje):
    """Sale con el mensaje también como aviso de GitHub (se ve en el resumen de la ejecución)."""
    print(f"::error::{mensaje}")
    sys.exit(mensaje)


def claves_del_visor():
    """La clave de la contraseña tal cual y, si lleva espacios al principio o al final (al pegarla en el
    secreto), también la de sin ellos: se usará la que abra el visor publicado."""
    contrasena = os.environ.get("VISOR_PASSWORD", "")
    if len(contrasena.strip()) < 8:
        fallar("Falta la contraseña del visor (VISOR_PASSWORD): no se sube nada.")
    sal = base64.b64decode((RAIZ / "config" / "cifrado_sal.txt").read_text().strip())
    return [hashlib.pbkdf2_hmac("sha256", c.encode("utf-8"), sal, ITERACIONES, dklen=32)
            for c in dict.fromkeys([contrasena, contrasena.strip()])]


def cifrar(clave, datos, nombre):
    """Igual que scripts/cifrar_web.py del visor: el mismo fichero cifra siempre igual."""
    iv = hmac.new(clave, nombre.encode("utf-8") + b"\0" + datos, hashlib.sha256).digest()[:12]
    return iv + AESGCM(clave).encrypt(iv, datos, None)


def clave_buena(ftp, claves):
    """Descifra la «prueba» del cifrado.json publicado: devuelve la clave con la que sale «visor-ok».
    Si no hay visor en la carpeta o ninguna sirve, para con un mensaje que dice cuál de las dos pasa."""
    buf = io.BytesIO()
    try:
        ftp.retrbinary("RETR cifrado.json", buf.write)
        prueba = base64.b64decode(json.loads(buf.getvalue())["prueba"])
    except (error_perm, KeyError, ValueError):
        # Sin listar lo que hay: el registro de este repositorio es público.
        fallar("La cuenta FTP no entra en la carpeta del visor (allí no está su cifrado.json): "
               "revisa FTP_USER (la cuenta FTP del visor) o pon la variable FTP_DIR.")
    for clave in claves:
        try:
            if AESGCM(clave).decrypt(prueba[:12], prueba[12:], None) == b"visor-ok":
                return clave
        except InvalidTag:
            pass
    fallar("La carpeta del visor está bien, pero VISOR_PASSWORD no es la contraseña del visor "
           "(revisa mayúsculas, tildes y espacios): no se sube nada.")


def main():
    if len(sys.argv) > 1 and all(f.endswith(".json") for f in sys.argv[1:]):
        subir = sys.argv[1:]
        faltan = [f for f in subir if not (RAIZ / f).is_file()]
        if faltan:
            fallar(f"Faltan {faltan}: ¿ha fallado la descarga?")
    elif len(sys.argv) > 1:
        carpeta = RAIZ / sys.argv[1]
        subir = sorted(str(f.relative_to(RAIZ)) for f in carpeta.iterdir() if f.is_file() and f.name != "indice.json")
        if not subir or not (carpeta / "indice.json").exists():
            fallar(f"No hay nada que subir en {sys.argv[1]}: ¿ha fallado la descarga?")
        subir.append(str((carpeta / "indice.json").relative_to(RAIZ)))   # el índice, cuando ya está lo demás
    else:
        faltan = [f for f in FICHEROS if not (RAIZ / f).exists()]
        if faltan:
            fallar(f"Faltan {faltan}: ¿ha fallado la descarga?")
        subir = FICHEROS + [f for f in OPCIONALES if (RAIZ / f).exists()]
    claves = claves_del_visor()

    with tempfile.TemporaryDirectory() as tmp:
        sitio = Path(tmp)
        try:
            ftp, host, puerto = subir_ftp.conectar()
        except Exception as e:
            fallar("FTP: " + subir_ftp.explicar(e, os.environ.get("FTP_HOST", ""), 21))
        try:
            clave = clave_buena(ftp, claves)
            subir = [rel + ".gz" if rel in COMPRIMIDOS else rel for rel in subir]
            for rel in subir:
                destino = sitio / (rel + ".enc")
                destino.parent.mkdir(parents=True, exist_ok=True)
                if rel.removesuffix(".gz") in COMPRIMIDOS:
                    datos = gzip.compress((RAIZ / rel.removesuffix(".gz")).read_bytes(), 9, mtime=0)
                else:
                    datos = (RAIZ / rel).read_bytes()
                destino.write_bytes(cifrar(clave, datos, rel))
            for carpeta in sorted({"datos"} | {str(Path(rel).parent) for rel in subir}):   # casi siempre ya existen
                try:
                    ftp.mkd(carpeta)
                except error_perm:
                    pass
            for rel in subir:
                subir_ftp.subir_uno(ftp, sitio, rel + ".enc")
            ftp.quit()
        except SystemExit:
            ftp.close()
            raise
        except Exception as e:
            fallar("FTP: " + subir_ftp.explicar(e, host, puerto))
    print(f"Subido al visor: {', '.join(subir) if len(subir) < 6 else f'{len(subir)} ficheros' + (f' de {sys.argv[1]}' if len(sys.argv) > 1 else '')}")


if __name__ == "__main__":
    main()
