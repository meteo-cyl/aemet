"""Conexión FTP para subir ficheros al hosting (recorte de la subida del visor: aquí solo se usa desde
subir_aemet.py, que sube los dos ficheros de AEMET y nada más).

Lee la conexión de variables de entorno (en GitHub, secretos FTP_HOST, FTP_USER y FTP_PASSWORD; FTP_DIR
si hace falta entrar en una carpeta).

  - Usa FTP con cifrado (FTPS) y comprueba el certificado del servidor. Solo como último recurso
    FTP_TLS_NO_VERIFICAR=1. Con FTP_SIN_TLS=1 usa FTP normal (la contraseña viajaría sin cifrar).
  - Cada fichero se sube con otro nombre y luego se renombra, para que nadie lea uno a medias.
"""
import os
import re
import socket
import ssl
import sys
from ftplib import FTP, FTP_TLS, error_perm
from pathlib import PurePosixPath


class FTPS(FTP_TLS):
    """FTP_TLS que reutiliza la sesión TLS en las conexiones de datos (lo exigen vsftpd, ProFTPD…)."""

    def ntransfercmd(self, cmd, rest=None):
        conn, size = FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            conn = self.context.wrap_socket(conn, server_hostname=self.host, session=self.sock.session)
        return conn, size


def enviar(ftp, nombre, fichero):
    """STOR sin repetir «TYPE I» en cada fichero (cada orden es un viaje de ida y vuelta al servidor) y
    sin fallar si el servidor cierra la conexión de datos sin despedirse del TLS."""
    with ftp.transfercmd(f"STOR {nombre}") as conn:
        while bloque := fichero.read(65536):
            conn.sendall(bloque)
        if isinstance(conn, ssl.SSLSocket):
            try:
                conn.unwrap()
            except (ssl.SSLError, OSError):
                pass
    return ftp.voidresp()


def nombres_certificado(host, puerto):
    """Nombres a los que está el certificado del servidor (para decir qué poner en FTP_HOST)."""
    try:
        from cryptography import x509
        contexto = ssl.create_default_context()
        contexto.check_hostname = False
        contexto.verify_mode = ssl.CERT_NONE
        ftp = FTP_TLS(context=contexto)
        ftp.connect(host, puerto, timeout=20)
        ftp.auth()
        cert = x509.load_der_x509_certificate(ftp.sock.getpeercert(binary_form=True))
        ftp.close()
        nombres = [a.value for a in cert.subject.get_attributes_for_oid(x509.oid.NameOID.COMMON_NAME)]
        try:
            nombres += cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
        except x509.ExtensionNotFound:
            pass
        return list(dict.fromkeys(nombres))
    except Exception:
        return []


def explicar(e, host, puerto):
    """Mensaje claro para los fallos típicos de conexión."""
    texto = str(e)
    if isinstance(e, ssl.SSLCertVerificationError):
        nombres = nombres_certificado(host, puerto)
        if nombres:
            # Un certificado comodín (*.proveedor.com) vale para cualquier subdominio: se propone el
            # ftp.<dominio> del proveedor.
            comodin = next((n[2:] for n in nombres if n.startswith("*.")), None)
            consejo = (f"Pon «ftp.{comodin}» en el secreto FTP_HOST." if comodin
                       else "Pon uno de esos en el secreto FTP_HOST.")
            return ("El certificado del servidor FTP no está a nombre de FTP_HOST. Está a nombre de: "
                    + ", ".join(nombres) + ". " + consejo)
        return f"No se pudo comprobar el certificado del servidor FTP ({texto})."
    if isinstance(e, error_perm) and texto.startswith("530"):
        return "Usuario o contraseña FTP incorrectos: revisa los secretos FTP_USER y FTP_PASSWORD."
    if isinstance(e, error_perm) and re.match(r"(500|502|504|534)", texto):
        return f"El servidor no acepta FTP cifrado ({texto}). Mira si el hosting tiene FTPS/«FTP seguro»."
    if isinstance(e, socket.gaierror):
        return "No existe ese servidor: revisa el secreto FTP_HOST (solo el nombre, sin ftp:// ni carpetas)."
    if isinstance(e, (TimeoutError, ConnectionRefusedError, socket.timeout)):
        return f"No se puede conectar al puerto {puerto} del servidor FTP_HOST (¿nombre o puerto incorrectos?)."
    if isinstance(e, error_perm) and re.match(r"(522|425|426)", texto):
        return f"Falla la conexión de datos del FTP ({texto})."
    return f"{type(e).__name__}: {texto}"


def conectar():
    host = os.environ.get("FTP_HOST", "").strip()
    host = re.sub(r"^[a-z]+://", "", host, flags=re.I).split("/")[0].split(":")[0]
    usuario = os.environ.get("FTP_USER", "").strip()
    clave = os.environ.get("FTP_PASSWORD", "")
    if not (host and usuario and clave):
        sys.exit("Faltan FTP_HOST, FTP_USER o FTP_PASSWORD: no se sube nada.")
    puerto = int(os.environ.get("FTP_PORT", "21") or 21)
    if os.environ.get("FTP_SIN_TLS") == "1":
        ftp = FTP()
        ftp.connect(host, puerto, timeout=30)
        ftp.login(usuario, clave)
    else:
        contexto = ssl.create_default_context()
        if os.environ.get("FTP_TLS_NO_VERIFICAR") == "1":
            contexto.check_hostname = False
            contexto.verify_mode = ssl.CERT_NONE
        ftp = FTPS(context=contexto)
        ftp.connect(host, puerto, timeout=30)
        ftp.login(usuario, clave)
        ftp.prot_p()   # cifra también los ficheros, no solo la contraseña
    ftp.set_pasv(True)
    ftp.voidcmd("TYPE I")
    entrar_carpeta(ftp)
    return ftp, host, puerto


def entrar_carpeta(ftp):
    carpeta = os.environ.get("FTP_DIR", "").strip()
    for parte in PurePosixPath(carpeta).parts if carpeta else ():
        try:
            ftp.cwd(parte)
        except error_perm:
            ftp.mkd(parte)
            ftp.cwd(parte)


def subir_uno(ftp, sitio, rel):
    """Sube con otro nombre y renombra, para que nadie lea un fichero a medias."""
    temporal = f"{rel}.subiendo"
    with open(sitio / rel, "rb") as f:
        enviar(ftp, temporal, f)
    try:
        ftp.rename(temporal, rel)
    except error_perm:   # algunos servidores no renombran encima de un fichero existente
        try:
            ftp.delete(rel)
        except error_perm:
            pass
        ftp.rename(temporal, rel)
