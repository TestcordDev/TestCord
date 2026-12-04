"""Three-profile real-delivery check (no GUI or real user profile; stdlib only).

Run:  python3 test_simplex.py [--binary PATH]
Isolated DBs are created under <scratch>/simplex-sidecar-test and removed afterwards.
"""

import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from simplex import Simplex  # noqa: E402

BINARY = os.environ.get("SIMPLEX_BIN", "")
os.environ["SIMPLEX_ALLOW_UNAUTHENTICATED_WS"] = "1"
for i, arg in enumerate(sys.argv):
    if arg == "--binary":
        BINARY = sys.argv[i + 1]

ROOT = os.path.join(
    os.environ.get("HERMES_SCRATCH_DIR", os.path.expanduser("~/.hermes/cache/scratch")),
    "simplex-sidecar-test",
)


def wait_for(fn, timeout=90, interval=0.6):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(interval)
    return None


def invitation(simplex):
    response = simplex._cmd("/_connect %d" % simplex.user_id, "invitation")
    return response["connLinkInvitation"]["connFullLink"]


def contacts(simplex):
    return simplex._cmd("/_contacts %d" % simplex.user_id).get("contacts") or []


def ready(contact):
    return (contact.get("activeConn") or {}).get("connStatus", {}).get("type") in (
        "ready",
        "sndReady",
    )


def main():
    shutil.rmtree(ROOT, ignore_errors=True)
    os.makedirs(ROOT)
    alice = Simplex(BINARY, os.path.join(ROOT, "alice"))
    bob = Simplex(BINARY, os.path.join(ROOT, "bob"))
    charlie = Simplex(BINARY, os.path.join(ROOT, "charlie"))
    try:
        assert alice.status()["connected"] is False
        ca = alice.connect("probe-alice")
        assert ca["connected"], ca
        assert alice.status()["connected"] is True
        alice_proc = alice._proc
        again = alice.connect("ignored-name", "ignored-password")
        assert again == ca, ("connect is not idempotent", ca, again)
        assert alice._proc is alice_proc, "connect launched a second subprocess"

        cb = bob.connect("probe-bob")
        assert cb["connected"], cb
        cc = charlie.connect("probe-charlie")
        assert cc["connected"], cc
        print("connected:", ca, cb, cc)

        # Alice publishes a canonical public address that auto-accepts contact requests.
        # Bob connects through it to establish the target conversation.
        link = alice.address()
        assert link.startswith("https://") and "/a#" in link, link
        alice._cmd(
            '/_address_settings %d %s'
            % (
                alice.user_id,
                json.dumps({"businessAddress": False,
                            "autoAccept": {"acceptIncognito": False}}),
            ),
            "userContactLinkUpdated",
        )
        print("address ready:", alice.address() == link)

        # The original bug: after _connect, open() took the last ready contact. Keep a
        # second, unrelated ready contact AFTER the target so that heuristic picks the
        # wrong conversation; open() must instead use the id returned by /_connect.
        conv_b = bob.open(link)
        assert conv_b.get("conversationId"), conv_b
        target_id = conv_b["conversationId"]
        print("bob target conversation:", conv_b)

        charlie_link = invitation(charlie)
        unrelated = bob.open(charlie_link)
        assert unrelated.get("conversationId"), unrelated
        assert unrelated["conversationId"] != target_id, (unrelated, target_id)
        unrelated_id = unrelated["conversationId"]
        assert wait_for(lambda: any(
            str(c["contactId"]) == unrelated_id and ready(c) for c in contacts(bob)
        )), "unrelated contact never became ready"
        print("bob unrelated conversation:", unrelated)

        # Re-open the target link. SimpleX now answers contactAlreadyExists; the adapter
        # must return that exact contact, not the last ready contact in /_contacts.
        ready_ids = [
            str(c["contactId"]) for c in contacts(bob) if ready(c)
        ]
        assert ready_ids and ready_ids[-1] != target_id, (
            "fixture does not reproduce the original last-ready-contact ambiguity",
            ready_ids,
            target_id,
        )
        reopened = bob.open(link)
        assert reopened.get("conversationId"), reopened
        assert reopened["conversationId"] == target_id, (reopened, target_id)
        assert any(
            str(c["contactId"]) == target_id and ready(c) for c in contacts(bob)
        ), "target contact is not ready"
        print("bob reopened target:", reopened)

        msg = "hello-from-bob-%d" % int(time.time())
        sent = bob.send(target_id, msg)
        assert sent["ok"], sent
        print("bob sent:", sent)

        # An acknowledgement only proves the local send was accepted; require Alice to
        # receive it on the intended conversation before calling delivery successful.
        got = wait_for(lambda: [m for m in alice.poll() if m["text"] == msg])
        assert got, "alice never received %r" % msg
        assert got[0]["conversationId"], got[0]
        print("alice received:", got[0])

        # Reply back so both directions are proven.
        reply = "hello-from-alice-%d" % int(time.time())
        rsent = alice.send(got[0]["conversationId"], reply)
        assert rsent["ok"], rsent
        back = wait_for(lambda: [m for m in bob.poll() if m["text"] == reply])
        assert back, "bob never received %r" % reply
        assert back[0]["conversationId"] == target_id, (back[0], target_id)
        print("bob received:", back[0])

        # The unrelated conversation must not contain either message.
        left = bob.history(unrelated_id, 20)
        assert not any(m["text"] in (msg, reply) for m in left), left
        print("unrelated history clean:", len(left))

        # history() round-trip on both sides
        hb = bob.history(target_id, 20)
        ha = alice.history(got[0]["conversationId"], 20)
        assert any(m["text"] == msg and m["outgoing"] for m in hb), hb
        assert any(m["text"] == msg and not m["outgoing"] for m in ha), ha
        print("history ok:", len(hb), len(ha))

        alice.close()
        assert alice.status()["connected"] is False
        assert alice_proc is not None
        assert alice_proc.poll() is not None, "closed subprocess is still running"
        print("PASS: isolated profiles exchanged real messages over SMP relays")
    finally:
        alice.close()
        bob.close()
        charlie.close()
        shutil.rmtree(ROOT, ignore_errors=True)


if __name__ == "__main__":
    main()
