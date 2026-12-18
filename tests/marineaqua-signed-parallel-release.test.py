#!/usr/bin/env python3
"""Exercise PHP authorization, merge and activation on a disposable filesystem."""
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import zipfile

HOST = "marine-aqua.vn"
TARGET = f"/domains/{HOST}/public_html/"
PHP = os.environ["MARINEAQUA_PHP_SOURCE"]
TOKEN = b"synthetic-disposable-local-release-credential"

class Receiver(unittest.TestCase):
    def test_signed_release_and_hash_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            admin = root / "domains" / ("admin." + HOST) / "public_html"
            public = root / TARGET.lstrip("/")
            admin.mkdir(parents=True)
            public.mkdir(parents=True)
            for name in ("marineaqua-unzip.php", "marineaqua-image-delta.php"):
                shutil.copy(Path(PHP) / name, admin / name)
            (admin/"wp-load.php").write_text(
                "<?php define('ABSPATH',__DIR__); define('VCS_GH_REPO','synthetic');"
                f" define('VCS_GH_ACTIONS_TOKEN','{TOKEN.decode()}');"
                f" function get_site_domain() {{ return '{HOST}'; }}")
            with socket.socket() as sock:
                sock.bind(("127.0.0.1",0))
                port = sock.getsockname()[1]
            with (root/"php.log").open("w+") as log, subprocess.Popen(
                ["php", "-S", f"127.0.0.1:{port}", "-t", str(admin)],
                stdout=log, stderr=log
            ) as server:
                try:
                    for _ in range(50):
                        try:
                            with socket.create_connection(("127.0.0.1",port),timeout=.2):
                                break
                        except OSError:
                            time.sleep(.1)
                    self.exercise(port, public)
                finally:
                    server.terminate()
                    server.wait(timeout=10)
                    log.seek(0)
                    print(log.read())

    def exercise(self, port, public):
        def post(action, *, signed=True, status=200, **fields):
            timestamp = str(int(time.time()))
            body = json.dumps(dict(action=action,host=HOST,target=TARGET) | fields).encode()
            mac = hmac.new(TOKEN if signed else b"invalid", timestamp.encode()+b"\n"+body, "sha256").hexdigest()
            req=urllib.request.Request(f"http://127.0.0.1:{port}/marineaqua-unzip.php", data=body,
                headers={"X-ESC-Deploy-Timestamp":timestamp,"X-ESC-Deploy-Signature":mac})
            try:
                response=urllib.request.urlopen(req,timeout=10)
            except urllib.error.HTTPError as error:
                response=error
            with response:
                self.assertEqual(response.code,status)
                return json.load(response)
        self.assertFalse(post("check",signed=False,status=403)["ok"])
        self.assertEqual(post("check")["parallel_release"],1)
        (public/"client").mkdir()
        (public/"client/index.html").write_text("old")
        raw=io.BytesIO()
        with zipfile.ZipFile(raw,"w") as archive:
            for path,content in {"client/index.html":"new","server/entry.mjs":"export {}",
                "client/sitemap.xml":"<urlset/>","sitemap.xml":"<urlset/>"}.items():
                archive.writestr(path,content)
        data=raw.getvalue()
        total=hashlib.sha256(data).hexdigest()
        split=[data[i*len(data)//4:(i+1)*len(data)//4] for i in range(4)]
        for i,x in enumerate(split):
            part=public/f".marineaqua-astro.{total}.part-{i}"
            part.write_bytes(x if i else bytes([x[0]^1])+x[1:])
        fields=dict(transport="ftps_chunks_v1",sha256=total,chunk_count=4,
                    chunk_sizes=[len(x) for x in split])
        post("unpack",status=500,**fields)
        self.assertEqual((public/"client/index.html").read_text(),"old")
        for i,x in enumerate(split):
            part=public/f".marineaqua-astro.{total}.part-{i}"
            part.write_bytes(x)
        result=post("unpack",**fields)
        self.assertEqual(result["sha256"],total)
        self.assertTrue(result["rollback_backup_retained"])
        self.assertEqual((public/"client/index.html").read_text(),"new")
        self.assertFalse(list(public.glob("*.part-*")))
        self.assertFalse((public/"marineaqua-astro.zip").exists())

if __name__=="__main__":
    unittest.main()
