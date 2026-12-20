"""Build and verify the standalone extension without a school account."""
import json
from pathlib import Path
import subprocess
import sys
import zipfile

from build_extension import OUTPUT_FILES

ROOT = Path(__file__).resolve().parents[1]


def main():
    subprocess.run([sys.executable, 'tools/update_directory_docs.py', '--check'], cwd=ROOT, check=True)
    subprocess.run([sys.executable, 'tools/build_extension.py'], cwd=ROOT, check=True)
    output = ROOT / 'dist/WhiteBoard-extension'
    with zipfile.ZipFile(output.with_suffix('.zip')) as archive:
        assert set(archive.namelist()) == set(OUTPUT_FILES), 'Unexpected packaged files'
        assert archive.testzip() is None, 'Corrupt archive'
    manifest = json.loads((output / 'manifest.json').read_text())
    assert manifest['manifest_version'] == 3
    assert manifest['permissions'] == ['storage']
    assert manifest['host_permissions'] == ['https://shs.blackboardchina.cn/*']
    scripts = manifest['content_scripts'][0]['js']
    assert scripts.index('messaging.js') < scripts.index('content.js')
    dashboard = (output / 'ui/index.html').read_text(encoding='utf8')
    assert dashboard.index('src="../messaging.js"') < dashboard.index('src="adapter.js"')
    for path in sorted((ROOT / 'extension').glob('*.js')):
        subprocess.run(['node', '--check', str(path)], cwd=ROOT, check=True)
    subprocess.run(['node', '--check', str(output / 'ui/app.js')], cwd=ROOT, check=True)
    for path in sorted((ROOT / 'tests').glob('*.cjs')):
        subprocess.run(['node', str(path)], cwd=ROOT, check=True)
    print('Standalone extension build, archive allowlist and regressions passed.')


if __name__ == '__main__':
    main()
