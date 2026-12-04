"""Bounded real two-process Tor delivery test. No GUI or real user profile.

python3 test_cwtch.py [--library PATH] [--timeout 90]
Uses fresh scratch directories, checks both peer receipt and persisted histories.
"""
import argparse
import json
import os
import shutil
import tempfile
import time
import uuid
from cwtch import Cwtch, _conversation, _text


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--library", default="/usr/lib/cwtch/libCwtch.so")
    p.add_argument("--timeout", type=int, default=90)
    args = p.parse_args()
    assert _text('{"o":1,"d":"hello"}') == "hello"
    assert _text('{"o":200,"d":"not chat"}') is None
    assert _conversation("29") == 29
    try:
        _conversation("-1")
        raise AssertionError("invalid conversation accepted")
    except ValueError:
        pass
    root = os.environ.get("HERMES_SCRATCH_DIR", os.path.expanduser("~/.hermes/cache/scratch"))
    directory = tempfile.mkdtemp(prefix="cwtch-adapter-", dir=root)
    clients = [Cwtch(args.library, os.path.join(directory, name)) for name in ("alice", "bob")]
    result = {"success": False, "directory": directory}
    try:
        # Sequential startup reduces concurrent network work; each bootstrap is bounded.
        statuses = [c.connect(n, "scratch-test-only-" + uuid.uuid4().hex)
                    for c, n in zip(clients, ("alice", "bob"))]
        result["connect"] = statuses
        print("CONNECT", json.dumps(statuses), flush=True)
        assert all(s["connected"] for s in statuses), "bootstrap/profile connection failed"
        a, b = clients
        opened = [a.open(b.address()), b.open(a.address())]
        result["open"] = opened
        print("OPEN", json.dumps(opened), flush=True)
        assert all("conversationId" in x for x in opened), "conversation import failed"
        cids = [x["conversationId"] for x in opened]
        tokens = ["alice-to-bob-" + uuid.uuid4().hex, "bob-to-alice-" + uuid.uuid4().hex]
        # Sender success only means queued. Receiver event+history are the verification.
        sent = [c.send(cid, token) for c, cid, token in zip(clients, cids, tokens)]
        result["send"] = sent
        print("SEND", json.dumps(sent), flush=True)
        assert all(s.get("ok") for s in sent), "native send failed"
        got = [[], []]
        deadline = time.monotonic() + args.timeout
        while time.monotonic() < deadline:
            for i, c in enumerate(clients):
                got[i].extend(c.poll())
            if all(any(m["text"] == tokens[1 - i] for m in got[i]) for i in range(2)):
                break
            time.sleep(0.5)
        result["received"] = got
        histories = [c.history(cid, 10) for c, cid in zip(clients, cids)]
        result["history"] = histories
        result["status"] = [c.status() for c in clients]
        result["contacts"] = [c.contacts() for c in clients]
        assert all(any(contact["conversationId"] == cids[i] and contact["connected"]
                       for contact in result["contacts"][i]) for i in range(2)), "contacts missing authenticated peers"
        assert a.open("not-an-onion").get("error"), "invalid peer accepted"
        assert not a.send("99999", "unknown conversation").get("ok"), "unknown conversation accepted"
        print("RECEIVED", json.dumps(got), flush=True)
        print("HISTORY", json.dumps(histories), flush=True)
        for i in range(2):
            assert any(m["text"] == tokens[1-i] for m in got[i]), "no remote receipt at " + str(i)
            assert any(m["text"] == tokens[1-i] and not m["outgoing"] for m in histories[i]), "no incoming stored history"
            assert any(m["text"] == tokens[i] and m["outgoing"] for m in histories[i]), "no outgoing stored history"
        result["success"] = True
        print("PASS bidirectional remote receipt and histories", flush=True)
    except Exception as exc:
        result["error"] = str(exc)
        print("FAIL", type(exc).__name__, str(exc), flush=True)
        raise
    finally:
        for client in clients:
            client.close()
        for name in ("alice", "bob"):
            path = os.path.join(directory, name, "native.log")
            if os.path.isfile(path):
                result[name + "LogTail"] = open(path, errors="replace").read().splitlines()[-12:]
        result["cleaned"] = True
        evidence = os.path.join(root, "cwtch-adapter-result.json")
        with open(evidence, "w") as f:
            json.dump(result, f, indent=2)
        shutil.rmtree(directory)
        print("EVIDENCE", evidence, flush=True)


if __name__ == "__main__":
    main()
