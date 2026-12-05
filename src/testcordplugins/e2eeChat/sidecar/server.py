"""Private stdio bridge for owned headless E2EE provider instances.

Transport: 4-byte big-endian length + UTF-8 JSON over stdin/stdout only.
Stdout carries protocol frames exclusively; provider output goes elsewhere.
"""
import argparse
import ctypes
import functools
import json
import os
import re
import signal
import struct
import subprocess
import sys
import threading
from urllib.parse import urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

MAX_REQUEST = 128 * 1024
MAX_RESPONSE = 8 * 1024 * 1024
PROVIDERS = ("simplex", "cwtch")
ACTIONS = {"detect", "status", "connect", "disconnect", "contacts", "address",
           "open", "send", "history", "poll_all"}

ROOT, OWNER = "", ""
OUT = sys.stdout.buffer
ADAPTERS = {}
LOCKS = {name: threading.RLock() for name in PROVIDERS}
_PR_SET_PDEATHSIG = 1


def _set_pdeathsig():
    """Ask Linux to SIGKILL this process when its parent dies (survives exec)."""
    if not sys.platform.startswith("linux"):
        return
    try:
        prctl = ctypes.CDLL(None, use_errno=True).prctl
    except (OSError, AttributeError):
        return
    ppid = os.getppid()
    prctl(_PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0)
    if os.getppid() != ppid:  # parent exited between fork and prctl
        os.kill(os.getpid(), signal.SIGKILL)


def _install_parent_death_signal():
    """Server-scoped: all provider children inherit Linux parent-death SIGKILL."""
    if not sys.platform.startswith("linux"):
        return
    _set_pdeathsig()
    original_popen = subprocess.Popen
    @functools.wraps(original_popen)
    def popen(*args, **kwargs):
        kwargs["preexec_fn"] = _set_pdeathsig
        return original_popen(*args, **kwargs)
    subprocess.Popen = popen



def _owner_id(value):
    return (isinstance(value, str) and value.isascii() and value.isdigit()
            and 17 <= len(value) <= 20)


def _safe_root(path):
    path = os.path.abspath(path)
    os.makedirs(path, mode=0o700, exist_ok=True)
    if os.path.islink(path) or not os.path.isdir(path):
        raise ValueError("invalid root")
    os.chmod(path, 0o700)
    return path


def adapter(name):
    """Create once per provider; detect/status never call this."""
    if name not in ADAPTERS:
        if name == "simplex":
            from simplex import Simplex
            item = Simplex(os.environ.get("SIMPLEX_BIN", "/opt/simplex/lib/app/resources/libsimplex.so"),
                           os.path.join(ROOT, name))
        elif name == "cwtch":
            from cwtch import Cwtch
            item = Cwtch(os.environ.get("CWTCH_LIB", "/usr/lib/cwtch/libCwtch.so"),
                         os.path.join(ROOT, name), os.environ.get("CWTCH_TOR", "tor"))
        else:
            raise ValueError("unsupported provider")
        ADAPTERS[name] = item
    return ADAPTERS[name]


def detects(name):
    if name == "simplex":
        path = os.environ.get("SIMPLEX_BIN", "/opt/simplex/lib/app/resources/libsimplex.so")
        found = os.path.isfile(path)
        return {"detected": found, "detail": "" if found else "SimpleX chat core was not found"}
    path = os.environ.get("CWTCH_LIB", "/usr/lib/cwtch/libCwtch.so")
    found = os.path.isfile(path)
    return {"detected": found, "detail": "" if found else "libCwtch.so was not found"}


def _ids(adapter_):
    ids = set()
    for contact in adapter_.contacts():
        cid = str(contact.get("conversationId", ""))
        if cid.isascii() and cid.isdigit():
            ids.add(cid)
    return ids


def _address_ok(provider, address):
    if not isinstance(address, str) or not 1 <= len(address) <= 4096:
        return False
    if any(c.isspace() or ord(c) < 33 or ord(c) == 127 for c in address):
        return False
    if provider == "simplex":
        if address.startswith("simplex:"):
            return address.startswith("simplex:/contact#/?") or address.startswith("simplex:/a#/?")
        try:
            url = urlsplit(address)
            return (url.scheme == "https" and not url.username and not url.password
                    and not url.port and url.hostname is not None
                    and (url.hostname in ("simplex.chat", "simplex.im")
                         or url.hostname.endswith(".simplex.chat")
                         or url.hostname.endswith(".simplex.im"))
                    and url.path in ("/a", "/contact") and len(url.fragment) > 5)
        except ValueError:
            return False
    return bool(re.fullmatch(r"(?:cwtch:)?[a-z2-7]{56}(?:\.onion)?", address))


