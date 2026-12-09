"""Los ficheros de los avisos por Telegram, del hosting del visor y de vuelta (para scripts/avisos.mjs).

  bajar <carpeta>  -> <carpeta>/.avisos_config.json  lo que cada uno eligió en el panel «🔔 Avisos» del visor
                      <carpeta>/.avisos_estado.json  quién está enlazado con el bot y lo ya avisado
                      <carpeta>/sondeo.js            el cálculo del sondeo del visor (en el hosting va cifrado)
  subir <carpeta>  -> sube <carpeta>/.avisos_estado.json

Por FTP (secretos FTP_HOST, FTP_USER, FTP_PASSWORD y la variable FTP_DIR, los de la subida) y con la contraseña
del visor (VISOR_PASSWORD) para descifrar el sondeo. En el hosting, .htaccess no deja ver los .avisos_* desde
fuera. Así el sitio de cada uno, con quién habla el bot y el código del visor no pasan por este repositorio
público, y el registro no escribe nada de eso.

Uso:  python3 scripts/avisos_hosting.py bajar /tmp/avisos   |   python3 scripts/avisos_hosting.py subir /tmp/avisos
"""
import io
import sys
from ftplib import error_perm
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import subir_aemet
import subir_ftp

FICHEROS = [".avisos_config.json", ".avisos_estado.json"]


def bajar(carpeta):
    claves = subir_aemet.claves_del_visor()
    ftp, _, _ = subir_ftp.conectar()
    try:
        clave = subir_aemet.clave_buena(ftp, claves)
        for nombre in FICHEROS:
            buf = io.BytesIO()
            try:
                ftp.retrbinary(f"RETR {nombre}", buf.write)
            except error_perm:   # aún no hay (nadie ha guardado nada, o es la primera vez)
                buf = io.BytesIO(b"{}")
            (carpeta / nombre).write_bytes(buf.getvalue() or b"{}")
        buf = io.BytesIO()
        ftp.retrbinary("RETR js/sondeo.js.enc", buf.write)
        datos = buf.getvalue()
        (carpeta / "sondeo.js").write_bytes(AESGCM(clave).decrypt(datos[:12], datos[12:], None))
    finally:
        ftp.close()
    print("Avisos: ficheros del hosting listos")


def subir(carpeta):
    ftp, _, _ = subir_ftp.conectar()
    try:
        subir_ftp.subir_uno(ftp, carpeta, ".avisos_estado.json")
        ftp.quit()
    except Exception:
        ftp.close()
        raise
    print("Avisos: estado guardado en el hosting")


if __name__ == "__main__":
    orden, carpeta = sys.argv[1], Path(sys.argv[2])
    carpeta.mkdir(parents=True, exist_ok=True)
    {"bajar": bajar, "subir": subir}[orden](carpeta)
