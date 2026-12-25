import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('receiver', Path(__file__).parents[1] / 'receiver.py')
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class ReceiverTests(unittest.TestCase):
    def test_digest_must_belong_to_this_repository(self):
        valid = receiver.IMAGE + '@sha256:' + 'a' * 64
        self.assertEqual(receiver.image_ref(valid), valid)
        for value in [None, 'ubuntu:latest', valid.replace('lrmsmmnew', 'other'),
                      receiver.IMAGE + ':main', valid + '; sh', valid[:-1]]:
            with self.assertRaises(ValueError):
                receiver.image_ref(value)

    def test_credentials_and_image_are_rejected_before_commands(self):
        for body in [{'image': 'ubuntu:latest'},
                     {'image': receiver.IMAGE + '@sha256:' + 'a' * 64, 'actor': '-bad'},
                     {'image': receiver.IMAGE + '@sha256:' + 'a' * 64, 'actor': 'lrmcorp', 'token': 'a\nb'}]:
            with patch.object(receiver, 'call') as call:
                with self.assertRaises(ValueError):
                    receiver.deploy(body)
                call.assert_not_called()

    def test_plans_bridge_digest_must_belong_to_its_own_repository(self):
        """A digest for one image must never be accepted for the other."""
        app = 'ghcr.io/lrmcorp/lrmsmmnew@sha256:' + 'a' * 64
        bridge = 'ghcr.io/lrmcorp/lrmsmmnew-teammates@sha256:' + 'b' * 64
        self.assertEqual(receiver.teammates_ref(bridge), bridge)
        self.assertIsNone(receiver.teammates_ref(None))
        for bad in [app, 'ghcr.io/lrmcorp/other-teammates@sha256:' + 'b' * 64,
                    'ghcr.io/lrmcorp/lrmsmmnew-teammates:latest',
                    'ghcr.io/lrmcorp/lrmsmmnew-teammates@sha256:' + 'b' * 63, '', 7]:
            with self.assertRaises(ValueError):
                receiver.teammates_ref(bad)
        # And the application reference must not accept the bridge's digest.
        with self.assertRaises(ValueError):
            receiver.image_ref(bridge)

    def test_a_deployment_without_the_bridge_is_unchanged(self):
        """Omitting the bridge must reproduce the command this has always run."""
        seen = []

        def call(args, *, env=None, timeout=120, input=None):
            seen.append((args, env))

        with patch.object(receiver, 'call', call), patch.object(receiver, 'ROOT', Path('/opt/lrmsmmnew')):
            receiver.compose('ghcr.io/lrmcorp/lrmsmmnew@sha256:' + 'a' * 64, 'up', '-d')
        args, env = seen[0]
        self.assertNotIn('--profile', args, 'no profile is selected')
        self.assertNotIn('TEAMMATES_IMAGE', env, 'and no bridge variable is set')

    def test_a_deployment_with_the_bridge_selects_the_profile(self):
        seen = []

        def call(args, *, env=None, timeout=120, input=None):
            seen.append((args, env))

        bridge = 'ghcr.io/lrmcorp/lrmsmmnew-teammates@sha256:' + 'b' * 64
        with patch.object(receiver, 'call', call), patch.object(receiver, 'ROOT', Path('/opt/lrmsmmnew')):
            receiver.compose('ghcr.io/lrmcorp/lrmsmmnew@sha256:' + 'a' * 64, 'up', '-d', teammates=bridge)
        args, env = seen[0]
        self.assertIn('--profile', args)
        self.assertEqual(args[args.index('--profile') + 1], 'plans')
        self.assertEqual(env['TEAMMATES_IMAGE'], bridge)

    def test_compose_is_scoped_to_the_application(self):
        image = receiver.IMAGE + '@sha256:' + 'a' * 64
        with patch.object(receiver, 'call') as call:
            receiver.compose(image, 'stop', 'app')
            args = call.call_args.args[0]
            self.assertEqual(args[args.index('-p') + 1], 'lrmsmmnew')
            self.assertIn('/opt/lrmsmmnew/compose.yml', args)
            self.assertEqual(call.call_args.kwargs['env']['APP_IMAGE'], image)
            self.assertNotIn('down', args)

    def test_pull_has_fifteen_minute_deadline(self):
        # Exercise the authenticated pull and stop before any application mutation.
        image = receiver.IMAGE + '@sha256:' + 'a' * 64
        with patch.object(receiver.tempfile, 'TemporaryDirectory') as directory, patch.object(receiver, 'call') as call:
            directory.return_value.__enter__.return_value = '/private/ephemeral'
            call.side_effect = [None, TimeoutError('pull deadline')]
            with self.assertRaises(TimeoutError):
                receiver.deploy({'image': image, 'actor': 'lrmcorp', 'token': 'ephemeral-token'})
            self.assertEqual(call.call_args.kwargs['timeout'], 900)
            self.assertEqual(call.call_args.args[0], ['docker', 'pull', image])
            self.assertNotIn('ephemeral-token', str(call.call_args))

    def test_failed_new_release_restores_previous_data_and_image(self):
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'incoming').mkdir()
            (root / 'backups').mkdir()
            (root / 'data').mkdir()
            (root / 'data' / 'lrmsmm.db').write_text('original-data')
            (root / '.env').write_text('PRIVATE=not-logged\n')
            old = receiver.IMAGE + '@sha256:' + 'a' * 64
            new = receiver.IMAGE + '@sha256:' + 'b' * 64
            (root / 'current-image').write_text(old)
            calls = []
            def compose(image, *args, teammates=None):
                calls.append((image, args))
                if image == new and args[0] == 'up':
                    (root / 'data' / 'lrmsmm.db').write_text('new-schema')
                    raise RuntimeError('health check failed')
            with patch.object(receiver, 'ROOT', root), patch.object(receiver, 'call'), \
                    patch.object(receiver, 'compose', side_effect=compose), patch.object(receiver.os, 'chown'):
                with self.assertRaises(RuntimeError):
                    receiver.deploy({'image': new, 'actor': 'lrmcorp', 'token': 'ephemeral-token'})
            self.assertEqual((root / 'data' / 'lrmsmm.db').read_text(), 'original-data')
            self.assertEqual((root / 'current-image').read_text(), old)
            self.assertEqual(calls[-1][0], old)
            self.assertEqual(calls[-1][1][0], 'up')

    def test_incomplete_backup_never_replaces_live_data(self):
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ['incoming', 'backups', 'data']:
                (root / name).mkdir()
            (root / 'data' / 'lrmsmm.db').write_text('original-data')
            (root / '.env').write_text('PRIVATE=not-logged\n')
            old = receiver.IMAGE + '@sha256:' + 'a' * 64
            (root / 'current-image').write_text(old)
            with patch.object(receiver, 'ROOT', root), patch.object(receiver, 'call'), \
                    patch.object(receiver, 'compose') as compose, \
                    patch.object(receiver.shutil, 'copytree', side_effect=OSError('disk full')):
                with self.assertRaises(OSError):
                    receiver.deploy({'image': receiver.IMAGE + '@sha256:' + 'b' * 64,
                                     'actor': 'lrmcorp', 'token': 'ephemeral-token'})
                self.assertEqual(compose.call_args.args[0], old)
                self.assertEqual(compose.call_args.args[1], 'up')
            self.assertEqual((root / 'data' / 'lrmsmm.db').read_text(), 'original-data')

    def test_old_backups_and_failed_data_are_pruned(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'backups').mkdir()
            names = ['20261201T000000Z-1', '20261202T000000Z-2', '20261203T000000Z-3', '20261204T000000Z-4', '20261205T000000Z-5']
            for n in names:
                (root / 'backups' / n / 'data').mkdir(parents=True)
            for n in ['failed-data-20261201T000000Z-1', 'failed-data-20261203T000000Z-3']:
                (root / n).mkdir()
            (root / 'data').mkdir()
            removed = receiver.prune_backups(root)
            self.assertEqual(sorted(p.name for p in (root / 'backups').iterdir()), names[-3:])
            self.assertEqual(sorted(p.name for p in root.iterdir() if p.name.startswith('failed-data-')), ['failed-data-20261203T000000Z-3'])
            self.assertTrue((root / 'data').is_dir(), 'live data is never touched')
            self.assertIn(names[0], removed)

    def test_image_pruning_keeps_current_and_previous_and_only_this_app(self):
        calls = []

        class R:
            def __init__(self, out='', code=0):
                self.stdout, self.returncode = out, code

        def run(args, **kw):
            calls.append(args)
            if args[:3] == ['docker', 'image', 'inspect']:
                return R({'cur': 'sha256:cur', 'prev': 'sha256:prev'}.get(args[-1], ''), 0 if args[-1] in ('cur', 'prev') else 1)
            if args[:2] == ['docker', 'images']:
                return R('sha256:cur\nsha256:prev\nsha256:old1\nsha256:old2\n' if args[-1] == receiver.IMAGE else '')
            return R()

        with patch.object(receiver.subprocess, 'run', run):
            removed = receiver.prune_images(['cur', 'prev', None])
        rm = [a[-1] for a in calls if a[:3] == ['docker', 'image', 'rm']]
        self.assertEqual(sorted(rm), ['sha256:old1', 'sha256:old2'])
        self.assertEqual(len(removed), 2)
        listed = [a[-1] for a in calls if a[:2] == ['docker', 'images']]
        self.assertEqual(listed, [receiver.IMAGE, receiver.TEAMMATES_IMAGE], 'only this application\'s repositories are listed')
        self.assertFalse(any('prune' in a for a in calls), 'never a global prune')

