"""Live Bambu LAN reports. Physical commands require explicit per-printer permissions."""

import ipaddress
import hashlib
import json
import math
import re
import secrets
import socket
import ssl
import sys
import threading
import time
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path

from .store import Conflict

CA_FILE = Path(__file__).with_name("bambu-printer-ca.pem")
LOCAL_RANGES = tuple(
    map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
)
MAX_AGE = 90


def credentials(data):
    if not isinstance(data, dict):
        raise ValueError("Enter the printer’s LAN connection settings.")
    try:
        address = ipaddress.IPv4Address(data.get("address", ""))
        if not any(address in net for net in LOCAL_RANGES):
            raise ValueError
    except ValueError:
        raise ValueError("Enter the printer’s private LAN IPv4 address.") from None
    serial = data.get("serial", "")
    code = data.get("access_code", "")
    controls = data.get("controls", False)
    if not isinstance(serial, str) or not re.fullmatch(r"[A-Za-z0-9]{8,32}", serial):
        raise ValueError("Enter the printer serial number from Device info.")
    if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9]{8}", code):
        raise ValueError(
            "Enter the eight-character LAN access code shown on the printer."
        )
    dispatch = data.get("dispatch", False)
    if type(controls) is not bool or type(dispatch) is not bool:
        raise ValueError("Choose whether to allow print controls.")
    return {
        "address": str(address),
        "serial": serial.upper(),
        "access_code": code,
        "controls": controls,
        "dispatch": dispatch,
    }


def mqtt_library():
    # A private pure-Python install also works with the system GTK interpreter.
    extra = str(Path(__file__).resolve().parent.parent / ".printer-deps")
    if extra not in sys.path and Path(extra).is_dir():
        sys.path.append(extra)
    try:
        import paho.mqtt.client as mqtt

        return mqtt
    except ImportError:
        raise ValueError(
            "Install the host’s optional printer dependency from requirements-printers.txt."
        ) from None


def mqtt_client(config, cafile=CA_FILE, port=8883):
    mqtt = mqtt_library()

    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_verify_locations(cafile=str(cafile))

    class PrinterClient(mqtt.Client):
        # Connect TCP to the entered IP, but authenticate the serial from the
        # printer screen. Complete TLS before Paho can send its MQTT credentials.
        def _create_socket(self):
            with socket.create_connection(
                (config["address"], port), timeout=self.connect_timeout
            ) as tcp:
                return context.wrap_socket(tcp, server_hostname=config["serial"])

    client = PrinterClient(
        mqtt.CallbackAPIVersion.VERSION2,
        protocol=mqtt.MQTTv311,
        reconnect_on_failure=False,
    )
    client.tls_set_context(context)
    client.username_pw_set("bblp", config["access_code"])
    client.connect_timeout = 4
    return client


def sensor(value, low, high):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,5})?", value):
        value = float(value)
    if (
        type(value) not in (int, float)
        or not low <= value <= high
        or not math.isfinite(value)
    ):
        return None
    return round(value, 1)


