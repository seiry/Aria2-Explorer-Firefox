import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / 'build'
WEB_EXT = ROOT / 'node_modules' / '.bin' / 'web-ext'
RELEASE_TAG_PATTERN = 'v20*'
AMO_RELEASE_NOTES_MAX_LENGTH = 3000


def release_version(now):
    # AMO accepts at most four dot-separated integers without leading zeros.
    return f'{now.year}.{now.month}.{now.day}.{now.hour * 100 + now.minute}'


def git(*arguments):
    return subprocess.run(['git', *arguments], cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()


def commits_since_last_release():
    last_release = git('describe', '--tags', '--abbrev=0', '--match', RELEASE_TAG_PATTERN)
    subjects = git('log', '--no-merges', '--format=%s', f'{last_release}..HEAD').splitlines()
    return [subject.replace('[skip ci]', '').strip() for subject in subjects]


def notes_with_changes(introduction, heading, changes):
    notes = introduction
    if changes:
        notes += f'\n\n{heading}\n'
    for change in changes:
        line = f'\n- {change}'
        if len(notes) + len(line) > AMO_RELEASE_NOTES_MAX_LENGTH:
            break
        notes += line
    return notes


def release_notes(upstream_version, changes):
    return {
        'en-US': notes_with_changes(f'Based on upstream Aria2 Explorer {upstream_version}.', 'Changes:', changes),
        'zh-CN': notes_with_changes(f'基于上游 Aria2 Explorer {upstream_version}。', '更新内容：', changes),
    }


def main():
    for variable in ('WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET'):
        if not os.environ.get(variable):
            raise SystemExit(f'{variable} is not set; source your AMO credentials first')

    upstream_version = json.loads((ROOT / 'manifest.json').read_text())['version']
    version = release_version(datetime.now(timezone.utc))
    notes = release_notes(upstream_version, commits_since_last_release())
    print(f'Firefox version {version}\n{notes["en-US"]}', flush=True)

    subprocess.run([sys.executable, 'tools/build.py', '--version', version], cwd=ROOT, check=True)
    subprocess.run([sys.executable, 'tools/source_package.py'], cwd=ROOT, check=True)

    metadata = json.loads((ROOT / 'amo' / 'metadata.json').read_text())
    metadata['version']['release_notes'] = notes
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
