#!/usr/bin/env python3
"""Check archived file bytes, not semantic truth. Safe under -O / -OO."""
import hashlib
import json
from pathlib import Path

root=Path(__file__).resolve().parents[1]
manifest=json.loads((root/'MANIFEST.json').read_text(encoding='utf-8'))
for item in manifest['files']:
    path=(root/item['path']).resolve()
    if root not in path.parents:
        raise RuntimeError('Path outside package: '+item['path'])
    data=path.read_bytes()
    if len(data)!=item['bytes'] or hashlib.sha256(data).hexdigest()!=item['sha256']:
        raise RuntimeError('Manifest mismatch: '+item['path'])
print(json.dumps({'status':'PASS','files_checked':len(manifest['files']),
                  'semantic_truth_verified':False},ensure_ascii=False))
