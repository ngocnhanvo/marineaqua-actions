#!/usr/bin/env python3
"""Signed Astro ZIP deployment for MARINEAQUA. Uses the inherited SOURCE_REPO_PAT token.

verify: read-only readiness + signed target check, before FTP upload.
manifest: authenticated inventory for optional image/public static reuse.
unpack: verify artifact identity, then POST an authenticated unzip instruction.
"""
import base64
import gzip
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request
from zipfile import ZipFile

READY = "MARINEAQUA_ASTRO_UNZIP_PROTOCOL=2"
ORIGIN_PATTERN = re.compile(r"^[a-z0-9][a-z0-9.-]*[a-z0-9]$")
TARGET_PATTERN = re.compile(r"^/domains/[A-Za-z0-9.-]+/public_html/$")


class RejectRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("Deploy endpoint unexpectedly redirected")


OPENER = build_opener(RejectRedirect)


def env_value(text, name):
    matches = []
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("export "):
            line = line[7:].strip()
        if line.startswith(name + "="):
            value = line.split("=", 1)[1].strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                value = value[1:-1]
            matches.append(value)
    if len(matches) != 1 or not matches[0]:
        raise ValueError("Exactly one " + name + " must appear in ENV_FILE")
    return matches[0]


def validate_url(raw):
    parsed = urlsplit(raw)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username
            or parsed.password or parsed.port not in (None, 443)
            or parsed.path not in ("", "/") or parsed.query or parsed.fragment):
        raise ValueError("Expected an HTTPS origin URL without paths or query strings")
    host = parsed.hostname.lower()
    if not ORIGIN_PATTERN.fullmatch(host) or "." not in host or ".." in host:
        raise ValueError("Invalid domain name in ENV_FILE")
    return "https://" + parsed.netloc, host


def request(url, body=None, headers=None, timeout=20):
    method = "POST" if body is not None else "GET"
    req = Request(url, data=body, headers=headers or {}, method=method)
    try:
        with OPENER.open(req, timeout=timeout) as response:
            # Both bounded inventories may each contain 5000 entries. Read the
            # combined JSON completely while retaining an explicit memory limit.
            raw = response.read(4194305)
            if len(raw) > 4194304:
                raise RuntimeError("Unpack response exceeds 4 MiB limit")
            return raw.decode("utf-8")
    except HTTPError as exc:
        detail = exc.read(1000).decode("utf-8", "replace")
        raise RuntimeError("Unpack server returned HTTP %s: %s" % (exc.code, detail)) from exc
    except URLError as exc:
        raise RuntimeError("Cannot reach unzip endpoint: %s" % exc.reason) from exc


