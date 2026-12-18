#!/usr/bin/env python3
"""Omit only unchanged Astro public HTML/CSS/JS/JSON, verified later by signed PHP.

Never reuse server/ SSR, metadata, mandatory client/index.html, or the
release provenance marker. If this server does not advertise static hashes,
keep the complete static ZIP.
"""
import hashlib
import json
import os
from pathlib import Path
import re

SEGMENT = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*$")
DIGEST = re.compile(r"^[0-9a-f]{64}$")
EXTENSION = re.compile(r"\.(?:html|css|js|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|pdf)$")
MAX_FILES = 5000
MAX_TOTAL = 104857600
MAX_SINGLE = 26214400
MANDATORY_STATIC = {"marineaqua-staging-build.json"}


def eligible(name):
    return (isinstance(name, str) and 0 < len(name) <= 240
            and name != "index.html" and name not in MANDATORY_STATIC
            and not name.startswith("images/")
            and EXTENSION.search(name) is not None
            and all(part not in (".", "..") and SEGMENT.fullmatch(part)
                    for part in name.split("/")))


def sha256(path):
    hash_value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hash_value.update(chunk)
    return hash_value.hexdigest()


def collect_local(root):
    if not root.is_dir() or root.is_symlink():
        return None
    result = {}
    total = 0
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            return None
        if path.is_dir():
            continue
        if not path.is_file():
            return None
        rel = path.relative_to(root).as_posix()
        # Every file under images/ belongs to image delta, including JSON metadata.
        if (rel == "index.html" or rel in MANDATORY_STATIC
                or rel.startswith("images/") or not EXTENSION.search(rel)):
            continue
        if not eligible(rel) or len(result) >= MAX_FILES:
            return None
        size = path.stat().st_size
        total += size
        if size > MAX_SINGLE or total > MAX_TOTAL:
            return None
        result[rel] = {"size": size, "sha256": sha256(path)}
    return result


def main():
    root = Path("deploy/client")
    # The PHP static collector explicitly excludes the required provenance
    # marker, as does collect_local(). It must stay ZIP-local but does not
    # prevent safe reuse of independently verified static assets.
    signed_file = Path(".marineaqua-remote-image-manifest.json")
    if not signed_file.is_file():
        print("MARINEAQUA_STATIC_DELTA=FULL_ZIP no-signed-inventory")
        return
    inventory = json.loads(signed_file.read_text(encoding="utf-8"))
    remote = inventory.get("static")
    if remote is None:
        print("MARINEAQUA_STATIC_DELTA=FULL_ZIP php-static-not-supported")
        return
    if inventory.get("static_scope") != "exclude-images-v2-media":
        print("MARINEAQUA_STATIC_DELTA=FULL_ZIP php-static-scope-not-verified")
        return
    if not isinstance(remote, dict):
        raise ValueError("Invalid signed static inventory")
    local = collect_local(root)
    if not local:
        print("MARINEAQUA_STATIC_DELTA=FULL_ZIP no-safe-static-files")
        return
    reuse = [name for name, meta in local.items() if remote.get(name) == meta]
    if not reuse:
        print("MARINEAQUA_STATIC_DELTA=FULL_ZIP no-reusable-static-files")
        return
    marker = Path("deploy/marineaqua-static-delta.json")
    if marker.exists() or marker.is_symlink():
        raise ValueError("Unexpected static delta marker")
    payload = json.dumps({
        "format": 1, "files": local, "reuse": reuse,
    }, sort_keys=True, separators=(",", ":"))
    # Keep the full ZIP if the server cannot consume this private marker.
    if len(payload.encode("utf-8")) > 1048576:
        print("MARINEAQUA_STATIC_DELTA=FULL_ZIP marker-size-limit")
        return
    marker.write_text(payload, encoding="utf-8")
    saved = sum(local[name]["size"] for name in reuse)
    for name in reuse:
        path = root / name
        if not path.is_file() or path.is_symlink():
            raise RuntimeError("Reusable static file disappeared during packaging")
        path.unlink()
    print("MARINEAQUA_STATIC_DELTA=ENABLED total=%d reuse=%d bytes_saved=%d" %
          (len(local), len(reuse), saved))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write("- MARINEAQUA static delta: %d/%d unchanged public static/media/font files, "
                         "%d bytes omitted; PHP verifies restored staging.\n" %
                         (len(reuse), len(local), saved))


if __name__ == "__main__":
    main()

