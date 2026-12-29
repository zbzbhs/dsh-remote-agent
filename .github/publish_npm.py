"""Publish only a verified, stable GitHub Release. Defaults to a read-only check."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import time
import urllib.request

NAME = 'dsh-remote-agent'
REGISTRY = 'https://registry.npmjs.org/'


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def stable(version):
    number = r'(?:0|[1-9][0-9]*)'
    require(re.fullmatch(rf'{number}\.{number}\.{number}', version), 'Expected stable X.Y.Z')
    return tuple(map(int, version.split('.')))


def verify_files(path, ref, version):
    # The plugin has no build step. Compare against Git without extracting or
    # executing the archive. Windows builds may have CRLF in text files.
    def blob(name):
        return subprocess.check_output(['git', 'show', f'{ref}:{name}'])

    manifest = json.loads(blob('package.json'))
    require(manifest['name'] == NAME and manifest['version'] == version, 'Tag/package mismatch')
    paths = [*manifest['files'], 'package.json', 'README.en.md']
    listing = subprocess.check_output(['git', 'ls-tree', '-rz', '--name-only', ref, '--', *paths])
    expected = set(listing.decode().rstrip('\0').split('\0'))
    with tarfile.open(path, 'r:gz') as archive:
        for item in archive:
            name = item.name.removeprefix('package/')
            require(item.isfile() and item.name == 'package/' + name and name in expected,
                    f'Unexpected or duplicate entry: {item.name!r}')
            expected.remove(name)
            source = blob(name)
            require(item.size <= 2 * len(source), f'Oversized entry: {name}')
            data = archive.extractfile(item).read()
            require(data == source or (b'\0' not in source and data.replace(b'\r\n', b'\n') == source),
                    f'File differs from tag: {name}')
    require(not expected, f'Missing files: {sorted(expected)}')


def metadata():
    with urllib.request.urlopen(REGISTRY + NAME, timeout=20) as response:
        doc = json.load(response)
    require(doc['name'] == NAME and isinstance(doc['versions'], dict), 'Invalid npm response')
    return doc['versions'], doc['dist-tags']['latest']


def published(version, integrity):
    versions, latest = metadata()
    if version in versions:
        require(versions[version]['dist']['integrity'] == integrity, 'npm tarball differs from release')
        require(stable(latest) >= stable(version), 'Version exists but latest is behind; check npm tags')
        print(f'Confirmed {NAME}@{version} on npm (latest: {latest}); integrity matches')
        return True
    require(stable(version) > stable(latest), f'Refusing to move latest backwards from {latest}')
    return False


def sync(tag, folder, publish):
    require(tag.startswith('v'), 'Expected vX.Y.Z')
    version = tag[1:]
    stable(version)
    ref = 'refs/tags/' + tag
    commit = subprocess.check_output(['git', 'rev-parse', '--verify', ref + '^{commit}']).decode().strip()
    if os.getenv('GITHUB_EVENT_NAME') == 'release':
        require(commit == os.environ['GITHUB_SHA'], 'Release tag moved')
    subprocess.run(['git', 'merge-base', '--is-ancestor', commit, 'origin/main'], check=True)
    release = json.loads(subprocess.check_output([
        'gh', 'release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,assets']))
    require(release['tagName'] == tag and not release['isDraft'] and not release['isPrerelease'],
            'Expected a published stable release')
    path = Path(folder) / f'{NAME}-{version}.tgz'
    assets = [a for a in release['assets'] if a['name'] == path.name and a['state'] == 'uploaded']
    require(len(assets) == 1, f'Expected one release asset named {path.name}')
    subprocess.run(['gh', 'release', 'download', tag, '--pattern', path.name, '--dir', folder], check=True)
    data = path.read_bytes()
    require('sha256:' + hashlib.sha256(data).hexdigest() == assets[0]['digest'], 'Asset digest mismatch')
    verify_files(path, commit, version)
    integrity = 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode()
    print(f'Verified {path.name} against {commit}: {integrity}')
    if published(version, integrity):
        return
    if not publish:
        print('Ready to publish (check only)')
        return
    subprocess.run(['npm', 'publish', './' + path.name, '--ignore-scripts', '--access=public',
                    '--provenance', '--registry=' + REGISTRY], cwd=folder, check=True)
    # npm confirms the publish before every registry edge can serve the version.
    # Poll long enough for normal propagation, but never repeat the write on an
    # uncertain result: the next workflow attempt first checks exact integrity.
    for pause in (1, 3, 6, 10, 20, 30, 45, 60, 90, 120):
        time.sleep(pause)
        if published(version, integrity):
            return
    raise SystemExit('Publish not yet confirmed; check npm before retrying')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tag')
    parser.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        sync(args.tag, tmp, args.publish)
