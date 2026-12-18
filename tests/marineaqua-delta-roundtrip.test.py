#!/usr/bin/env python3
"""Real Python -> ZIP -> PHP reconstruction; temporary files only, no network."""
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
PHP_ROOT = Path(os.environ.get("MARINEAQUA_PHP_SOURCE", ROOT.parent / "marineaqua-php")).resolve()
PHP = shutil.which("php")
IMAGE = runpy.run_path(str(ROOT / "scripts/marineaqua-image-delta-package.py"))
STATIC = runpy.run_path(str(ROOT / "scripts/marineaqua-static-delta-package.py"))


def write_tree(root, files):
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


def snapshot(root):
    return {path.relative_to(root).as_posix(): path.read_bytes()
            for path in root.rglob("*") if path.is_file()}


@unittest.skipUnless(PHP, "PHP CLI required; cross-language test runs in Actions")
class DeltaZipRoundtrip(unittest.TestCase):
    def php(self, code, *args, expect_success=True):
        result = subprocess.run([
            PHP, "-r", "define('ABSPATH', __DIR__); require $argv[1] . '/marineaqua-image-delta.php'; " + code,
            str(PHP_ROOT), *(str(value) for value in args)
        ], capture_output=True, text=True, timeout=20)
        if expect_success:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
        return result

    def test_prepared_snapshot_survives_live_mutation_and_restores_exact_release(self):
        previous = os.getcwd()
        with tempfile.TemporaryDirectory() as place:
            os.chdir(place)
            try:
                live = Path("live").resolve()
                stage = Path("stage").resolve()
                prepared = Path("prepared").resolve()
                write_tree(live, {
                    "client/index.html": b"old-entry",
                    "client/images/stable.webp": b"stable-image",
                    "client/_astro/stable.js": b"stable-js",
                })
                write_tree(stage, {
                    "client/index.html": b"new-entry",
                    "client/images/change.webp": b"new-image",
                    "client/_astro/change.css": b"new-css",
                })
                image_files = {
                    "stable.webp": {
                        "size": len(b"stable-image"),
                        "sha256": __import__("hashlib").sha256(b"stable-image").hexdigest(),
                    },
                    "change.webp": {
                        "size": len(b"new-image"),
                        "sha256": __import__("hashlib").sha256(b"new-image").hexdigest(),
                    },
                }
                static_files = {
                    "_astro/stable.js": {
                        "size": len(b"stable-js"),
                        "sha256": __import__("hashlib").sha256(b"stable-js").hexdigest(),
                    },
                    "_astro/change.css": {
                        "size": len(b"new-css"),
                        "sha256": __import__("hashlib").sha256(b"new-css").hexdigest(),
                    },
                }
                image_manifest = {"format": 1, "files": image_files, "reuse": ["stable.webp"]}
                static_manifest = {"format": 1, "files": static_files, "reuse": ["_astro/stable.js"]}
                (stage / "marineaqua-image-delta.json").write_text(
                    __import__("json").dumps(image_manifest, separators=(",", ":")))
                (stage / "marineaqua-static-delta.json").write_text(
                    __import__("json").dumps(static_manifest, separators=(",", ":")))

                prepared_result = self.php(
                    "$img=json_decode($argv[4],true);$st=json_decode($argv[5],true);"
                    "$r=marineaqua_prepare_reuse_snapshot($argv[2],$argv[3],$img,$st);"
                    "echo $r['images'].','.$r['static'];",
                    live, prepared,
                    __import__("json").dumps(image_manifest, separators=(",", ":")),
                    __import__("json").dumps(static_manifest, separators=(",", ":")),
                )
                self.assertEqual(prepared_result.stdout, "1,1")

                # Once prepared, later mutations of the live tree must not affect
                # the immutable verified snapshot used for this release.
                (live / "client/images/stable.webp").write_bytes(b"mutated-live-image")
                (live / "client/_astro/stable.js").write_bytes(b"mutated-live-js")

                bad_ticket = self.php(
                    "marineaqua_delta_restore_prepared($argv[2],$argv[3],array('images'=>2));",
                    stage, prepared, expect_success=False,
                )
                self.assertIn("Prepared image ticket count mismatch", bad_ticket.stderr)

                restored = self.php(
                    "echo marineaqua_delta_restore_prepared($argv[2],$argv[3],array('images'=>1)).',';"
                    "echo marineaqua_static_restore_prepared($argv[2],$argv[3]);",
                    stage, prepared,
                )
                self.assertEqual(restored.stdout, "1,1")
                self.assertEqual((stage / "client/images/stable.webp").read_bytes(), b"stable-image")
                self.assertEqual((stage / "client/_astro/stable.js").read_bytes(), b"stable-js")
                self.assertEqual((stage / "client/images/change.webp").read_bytes(), b"new-image")
                self.assertEqual((stage / "client/_astro/change.css").read_bytes(), b"new-css")
            finally:
                os.chdir(previous)

    def test_delta_zip_restores_exact_release_before_any_live_changes(self):
        previous = os.getcwd()
        with tempfile.TemporaryDirectory() as place:
            os.chdir(place)
            try:
                live = Path("live").resolve()
                deploy = Path("deploy").resolve()
                old = {
                    "client/index.html": b"old-entry",
                    "server/entry.mjs": b"old-server",
                    "client/images/stable.webp": b"stable-image",
                    "client/images/metadata.json": b'{"width":1}',
                    "client/images/change.webp": b"old-image",
                    "client/images/deleted.webp": b"deleted-image",
                    "client/_astro/stable.js": b"stable-js",
                    "client/_astro/change.css": b"old-css",
                    "client/about/index.html": b"stable-page",
                    "client/data/stable.json": b'{"n":1}',
                    "client/data/change.json": b'{"n":1}',
                }
                new = {name: data for name, data in old.items() if "deleted.webp" not in name}
                new.update({
                    "client/index.html": b"new-entry",
                    "server/entry.mjs": b"new-server",
                    "client/images/change.webp": b"new-image",
                    "client/images/new.webp": b"new-only-image",
                    "client/_astro/change.css": b"new-css",
                    "client/data/change.json": b'{"n":2}',
                    "client/robots.txt": b"User-agent: *",
                    "client/sitemap.xml": b"<urlset/>",
                })
                write_tree(live, old)
                write_tree(deploy, new)
                response = self.php(
                    "echo json_encode(array('images'=>marineaqua_delta_collect($argv[2].'/client/images'),"
                    "'static'=>marineaqua_static_collect($argv[2].'/client'),"
                    "'static_scope'=>'exclude-images-v2-media'));", live)
                Path(".marineaqua-remote-image-manifest.json").write_text(response.stdout)
                IMAGE["main"]()
                STATIC["main"]()
                archive = Path("release.zip")
                with ZipFile(archive, "w", ZIP_DEFLATED) as bundle:
                    for path in sorted(deploy.rglob("*")):
                        bundle.write(path, path.relative_to(deploy).as_posix())
                with ZipFile(archive) as bundle:
                    self.assertNotIn("client/images/stable.webp", bundle.namelist())
                    self.assertNotIn("client/images/metadata.json", bundle.namelist())
                    self.assertNotIn("client/_astro/stable.js", bundle.namelist())
                    self.assertNotIn("client/data/stable.json", bundle.namelist())
                    self.assertEqual(bundle.read("client/index.html"), b"new-entry")
                    self.assertEqual(bundle.read("server/entry.mjs"), b"new-server")
                    stage = Path("stage").resolve()
                    bundle.extractall(stage)
                restored = self.php(
                    "echo marineaqua_delta_restore($argv[2],$argv[3]).',';"
                    "echo marineaqua_static_restore($argv[2],$argv[3]);", stage, live)
                self.assertEqual(restored.stdout, "2,3")
                self.assertEqual(snapshot(stage), new)
                self.assertEqual(snapshot(live), old)
                self.assertFalse((stage / "marineaqua-image-delta.json").exists())
                self.assertFalse((stage / "marineaqua-static-delta.json").exists())

                # A previously inventoried image changing before activation must fail closed.
                (live / "client/images/stable.webp").write_bytes(b"broken-image")
                mutated = snapshot(live)
                bad_stage = Path("bad-stage").resolve()
                with ZipFile(archive) as bundle:
                    bundle.extractall(bad_stage)
                result = self.php("marineaqua_delta_restore($argv[2],$argv[3]);",
                                  bad_stage, live, expect_success=False)
                self.assertIn("Staged image checksum mismatch", result.stderr)
                self.assertEqual(snapshot(live), mutated)
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()

