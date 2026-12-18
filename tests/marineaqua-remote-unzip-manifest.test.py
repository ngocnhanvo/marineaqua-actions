#!/usr/bin/env python3
"""Offline contract for PHP-signed public static inventory; never contacts WordPress."""
import base64
import contextlib
import gzip
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "marineaqua-remote-unzip.py"
spec = importlib.util.spec_from_file_location("marineaqua_remote_unzip", SCRIPT)
unzip = importlib.util.module_from_spec(spec)
spec.loader.exec_module(unzip)

HASH = "a" * 64
META = {"size": 13, "sha256": HASH}
ENV = {
    "ENV_FILE": "WC_URL_CLIENT=https://marine-aqua.vn\nWC_URL=https://admin.marine-aqua.vn",
    "ASTRO_FTP_TARGET": "/domains/marine-aqua.vn/public_html/",
    "SOURCE_REPO_PAT": "x" * 40,
}


def check_manifest(static):
    """Exercise the real manifest path with a mocked, correctly signed response."""
    with tempfile.TemporaryDirectory() as tmp:
        original = os.getcwd()
        try:
            os.chdir(tmp)
            Path("source").mkdir()
            response = {
                "ok": True,
                "protocol": 2,
                "host": "marine-aqua.vn",
                "target": "/domains/marine-aqua.vn/public_html/",
                "images": {},
                "static": static,
                "static_scope": "exclude-images-v2-media",
            }
            with mock.patch.dict(os.environ, ENV, clear=True), \
                    mock.patch.object(sys, "argv", [str(SCRIPT), "manifest"]), \
                    mock.patch.object(unzip, "signed_post", return_value=response), \
                    contextlib.redirect_stdout(io.StringIO()):
                unzip.main()
            return json.loads(Path("source/.marineaqua-remote-image-manifest.json").read_text())
        finally:
            os.chdir(original)


def inventory_request(*, response=None, error=None):
    with tempfile.TemporaryDirectory() as tmp:
        original = os.getcwd()
        try:
            os.chdir(tmp)
            Path("source").mkdir()
            with mock.patch.dict(os.environ, ENV, clear=True), \
                    mock.patch.object(sys, "argv", [str(SCRIPT), "manifest"]), \
                    mock.patch.object(unzip, "signed_post", return_value=response, side_effect=error), \
                    contextlib.redirect_stdout(io.StringIO()):
                unzip.main()
            output = Path("source/.marineaqua-remote-image-manifest.json")
            return json.loads(output.read_text()) if output.is_file() else None
        finally:
            os.chdir(original)


class AquaThanhXuanPreviousBackupTests(unittest.TestCase):
    def test_cleanup_previous_backup_uses_signed_exact_target_request(self):
        captured = {}

        def fake_signed_post(_url, _token, data, _timeout):
            captured.update(data)
            return {
                "ok": True,
                "protocol": 2,
                "host": "marine-aqua.vn",
                "target": "/domains/marine-aqua.vn/public_html/",
                "removed": True,
                "cleanup_ms": 17,
            }

        with mock.patch.dict(os.environ, ENV, clear=True), \
                mock.patch.object(sys, "argv", [str(SCRIPT), "cleanup-previous"]), \
                mock.patch.object(unzip, "signed_post", side_effect=fake_signed_post), \
                contextlib.redirect_stdout(io.StringIO()):
            unzip.main()

        self.assertEqual(captured["action"], "cleanup_previous_backup")
        self.assertEqual(captured["host"], "marine-aqua.vn")
        self.assertEqual(captured["target"], "/domains/marine-aqua.vn/public_html/")


