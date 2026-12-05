"""Two-isolated-profile SimpleX core end-to-end test (no CLI/GUI/user profile)."""
import os
import shutil
import tempfile
import time
from simplex import Simplex


def main():
    root = tempfile.mkdtemp(prefix="core-delivery-", dir=os.environ.get("HERMES_SCRATCH_DIR", os.environ.get("TMPDIR")))
    a = Simplex("/opt/simplex/lib/app/resources/libsimplex.so", root + "/alice")
    b = Simplex("/opt/simplex/lib/app/resources/libsimplex.so", root + "/bob")
    try:
        assert a.connect("test-alice", "test-only-alice")["connected"]
        assert b.connect("test-bob", "test-only-bob")["connected"]
        link = a.address()
        assert link and "/a#" in link
        opened = b.open(link)
        assert opened["conversationId"], opened
        cid = opened["conversationId"]
        first = "core-roundtrip-bob-%d" % int(time.time())
        assert b.send(cid, first)["ok"]
        deadline = time.time() + 90
        got = []
        while time.time() < deadline:
            got = [m for m in a.poll() if m["text"] == first]
            if got: break
            time.sleep(.4)
        assert got, "Alice never received Bob's text"
        reply = "core-roundtrip-alice-%d" % int(time.time())
        assert a.send(got[0]["conversationId"], reply)["ok"]
        received = []
        while time.time() < deadline:
            received = [m for m in b.poll() if m["text"] == reply]
            if received: break
            time.sleep(.4)
        assert received, "Bob never received Alice's reply"
        assert any(m["text"] == first and m["outgoing"] for m in b.history(cid, 20))
        assert any(m["text"] == first and not m["outgoing"] for m in a.history(got[0]["conversationId"], 20))
        a.close(); b.close()
        assert not a.status()["connected"] and not b.status()["connected"]
        print("PASS: SimpleX core bidirectional delivery, public address, history and clean close")
    finally:
        a.close(); b.close()
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    main()
