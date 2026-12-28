"""Package prebuilt frontend and a consistent SQLite backup; never include secrets."""
from pathlib import Path
import sqlite3
import tarfile
import tempfile
import shutil
from contextlib import closing

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'artifacts' / 'market-breadth-deploy.tar.gz'
if not (ROOT / 'dist/index.html').exists():
    raise SystemExit('Run npm run build first')
OUTPUT.parent.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(prefix='market-deploy-') as tmp:
    stage = Path(tmp) / 'market-breadth'
    stage.mkdir()
    for name in ['dist', 'server', 'scripts']:
        shutil.copytree(ROOT / name, stage / name, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
    for name in ['package.json', 'package-lock.json', 'requirements.txt', '.env.example']:
        shutil.copy2(ROOT / name, stage / name)
    for name in ['Dockerfile', 'compose.yaml']:
        shutil.copy2(ROOT / 'deploy' / name, stage / name)
    (stage / '.dockerignore').write_text('data\n.env\n.env.*\n*.tar.gz\n', encoding='utf-8')
    data = stage / 'data'
    data.mkdir()
    for name in ['breadth-month.json', 'breadth.json', 'backfill-status.json']:
        source = ROOT / 'data' / name
        if source.exists():
            shutil.copy2(source, data / name)
    for database in ['research.sqlite', 'auth.sqlite']:
        source = ROOT / 'data' / database
        if source.exists():
            with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as original:
                with closing(sqlite3.connect(data / database)) as backup:
                    original.backup(backup)
                    backup.execute('PRAGMA journal_mode=DELETE')
                    if database == 'auth.sqlite':
                        backup.execute('DELETE FROM sessions')
                        backup.execute('DROP TABLE IF EXISTS otp_challenges')
                        backup.commit()
                    assert backup.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    with tarfile.open(OUTPUT, 'w:gz') as archive:
        archive.add(stage, arcname='market-breadth')
with tarfile.open(OUTPUT) as archive:
    names = archive.getnames()
    assert 'market-breadth/.env' not in names
    assert 'market-breadth/dist/index.html' in names
    assert not any('node_modules/' in name for name in names)
print('Package:', OUTPUT)
print('Bytes:', OUTPUT.stat().st_size)
print('Contains private conversation backup; keep package private. API key excluded.')
