"""Linux LAN selection, Bonjour advertisement, and the persistent pinned TLS identity."""

import hashlib
import ipaddress
import json
import os
import socket
import ssl
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile


def atomic_write(path, data, *, create_only=False):
    with NamedTemporaryFile(dir=path.parent, delete=False) as file:
        tmp = Path(file.name)
        try:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
            if create_only:
                try:
                    os.link(tmp, path)
                except FileExistsError:
                    pass
            else:
                os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def ethernet_lans():
    rows = json.loads(
        subprocess.check_output(["ip", "-j", "-4", "address", "show", "up"], timeout=3)
    )
    networks = {}
    for row in rows:
        interface = row["ifname"]
        # Exclude loopback, tunnels, and virtual bridges. Offer physical Ethernet/Wi-Fi LANs only.
        if not (Path("/sys/class/net") / interface / "device").exists():
            continue
        for item in row["addr_info"]:
            address = ipaddress.IPv4Address(item["local"])
            if (
                item["scope"] == "global"
                and address.is_private
                and not address.is_loopback
            ):
                networks[interface] = str(address)
                break
    return networks


def tls_identity(folder, name, address):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    key_path, cert_path = folder / "host.key", folder / "host.pem"
    if not key_path.exists():
        key = ec.generate_private_key(ec.SECP256R1())
        atomic_write(
            key_path,
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            ),
            create_only=True,
        )
    key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    public = key.public_key()
    pin = hashlib.sha256(
        public.public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
    ).hexdigest()
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name[:64])])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(public)
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.DNSName(name), x509.IPAddress(ipaddress.ip_address(address))]
            ),
            critical=False,
        )
        .add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False
        )
        .sign(key, hashes.SHA256())
    )
    atomic_write(cert_path, cert.public_bytes(serialization.Encoding.PEM))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(cert_path, key_path)

    def check_name(_socket, hostname, _context):
        if hostname and hostname.lower().rstrip(".") != name:
            return ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME

    context.set_servername_callback(check_name)
    return context, pin


class Advertisement:
    """Use a private Avahi connection so closing it withdraws just this service."""

    def __init__(self, interface, name, port, studio_id):
        import dbus

        try:
            self.bus = dbus.SystemBus(private=True)
        except dbus.DBusException as exc:
            raise OSError("Bonjour is unavailable.") from exc
        try:
            server = dbus.Interface(
                self.bus.get_object("org.freedesktop.Avahi", "/"),
                "org.freedesktop.Avahi.Server",
            )
            self.hostname = str(server.GetHostNameFqdn()).lower().rstrip(".")
            group = self.bus.get_object("org.freedesktop.Avahi", server.EntryGroupNew())
            self.group = dbus.Interface(group, "org.freedesktop.Avahi.EntryGroup")
            txt = [dbus.ByteArray(b"v=1"), dbus.ByteArray(f"id={studio_id}".encode())]
            self.group.AddService(
                socket.if_nametoindex(interface),
                0,
                0,
                name,
                "_labstudio._tcp",
                "local",
                "",
                port,
                txt,
            )
            self.group.Commit()
        except dbus.DBusException as exc:
            self.close()
            raise OSError("Bonjour publication is unavailable.") from exc

    def alive(self):
        import dbus

        try:
            return int(self.group.GetState()) in (1, 2)
        except dbus.DBusException:
            return False

    def close(self):
        self.bus.close()
