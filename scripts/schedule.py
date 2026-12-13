"""Collect on startup and every hour. Source timestamp prevents invented dates."""
import subprocess
import sys
import time
from pathlib import Path

while True:
    result = subprocess.run([sys.executable, str(Path(__file__).with_name('collect.py'))])
    print('collection exit code:', result.returncode, flush=True)
    time.sleep(3600)
