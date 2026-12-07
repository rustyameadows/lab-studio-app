"""One locally opened numeric-comparison ceremony per gateway, serialized by its lock."""

import hashlib
import hmac
import re
import secrets
import time
from uuid import uuid4

from .pairing import device_name, digest

WINDOW_SECONDS = 180


def fingerprint(label, *fields):
    # Printable UTF-8 fields separated by NUL. Pin and random values are lowercase hex.
    return hashlib.sha256(
        "\0".join(("LabStudio-Pair-v1", label, *fields)).encode()
    ).digest()


def hex32(value):
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{64}", value):
        raise ValueError("Invalid pairing message.")
    return value


def comparison_code(studio, pin, session, name, commitment, host_nonce, client_nonce):
    bits = fingerprint(
        "compare", studio, pin, session, name, commitment, host_nonce, client_nonce
    )
    return f"{int.from_bytes(bits[:8], 'big') % 100000:05d}"


class Comparison:
    def __init__(self, studio, pin, grants):
        self.studio, self.pin, self.grants = studio, pin, grants
        self.session = None
        self.deadline = 0

    def open(self):
        self.session = str(uuid4())
        self.deadline = time.monotonic() + WINDOW_SECONDS
        self.expires = time.time() + WINDOW_SECONDS
        self.name = self.commitment = self.challenge = self.code = self.device = None
        self.host_nonce = secrets.token_hex(32)
        self.approved = False
        return self.status()

    def status(self):
        if (
            not self.session
            or time.monotonic() >= self.deadline
            or time.time() >= self.expires
        ):
            self.session = None
            return {"state": "closed"}
        state = "waiting"
        if self.device:
            state = "paired"
        elif self.approved:
            state = "approved"
        elif self.code:
            state = "compare"
        return {
            "state": state,
            "session": self.session,
            "device_name": self.name,
            "code": self.code,
        }

    def decide(self, session, approve):
        status = self.status()
        if not self.session or self.session != session:
            raise ValueError("This pairing request has ended.")
        if not approve:
            self.session = None
        elif status["state"] == "compare":
            self.approved = True
        elif not self.approved:
            raise ValueError("Wait for the code on both devices.")
        return self.status()

    def receive(self, action, data):
        if self.status()["state"] == "closed":
            return 410, {"error": "Open Pair a device on Linux."}
        if action == "start":
            if data.get("studio_id") != self.studio:
                return 409, {
                    "code": "studio_changed",
                    "error": "Select the studio again.",
                }
            name = device_name(data.get("device_name"))
            commitment = hex32(data.get("commitment"))
            if self.commitment and (name, commitment) != (self.name, self.commitment):
                return 409, {
                    "error": "Another device is pairing. Start again on Linux."
                }
            self.name, self.commitment = name, commitment
            return 200, {
                "studio_id": self.studio,
                "session": self.session,
                "host_nonce": self.host_nonce,
            }
        if not self.commitment or self.session != data.get("session"):
            return 410, {"error": "Start pairing again."}
        if action == "reveal":
            nonce = hex32(data.get("client_nonce"))
            challenge = hex32(data.get("challenge"))
            expected = fingerprint(
                "commit", self.studio, self.pin, self.name, nonce, challenge
            ).hex()
            if not hmac.compare_digest(expected, self.commitment):
                return 403, {"error": "The devices could not verify this connection."}
            self.challenge = challenge
            self.code = comparison_code(
                self.studio,
                self.pin,
                self.session,
                self.name,
                self.commitment,
                self.host_nonce,
                nonce,
            )
            # Never supply the comparison digits to the remote UI. It derives its own.
            return 200, {"state": "compare"}
        if action == "confirm" and self.code:
            verifier = hex32(data.get("verifier"))
            if not hmac.compare_digest(
                self.challenge, fingerprint("claim", verifier).hex()
            ):
                return 403, {"error": "The devices could not verify this connection."}
            if not self.approved:
                return 202, {"state": "waiting_for_linux"}
            access = fingerprint("access", verifier).hex()
            if self.device is None:
                self.device = self.grants.register(self.name, digest(access))
            elif self.grants.authenticate(access) != self.device:
                return 401, {
                    "error": "Pair this device again.",
                    "code": "pairing_revoked",
                }
            return 201, {
                "studio_id": self.studio,
                "device_id": self.device,
                "access_token": access,
            }
        return 400, {"error": "Invalid pairing step."}
