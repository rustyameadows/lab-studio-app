"""Upload a sliced plate over the printer's implicit FTPS connection."""

import ftplib
import io
import socket
import ssl

from .printer_lan import CA_FILE


class PrinterFTP(ftplib.FTP_TLS):
    def __init__(self, config, cafile=CA_FILE, port=990):
        tls = ssl.create_default_context(cafile=str(cafile))
        super().__init__(context=tls, timeout=30)
        self.host = config["serial"]
        try:
            with socket.create_connection(
                (config["address"], port), self.timeout
            ) as tcp:
                self.sock = tls.wrap_socket(tcp, server_hostname=self.host)
            self.af = self.sock.family
            self.file = self.sock.makefile("r", encoding=self.encoding)
            self.welcome = self.getresp()
            self.login("bblp", config["access_code"])
            self.prot_p()
        except BaseException:
            self.close()
            raise

    def ntransfercmd(self, cmd, rest=None):
        sock, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
        with sock:
            secure = self.context.wrap_socket(
                sock, server_hostname=self.host, session=self.sock.session
            )
        return secure, size

    def upload(self, filename, blob):
        self.voidcmd("TYPE I")
        with self.transfercmd("STOR " + filename) as stream:
            with io.BytesIO(blob) as src:
                while chunk := src.read(256 * 1024):
                    stream.sendall(chunk)
            try:
                stream.unwrap().close()
            except (ssl.SSLEOFError, ssl.SSLZeroReturnError):
                pass
        self.voidresp()


def send_file(config, filename, blob):
    ftp = PrinterFTP(config)
    try:
        ftp.upload(filename, blob)
    finally:
        ftp.close()