def dispatch(request):
    if not isinstance(request, dict):
        raise ValueError("invalid request")
    if not _owner_id(request.get("ownerId")) or request.get("ownerId") != OWNER:
        raise ValueError("owner mismatch")
    action, provider = request.get("action"), request.get("provider")
    if action not in ACTIONS:
        raise ValueError("unsupported action")
    if action == "poll_all":
        if provider not in (None, "all", *PROVIDERS):
            raise ValueError("invalid provider")
        messages = {}
        for name in PROVIDERS:
            item = ADAPTERS.get(name)
            if item is not None:
                try:
                    with LOCKS[name]:
                        messages[name] = {"messages": item.poll()}
                except Exception:
                    messages[name] = {"messages": [], "error": "provider operation failed"}
        return {"messages": messages}
    if provider not in PROVIDERS:
        raise ValueError("unsupported provider")
    if action == "detect":
        return detects(provider)
    if action == "status":
        item = ADAPTERS.get(provider)
        if item is None:
            return {"detected": detects(provider)["detected"], "configured": False,
                    "connected": False, "detail": "Not connected."}
        with LOCKS[provider]:
            status = item.status()
        status["detected"] = True
        status["configured"] = bool(status.get("connected"))
        return status

    name, password = "testcord", ""
    if action == "connect":
        options = request.get("options", {})
        if not isinstance(options, dict):
            raise ValueError("invalid options")
        allowed = {"name", "password"}
        if set(options) - allowed:
            raise ValueError("invalid options")
        name = options.get("name", "testcord")
        if (not isinstance(name, str) or not 1 <= len(name) <= 64
                or any(ord(c) < 32 or ord(c) == 127 for c in name)):
            raise ValueError("invalid name")
        if any(key not in {"id", "ownerId", "provider", "action", "options"} for key in request):
            raise ValueError("unexpected connect field")
        password = options.get("password", "")
        if not isinstance(password, str):
            raise ValueError("invalid password")

    with LOCKS[provider]:
        item = adapter(provider)
        if action == "connect":
            return item.connect(name, password)
        if action == "disconnect":
            try:
                item.close()
            finally:
                ADAPTERS.pop(provider, None)
            return {"ok": True}
        if action == "contacts":
            return {"contacts": item.contacts()}
        if action == "address":
            return {"address": item.address()}
        if action == "open":
            local_id = request.get("localId")
            if local_id is not None:
                if (not isinstance(local_id, str) or not local_id.isascii()
                        or not local_id.isdigit() or local_id not in _ids(item)):
                    raise ValueError("invalid local contact")
                return {"conversationId": local_id}
            address = request.get("address")
            if not _address_ok(provider, address):
                raise ValueError("invalid address")
            return item.open(address)
        if action in ("send", "history"):
            cid = request.get("conversationId")
            if (not isinstance(cid, str) or not cid.isascii()
                    or not cid.isdigit() or cid not in _ids(item)):
                raise ValueError("invalid conversation")
            if action == "send":
                text = request.get("text")
                if not isinstance(text, str) or not 1 <= len(text.encode("utf-8")) <= 10000:
                    raise ValueError("invalid text")
                return item.send(cid, text)
            limit = request.get("limit", 200)
            if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
                raise ValueError("invalid limit")
            return {"messages": item.history(cid, limit)}
    raise ValueError("unsupported action")


def _read_exact(stream, size):
    data = b""
    while len(data) < size:
        chunk = stream.read(size - len(data))
        if not chunk:
            return None
        data += chunk
    return data


def _write(payload):
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    if len(data) > MAX_RESPONSE:
        data = b'{"error":"response too large"}'
    OUT.write(struct.pack(">I", len(data)) + data)
    OUT.flush()


def serve():
    _write({"ready": True, "ownerId": OWNER})
    while True:
        header = _read_exact(sys.stdin.buffer, 4)
        if header is None:
            break
        length = struct.unpack(">I", header)[0]
        if length > MAX_REQUEST:
            break
        raw = _read_exact(sys.stdin.buffer, length)
        if raw is None:
            break
        request_id = None
        try:
            request = json.loads(raw.decode("utf-8"))
            request_id = request.get("id") if isinstance(request, dict) else None
            _write({"id": request_id, "result": dispatch(request)})
        except Exception:
            # Generic errors only: never echo native/provider detail (may hold secrets).
            _write({"id": request_id, "error": "request failed"})


def cleanup(*_):
    for name, item in list(ADAPTERS.items()):
        try:
            with LOCKS[name]:
                item.close()
        except Exception:
            pass
    ADAPTERS.clear()


def main():
    global ROOT, OWNER, OUT
    parser = argparse.ArgumentParser()
    parser.add_argument("--stdio", action="store_true")
    parser.add_argument("--root", required=True)
    parser.add_argument("--owner", required=True)
    args = parser.parse_args()
    # stdio is the only transport; the flag is accepted for compatibility with native.ts.
    if not _owner_id(args.owner):
        parser.error("--owner must be 17..20 digits")
    ROOT, OWNER = _safe_root(args.root), args.owner
    OUT = os.fdopen(os.dup(1), "wb", buffering=0)
    nullfd = os.open(os.devnull, os.O_WRONLY)
    os.dup2(nullfd, 1)
    os.close(nullfd)
    _install_parent_death_signal()

    def stop(*_):
        cleanup()
        raise SystemExit(0)

    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, stop)
    try:
        serve()
    finally:
        cleanup()


if __name__ == "__main__":
    main()
