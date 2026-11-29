"""Check that a webhook came from golem (Standard Webhooks, version 1).

Call it with the raw body, before you parse the JSON. `secret` is the value of
GOLEM_SECRET_WEBHOOK_APP: `whsec_` and base64.
"""

import base64
import hashlib
import hmac
import time


# region verify
def verify(secret: str, headers: dict[str, str], body: bytes) -> bool:
    key = base64.b64decode(secret.removeprefix("whsec_"))
    if abs(time.time() - int(headers["webhook-timestamp"])) > 300:
        return False
    signed = f"{headers['webhook-id']}.{headers['webhook-timestamp']}.".encode() + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    return any(
        hmac.compare_digest(expected, part.removeprefix("v1,"))
        for part in headers["webhook-signature"].split()
        if part.startswith("v1,")
    )
    # endregion verify
