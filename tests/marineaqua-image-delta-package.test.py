#!/usr/bin/env python3
"""Offline MARINEAQUA delta package checks; never connects to hosting."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'scripts/marineaqua-image-delta-package.py'
MODULE = runpy.run_path(str(SOURCE))
def sha(value):
    return hashlib.sha256(value).hexdigest()

class DeltaTest(unittest.TestCase):
    def test_large_image_manifest_keeps_delta_and_omits_unchanged_images(self):
        cwd = os.getcwd()
        with tempfile.TemporaryDirectory() as place:
            os.chdir(place)
            try:
                root = Path('deploy/client/images')
                root.mkdir(parents=True)
                files = {}
                for index in range(2100):
                    name = 'image-%04d.webp' % index
                    data = str(index).encode('ascii')
                    (root / name).write_bytes(data)
                    files[name] = {'size': len(data), 'sha256': sha(data)}
                Path('.marineaqua-remote-image-manifest.json').write_text(json.dumps({'images': files}))
                MODULE['main']()
                marker = json.loads(Path('deploy/marineaqua-image-delta.json').read_text())
                self.assertEqual(len(marker['files']), len(files))
                self.assertEqual(len(marker['reuse']), len(files))
                self.assertEqual(len(list(root.iterdir())), 0)
            finally:
                os.chdir(cwd)

    def test_exact_reuse_and_fallback(self):
        cwd = os.getcwd()
        with tempfile.TemporaryDirectory() as place:
            os.chdir(place)
            try:
                root = Path('deploy/client/images')
                root.mkdir(parents=True)
                unchanged=b'real-original-image'
                modified=b'new-image'
                (root/'one.webp').write_bytes(unchanged)
                (root/'two.webp').write_bytes(modified)
                remote={'images':{
                    'one.webp':{'size':len(unchanged),'sha256':sha(unchanged)},
                    'two.webp':{'size':len(modified),'sha256':sha(b'different')}}}
                Path('.marineaqua-remote-image-manifest.json').write_text(json.dumps(remote))
                MODULE['main']()
                result=json.loads(Path('deploy/marineaqua-image-delta.json').read_text())
                self.assertEqual(result['reuse'],['one.webp'])
                self.assertFalse((root/'one.webp').exists())
                self.assertEqual((root/'two.webp').read_bytes(),modified)
                Path('deploy/marineaqua-image-delta.json').unlink()
                Path('.marineaqua-remote-image-manifest.json').unlink()
                MODULE['main']()
                self.assertFalse(Path('deploy/marineaqua-image-delta.json').exists())
            finally:
                os.chdir(cwd)
if __name__ == '__main__':
    unittest.main()

