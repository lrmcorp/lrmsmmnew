#!/usr/bin/env python3
"""Root-owned, forced SSH receiver for this repository only."""
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path('/opt/lrmsmmnew')
IMAGE = 'ghcr.io/lrmcorp/lrmsmmnew'
TEAMMATES_IMAGE = 'ghcr.io/lrmcorp/lrmsmmnew-teammates'
MARKER = 'lrmsmmnew: lrmcorp/lrmsmmnew\n'


def image_ref(value):
    if not isinstance(value, str) or not re.fullmatch(re.escape(IMAGE) + r'@sha256:[0-9a-f]{64}', value):
        raise ValueError('Only a digest pinned to ghcr.io/lrmcorp/lrmsmmnew is accepted')
    return value


def teammates_ref(value):
    """The plans bridge image, or None when this deployment does not use it.

    Validated exactly as strictly as the application image, and against its own
    repository: a digest for one must never be accepted for the other.
    """
    if value is None:
        return None
    if not isinstance(value, str) or not re.fullmatch(re.escape(TEAMMATES_IMAGE) + r'@sha256:[0-9a-f]{64}', value):
        raise ValueError('Only a digest pinned to ghcr.io/lrmcorp/lrmsmmnew-teammates is accepted')
    return value


def call(args, *, env=None, timeout=120, input=None):
    return subprocess.run(args, env=env, input=input, text=True, check=True, timeout=timeout)


def compose(image, *args, teammates=None):
    """Run compose for this deployment.

    Without a plans-bridge image the command is exactly what it has always
    been: no profile, no extra variable, so an existing deployment that does
    not use the bridge is unaffected by its existence.
    """
    env = {**os.environ, 'APP_IMAGE': image}
    profile = []
    if teammates:
        env['TEAMMATES_IMAGE'] = teammates
        profile = ['--profile', 'plans']
    call(['docker', 'compose', '-p', 'lrmsmmnew', '--env-file', str(ROOT / '.env'),
          '-f', str(ROOT / 'compose.yml'), *profile, *args], env=env, timeout=180)


KEEP_BACKUPS = 3
KEEP_FAILED = 1


def prune_backups(root=None):
    """Keep the newest few backups and failed-data snapshots; delete older ones.

    Backups are named by UTC timestamp, so name order is age order. Without
    this every deploy left a full copy of data/ behind and the shared disk
    filled up.
    """
    root = root or ROOT
    removed = []
    groups = [(sorted((p for p in (root / 'backups').iterdir() if p.is_dir()), key=lambda p: p.name) if (root / 'backups').is_dir() else [], KEEP_BACKUPS),
              (sorted((p for p in root.iterdir() if p.is_dir() and p.name.startswith('failed-data-')), key=lambda p: p.name), KEEP_FAILED)]
    for items, keep in groups:
        for old in items[:-keep] if keep else items:
            shutil.rmtree(old, ignore_errors=True)
            removed.append(old.name)
    return removed


def prune_images(keep):
    """Remove this application's images except the ones in `keep`.

    Only ghcr.io/lrmcorp/lrmsmmnew and its plans bridge are touched; Docker
    refuses to remove an image a container still uses. Never a global prune.
    """
    keep_ids = set()
    for ref in [k for k in keep if k]:
        try:
            out = subprocess.run(['docker', 'image', 'inspect', '--format', '{{.Id}}', ref], text=True, capture_output=True, timeout=30)
            if out.returncode == 0:
                keep_ids.add(out.stdout.strip())
        except Exception:
            pass
    removed = []
    for repo in (IMAGE, TEAMMATES_IMAGE):
        try:
            out = subprocess.run(['docker', 'images', '--no-trunc', '--format', '{{.ID}}', repo], text=True, capture_output=True, timeout=30)
        except Exception:
            continue
        for image_id in sorted(set(out.stdout.split())):
            if image_id in keep_ids:
                continue
            res = subprocess.run(['docker', 'image', 'rm', image_id], text=True, capture_output=True, timeout=120)
            if res.returncode == 0:
                removed.append(image_id[:19])
    return removed