def merge_report(previous, report):
    """Project partial MQTT pushes onto the public status fields, including AMS tray deltas."""
    result = dict(previous)
    if previous.get("state") in ("IDLE","FINISH","FAILED","CANCELED","CANCELLED") and report.get("gcode_state") in ("PREPARE","RUNNING","SLICING","PAUSE"):
        for key in ("job","task_key","job_file","progress","remaining_minutes","layer","total_layers"):
            result.pop(key,None)
    for key, target in (("gcode_state", "state"), ("subtask_name", "job")):
        if isinstance(report.get(key), str):
            result[target] = report[key][:160]
    for key, target, maximum in (
        ("mc_percent", "progress", 100),
        ("mc_remaining_time", "remaining_minutes", 100000),
        ("nozzle_temper", "nozzle_c", 500),
        ("bed_temper", "bed_c", 200),
        ("layer_num", "layer", 100000),
        ("total_layer_num", "total_layers", 100000),
    ):
        if key in report:
            result[target] = sensor(report[key], 0, maximum)
    if "print_error" in report:
        code = str(report["print_error"])
        result["error_code"] = code[:32] if code not in ("0","", "None") else None
    if "subtask_id" in report:
        key = str(report["subtask_id"])
        result["task_key"] = key[:80] if key not in ("0","", "-1", "None") else ""
    if isinstance(report.get("gcode_file"), str):
        result["job_file"] = report["gcode_file"].rsplit("/",1)[-1][:180]
    ams = report.get("ams")
    if isinstance(ams, dict):
        if "tray_now" in ams:
            result["active_tray"] = str(ams["tray_now"])[:4]
        slots = dict(previous.get("ams_slots", {}))
        groups = ams.get("ams")
        if isinstance(groups, list):
            for group in groups:
                if not isinstance(group, dict) or not re.fullmatch(
                    r"[0-9]{1,3}", str(group.get("id", ""))
                ):
                    continue
                trays = group.get("tray", [])
                for tray in trays if isinstance(trays, list) else []:
                    if not isinstance(tray, dict) or str(tray.get("id")) not in (
                        "0",
                        "1",
                        "2",
                        "3",
                    ):
                        continue
                    key = str(group["id"]) + ":" + str(tray["id"])
                    # A tray object with only its ID denotes an empty position.
                    slot = dict(slots.get(key) or {}) if len(tray) > 1 else {}
                    if "tag_uid" in tray:
                        uid = str(tray["tag_uid"]).upper()
                        if re.fullmatch(r"[0-9A-F]{8,32}", uid) and uid.strip("0"):
                            slot["tag"] = hashlib.sha256(uid.encode()).hexdigest()[:16]
                        else:
                            slot.pop("tag", None)
                    if "tray_type" in tray:
                        slot["material"] = str(tray["tray_type"] or "")[:32]
                    if "tray_color" in tray:
                        color = str(tray["tray_color"])
                        slot["color"] = (
                            "#" + color[:6]
                            if re.fullmatch(r"[a-fA-F0-9]{6}(?:[a-fA-F0-9]{2})?", color)
                            else None
                        )
                    slots[key] = slot or None
        # Reports can carry occupancy bitmaps without any tray objects.
        exists = str(ams.get("tray_exist_bits", ""))
        groups_present = str(ams.get("ams_exist_bits", ""))
        has_groups = re.fullmatch(r"[a-fA-F0-9]{1,8}", groups_present)
        has_trays = re.fullmatch(r"[a-fA-F0-9]{1,16}", exists)
        if has_groups:
            result["first_ams_present"] = bool(int(groups_present, 16) & 1)
        if has_trays and result.get("first_ams_present", True):
            for tray in range(4):
                slots.setdefault(f"0:{tray}", None)
        for key in list(slots):
            unit, tray = map(int, key.split(":"))
            if unit > 15:
                continue
            if has_groups and not int(
                groups_present, 16
            ) & (1 << unit):
                del slots[key]
            elif has_trays:
                if not int(exists, 16) & (1 << (unit * 4 + tray)):
                    slots[key] = None
                elif slots[key] is None:
                    slots[key] = {"material": ""}
        if isinstance(groups, list) or slots or has_groups or has_trays:
            result["ams_slots"] = slots
    return result