class AquaThanhXuanPreparedReuseTests(unittest.TestCase):
    def test_prepare_posts_exact_delta_markers_and_writes_local_ticket(self):
        with tempfile.TemporaryDirectory() as tmp:
            original = os.getcwd()
            try:
                os.chdir(tmp)
                Path("source/deploy").mkdir(parents=True)
                image_marker = '{"format":1,"files":{},"reuse":[]}'
                static_marker = '{"format":1,"files":{},"reuse":[]}'
                Path("source/deploy/marineaqua-image-delta.json").write_text(image_marker)
                Path("source/deploy/marineaqua-static-delta.json").write_text(static_marker)
                captured = {}

                def fake_signed_post(_url, _token, data, _timeout):
                    captured.update(data)
                    return {
                        "ok": True, "protocol": 2,
                        "host": "marine-aqua.vn",
                        "target": "/domains/marine-aqua.vn/public_html/",
                        "prepare_id": data["prepare_id"],
                        "images": 0, "static": 0, "prepare_ms": 7,
                    }

                with mock.patch.dict(os.environ, ENV, clear=True), \
                        mock.patch.object(sys, "argv", [str(SCRIPT), "prepare"]), \
                        mock.patch.object(unzip, "signed_post", side_effect=fake_signed_post), \
                        contextlib.redirect_stdout(io.StringIO()):
                    unzip.main()

                self.assertEqual(captured["action"], "prepare_reuse")
                self.assertEqual(captured["marker_encoding"], "gzip-base64")
                decoded_image = gzip.decompress(base64.b64decode(
                    captured["image_marker_gzip_b64"], validate=True
                )).decode("utf-8")
                decoded_static = gzip.decompress(base64.b64decode(
                    captured["static_marker_gzip_b64"], validate=True
                )).decode("utf-8")
                self.assertEqual(decoded_image, image_marker)
                self.assertEqual(decoded_static, static_marker)
                self.assertNotIn("image_marker", captured)
                self.assertNotIn("static_marker", captured)
                self.assertRegex(captured["prepare_id"], r"^[0-9a-f]{32}$")
                ticket = json.loads(Path("source/.marineaqua-prepared-reuse.json").read_text())
                self.assertEqual(ticket, {"format": 1, "prepare_id": captured["prepare_id"]})
            finally:
                os.chdir(original)

    def test_large_manifest_skips_http_but_preserves_delta_for_signed_unpack(self):
        import hashlib
        with tempfile.TemporaryDirectory() as tmp:
            original = os.getcwd()
            try:
                os.chdir(tmp)
                Path("source/deploy").mkdir(parents=True)
                files = {"photo-%04d.webp" % i: {
                    "size": 1, "sha256": hashlib.sha256(str(i).encode()).hexdigest()
                } for i in range(4000)}
                image_marker = json.dumps({"format": 1, "files": files,
                                           "reuse": list(files)}, separators=(",", ":"))
                marker_path = Path("source/deploy/marineaqua-image-delta.json")
                marker_path.write_text(image_marker)
                with mock.patch.dict(os.environ, ENV, clear=True), \
                        mock.patch.object(sys, "argv", [str(SCRIPT), "prepare"]), \
                        mock.patch.object(unzip, "signed_post") as post, \
                        contextlib.redirect_stdout(io.StringIO()) as output:
                    unzip.main()
                post.assert_not_called()
                self.assertIn("delta-restored-during-signed-activation", output.getvalue())
                self.assertFalse(Path("source/.marineaqua-prepared-reuse.json").exists())
                self.assertEqual(marker_path.read_text(), image_marker)
            finally:
                os.chdir(original)

    def test_unpack_binds_and_consumes_prepared_ticket(self):
        with tempfile.TemporaryDirectory() as tmp:
            original = os.getcwd()
            try:
                os.chdir(tmp)
                Path("source/upload").mkdir(parents=True)
                commit = "a" * 40
                prepare_id = "b" * 32
                manifest = {
                    "branch": "master",
                    "commit": commit,
                    "target": "marine-aqua.vn",
                }
                with ZipFile("source/upload/marineaqua-astro.zip", "w") as zf:
                    zf.writestr("server/entry.mjs", "export default {}")
                    zf.writestr("client/index.html", "<html></html>")
                    zf.writestr("marineaqua-staging-build.json", json.dumps(manifest))
                Path("source/.marineaqua-prepared-reuse.json").write_text(json.dumps({
                    "format": 1, "prepare_id": prepare_id,
                }))
                import hashlib
                archive_path = Path("source/upload/marineaqua-astro.zip")
                archive_sha = hashlib.sha256(archive_path.read_bytes()).hexdigest()
                archive_size = archive_path.stat().st_size
                sizes = [archive_size // 4] * 3
                sizes.append(archive_size - sum(sizes))
                Path("source/.marineaqua-ftps-chunks.json").write_text(json.dumps({
                    "format": 1,
                    "transport": "ftps_chunks_v1",
                    "sha256": archive_sha,
                    "chunk_count": 4,
                    "chunk_sizes": sizes,
                }))
                captured = {}

                def fake_signed_post(_url, _token, data, _timeout):
                    captured.update(data)
                    return {
                        "ok": True, "protocol": 2,
                        "host": "marine-aqua.vn",
                        "target": "/domains/marine-aqua.vn/public_html/",
                        "sha256": data["sha256"],
                        "files_activated": 2,
                        "rollback_backup_retained": True,
                    }

                env = dict(ENV)
                env.update({
                    "MARINEAQUA_PRODUCTION_SOURCE": "master",
                    "MARINEAQUA_DEPLOY_COMMIT": commit,
                })
                with mock.patch.dict(os.environ, env, clear=True), \
                        mock.patch.object(sys, "argv", [str(SCRIPT), "unpack"]), \
                        mock.patch.object(unzip, "signed_post", side_effect=fake_signed_post), \
                        contextlib.redirect_stdout(io.StringIO()):
                    unzip.main()

                self.assertEqual(captured["action"], "unpack")
                self.assertEqual(captured["prepare_id"], prepare_id)
                self.assertEqual(captured["transport"], "ftps_chunks_v1")
                self.assertEqual(captured["chunk_count"], 4)
                self.assertEqual(captured["chunk_sizes"], sizes)
                self.assertFalse(Path("source/.marineaqua-prepared-reuse.json").exists())
                self.assertFalse(Path("source/.marineaqua-ftps-chunks.json").exists())
            finally:
                os.chdir(original)


class AquaThanhXuanSignedStaticJsonManifestTests(unittest.TestCase):
    def test_combined_inventory_within_file_limits_is_not_truncated(self):
        response = {
            "ok": True, "protocol": 2, "host": "marine-aqua.vn",
            "target": "/domains/marine-aqua.vn/public_html/",
            "images": {"photo-%04d.webp" % index: {"size": 1, "sha256": HASH}
                       for index in range(5000)},
            "static": {"_astro/file-%04d.js" % index: {"size": 1, "sha256": HASH}
                       for index in range(5000)},
        }
        payload = json.dumps(response, separators=(",", ":")).encode()
        self.assertGreater(len(payload), 1048577)
        with mock.patch.object(unzip.OPENER, "open") as opened:
            opened.return_value.__enter__.return_value.read.side_effect = lambda limit: payload[:limit]
            self.assertEqual(json.loads(unzip.request("https://admin.marine-aqua.vn/marineaqua-unzip.php")), response)

    def test_oversized_response_is_rejected_with_explicit_error(self):
        payload = b"x" * (4 * 1024 * 1024 + 1)
        with mock.patch.object(unzip.OPENER, "open") as opened:
            opened.return_value.__enter__.return_value.read.side_effect = lambda limit: payload[:limit]
            with self.assertRaisesRegex(RuntimeError, "response exceeds"):
                unzip.request("https://admin.marine-aqua.vn/marineaqua-unzip.php")

    def test_old_php_and_unavailable_inventory_use_full_zip(self):
        for error in (
            "Unpack server returned HTTP 400: Invalid archive checksum",
            "Unpack server returned HTTP 409: Image manifest unavailable",
        ):
            with self.subTest(error=error):
                self.assertIsNone(inventory_request(error=RuntimeError(error)))

    def test_auth_and_unexpected_server_errors_never_fall_back(self):
        for error in (
            "Unpack server returned HTTP 403: Invalid signed request",
            "Unpack server returned HTTP 500: Internal error",
            "Cannot reach unzip endpoint: connection timed out",
        ):
            with self.subTest(error=error):
                with self.assertRaises(RuntimeError):
                    inventory_request(error=RuntimeError(error))

    def test_image_only_php_retains_image_reuse_without_static(self):
        result = inventory_request(response={
            "host": "marine-aqua.vn", "target": "/domains/marine-aqua.vn/public_html/",
            "images": {"nested/image.webp": META},
        })
        self.assertEqual(result, {"images": {"nested/image.webp": META}})

    def test_inventory_from_other_destination_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "unexpected frontend"):
            inventory_request(response={
                "host": "other.test", "target": "/domains/other.test/public_html/",
                "images": {}, "static": {},
            })

    def test_signed_public_json_retained_alongside_existing_types(self):
        remote = {
            "data/catalog.json": META,
            "index.json": META,
            "_astro/main.js": META,
            "assets/site.css": META,
            "catalog/page.html": META,
            "_astro/font.woff2": META,
            "assets/icon.svg": META,
            "docs/catalog.pdf": META,
        }
        inventory = check_manifest(remote)
        self.assertEqual(inventory["static"], remote)
        self.assertEqual(inventory["images"], {})

    def test_unsafe_and_unsupported_names_still_rejected(self):
        for name in (
            "index.html", "../escape.json", "/absolute.json",
            "data//broken.json", "data/../escape.json",
            "bad.exe", "data/private.env", "data/unsafe?.json", "images/metadata.json",
            "marineaqua-staging-build.json",
        ):
            with self.subTest(name=name):
                with self.assertRaisesRegex(RuntimeError, "Invalid signed static asset name|Invalid signed static asset digest|Signed static inventory unexpectedly includes images"):
                    check_manifest({name: META})

    def test_v2_scope_is_required_for_media_and_font_inventory(self):
        response = {
            "ok": True, "protocol": 2, "host": "marine-aqua.vn",
            "target": "/domains/marine-aqua.vn/public_html/",
            "images": {}, "static": {"_astro/font.woff2": META},
        }
        with self.assertRaisesRegex(RuntimeError, "Invalid signed static asset name"):
            inventory_request(response=response)

    def test_invalid_json_digest_still_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "Invalid signed static asset digest"):
            check_manifest({"data/catalog.json": {"size": 13, "sha256": "wrong"}})


if __name__ == "__main__":
    unittest.main()

