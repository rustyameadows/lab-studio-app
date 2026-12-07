# Nearby pairing by number comparison

A Mac selects the Linux studio from Bonjour. Both screens calculate five digits. The owner checks them and approves on each device. The existing invite flow, bearer authentication, WebKit session exchange, per-device revocation and offline sync continue to work.

## Mac integration

1. Resolve the selected `_labstudio._tcp.local.` service. Read its public `id` TXT field and freeze the **candidate** SPKI SHA-256 pin from the actual HTTPS leaf certificate. Use this same peer key and studio UUID throughout the attempt. Use a fresh ephemeral transport without credentials, redirects, cookies or pending edits. Only pairing messages may use this provisional connection.
2. Generate a new random 32-byte **client nonce** and a separate random 32-byte **verifier**. Use lowercase hexadecimal strings. Freeze the printable device name (trim surrounding spaces), the UUID, peer pin, nonce and verifier for this attempt.
3. Calculate `challenge = hex(H("claim", verifier))` and `commitment = hex(H("commit", studio_id, pin, device_name, client_nonce, challenge))`. POST JSON to `/api/v1/pairing/compare/start` with `studio_id`, `device_name` and `commitment`. Linux must have **Pair a device** open. A 200 includes `studio_id`, `session` and `host_nonce`. Verify the UUID and freeze the session and host nonce **before** revealing anything else. An exact retry during this step returns the original response. After revealing the client nonce, never accept another host challenge for this attempt.
4. POST `session`, `client_nonce` and `challenge` to `/api/v1/pairing/compare/reveal` over the same pinned origin. On 200, calculate `H("compare", studio_id, pin, session, device_name, commitment, host_nonce, client_nonce)`. Interpret the **first eight bytes** as an unsigned big-endian integer, take modulo 100000 and display all **five digits**, including leading zeroes. The Linux desktop calculates its own number. The LAN endpoint returns only the state.
5. Show **Codes match** and **Cancel**. Only after the Mac user confirms, POST `session` and `verifier` to `/api/v1/pairing/compare/confirm`. HTTP 202 means Linux still needs approval. Retry about once per second while the flow is visible. HTTP 201 returns the same `studio_id`, `device_id` and `access_token` fields as invite redemption. Verify the authenticated snapshot UUID before opening the workspace or sending offline edits. Save the verified pin and device credential using the existing paired-studio/Keychain path. An interrupted confirmation can be retried without adding another device.
6. On cancellation, mismatch, timeout, a changed server key or a different UUID, discard the provisional transport and ceremony secrets. All steps expire after three minutes. A 410 calls for a fresh attempt on Linux, a 409 indicates another request or studio identity, and a 429 asks the client to wait. Never persist or log the code, verifier or bearer in diagnostics.

`H(label, fields...)` is SHA-256 over the UTF-8 strings `["LabStudio-Pair-v1", label, fields...]` joined by a **single NUL byte**, without a trailing delimiter. Hashes, pins and random values are lowercase hex text within that transcript. UUIDs use canonical lowercase text. Retain the exact UTF-8 spelling of the name. The commitment binds the Mac to both its randomness and the observed server key before Linux issues a fresh random challenge. One Linux-approved window accepts one peer transcript.

## Interoperability fixture

| Input | Value |
| --- | --- |
| Studio UUID | `00000000-0000-4000-8000-000000000001` |
| Session UUID | `00000000-0000-4000-8000-000000000002` |
| Device name | `Test Mac` |
| Pin, client nonce, verifier, host nonce | Bytes `11`, `22`, `33`, `0a` respectively, each repeated 32 times and hex encoded |
| Challenge | `ae7e6b3b6d0234b8ac34d6268d65b46905de2dbc4a8df1f7456b3838262a6d1e` |
| Commitment | `8a5dfb0c2714364d5d1a874e06a33edb7e84125ee4b252476db0cd125d03a96f` |
| Visible code | **03408** |

Run `python3 tools/pairing-smoke.py` on Linux to pair a real Mac with an isolated studio. The executable client-side transcript is in `tests/test_nearby.py` under `test_numeric_comparison_needs_both_devices_and_matching_transcript`.
