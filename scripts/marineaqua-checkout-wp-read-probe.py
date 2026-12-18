#!/usr/bin/env python3
"""Compare the same authenticated, read-only Woo gateway API before/after release."""
from base64 import b64encode
import hashlib
import json
import os
from pathlib import Path
import re
from statistics import median
import sys
from time import monotonic
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def main():
    mode = sys.argv[1]
    if mode not in ("before", "after"):
        raise ValueError("Unknown checkout performance probe phase")
    values = {}
    for line in os.environ.get("ENV_FILE", "").splitlines():
        m = re.match(r"^\s*(?:export\s+)?(WC_URL|WOO_KEY|WOO_SECRET)\s*=\s*(.*?)\s*$", line)
        if m:
            values[m[1]] = m[2].strip().strip('"\'')
    u = urlsplit(values.get("WC_URL", ""))
    if (u.scheme != "https" or u.hostname != "admin.marine-aqua.vn" or u.port not in (None,443)
            or u.username or u.password or u.path not in ("", "/") or u.query or u.fragment):
        raise ValueError("Unexpected Marine Aqua WordPress origin")
    if not values.get("WOO_KEY") or not values.get("WOO_SECRET"):
        raise ValueError("WooCommerce read authorization is missing")
    auth = b64encode((values["WOO_KEY"] + ":" + values["WOO_SECRET"]).encode()).decode()
    opener = build_opener(NoRedirect)
    url = "https://admin.marine-aqua.vn/wp-json/wc/v3/payment_gateways"
    headers = {"Authorization":"Basic "+auth,"Accept":"application/json","Cache-Control":"no-cache"}
    samples = []
    contracts = []
    for _ in range(3):
        start = monotonic()
        with opener.open(Request(url, headers=headers), timeout=15) as resp:
            if resp.status != 200:
                raise RuntimeError("Unexpected gateway response status")
            profile = resp.headers.get("X-Marine-Checkout-Profile", "")
            payload = json.loads(resp.read(1_000_000))
        samples.append(round((monotonic() - start) * 1000))
        if not isinstance(payload,list) or not all(isinstance(x,dict) for x in payload):
            raise RuntimeError("Gateway API returned unexpected JSON")
        required = sorted((x["id"], x["enabled"], x.get("order"), x.get("title")) for x in payload
                          if isinstance(x.get("id"),str) and type(x.get("enabled")) is bool)
        if not required or not any(x[1] for x in required):
            raise RuntimeError("No enabled payment gateways found")
        if mode == "after" and profile != "gateways-read":
            raise RuntimeError("Scoped gateway profile was not applied to the live API")
        contracts.append(hashlib.sha256(json.dumps(required, sort_keys=True).encode()).hexdigest())
    if len(set(contracts)) != 1:
        raise RuntimeError("Gateway list varied across same-phase checks")
    marker = Path(".marineaqua-gateway-probe-baseline")
    if mode == "before":
        marker.write_text(contracts[0])
    elif not marker.is_file() or marker.read_text() != contracts[0]:
        raise RuntimeError("Gateway identities, labels, ordering or enabled state changed")
    print(f"MARINE_WORDPRESS_GATEWAY_PROBE phase={mode} samples_ms={','.join(map(str,samples))} median_ms={median(samples)}")
    print(f"MARINE_WORDPRESS_GATEWAY_CONTRACT phase={mode} result=PASS enabled={sum(x[1] for x in required)}")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Never print response content, URLs with credentials, or request headers.
        print("MARINE_WORDPRESS_GATEWAY_PROBE=FAIL error_type="+type(exc).__name__, file=sys.stderr)
        if isinstance(exc,(ValueError,RuntimeError)):
            print(str(exc), file=sys.stderr)
        raise SystemExit(1)