class LiveSession:
    def __init__(self, config, factory=mqtt_client):
        self.config, self.factory = config, factory
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.first = threading.Event()
        self.link = "connecting"
        self.message = ""
        self.data = {}
        self.seen = self.last = None
        self.client = self.worker = None
        self.token = ""
        self.baseline_needed = True
        self.pending = None
        self.on_report = self.on_rejection = None
        self.sent_job = None

    def start(self):
        self.worker = threading.Thread(target=self.run, daemon=True)
        self.worker.start()

    def close(self):
        self.stop.set()
        with self.lock:
            self.link = "offline"
            self.pending = None
            self.first.set()
            if self.client:
                with suppress(OSError):
                    self.client.disconnect()

    def run(self):
        delay = 3
        topic = "device/" + self.config["serial"]
        while not self.stop.is_set():
            client = None
            problem = "Connection lost. Check the printer and its network settings."
            retry = True
            try:
                client = self.factory(self.config)

                def connected(c, _u, _flags, reason, _props):
                    if reason.is_failure:
                        raise PermissionError(
                            "The printer rejected the LAN login. Check the access code."
                        )
                    c.subscribe(topic + "/report", qos=0)

                def subscribed(c, _u, _mid, reasons, _props):
                    if any(code.is_failure for code in reasons):
                        raise PermissionError(
                            "The printer refused status reports. Check its LAN settings."
                        )
                    c.publish(
                        topic + "/request",
                        json.dumps(
                            {"pushing": {"sequence_id": "0", "command": "pushall"}}
                        ),
                    )

                def received(_c, _u, msg):
                    if msg.topic != topic + "/report" or len(msg.payload) > 1048576:
                        return
                    try:
                        payload = json.loads(msg.payload)
                    except (UnicodeError, ValueError):
                        return
                    report = payload.get("print") if isinstance(payload, dict) else None
                    if isinstance(report, dict):
                        self.receive(report)

                client.on_connect, client.on_subscribe, client.on_message = (
                    connected,
                    subscribed,
                    received,
                )
                with self.lock:
                    if self.stop.is_set():
                        return
                    self.client = client
                    self.baseline_needed = True
                    self.token = ""
                    self.link, self.message = "connecting", ""
                client.connect(self.config["serial"], port=8883, keepalive=20)
                start = time.monotonic()
                while not self.stop.is_set():
                    if client.loop(timeout=0.5):
                        break
                    with self.lock:
                        now = time.monotonic()
                        if self.link != "live" and now - start > 12:
                            problem = "Connected but no status report arrived. Check the serial number and LAN settings."
                            break
                        if self.link == "live":
                            if self.last is not None and now - self.last > MAX_AGE:
                                problem = "The printer stopped sending reports. Reconnecting."
                                break
                            delay = 3
            except ssl.SSLCertVerificationError:
                problem = "Printer identity could not be verified. Check the IP, serial number and host clock."
                retry = False
            except PermissionError as exc:
                problem, retry = str(exc), False
            except (ValueError, ImportError) as exc:
                problem, retry = str(exc), False
            except OSError:
                problem = (
                    "Cannot reach the printer. Check its IP, Wi-Fi and LAN settings."
                )
            finally:
                with self.lock:
                    self.client, self.pending = None, None
                    self.link, self.message = "offline", problem
                    self.first.set()
                if client:
                    with suppress(OSError):
                        client.disconnect()
            if not retry or self.stop.wait(delay):
                return
            delay = min(60, delay * 2)

    def receive(self, report):
        if report.get("command") == "project_file":
            with self.lock:
                sent = self.sent_job
                if not sent or str(report.get("sequence_id")) != sent[0]:
                    return
                self.sent_job = None
            if str(report.get("result", "")).lower() in ("fail","failed") and self.on_rejection:
                self.on_rejection(sent[1])
            return
        with self.lock:
            if self.stop.is_set():
                return
            rejected = (
                self.pending
                and str(report.get("sequence_id")) == self.pending["id"]
                and str(report.get("result", "")).lower() in ("fail", "failed")
            )
            if rejected:
                self.pending = None
                self.message = "The printer rejected the command. Check its authorization mode and printer screen."
            if report.get("command") not in (None, "push_status"):
                return
            updated = merge_report({} if self.baseline_needed else self.data, report)
            if not updated or not any(
                k in report
                for k in (
                    "gcode_state",
                    "subtask_name",
                    "subtask_id",
                    "gcode_file",
                    "print_error",
                    "mc_percent",
                    "mc_remaining_time",
                    "nozzle_temper",
                    "bed_temper",
                    "layer_num",
                    "total_layer_num",
                    "ams",
                )
            ):
                return
            identity = (updated.get("state"), updated.get("job"))
            previous = self.data.get("state"), self.data.get("job")
            if (
                not self.token
                or (self.last and time.monotonic() - self.last > MAX_AGE)
                or identity != previous
            ):
                message = self.message if rejected else ""
                if self.pending:
                    expected = ("PAUSE", "PAUSED") if self.pending["action"] == "pause" else ("RUNNING",)
                    if identity[1] != previous[1] or identity[0] not in expected:
                        message = "The print changed before the requested action was confirmed. Check the printer."
                self.token, self.pending, self.message = secrets.token_urlsafe(16), None, message
            self.baseline_needed = False
            self.data = updated
            self.seen = datetime.now(timezone.utc).isoformat(timespec="seconds")
            self.last = time.monotonic()
            self.link = "live"
            self.first.set()
            observer = self.on_report
        if observer:
            observer(updated)

    def publish_plate(self, job, packet, token):
        with self.lock:
            if not token or self.snapshot().get("start_token") != token or not self.client:
                raise Conflict("The printer is no longer ready to start.")
            seq = str(secrets.randbelow(2**30) + 1)
            self.sent_job = (seq, job)
            result = self.client.publish("device/" + self.config["serial"] + "/request",
                json.dumps({"print": {**packet, "sequence_id": seq}}), qos=0, retain=False)
            if result.rc:
                self.sent_job = None
                raise Conflict("The printer connection closed before the start command was queued.")

    def snapshot(self):
        with self.lock:
            link = self.link
            if link == "live" and time.monotonic() - self.last > MAX_AGE:
                link = "stale"
            if self.pending and time.monotonic() - self.pending["when"] > 12:
                self.pending = None
                self.message = (
                    "No state change confirmed. Check the printer before trying again."
                )
                self.token = secrets.token_urlsafe(16)
            action = {"RUNNING": "pause", "PAUSE": "resume", "PAUSED": "resume"}.get(
                self.data.get("state")
            )
            allowed = bool(
                link == "live"
                and action
                and self.config["controls"]
                and not self.pending
            )
            return {
                "connection": link,
                "seen_at": self.seen,
                "report": self.data,
                "message": self.message,
                "controls": self.config["controls"],
                "dispatch": self.config.get("dispatch",False),
                "start_token": self.token if link=="live" and self.config.get("dispatch") and
                    self.data.get("state") in ("IDLE","FINISH") else None,
                "action": action if allowed else None,
                "token": self.token if allowed else None,
                "pending": self.pending["action"] if self.pending else None,
            }

    def control(self, action, token):
        with self.lock:
            view = self.snapshot()
            if (
                action not in ("pause", "resume")
                or not token
                or token != view["token"]
                or action != view["action"]
                or not self.client
            ):
                raise Conflict(
                    "The printer state changed or controls are unavailable. Read its current status."
                )
            seq = str(secrets.randbelow(2**30) + 1)
            packet = {"print": {"sequence_id": seq, "command": action, "param": ""}}
            result = self.client.publish(
                "device/" + self.config["serial"] + "/request",
                json.dumps(packet),
                qos=0,
                retain=False,
            )
            if result.rc:
                raise Conflict(
                    "The printer is disconnected. The command was not queued."
                )
            self.pending = {"id": seq, "action": action, "when": time.monotonic()}
            self.message = ""
            self.token = secrets.token_urlsafe(16)
            return self.snapshot()
