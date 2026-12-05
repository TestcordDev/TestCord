"""Isolated stdio protocol and teardown tests for sidecar/server.py."""
import json
import os
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE / "server.py"
OWNER = "12345678901234567"


class Bridge:
    def __init__(self, root, owner=OWNER, env=None):
        self.proc = subprocess.Popen(
            [sys.executable, "-u", str(SERVER), "--root", str(root), "--owner", owner],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env={**os.environ, **(env or {})},
        )
        self.next_id = 1

    def read(self, timeout=10):
        ready, _, _ = select.select([self.proc.stdout], [], [], timeout)
        if not ready:
            raise TimeoutError("server response timeout")
        header = self.proc.stdout.read(4)
        if len(header) != 4:
            raise EOFError(self.proc.stderr.read().decode("utf-8", "replace"))
        return json.loads(self.proc.stdout.read(struct.unpack(">I", header)[0]))

    def raw(self, payload):
        self.proc.stdin.write(struct.pack(">I", len(payload)) + payload)
        self.proc.stdin.flush()

    def call(self, action, owner=OWNER, **fields):
        request = {"id": self.next_id, "ownerId": owner, "action": action, **fields}
        self.next_id += 1
        self.raw(json.dumps(request).encode())
        reply = self.read()
        assert reply["id"] == request["id"], reply
        return reply

    def close(self):
        if self.proc.poll() is None:
            self.proc.stdin.close()
            try:
                self.proc.wait(8)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(8)


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="e2ee-bridge-")
        self.root = Path(self.tmp) / "owner"
        self.bridge = Bridge(self.root)
        self.ready = self.bridge.read()

    def tearDown(self):
        if self.bridge.proc.poll() is None:
            self.bridge.proc.kill()
            self.bridge.proc.wait(5)
        for stream in (self.bridge.proc.stdin, self.bridge.proc.stdout, self.bridge.proc.stderr):
            try:
                stream.close()
            except Exception:
                pass
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_ready_root_and_limits(self):
        self.assertEqual(self.ready, {"ready": True, "ownerId": OWNER})
        self.assertEqual(self.root.stat().st_mode & 0o777, 0o700)
        self.assertTrue(self.root.is_dir() and not self.root.is_symlink())

    def test_real_detect_and_status_do_not_launch(self):
        result = self.bridge.call("detect", provider="simplex")["result"]
        self.assertIsInstance(result["detected"], bool)
        status = self.bridge.call("status", provider="simplex", owner=OWNER)["result"]
        self.assertFalse(status["connected"])
        self.assertFalse((self.root / "simplex").exists())

    def test_owner_and_schema_rejections_are_generic(self):
        reply = self.bridge.call("status", owner="1234567890123456", provider="simplex")
        self.assertEqual(reply, {"id": 1, "error": "request failed"})
        for action, fields in [
            ("unknown", {"provider": "simplex"}),
            ("connect", {"provider": "simplex", "options": {"name": ""}}),
            ("connect", {"provider": "simplex", "options": {"name": "x\n"}}),
            ("connect", {"provider": "simplex", "options": {"name": "ok", "extra": 1}}),
            ("connect", {"provider": "simplex", "options": {"name": "ok"}, "password": 7}),
        ]:
            reply = self.bridge.call(action, **fields)
            self.assertEqual(reply.get("error"), "request failed", reply)

    def test_frame_limit_tears_down_cleanly(self):
        try:
            self.bridge.raw(b"x" * (128 * 1024 + 1))
        except BrokenPipeError:  # server rejects and exits before consuming body
            pass
        self.assertEqual(self.bridge.proc.wait(8), 0)

    def test_eof_teardown(self):
        self.bridge.proc.stdin.close()
        self.assertEqual(self.bridge.proc.wait(8), 0)