def signed_post(endpoint, token, data, timeout):
    raw = json.dumps(data, sort_keys=True, separators=(",", ":")).encode("utf-8")
    timestamp = str(int(time.time()))
    signature = hmac.new(token.encode("utf-8"), timestamp.encode("ascii") + b"\n" + raw, hashlib.sha256).hexdigest()
    response = request(
        endpoint,
        body=raw,
        headers={
            "Content-Type": "application/json",
            "X-Esc-Deploy-Timestamp": timestamp,
            "X-Esc-Deploy-Signature": signature,
        },
        timeout=timeout,
    )
    parsed = json.loads(response)
    if not isinstance(parsed, dict) or parsed.get("ok") is not True or parsed.get("protocol") != 2:
        raise RuntimeError("Server did not confirm signed unzip protocol v2")
    return parsed


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ("verify", "manifest", "prepare", "cleanup-previous", "unpack", "live-check", "live-reconcile-table", "live-auto-probe"):
        raise ValueError("Usage: marineaqua-remote-unzip.py verify|manifest|prepare|cleanup-previous|unpack|live-check|live-reconcile-table|live-auto-probe")
    mode = sys.argv[1]
    config = os.environ["ENV_FILE"]
    client_url = env_value(config, "WC_URL_CLIENT")
    admin_url = env_value(config, "WC_URL")
    _, client_host = validate_url(client_url)
    backend, _ = validate_url(admin_url)
    # MARINEAQUA origin is WordPress-managed; a domain migration changes ENV_FILE,
    # not this deploy tool. The signed MARINEAQUA-only PHP endpoint verifies the
    # tenant, WordPress-managed frontend domain and FTP destination.
    if client_host != "marine-aqua.vn" or backend != "https://admin.marine-aqua.vn":
        raise ValueError("Invalid MARINEAQUA WordPress origin")
    ftp_target = os.environ["ASTRO_FTP_TARGET"].strip()
    derived = "/domains/%s/public_html/" % client_host
    if not TARGET_PATTERN.fullmatch(ftp_target) or ".." in ftp_target or "//" in ftp_target:
        raise ValueError("FTP destination must be an explicit website public_html path")
    explicit_override = os.environ.get("FTP_ASTRO_DIR", "").strip()
    # This path is configured per-project and must exactly correspond to the
    # WordPress-administered frontend origin. Never infer deployment from caller.
    if ftp_target != derived:
        raise ValueError("MARINEAQUA FTP target differs from configured frontend origin")
    token = os.environ["SOURCE_REPO_PAT"]
    if len(token) < 20:
        raise ValueError("Existing SOURCE_REPO_PAT is unavailable")
    common = {
        "host": client_host,
        "target": ftp_target,
        "allow_override": bool(explicit_override and ftp_target != derived),
    }

    if mode == "verify":
        marker = request(backend + "/marineaqua-unzip-v2.ready", timeout=12).strip()
        if marker != READY:
            raise RuntimeError("unzip-v2.ready is missing or incorrect; deploy the PHP endpoint first")
        result = signed_post(backend + "/marineaqua-unzip.php", token, {"action": "check", **common}, 30)
        if result.get("host") != client_host or result.get("target") != ftp_target:
            raise RuntimeError("Remote WordPress unzip target does not match the verified FTP target")
        if result.get("parallel_release") != 1:
            raise RuntimeError("Marine Aqua parallel PHP receiver is not active")
        epoch = result.get("live_epoch")
        if epoch is not None and (not isinstance(epoch,str) or not re.fullmatch("[0-9a-f]{32}",epoch)):
            raise RuntimeError("Invalid Live Build epoch from signed receiver")
        if Path("source").is_dir():
            Path("source/.marineaqua-live-epoch.json").write_text(json.dumps(epoch), encoding="utf-8")
        print("SIGNED_UNZIP_PREFLIGHT_OK: %s" % ftp_target)
        return

    if mode == "live-check":
        result = signed_post(backend + "/marineaqua-unzip.php", token, {"action":"live_check", **common}, 25)
        if (result.get("host") != client_host or result.get("target") != ftp_target
                or result.get("live_ready") is not True or type(result.get("enabled")) is not bool
                or not re.fullmatch(r"[0-9]+[.][0-9]+",str(result.get("release_id","")))):
            raise RuntimeError("Invalid signed Marine Aqua Live Build readiness response")
        print("MARINE_LIVE_RUNTIME_HANDSHAKE=PASS enabled="+str(result["enabled"]).lower())
        return

    if mode == "live-auto-probe":
        begin=time.monotonic()
        endpoint=backend+"/marineaqua-unzip.php"
        product_id=os.environ.get("MARINE_LIVE_PROBE_PRODUCT","")
        submit={"action":"live_worker_probe_submit",**common}
        if product_id:
            if not re.fullmatch("[1-9][0-9]{0,14}",product_id):
                raise RuntimeError("Invalid published product probe ID")
            submit.update(action="live_product_probe_submit",product_id=int(product_id))
        for attempt in range(5):
            started=signed_post(endpoint,token,submit,25)
            if started.get("result")!="queue-busy" or not product_id:
                break
            time.sleep(3)
        if started.get("result")!="queued" or not re.fullmatch("[a-f0-9-]{36}",str(started.get("event",""))):
            raise RuntimeError("Production automatic probe not queued: "+str(started.get("result")))
        accepted=time.monotonic()
        print("MARINE_LIVE_PROBE_QUEUED",flush=True)
        for _ in range(22):
            status=signed_post(endpoint,token,{"action":"live_worker_probe_read","event":started["event"],**common},20)
            if not status.get("enabled"):
                raise RuntimeError("Live Build switched off while verifying; no change made to the switch")
            if status.get("observed"):
                if status.get("via") not in ("signed-loopback","wp-cron"):
                    raise RuntimeError("The probe was not published through automatic scheduling")
                print("MARINE_LIVE_AUTO_PUBLISH=PASS via=%s worker_ms=%s observed_after_enqueue_response=%.2fs client_probe_to_observed=%.2fs" %
                    (status["via"],status.get("duration_ms"),time.monotonic()-accepted,time.monotonic()-begin),flush=True)
                return
            time.sleep(2)
        raise RuntimeError("No automatic publication receipt for this exact pending event")

    if mode == "live-reconcile-table":
        table=os.environ.get("MARINE_PENDING_ESC_TABLE","")
        if not re.fullmatch("[a-z0-9_-]{1,80}",table):
            raise RuntimeError("Invalid operator-selected ESC Table")
        result=signed_post(backend + "/marineaqua-unzip.php",token,{"action":"live_reconcile_pending_table","table":table,**common},65)
        if result.get("host")!=client_host or result.get("target")!=ftp_target:
            raise RuntimeError("Unexpected signed Live Build response")
        print("MARINE_LIVE_RECONCILE table=%s cron_due=%s cron_locked=%s result=%s reason=%s" %
            (table,result.get("cron_due"),result.get("cron_locked"),result.get("result"),result.get("recovery_reason","")))
        if result.get("result") not in ("published","empty"):
            raise RuntimeError("The selected pending table did not publish")
        return

    if mode == "manifest":
        # Existing v2 PHP may not yet support manifest. Only this one expected
        # compatibility response causes FULL ZIP fallback (never auth failure).
        try:
            result = signed_post(backend + "/marineaqua-unzip.php", token,
                                 {"action": "image_manifest", **common}, 30)
        except RuntimeError as error:
            detail = str(error)
            if ("HTTP 400" in detail and "Invalid archive checksum" in detail) or (
                    "HTTP 409" in detail and "Image manifest unavailable" in detail):
                print("MARINEAQUA_IMAGE_DELTA=FULL_FALLBACK (remote manifest unavailable)")
                return
            raise
        if result.get("host") != client_host or result.get("target") != ftp_target:
            raise RuntimeError("Signed image inventory came from unexpected frontend")
        images = result.get("images")
        if not isinstance(images, dict) or len(images) > 5000:
            raise RuntimeError("Invalid signed image inventory")
        total = 0
        for name, meta in images.items():
            if not isinstance(name, str) or len(name) > 240:
                raise RuntimeError("Invalid image name")
            pieces = name.split("/")
            if (not all(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*", p)
                        and p not in (".", "..") for p in pieces) or
                    not isinstance(meta, dict) or type(meta.get("size")) is not int or
                    meta["size"] < 0 or meta["size"] > 26214400 or
                    not isinstance(meta.get("sha256"), str) or
                    not re.fullmatch("[0-9a-f]{64}", meta["sha256"])):
                raise RuntimeError("Invalid signed image inventory item")
            total += meta["size"]
            if total > 524288000:
                raise RuntimeError("Signed image inventory too large")
        inventory = {"images": images}
        # The signed PHP inventory may optionally include client-only HTML,
        # CSS, JS and public JSON. Older PHP has no 'static' key: full ZIP fallback.
        static = result.get("static")
        static_scope = result.get("static_scope")
        if static_scope is not None and static_scope not in (
                "exclude-images-v1", "exclude-images-v2-media"):
            raise RuntimeError("Unsupported signed static inventory scope")
        if static_scope is not None and static is None:
            raise RuntimeError("Signed static inventory scope without static data")
        if static is not None:
            if not isinstance(static, dict) or len(static) > 5000:
                raise RuntimeError("Invalid signed static inventory")
            if static_scope in ("exclude-images-v1", "exclude-images-v2-media") and any(
                    name.startswith("images/") for name in static):
                raise RuntimeError("Signed static inventory unexpectedly includes images")
            static_bytes = 0
            approved_ext = (r"\.(?:html|css|js|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|pdf)$"
                            if static_scope == "exclude-images-v2-media"
                            else r"\.(?:html|css|js|json)$")
            for name, meta in static.items():
                if (not isinstance(name, str) or len(name) > 240
                    or name in ("index.html", "marineaqua-staging-build.json")
                    or name.startswith("images/")
                    or not re.search(approved_ext, name)):
                    raise RuntimeError("Invalid signed static asset name")
                pieces = name.split("/")
                if (not all(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*", p)
                            and p not in (".", "..") for p in pieces)
                    or not isinstance(meta, dict) or type(meta.get("size")) is not int
                    or meta["size"] < 0 or meta["size"] > 26214400
                    or not isinstance(meta.get("sha256"), str)
                    or not re.fullmatch(r"[0-9a-f]{64}", meta["sha256"])):
                    raise RuntimeError("Invalid signed static asset digest")
                static_bytes += meta["size"]
                if static_bytes > 104857600:
                    raise RuntimeError("Signed static inventory too large")
            inventory["static"] = static
            if static_scope is not None:
                inventory["static_scope"] = static_scope
            print("MARINEAQUA_STATIC_DELTA_REMOTE_FILES=%d remote_bytes=%d" %
                  (len(static), static_bytes))
        target_file = Path("source/.marineaqua-remote-image-manifest.json")
        if not target_file.parent.is_dir():
            raise RuntimeError("Expected checked-out production source directory")
        target_file.write_text(json.dumps(inventory, sort_keys=True),
                               encoding="utf-8")
        print("MARINEAQUA_IMAGE_DELTA_REMOTE_IMAGES=%d remote_bytes=%d" % (len(images), total))
        return

    if mode == "cleanup-previous":
        started = time.monotonic()
        result = signed_post(backend + "/marineaqua-unzip.php", token, {
            "action": "cleanup_previous_backup",
            **common,
        }, 90)
        if (result.get("host") != client_host or result.get("target") != ftp_target
                or type(result.get("removed")) is not bool
                or type(result.get("cleanup_ms")) is not int
                or result["cleanup_ms"] < 0 or result["cleanup_ms"] > 90000):
            raise RuntimeError("Previous backup cleanup response does not match this deployment")
        print("MARINE_PREVIOUS_BACKUP_CLEANUP removed=%d seconds=%.3f server_ms=%d" % (
            1 if result["removed"] else 0,
            time.monotonic() - started,
            result["cleanup_ms"],
        ))
        return

    if mode == "prepare":
        image_path = Path("source/deploy/marineaqua-image-delta.json")
        static_path = Path("source/deploy/marineaqua-static-delta.json")
        image_marker = image_path.read_text(encoding="utf-8") if image_path.is_file() else None
        static_marker = static_path.read_text(encoding="utf-8") if static_path.is_file() else None
        ticket_path = Path("source/.marineaqua-prepared-reuse.json")
        if ticket_path.exists() or ticket_path.is_symlink():
            ticket_path.unlink()
        if image_marker is None and static_marker is None:
            print("MARINE_PREPARED_REUSE=SKIPPED no-delta-markers")
            return

        prepare_id = secrets.token_hex(16)
        started = time.monotonic()
        def compressed_marker(value):
            if value is None:
                return None
            raw = gzip.compress(value.encode("utf-8"), compresslevel=9, mtime=0)
            return base64.b64encode(raw).decode("ascii")

        image_encoded = compressed_marker(image_marker)
        static_encoded = compressed_marker(static_marker)
        encoded_bytes = sum(len(value or "") for value in (image_encoded, static_encoded))
        original_bytes = sum(len((value or "").encode("utf-8"))
                             for value in (image_marker, static_marker))
        print("MARINE_PREPARED_REUSE_PAYLOAD original_bytes=%d encoded_chars=%d" %
              (original_bytes, encoded_bytes))
        # Hosting can reject larger POST bodies at the reverse proxy (HTTP 413).
        # Do not discard ZIP image delta: PHP already supports the original
        # verified restore-from-live path when unpack has no prepare ticket.
        # Reserve headroom for the signed JSON envelope and optional static
        # marker; skip the entire snapshot so both marker sets restore alike.
        if encoded_bytes > 65536:
            print("MARINE_PREPARED_REUSE=SKIPPED oversized-request; "
                  "delta-restored-during-signed-activation encoded_chars=%d" % encoded_bytes)
            return
        result = signed_post(backend + "/marineaqua-unzip.php", token, {
            "action": "prepare_reuse",
            **common,
            "prepare_id": prepare_id,
            "marker_encoding": "gzip-base64",
            "image_marker_gzip_b64": image_encoded,
            "static_marker_gzip_b64": static_encoded,
        }, 120)
        if (result.get("host") != client_host or result.get("target") != ftp_target
                or result.get("prepare_id") != prepare_id
                or type(result.get("images")) is not int or result["images"] < 0
                or type(result.get("static")) is not int or result["static"] < 0):
            raise RuntimeError("Prepared reuse response does not match this deployment")
        ticket_path.write_text(json.dumps({
            "format": 1,
            "prepare_id": prepare_id,
        }, sort_keys=True), encoding="utf-8")
        elapsed = round(time.monotonic() - started, 3)
        print("MARINE_PREPARED_REUSE=READY id=%s images=%d static=%d seconds=%.3f server_ms=%s" % (
            prepare_id, result["images"], result["static"], elapsed, result.get("prepare_ms", "?")))
        return

    archive = Path(os.environ.get("ZIP_PATH", "source/upload/marineaqua-astro.zip"))
    if not archive.is_file():
        raise ValueError("No Astro deployment ZIP exists")
    # Archived recovery ZIPs from a previous domain must not be deployed to a new domain.
    with ZipFile(archive) as zf:
        if os.environ.get("MARINEAQUA_PRODUCTION_SOURCE") != "master":
            raise ValueError("Marine Aqua deployment must use master")
        if any(part.rsplit("/", 1)[-1] == ".env" for part in zf.namelist()):
            raise ValueError("Refusing a deployment ZIP containing .env")
        manifest = json.loads(zf.read("marineaqua-staging-build.json").decode("utf-8"))
        commit = os.environ.get("MARINEAQUA_DEPLOY_COMMIT", "")
        if (manifest.get("branch") != "master" or manifest.get("commit") != commit
                or not re.fullmatch(r"[0-9a-f]{40}", commit)
                or manifest.get("target") != client_host):
            raise ValueError("Unsigned or mismatched Marine Aqua production provenance")
        if "server/entry.mjs" not in zf.namelist():
            raise ValueError("Deployment ZIP is missing Astro server entry")
        if "client/index.html" not in zf.namelist():
            raise ValueError("Deployment ZIP missing Astro client index")
    sha = hashlib.sha256()
    with archive.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            sha.update(chunk)
    expected = sha.hexdigest()
    unpack_body = {
        "action": "unpack", **common, "sha256": expected, "live_epoch": manifest.get("live_epoch"),
    }

    chunk_ticket_path = Path("source/.marineaqua-ftps-chunks.json")
    if chunk_ticket_path.is_file() and not chunk_ticket_path.is_symlink():
        chunk_ticket = json.loads(chunk_ticket_path.read_text(encoding="utf-8"))
        chunk_count = chunk_ticket.get("chunk_count") if isinstance(chunk_ticket, dict) else None
        chunk_sizes = chunk_ticket.get("chunk_sizes") if isinstance(chunk_ticket, dict) else None
        if (chunk_ticket.get("format") != 1
                or chunk_ticket.get("transport") != "ftps_chunks_v1"
                or chunk_ticket.get("sha256") != expected
                or type(chunk_count) is not int or not 2 <= chunk_count <= 8
                or not isinstance(chunk_sizes, list) or len(chunk_sizes) != chunk_count
                or any(type(size) is not int or size <= 0 or size > 67108864 for size in chunk_sizes)
                or sum(chunk_sizes) != archive.stat().st_size):
            raise RuntimeError("Invalid local FTPS chunk ticket")
        unpack_body.update({
            "transport": "ftps_chunks_v1",
            "chunk_count": chunk_count,
            "chunk_sizes": chunk_sizes,
        })

    ticket_path = Path("source/.marineaqua-prepared-reuse.json")
    if ticket_path.is_file() and not ticket_path.is_symlink():
        ticket = json.loads(ticket_path.read_text(encoding="utf-8"))
        prepare_id = ticket.get("prepare_id") if isinstance(ticket, dict) else None
        if (ticket.get("format") != 1 or not isinstance(prepare_id, str)
                or not re.fullmatch(r"[0-9a-f]{32}", prepare_id)):
            raise RuntimeError("Invalid local prepared reuse ticket")
        unpack_body["prepare_id"] = prepare_id

    result = signed_post(backend + "/marineaqua-unzip.php", token, unpack_body, 180)
    if (result.get("host") != client_host or result.get("target") != ftp_target
            or result.get("sha256") != expected or result.get("files_activated", 0) < 2
            or result.get("rollback_backup_retained") is not True):
        raise RuntimeError("Unzip response did not match the uploaded deployment package")
    print("SIGNED_UNZIP_SUCCESS: target=%s files=%s" % (ftp_target, result["files_activated"]))
    if ticket_path.exists() or ticket_path.is_symlink():
        ticket_path.unlink()
    if chunk_ticket_path.exists() or chunk_ticket_path.is_symlink():
        chunk_ticket_path.unlink()
    timings = result.get("timings_ms")
    required = ("bootstrap", "auth_target_lock", "archive_sha256", "zip_extract",
                "image_restore", "static_restore", "sitemap_activate", "cleanup")
    if isinstance(timings, dict) and all(type(timings.get(k)) is int
            and 0 <= timings[k] <= 240000 for k in required):
        selected = {k: timings[k] for k in required}
        for optional in ("chunk_merge", "backup_retain"):
            if type(timings.get(optional)) is int and 0 <= timings[optional] <= 240000:
                selected[optional] = timings[optional]
        print("MARINE_ACTIVATE_PHP_MS " + json.dumps(selected, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("::error::Signed unzip failed: %s" % exc, file=sys.stderr)
        sys.exit(1)




