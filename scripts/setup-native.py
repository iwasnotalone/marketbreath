"""Download isolated Windows development binaries; no services or global PATH changes."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import hashlib
import json
import time
import urllib.request
import zipfile
import shutil

def download(url, archive, name):
    request = urllib.request.Request(url, headers={'User-Agent': 'stock-native-development', 'Range': 'bytes=0-0'})
    with urllib.request.urlopen(request, timeout=60) as probe:
        resolved = probe.url
        content_range = probe.headers.get('Content-Range', '')
    if not content_range.startswith('bytes 0-0/'):
        with urllib.request.urlopen(url, timeout=60) as source, archive.with_suffix('.partial').open('wb') as output:
            shutil.copyfileobj(source, output, 1024 * 1024)
        archive.with_suffix('.partial').replace(archive)
        return
    size = int(content_range.split('/')[1])
    segment = min(2 * 1024 * 1024, (size + 7) // 8)
    count = (size + segment - 1) // segment
    def part(index):
        start, end = index * segment, min(size - 1, (index + 1) * segment - 1)
        target = archive.with_suffix('.part' + str(index))
        if target.exists() and target.stat().st_size == end - start + 1:
            return target
        for attempt in range(3):
            try:
                req = urllib.request.Request(resolved, headers={'User-Agent': 'stock-native-development', 'Range': 'bytes=%d-%d' % (start, end)})
                with urllib.request.urlopen(req, timeout=60) as source, target.open('wb') as output:
                    if source.headers.get('Content-Range') != 'bytes %d-%d/%d' % (start, end, size):
                        raise RuntimeError('Server did not honor requested byte range')
                    shutil.copyfileobj(source, output, 1024 * 1024)
                if target.stat().st_size != end - start + 1:
                    raise RuntimeError('Incomplete archive segment')
                if (index + 1) % 16 == 0 or index == count - 1:
                    print(name + ': segment ' + str(index + 1) + '/' + str(count) + ' complete', flush=True)
                return target
            except Exception:
                if attempt == 2:
                    raise
    with ThreadPoolExecutor(max_workers=12) as workers:
        parts = list(workers.map(part, range(count)))
    with archive.with_suffix('.partial').open('wb') as output:
        for piece in parts:
            with piece.open('rb') as source:
                shutil.copyfileobj(source, output, 1024 * 1024)
    archive.with_suffix('.partial').replace(archive)
    for piece in parts:
        piece.unlink()

ROOT = Path(__file__).resolve().parents[1] / '.runtime'
PACKAGES = [
    ('postgres', 'https://get.enterprisedb.com/postgresql/postgresql-17.7-1-windows-x64-binaries.zip', None),
    ('erlang', 'https://github.com/erlang/otp/releases/download/OTP-27.3.4.6/otp_win64_27.3.4.6.zip', '78324aef406a97dcd8030a931f568d2c0f03d3fd10c5ba56dae2fb47450e3c5a'),
    ('rabbitmq', 'https://github.com/rabbitmq/rabbitmq-server/releases/download/v4.1.8/rabbitmq-server-windows-4.1.8.zip', '223f48d0e5d94baf154a38079a6cc4fd8e021166b2118749a080bfa1544da348'),
    ('redis', 'https://github.com/redis-windows/redis-windows/releases/download/8.12.2/Redis-8.12.2-Windows-x64-cygwin.zip', '964c49e2798e28d72cf5cc52e044f607d3c84f17278365005512307a3130e70d'),
]

def install(package):
    name, url, expected = package
    destination = ROOT / name
    archive = ROOT / 'downloads' / url.rsplit('/', 1)[1]
    archive.parent.mkdir(parents=True, exist_ok=True)
    if not archive.exists():
        print('Downloading ' + name, flush=True)
        download(url, archive, name)
    digest = hashlib.sha256()
    with archive.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(block)
    if expected and digest.hexdigest() != expected:
        raise RuntimeError(name + ': SHA-256 mismatch')
    marker = destination / '.installed'
    if not marker.exists():
        print('Extracting ' + name, flush=True)
        destination.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive) as zipped:
            for entry in zipped.infolist():
                target = (destination / entry.filename).resolve()
                if destination.resolve() not in target.parents and target != destination.resolve():
                    raise RuntimeError('Unsafe archive path')
            zipped.extractall(destination)
        marker.write_text(digest.hexdigest())
    print(name + ' ready', flush=True)
    return {'name': name, 'url': url, 'sha256': digest.hexdigest(), 'publisher_digest_verified': bool(expected)}

if __name__ == '__main__':
    with ThreadPoolExecutor(max_workers=4) as workers:
        results = list(workers.map(install, PACKAGES))
    (ROOT / 'downloads' / 'manifest.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