class AdapterFixtureTest(unittest.TestCase):
    """In-process dispatch against a fake adapter: no provider binary is run."""

    def setUp(self):
        sys.path.insert(0, str(HERE))
        import server
        self.server = server
        self.tmp = tempfile.mkdtemp(prefix="e2ee-fixture-")
        self.old_root, self.old_owner = server.ROOT, server.OWNER
        server.ROOT, server.OWNER = self.tmp, OWNER
        server.ADAPTERS.clear()
        self.fake = Fake()
        server.ADAPTERS["simplex"] = self.fake

    def tearDown(self):
        self.server.ADAPTERS.clear()
        self.server.ROOT, self.server.OWNER = self.old_root, self.old_owner
        shutil.rmtree(self.tmp, ignore_errors=True)

    def call(self, action, **fields):
        request = {"id": 1, "ownerId": OWNER, "provider": "simplex", "action": action, **fields}
        return self.server.dispatch(request)

    def test_contact_validation_and_limits(self):
        self.assertEqual(self.call("open", localId="42"), {"conversationId": "42"})
        for local_id in ("43", "4x", "-1", " 42", 42, True):
            with self.assertRaises(ValueError):
                self.call("open", localId=local_id)
        with self.assertRaises(ValueError):
            self.call("send", conversationId="43", text="hi")
        with self.assertRaises(ValueError):
            self.call("send", conversationId="42", text="x" * 10001)
        with self.assertRaises(ValueError):
            self.call("send", conversationId="42", text="")
        self.assertTrue(self.call("send", conversationId="42", text="hi")["ok"])
        for limit in (0, 1001, "1", True):
            with self.assertRaises(ValueError):
                self.call("history", conversationId="42", limit=limit)
        self.assertEqual(self.call("history", conversationId="42", limit=1)["messages"], [])

    def test_address_validation(self):
        for address in ("simplex:/contact#/?abc", "simplex:/a#/?abc",
                        "https://simplex.chat/contact#/?abcdefgh", "https://smp28.simplex.im/a#/?abcdefgh"):
            self.assertIn("conversationId", self.call("open", address=address))
        for address in ("cwtch:abc", " simplex:abc", "simplex:a\nb", "", "javascript:alert(1)"):
            with self.assertRaises(ValueError):
                self.call("open", address=address)

    def test_poll_all_and_disconnect(self):
        self.fake.messages = [{"text": "hi"}]
        self.assertEqual(self.call("poll_all")["messages"]["simplex"]["messages"], [{"text": "hi"}])
        self.assertEqual(self.call("disconnect"), {"ok": True})
        self.assertTrue(self.fake.closed)
        self.assertNotIn("simplex", self.server.ADAPTERS)


class Fake:
    def __init__(self):
        self.messages, self.closed = [], False
        self.user_id = 1

    def contacts(self):
        return [{"conversationId": "42", "connected": True},
                {"conversationId": "7", "connected": False}]

    def connect(self, name, password):
        return {"connected": True}

    def close(self):
        self.closed = True

    def address(self):
        return ""

    def open(self, address):
        return {"conversationId": "42"}

    def send(self, cid, text):
        return {"ok": True}

    def history(self, cid, limit):
        return []

    def poll(self):
        return self.messages

    def status(self):
        return {"connected": True}


class CwtchIdentityTest(unittest.TestCase):
    def test_mutable_display_name_does_not_replace_a_stored_identity(self):
        sys.path.insert(0, str(HERE))
        from cwtch import _Native
        native = _Native.__new__(_Native)
        onion = "a" * 56
        native.handle, native.started, native.progress = "", True, 100
        native.profiles, native.peers = {onion: {"name": "old display name"}}, {}
        native.detail, native.bootstrap_seconds = "Done", 1
        native.load = lambda *_: None
        native.wait = lambda predicate, timeout: bool(predicate())
        native.configure = lambda *_: None
        result = native.connect("new display name", "fixture-password")
        self.assertTrue(result["connected"], result)
        self.assertEqual(result["handle"], onion)


class ParentDeathTest(unittest.TestCase):
    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux prctl only")
    def test_simplex_child_dies_with_server(self):
        tmp = tempfile.mkdtemp(prefix="e2ee-pdeath-")
        path = Path(tmp) / "pid"
        code = (
            "import sys,subprocess,time;sys.path.insert(0,%r);"
            "import server;server._install_parent_death_signal();"
            "p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)']);"
            "open(%r,'w').write(str(p.pid));print(p.pid,flush=True);time.sleep(60)"
        ) % (str(HERE), str(path))
        proc = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE)
        child = None
        try:
            child = int(proc.stdout.readline())
            proc.kill(); proc.wait(5)
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                stat = Path(f"/proc/{child}/stat")
                try:
                    if stat.read_text().rsplit(") ", 1)[1].split()[0] == "Z":
                        break
                except FileNotFoundError:
                    break
                time.sleep(0.05)
            else:
                self.fail("provider child survived parent SIGKILL")
        finally:
            if proc.poll() is None: proc.kill(); proc.wait(5)
            if child:
                try: os.kill(child, signal.SIGKILL)
                except ProcessLookupError: pass
            proc.stdout.close()
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
