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
    result: dict = {"success": False}
    try:
        # Sequential startup reduces concurrent network work; each bootstrap is bounded.
        statuses = [c.connect(n, "scratch-test-only-" + uuid.uuid4().hex)
                    for c, n in zip(clients, ("alice", "bob"))]
        result["connect"] = [s.get("connected") is True for s in statuses]
        print("CONNECT", result["connect"], flush=True)
        assert all(result["connect"]), "bootstrap/profile connection failed"
        a, b = clients
        opened = [a.open(b.address()), b.open(a.address())]
        result["open"] = ["conversationId" in x for x in opened]
        print("OPEN", result["open"], flush=True)
        assert all(result["open"]), "conversation import failed"
        cids = [x["conversationId"] for x in opened]
        tokens = ["alice-to-bob-" + uuid.uuid4().hex, "bob-to-alice-" + uuid.uuid4().hex]
        # Sender success only means queued. Receiver event+history are the verification.
        sent = [c.send(cid, token) for c, cid, token in zip(clients, cids, tokens)]
        result["send"] = [s.get("ok") is True for s in sent]
        print("SEND", result["send"], flush=True)
        assert all(result["send"]), "native send failed"
        got = [[], []]
        deadline = time.monotonic() + args.timeout
        while time.monotonic() < deadline:
            for i, c in enumerate(clients):
                got[i].extend(c.poll())
            states = [any(state == "Authenticated" for state in c.status().get("peers", {}).values()) for c in clients]
            if all(states) and all(any(m["text"] == tokens[1 - i] for m in got[i]) for i in range(2)):
                break
            time.sleep(0.5)
        histories = [c.history(cid, 10) for c, cid in zip(clients, cids)]
        contacts = [c.contacts() for c in clients]
        result["authenticatedContacts"] = [any(contact["conversationId"] == cids[i] and contact["connected"]
                                                for contact in contacts[i]) for i in range(2)]
        result["connectedPeers"] = [any(state == "Authenticated" for state in c.status().get("peers", {}).values()) for c in clients]
        assert all(result["connectedPeers"]), "provider peers did not reach authenticated state"
        assert all(result["authenticatedContacts"]), "authenticated contacts missing"
        assert a.open("not-an-onion").get("error"), "invalid peer accepted"
        assert not a.send("99999", "unknown conversation").get("ok"), "unknown conversation accepted"
        result["received"] = [any(m["text"] == tokens[1-i] for m in got[i]) for i in range(2)]
        result["incomingHistory"] = [any(m["text"] == tokens[1-i] and not m["outgoing"] for m in histories[i]) for i in range(2)]
        result["outgoingHistory"] = [any(m["text"] == tokens[i] and m["outgoing"] for m in histories[i]) for i in range(2)]
        assert all(result["received"]), "no remote receipt"
        assert all(result["incomingHistory"]), "no incoming stored history"
        assert all(result["outgoingHistory"]), "no outgoing stored history"
        result["success"] = True
        print("PASS bidirectional remote receipt and histories", flush=True)
    except Exception as exc:
        result["error"] = type(exc).__name__
        print("FAIL", type(exc).__name__, flush=True)
        raise
    finally:
        for client in clients:
            client.close()
        result["cleaned"] = True
        evidence = os.path.join(root, "cwtch-adapter-result.json")
        with open(evidence, "w") as f:
            json.dump(result, f, indent=2)
        shutil.rmtree(directory)
        print("EVIDENCE", evidence, flush=True)


if __name__ == "__main__":
    main()
