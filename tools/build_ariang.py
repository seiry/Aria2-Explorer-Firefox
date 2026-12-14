import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'vendor' / 'ariang'
DESTINATION = ROOT / 'ui' / 'ariang'
EXPECTED_VERSION = '1.3.15'
LIBRARY_PREFIX = '../node_modules/'
LIBRARY_DIRECTORY = 'lib'
LIBRARY_ASSET_DIRECTORIES = ('bootstrap/dist/fonts', 'font-awesome/fonts')
REMOTE_RECOMMENDATION_TOKENS = ('rec.aria2e.com', 'aria2eRecService', 'recommend.html')
TEMPLATE_CACHE_SCRIPT = '<script src="scripts/views/templates.js"></script>'
BUILD_COMMENT = re.compile(r'^\s*<!-- (?:build:\w+ [^>]+|endbuild|AriaNg-Bundle:\w+) -->\n', re.MULTILINE)


def install_runtime_dependencies():
    subprocess.run(['pnpm', 'install', '--frozen-lockfile', '--prod', '--ignore-scripts'], cwd=SOURCE, check=True)


def readable_index(html):
    # Views load through templateUrl at runtime, so the generated template cache is not needed.
    html = html.replace(TEMPLATE_CACHE_SCRIPT + '\n', '')
    html = BUILD_COMMENT.sub('', html)
    return html.replace(LIBRARY_PREFIX, LIBRARY_DIRECTORY + '/')


def copy_libraries(index_html, destination):
    references = re.findall(r'(?:src|href)="\.\./node_modules/([^"]+)"', index_html)
    for relative in [*references, *LIBRARY_ASSET_DIRECTORIES]:
        source = SOURCE / 'node_modules' / relative
        target = destination / LIBRARY_DIRECTORY / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.is_dir():
            shutil.copytree(source, target)
        else:
            shutil.copyfile(source, target)


def inject_build_info(destination, version):
    path = destination / 'scripts' / 'config' / 'buildConfiguration.js'
    text = path.read_text()
    path.write_text(text.replace('${ARIANG_VERSION}', version).replace('${ARIANG_BUILD_COMMIT}', 'Source'))


def assert_no_remote_recommendations(destination):
    for path in destination.rglob('*'):
        if path.suffix in ('.js', '.html') and any(
                token in path.read_text(errors='ignore') for token in REMOTE_RECOMMENDATION_TOKENS):
            raise SystemExit(f'{path} contains remote recommendation code')


def main():
    package = json.loads((SOURCE / 'package.json').read_text())
    if package['version'] != EXPECTED_VERSION:
        raise SystemExit(f'Expected AriaNg {EXPECTED_VERSION}, found {package["version"]}')

    install_runtime_dependencies()

    shutil.rmtree(DESTINATION, ignore_errors=True)
    shutil.copytree(SOURCE / 'src', DESTINATION, ignore=shutil.ignore_patterns('index.html'))
    shutil.copyfile(SOURCE / 'LICENSE', DESTINATION / 'LICENSE')
    index_html = (SOURCE / 'src' / 'index.html').read_text()
    copy_libraries(index_html, DESTINATION)
    (DESTINATION / 'index.html').write_text(readable_index(index_html))
    inject_build_info(DESTINATION, package['version'])
    assert_no_remote_recommendations(DESTINATION)


if __name__ == '__main__':
    main()