def deploy(payload):
    image = image_ref(payload.get('image'))
    teammates = teammates_ref(payload.get('teammates_image'))
    actor, token = payload.get('actor'), payload.get('token')
    if not isinstance(actor, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', actor):
        raise ValueError('Invalid registry actor')
    if not isinstance(token, str) or not 10 <= len(token) <= 4096 or '\n' in token:
        raise ValueError('Invalid registry credential')
    # Credential is ephemeral and never persisted in the normal Docker config.
    with tempfile.TemporaryDirectory(prefix='registry-', dir=ROOT / 'incoming') as directory:
        env = {**os.environ, 'DOCKER_CONFIG': directory}
        call(['docker', 'login', 'ghcr.io', '-u', actor, '--password-stdin'], env=env, input=token, timeout=30)
        print('Pulling changed image layers (maximum 15 minutes).', flush=True)
        call(['docker', 'pull', image], env=env, timeout=900)
        if teammates:
            call(['docker', 'pull', teammates], env=env, timeout=900)
    current = ROOT / 'current-image'
    previous = image_ref(current.read_text().strip()) if current.exists() else None
    current_teammates = ROOT / 'current-teammates-image'
    previous_teammates = teammates_ref(current_teammates.read_text().strip()) if current_teammates.exists() else None
    backup = ROOT / 'backups' / (time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + str(os.getpid()))
    # Make room first: old backups go before the free-space check.
    pruned = prune_backups()
    if pruned:
        print('Removed old backups: ' + ', '.join(pruned), flush=True)
    required = sum(p.stat().st_size for p in (ROOT / 'data').rglob('*') if p.is_file())
    if shutil.disk_usage(ROOT).free < required + 512 * 1024**2:
        raise RuntimeError('Insufficient free space for an application backup')
    if previous:
        compose(previous, 'stop', 'app', teammates=previous_teammates)
    backup.mkdir(mode=0o700)
    try:
        shutil.copy2(ROOT / '.env', backup / '.env')
        shutil.copytree(ROOT / 'data', backup / 'data')
    except Exception:
        # An incomplete backup must never replace the still-original live data.
        if previous:
            compose(previous, 'up', '-d', '--no-build', '--wait', '--wait-timeout', '90', teammates=previous_teammates)
        raise
    try:
        compose(image, 'up', '-d', '--no-build', '--wait', '--wait-timeout', '90', teammates=teammates)
    except Exception:
        # Stop the new worker before restoring its private SQLite/media snapshot.
        compose(image, 'stop', 'app', teammates=teammates)
        if (backup / 'data').exists():
            failed = ROOT / ('failed-data-' + backup.name)
            (ROOT / 'data').rename(failed)
            shutil.copytree(backup / 'data', ROOT / 'data')
            for directory, _, files in os.walk(ROOT / 'data'):
                os.chown(directory, 1000, 1000)
                for name in files:
                    os.chown(Path(directory) / name, 1000, 1000)
        if previous:
            compose(previous, 'up', '-d', '--no-build', '--wait', '--wait-timeout', '90', teammates=previous_teammates)
            print('Deployment failed; previous release and data restored.', flush=True)
        raise
    temporary = ROOT / '.current-image.tmp'
    temporary.write_text(image + '\n')
    temporary.replace(current)
    if teammates:
        temporary = ROOT / '.current-teammates-image.tmp'
        temporary.write_text(teammates + '\n')
        temporary.replace(current_teammates)
    print('Deployed ' + image + ((' with ' + teammates) if teammates else ''), flush=True)
    # Keep the running release and the one before it (for a rollback); drop older images.
    try:
        gone = prune_images([image, previous, teammates, previous_teammates])
        if gone:
            print('Removed old application images: ' + ', '.join(gone), flush=True)
        prune_backups()
    except Exception as error:
        print('Cleanup skipped: ' + str(error), flush=True)


def main():
    if os.geteuid() != 0 or (ROOT / '.owned').read_text() != MARKER:
        raise RuntimeError('Unrecognized application installation')
    command = sys.argv[1:] or ['status']
    if command not in [['deploy'], ['status']]:
        raise ValueError('Only deploy or status is allowed')
    with (ROOT / 'deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if command == ['status']:
            print((ROOT / 'current-image').read_text().strip() if (ROOT / 'current-image').exists() else 'not-deployed')
            return
        data = sys.stdin.buffer.read(8193)
        if len(data) > 8192:
            raise ValueError('Payload too large')
        deploy(json.loads(data))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # No request body, tokens, private environment or application logs.
        print('Deployment failed: ' + type(error).__name__ + '. Check receiver setup, image access and application health.', file=sys.stderr)
        sys.exit(1)
