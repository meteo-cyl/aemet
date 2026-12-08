"""Cifra los dos ficheros de AEMET y los sube por FTP a la carpeta del visor, sin tocar nada más.

  datos/redes/aemet.json   -> datos/redes/aemet.json.enc
  datos/series/aemet.json  -> datos/series/aemet.json.enc

Se cifran igual que en el visor (AES-256-GCM, clave de la contraseña con PBKDF2-SHA256 y la sal de
config/cifrado_sal.txt, vector inicial derivado del contenido), así que el visor los lee como siempre.

Antes de subir nada, comprueba con el «cifrado.json» publicado que la contraseña es la misma que la del
visor: si no lo es, no sube (para no dejar en el visor ficheros que no se pueden abrir).

Variables de entorno (en GitHub, secretos): VISOR_PASSWORD, FTP_HOST, FTP_USER, FTP_PASSWORD; FTP_DIR
si la cuenta FTP no entra directamente en la carpeta del visor.

Uso:  python3 scripts/subir_aemet.py
"""
import base64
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


def clave_del_visor():
    contrasena = os.environ.get("VISOR_PASSWORD", "")
    if len(contrasena) < 8:
        sys.exit("Falta la contraseña del visor (VISOR_PASSWORD): no se sube nada.")
    sal = base64.b64decode((RAIZ / "config" / "cifrado_sal.txt").read_text().strip())
    return hashlib.pbkdf2_hmac("sha256", contrasena.encode("utf-8"), sal, ITERACIONES, dklen=32)


def cifrar(clave, datos, nombre):
    """Igual que scripts/cifrar_web.py del visor: el mismo fichero cifra siempre igual."""
    iv = hmac.new(clave, nombre.encode("utf-8") + b"\0" + datos, hashlib.sha256).digest()[:12]
    return iv + AESGCM(clave).encrypt(iv, datos, None)


def misma_contrasena(ftp, clave):
    """Descifra la «prueba» del cifrado.json publicado: si sale «visor-ok», la contraseña es la buena."""
    buf = io.BytesIO()
    try:
        ftp.retrbinary("RETR cifrado.json", buf.write)
        prueba = base64.b64decode(json.loads(buf.getvalue())["prueba"])
        return AESGCM(clave).decrypt(prueba[:12], prueba[12:], None) == b"visor-ok"
    except (error_perm, KeyError, ValueError, InvalidTag):
        return False


def main():
    faltan = [f for f in FICHEROS if not (RAIZ / f).exists()]
    if faltan:
        sys.exit(f"Faltan {faltan}: ¿ha fallado la descarga?")
    clave = clave_del_visor()

    with tempfile.TemporaryDirectory() as tmp:
        sitio = Path(tmp)
        for rel in FICHEROS:
            destino = sitio / (rel + ".enc")
            destino.parent.mkdir(parents=True, exist_ok=True)
            destino.write_bytes(cifrar(clave, (RAIZ / rel).read_bytes(), rel))

        try:
            ftp, host, puerto = subir_ftp.conectar()
        except Exception as e:
            sys.exit("FTP: " + subir_ftp.explicar(e, os.environ.get("FTP_HOST", ""), 21))
        try:
            if not misma_contrasena(ftp, clave):
                sys.exit("VISOR_PASSWORD no es la contraseña del visor publicado (o no hay visor en esa "
                         "carpeta): no se sube nada.")
            for rel in FICHEROS:
                for carpeta in ("datos", str(Path(rel).parent)):   # en el visor ya existen
                    try:
                        ftp.mkd(carpeta)
                    except error_perm:
                        pass
                subir_ftp.subir_uno(ftp, sitio, rel + ".enc")
            ftp.quit()
        except SystemExit:
            ftp.close()
            raise
        except Exception as e:
            sys.exit("FTP: " + subir_ftp.explicar(e, host, puerto))
    print(f"AEMET subida al visor: {', '.join(FICHEROS)}")


if __name__ == "__main__":
    main()
