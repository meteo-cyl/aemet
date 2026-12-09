"""Copia el cálculo del sondeo del visor (js/sondeo.js, que en el hosting va cifrado) para scripts/avisos.mjs.

Lo baja por FTP (secretos FTP_HOST, FTP_USER, FTP_PASSWORD y la variable FTP_DIR, los mismos de la subida) y lo
descifra con la contraseña del visor (VISOR_PASSWORD). Así el aviso de tormenta usa exactamente las mismas reglas
que el visor, y ese código no tiene que estar en este repositorio público. No escribe nada en el registro.

Uso:  python3 scripts/sondeo_del_visor.py /tmp/sondeo.js
"""
import io
import sys
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import subir_aemet
import subir_ftp


def main():
    destino = Path(sys.argv[1])
    claves = subir_aemet.claves_del_visor()
    ftp, _, _ = subir_ftp.conectar()
    try:
        clave = subir_aemet.clave_buena(ftp, claves)
        buf = io.BytesIO()
        ftp.retrbinary("RETR js/sondeo.js.enc", buf.write)
    finally:
        ftp.close()
    datos = buf.getvalue()
    destino.write_bytes(AESGCM(clave).decrypt(datos[:12], datos[12:], None))
    print("Sondeo del visor: listo")


if __name__ == "__main__":
    main()
