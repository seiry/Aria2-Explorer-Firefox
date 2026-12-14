import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / 'build'
WEB_EXT = ROOT / 'node_modules' / '.bin' / 'web-ext'


def release_version(now):
    # AMO accepts at most four dot-separated integers without leading zeros.
    return f'{now.year}.{now.month}.{now.day}.{now.hour * 100 + now.minute}'


def release_notes(upstream_version):
    return {
        'en-US': f'Based on upstream Aria2 Explorer {upstream_version}.',
        'zh-CN': f'基于上游 Aria2 Explorer {upstream_version}。',
    }


def main():
    for variable in ('WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET'):
        if not os.environ.get(variable):
            raise SystemExit(f'{variable} is not set; source your AMO credentials first')

    upstream_version = json.loads((ROOT / 'manifest.json').read_text())['version']
    version = release_version(datetime.now(timezone.utc))
    print(f'Firefox version {version} (upstream {upstream_version})')

    subprocess.run([sys.executable, 'tools/build.py', 'firefox', '--version', version], cwd=ROOT, check=True)
    subprocess.run([sys.executable, 'tools/source_package.py'], cwd=ROOT, check=True)

    metadata = json.loads((ROOT / 'amo' / 'metadata.json').read_text())
    metadata['version']['release_notes'] = release_notes(upstream_version)
    metadata_path = BUILD / 'amo-metadata.json'
    metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + '\n')

    subprocess.run([
        str(WEB_EXT), 'sign',
        '--source-dir', 'build/firefox',
        '--channel', 'listed',
        '--amo-metadata', str(metadata_path.relative_to(ROOT)),
        '--upload-source-code', 'build/aria2e-source.zip',
        '--artifacts-dir', 'build/signed',
        '--approval-timeout', '0',
    ], cwd=ROOT, check=True)


if __name__ == '__main__':
    main()
