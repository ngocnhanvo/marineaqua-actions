#!/usr/bin/env python3
"""Resumable Astro ZIP upload over verified explicit FTPS; signed PHP activates it.

Only replaces lftp as the transport client. Keep the existing SHA-addressed
temporary archive, exact docroot, signed server-side hash check and rollback.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import ftplib
import hashlib
import json
import os
from pathlib import Path
import re
import ssl
import sys
import time
from urllib.parse import urlsplit

BLOCK_SIZE = 256 * 1024
MAX_ATTEMPTS = 4
SOCKET_TIMEOUT = 25
FINAL_NAME = "marineaqua-astro.zip"
PARALLEL_CHUNKS = 4
PARALLEL_MIN_BYTES = 1_000_000
CHUNK_TICKET = Path("source/.marineaqua-ftps-chunks.json")


class UploadError(RuntimeError):
    """A transfer integrity or remote-state error that can be retried."""


def validated_settings(env: dict[str, str]) -> tuple[str, int, str, str, Path]:
    required = ("FTP_SERVER", "FTP_USERNAME", "FTP_PASSWORD",
                "ZIP_PATH", "ASTRO_FTP_TARGET", "MARINEAQUA_CLIENT_HOST")
    if any(not env.get(key) for key in required):
        raise ValueError("Missing required FTP/archive/verified-target configuration")
    raw = env["FTP_SERVER"].strip()
    parsed = urlsplit(raw if "://" in raw else "ftp://" + raw)
    if (parsed.scheme not in ("ftp", "ftps") or not parsed.hostname
            or parsed.username or parsed.password or parsed.path not in ("", "/")
            or parsed.query or parsed.fragment or parsed.port not in (None, 21)):
        raise ValueError("FTP_SERVER must be a bare FTP hostname, optionally on port 21")
    client_host = env["MARINEAQUA_CLIENT_HOST"].strip()
    if client_host != "marine-aqua.vn":
        raise ValueError("Invalid verified frontend hostname")
    target = env["ASTRO_FTP_TARGET"]
    if target != f"/domains/{client_host}/public_html/":
        raise ValueError("FTP target does not match the verified frontend hostname")
    archive = Path(env["ZIP_PATH"])
    if not archive.is_file() or archive.stat().st_size <= 0:
        raise ValueError("Compiled Astro ZIP is missing or empty")
    return parsed.hostname, parsed.port or 21, target, client_host, archive


def remote_size(ftp: ftplib.FTP_TLS, name: str) -> int | None:
    ftp.voidcmd("TYPE I")
    try:
        return ftp.size(name)
    except ftplib.error_perm as exc:
        if str(exc).startswith("550"):
            return None
        raise


def connect_ftps(host: str, port: int, target: str) -> ftplib.FTP_TLS:
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    ftp = ftplib.FTP_TLS(context=context, timeout=SOCKET_TIMEOUT)
    try:
        ftp.connect(host, port)
        ftp.auth()
        ftp.login(os.environ["FTP_USERNAME"], os.environ["FTP_PASSWORD"])
        ftp.prot_p()
        ftp.set_pasv(True)
        ftp.cwd(target)
        if ftp.pwd().rstrip("/") != target.rstrip("/"):
            raise ValueError("Server FTP directory differs from verified docroot")
        return ftp
    except BaseException:
        ftp.close()
        raise


def transfer_once(ftp: ftplib.FTP_TLS, archive: Path, digest: str) -> None:
    """Resume SHA-addressed staging and atomically expose the verified final name."""
    total = archive.stat().st_size
    temp = f".marineaqua-astro.{digest}.zip.uploading"

    phase_start = time.monotonic()
    offset = remote_size(ftp, temp)
    print(
        f"MARINE_FTPS_DETAIL phase=remote_probe elapsed_ms={round((time.monotonic() - phase_start) * 1000)}",
        flush=True,
    )
    if offset is None:
        offset = 0
    elif offset > total:
        print("MARINE_FTPS_REMOTE_OVERSIZE: removing invalid temporary archive", flush=True)
        ftp.delete(temp)
        offset = 0

    transferred = offset
    report_after = (offset // (16 * 1024 * 1024) + 1) * (16 * 1024 * 1024)

    def on_block(block: bytes) -> None:
        nonlocal transferred, report_after
        transferred += len(block)
        if transferred >= report_after:
            print(f"MARINE_FTPS_PROGRESS bytes={transferred}/{total}", flush=True)
            report_after += 16 * 1024 * 1024

    if offset < total:
        print(f"MARINE_FTPS_TRANSFER offset={offset} total={total}", flush=True)
        phase_start = time.monotonic()
        with archive.open("rb") as inp:
            inp.seek(offset)
            if offset:
                try:
                    ftp.storbinary("STOR " + temp, inp, BLOCK_SIZE, on_block, rest=offset)
                except ftplib.error_perm as exc:
                    if not str(exc).startswith(("500", "501", "502", "504", "550")):
                        raise
                    print("MARINE_FTPS_RESUME_UNSUPPORTED: restart this SHA archive", flush=True)
                    ftp.delete(temp)
                    with archive.open("rb") as fresh:
                        ftp.storbinary("STOR " + temp, fresh, BLOCK_SIZE, on_block)
            else:
                ftp.storbinary("STOR " + temp, inp, BLOCK_SIZE, on_block)
        print(
            f"MARINE_FTPS_DETAIL phase=transfer elapsed_ms={round((time.monotonic() - phase_start) * 1000)} bytes={total-offset}",
            flush=True,
        )

    phase_start = time.monotonic()
    if remote_size(ftp, temp) != total:
        raise UploadError("Remote temporary ZIP size differs from local ZIP")
    print(
        f"MARINE_FTPS_DETAIL phase=verify_temp_size elapsed_ms={round((time.monotonic() - phase_start) * 1000)}",
        flush=True,
    )

    # PSE parity: try the server-side rename first. This avoids an unconditional
    # SIZE + DELETE of the previous fixed archive on servers that can replace it
    # atomically. If the server refuses because the destination exists, replace
    # only that known archive and retry; signed PHP still verifies the SHA.
    phase_start = time.monotonic()
    try:
        ftp.rename(temp, FINAL_NAME)
    except ftplib.error_perm:
        prior = remote_size(ftp, FINAL_NAME)
        if prior is None or prior <= 0:
            raise
        ftp.delete(FINAL_NAME)
        ftp.rename(temp, FINAL_NAME)

    if remote_size(ftp, FINAL_NAME) != total:
        raise UploadError("Activated upload filename has an unexpected size")
    print(
        f"MARINE_FTPS_DETAIL phase=rename_verify elapsed_ms={round((time.monotonic() - phase_start) * 1000)}",
        flush=True,
    )
    print("MARINE_FTPS_UPLOAD_READY size_verified=PASS signed_php_sha256=NEXT", flush=True)


def upload_with_retry(
    host: str, port: int, target: str, archive: Path, digest: str,
    connector=connect_ftps, sleep=time.sleep,
) -> None:
    for attempt in range(1, MAX_ATTEMPTS + 1):
        ftp = None
        try:
            print(f"MARINE_FTPS_ATTEMPT={attempt}/{MAX_ATTEMPTS}", flush=True)
            phase_start = time.monotonic()
            ftp = connector(host, port, target)
            print(f"MARINE_FTPS_PHASE attempt={attempt} phase=connect_tls elapsed_ms={round((time.monotonic() - phase_start) * 1000)}", flush=True)
            phase_start = time.monotonic()
            transfer_once(ftp, archive, digest)
            print(f"MARINE_FTPS_PHASE attempt={attempt} phase=transfer_probe_rename elapsed_ms={round((time.monotonic() - phase_start) * 1000)}", flush=True)
            return
        except (OSError, EOFError, ftplib.Error, UploadError) as exc:
            # Do not hide permanent authentication failures behind retries.
            if isinstance(exc, ftplib.error_perm) and str(exc).startswith(("530", "534")):
                raise
            print(f"MARINE_FTPS_RETRYABLE_ERROR attempt={attempt} class={type(exc).__name__}", flush=True)
            if attempt == MAX_ATTEMPTS:
                raise
            sleep(min(attempt * 3, 9))
        finally:
            if ftp is not None:
                try:
                    ftp.close()
                except Exception:
                    pass


def parallel_chunk_name(digest: str, index: int) -> str:
    if not re.fullmatch(r"[0-9a-f]{64}", digest) or not 0 <= index < 8:
        raise ValueError("Invalid parallel chunk identity")
    return f".marineaqua-astro.{digest}.part-{index}"


def upload_chunk_once(ftp: ftplib.FTP_TLS, name: str, payload: bytes) -> None:
    remote = remote_size(ftp, name)
    if remote == len(payload):
        return
    if remote is not None:
        ftp.delete(name)
    ftp.storbinary("STOR " + name, BytesIO(payload), BLOCK_SIZE)
    if remote_size(ftp, name) != len(payload):
        raise UploadError("Remote parallel chunk size differs from local chunk")


def upload_chunk_with_retry(
    host: str, port: int, target: str, name: str, payload: bytes,
    connector=connect_ftps, sleep=time.sleep,
) -> dict[str, int]:
    for attempt in range(1, MAX_ATTEMPTS + 1):
        ftp = None
        try:
            started = time.monotonic()
            ftp = connector(host, port, target)
            connected = time.monotonic()
            upload_chunk_once(ftp, name, payload)
            completed = time.monotonic()
            print(
                f"MARINE_FTPS_CHUNK name={name.rsplit('-',1)[-1]} attempt={attempt} "
                f"bytes={len(payload)} connect_ms={round((connected-started)*1000)} "
                f"transfer_verify_ms={round((completed-connected)*1000)}",
                flush=True,
            )
            return {
                "connect_ms": round((connected - started) * 1000),
                "transfer_verify_ms": round((completed - connected) * 1000),
            }
        except (OSError, EOFError, ftplib.Error, UploadError) as exc:
            if isinstance(exc, ftplib.error_perm) and str(exc).startswith(("530", "534")):
                raise
            if attempt == MAX_ATTEMPTS:
                raise
            print(
                f"MARINE_FTPS_CHUNK_RETRY name={name.rsplit('-',1)[-1]} "
                f"attempt={attempt} class={type(exc).__name__}",
                flush=True,
            )
            sleep(min(attempt * 2, 6))
        finally:
            if ftp is not None:
                try:
                    ftp.close()
                except Exception:
                    pass
    raise UploadError("Parallel chunk exhausted retries")


def cleanup_parallel_chunks(
    host: str, port: int, target: str, digest: str, count: int,
    connector=connect_ftps,
) -> None:
    ftp = connector(host, port, target)
    try:
        for index in range(count):
            name = parallel_chunk_name(digest, index)
            if remote_size(ftp, name) is not None:
                ftp.delete(name)
        for index in range(count):
            if remote_size(ftp, parallel_chunk_name(digest, index)) is not None:
                raise UploadError("Parallel chunk cleanup left remote residue")
    finally:
        try:
            ftp.close()
        except Exception:
            pass


def upload_parallel_chunks(
    host: str, port: int, target: str, archive: Path, digest: str,
    count: int = PARALLEL_CHUNKS, connector=connect_ftps, sleep=time.sleep,
    ticket_path: Path = CHUNK_TICKET,
) -> list[int]:
    if count < 2 or count > 8:
        raise ValueError("Parallel chunk count out of bounds")
    data = archive.read_bytes()
    base = len(data) // count
    chunks = [
        data[i * base:(i + 1) * base] if i < count - 1 else data[i * base:]
        for i in range(count)
    ]
    if any(not chunk for chunk in chunks):
        raise ValueError("Archive too small for parallel chunking")

    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=count) as pool:
        futures = [
            pool.submit(
                upload_chunk_with_retry,
                host, port, target, parallel_chunk_name(digest, i), chunks[i],
                connector, sleep,
            )
            for i in range(count)
        ]
        for future in futures:
            future.result()
    elapsed = round((time.monotonic() - started) * 1000)
    sizes = [len(chunk) for chunk in chunks]

    ticket_path.parent.mkdir(parents=True, exist_ok=True)
    ticket_path.write_text(json.dumps({
        "format": 1,
        "transport": "ftps_chunks_v1",
        "sha256": digest,
        "chunk_count": count,
        "chunk_sizes": sizes,
    }, sort_keys=True), encoding="utf-8")
    print(
        f"MARINE_FTPS_PARALLEL_READY chunks={count} bytes={sum(sizes)} wall_ms={elapsed}",
        flush=True,
    )
    return sizes


def main() -> int:
    started = time.monotonic()
    try:
        host, port, target, _client_host, archive = validated_settings(os.environ)
        digest = hashlib.sha256()
        with archive.open("rb") as file:
            for chunk in iter(lambda: file.read(1024 * 1024), b""):
                digest.update(chunk)
        archive_sha = digest.hexdigest()
        print(f"MARINE_FTPS_UPLOAD_START bytes={archive.stat().st_size} sha256={archive_sha}", flush=True)
        if CHUNK_TICKET.exists() or CHUNK_TICKET.is_symlink():
            CHUNK_TICKET.unlink()
        mode = "single"
        if archive.stat().st_size >= PARALLEL_MIN_BYTES:
            try:
                upload_parallel_chunks(host, port, target, archive, archive_sha)
                mode = "parallel4"
            except (OSError, EOFError, ftplib.Error, UploadError, ValueError) as exc:
                if isinstance(exc, ftplib.error_perm) and str(exc).startswith(("530", "534")):
                    raise
                print(
                    f"MARINE_FTPS_PARALLEL_FALLBACK class={type(exc).__name__}",
                    flush=True,
                )
                cleanup_parallel_chunks(host, port, target, archive_sha, PARALLEL_CHUNKS)
                if CHUNK_TICKET.exists() or CHUNK_TICKET.is_symlink():
                    CHUNK_TICKET.unlink()
                upload_with_retry(host, port, target, archive, archive_sha)
        else:
            upload_with_retry(host, port, target, archive, archive_sha)
        seconds = round(time.monotonic() - started, 1)
        print(f"MARINE_FTPS_UPLOAD_SUCCESS seconds={seconds} mode={mode}", flush=True)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
                out.write(f"- Python FTPS upload: {archive.stat().st_size} bytes, {seconds}s, mode {mode}, SHA prefix {archive_sha[:12]}; signed PHP verification follows.\n")
        return 0
    except Exception as exc:
        print(f"::error::MARINE_FTPS_UPLOAD_FAILED class={type(exc).__name__}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

