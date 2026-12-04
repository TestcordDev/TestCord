"""Headless Cwtch FFI; native code and its Tor run only in an owned subprocess.

ABI: autobindings v0.3.2 (Cwtch 1.17.2), C.int lengths/IDs, numeric C.char bools.
A blocking event reader is mandatory: consuming NewPeer installs native subscriptions.
"""
import ctypes
import json
import multiprocessing
import os
import re
import signal
import threading
import time


def _text(wrapper):
    try:
        value = json.loads(wrapper)
        return value["d"] if value.get("o") == 1 and isinstance(value.get("d"), str) else None
    except (TypeError, ValueError, AttributeError):
        return None


def _conversation(value):
    if not isinstance(value, str) or not value.isdecimal() or not 0 < int(value) < 2**31:
        raise ValueError("invalid conversation ID")
    return int(value)


class _Native:
    def __init__(self, library, directory, tor):
        self.lib = ctypes.CDLL(library)
        P, I, V, B = ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_char
        def bind(name, args, result=None):
            fn = getattr(self.lib, "c_" + name)
            fn.argtypes, fn.restype = args, result
            return fn
        self.start = bind("StartCwtch", [P, I, P, I], I)
        self.bus = bind("GetAppBusEvent", [], V)
        self.free = bind("FreePointer", [V])
        self.create = bind("CreateProfile", [P, I, P, I, B], V)
        self.load = bind("LoadProfiles", [P, I])
        self.configure = bind("ConfigureConnections", [P, I, B, B, B])
        self.import_bundle = bind("ImportBundle", [P, I, P, I], V)
        self.accept_conversation = bind("AcceptConversation", [P, I, I])
        self.peer_with_onion = bind("PeerWithOnion", [P, I, P, I])
        self.send_message = bind("SendMessage", [P, I, I, P, I], V)
        self.get_messages = bind("GetMessages", [P, I, I, I, ctypes.c_uint], V)
        self.shutdown = bind("ShutdownCwtch", [])
        self.cv = threading.Condition()
        self.started = False
        self.progress = -1
        self.detail = "starting"
        self.handle = ""
        self.profiles = {}
        self._contacts = {}
        self._names = {}
        self.pending = []
        self.peers = {}
        self.bootstrap_seconds = None
        self.t0 = time.monotonic()
        data, tor_path = directory.encode(), tor.encode()
        rc = self.start(data, len(data), tor_path, len(tor_path))
        if rc != 0:
            raise RuntimeError("StartCwtch returned %s" % rc)
        threading.Thread(target=self._events, daemon=True).start()

    def take(self, ptr):
        if not ptr:
            return ""
        try:
            return ctypes.string_at(ptr).decode("utf-8", errors="replace")
        finally:
            self.free(ptr)

    def _events(self):
        while True:
            try:
                event = json.loads(self.take(self.bus()))
                typ, data = event.get("EventType"), event.get("Data", {})
                with self.cv:
                    if typ == "CwtchStarted":
                        self.started = True
                    elif typ == "ACNStatus":
                        self.progress = int(data.get("Progress", -1))
                        self.detail = data.get("Status", "")
                        if self.progress == 100 and self.bootstrap_seconds is None:
                            self.bootstrap_seconds = round(time.monotonic() - self.t0, 3)
                    elif typ == "NewPeer":
                        onion = data.get("Identity", "")
                        self.profiles[onion] = data
                        for contact in json.loads(data.get("ContactsJson") or "null") or []:
                            self._add_contact(onion, contact)
                    elif typ == "ContactCreated":
                        self._add_contact(data.get("ProfileOnion"), {"onion": data.get("RemotePeer"),
                                                                     "identifier": data.get("ConversationID")})
                    elif typ == "PeerStateChange":
                        self.peers[data.get("RemotePeer", "")] = data.get("ConnectionState", "")
                    elif typ == "NewMessageFromPeer":
                        text = _text(data.get("Data"))
                        if text is not None and data.get("ProfileOnion") == self.handle:
                            self.pending.append({"conversationId": data["ConversationID"],
                                                 "providerMessageId": data["Index"],
                                                 "fromHandle": data["RemotePeer"], "text": text,
                                                 "timestamp": data.get("TimestampReceived", "")})
                    self.cv.notify_all()
            except Exception as exc:
                with self.cv:
                    self.detail = "event reader: " + str(exc)
                    self.cv.notify_all()
                return

    def _add_contact(self, onion, contact):
        handle, cid = contact.get("onion"), contact.get("identifier")
        if handle and cid is not None:
            self._contacts[(onion, handle)] = str(cid)
            self._names[(onion, handle)] = contact.get("localname") or contact.get("name") or handle

    def contacts(self):
        with self.cv:
            return [{"conversationId": cid, "handle": peer, "name": self._names.get((onion, peer), peer),
                     "connected": self.peers.get(peer) == "Authenticated"}
                    for (onion, peer), cid in self._contacts.items() if onion == self.handle]

    def address(self):
        return self.handle

    def wait(self, predicate, timeout):
        deadline = time.monotonic() + timeout
        with self.cv:
            while not predicate():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self.cv.wait(remaining)
            return True

    def connect(self, name, password):
        if self.handle:
            return self.status()
        if not isinstance(name, str) or not name.strip() or not isinstance(password, str) or not password:
            return {"connected": False, "detail": "name and password are required"}
        if not self.wait(lambda: self.started and self.progress == 100, 90):
            return {"connected": False, "detail": "Tor bootstrap timeout at %d%% (%s)" % (self.progress, self.detail)}
        pw, label = password.encode(), name.encode()
        self.load(pw, len(pw))
        self.wait(lambda: bool(self.profiles), 1.5)
        # Display names are mutable; use the stable stored identity when present.
        candidates = [onion for onion, info in self.profiles.items() if info.get("name") == name]
        if len(candidates) > 1:
            return {"connected": False, "detail": "multiple stored identities; select by onion"}
        if candidates:
            self.handle = candidates[0]
        elif self.profiles:
            return {"connected": False, "detail": "stored profile identity does not match requested name"}
        else:
            self.handle = self.take(self.create(label, len(label), pw, len(pw), b"\x00"))
            if not re.fullmatch(r"[a-z2-7]{56}", self.handle):
                return {"connected": False, "detail": "CreateProfile returned invalid onion"}
        if not self.wait(lambda: self.handle in self.profiles, 8):
            return {"connected": False, "detail": "NewPeer event timeout"}
        h = self.handle.encode()
        self.configure(h, len(h), b"\x01", b"\x01", b"\x00")
        return self.status()

    def status(self):
        return {"connected": bool(self.handle and self.progress == 100), "handle": self.handle,
                "detail": self.detail, "bootstrapSeconds": self.bootstrap_seconds, "peers": self.peers.copy()}

    def open(self, handle):
        handle = handle.removeprefix("cwtch:").removesuffix(".onion") if isinstance(handle, str) else ""
        if not self.handle:
            return {"error": "not connected"}
        if not re.fullmatch(r"[a-z2-7]{56}", handle) or handle == self.handle:
            return {"error": "invalid peer onion"}
        key = (self.handle, handle)
        if key not in self._contacts:
            h, peer = self.handle.encode(), handle.encode()
            response = self.take(self.import_bundle(h, len(h), peer, len(peer)))
            if response != "importBundle.success":
                return {"error": response or "ImportBundle failed"}
        if not self.wait(lambda: key in self._contacts, 8):
            return {"error": "ContactCreated event timeout"}
        local, peer = self.handle.encode(), handle.encode()
        self.accept_conversation(local, len(local), int(self._contacts[key]))
        self.peer_with_onion(local, len(local), peer, len(peer))
        return {"conversationId": self._contacts[key]}

    def send(self, conversation_id, text):
        cid = _conversation(conversation_id)
        if not self.handle or cid not in [int(c) for (h, _), c in self._contacts.items() if h == self.handle]:
            return {"ok": False, "error": "unknown conversation"}
        if not isinstance(text, str) or not text or len(text.encode()) > 10000:
            return {"ok": False, "error": "text must be 1..10000 UTF-8 bytes"}
        h = self.handle.encode()
        body = json.dumps({"o": 1, "d": text}, ensure_ascii=False).encode()
        response = self.take(self.send_message(h, len(h), cid, body, len(body)))
        try:
            message = json.loads(response)
            mid = message["ID"]
            if mid < 0:
                raise ValueError("negative message ID")
            # ok means queued/stored, not delivered; delivery is independently verified at the peer.
            return {"ok": True, "messageId": str(mid)}
        except (ValueError, KeyError, TypeError):
            return {"ok": False, "error": "SendMessage did not return a stored message"}

    def history(self, conversation_id, limit=100):
        cid = _conversation(conversation_id)
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise ValueError("limit must be 1..1000")
        h = self.handle.encode()
        messages = json.loads(self.take(self.get_messages(h, len(h), cid, 0, limit)))
        result = []
        for item in reversed(messages):
            text = _text(item.get("Message"))
            if text is not None and item.get("PeerID"):
                result.append({"id": str(item["ID"]), "text": text,
                               "timestamp": item.get("Timestamp", ""),
                               "outgoing": item["PeerID"] == self.handle})
        return result

    def poll(self):
        with self.cv:
            messages, self.pending = self.pending, []
            return messages


def _worker(conn, library, directory, tor):
    os.setsid()  # only this worker and its Tor descendants belong to the group
    parent = os.getppid()
    def watch_parent():
        while os.getppid() == parent:
            time.sleep(1)
        os.killpg(os.getpid(), signal.SIGKILL)
    threading.Thread(target=watch_parent, daemon=True).start()
    for key in ("DISPLAY", "WAYLAND_DISPLAY"):
        os.environ.pop(key, None)
    os.makedirs(directory, mode=0o700, exist_ok=True)
    logfd = os.open(os.devnull, os.O_WRONLY)
    os.dup2(logfd, 1)
    os.dup2(logfd, 2)
    os.close(logfd)
    native = None
    try:
        native = _Native(library, directory, tor)
        conn.send({"ready": True})
        while True:
            method, args = conn.recv()
            try:
                if method == "close":
                    native.shutdown()
                    native = None
                    conn.send(None)
                    return
                conn.send({"result": getattr(native, method)(*args)})
            except Exception as exc:
                conn.send({"error": str(exc)})
    except (EOFError, BrokenPipeError):
        pass
    except Exception as exc:
        try:
            conn.send({"error": str(exc)})
        except (OSError, EOFError):
            pass
    finally:
        if native is not None:
            native.shutdown()
        conn.close()


class Cwtch:
    """One profile, bounded IPC, process-isolated native code. Caller owns directory cleanup."""
    def __init__(self, library: str, directory: str, tor: str = "tor"):
        self.library, self.directory, self.tor = library, os.path.abspath(directory), tor
        self._process = None
        self._pipe = None
        self._lock = threading.RLock()
        self._detail = "not connected"

    def _rpc(self, method, *args, timeout=15):
        with self._lock:
            if self._process is None or not self._process.is_alive():
                raise RuntimeError("Cwtch worker is not running")
            try:
                self._pipe.send((method, args))
                if not self._pipe.poll(timeout):
                    raise TimeoutError("Cwtch %s timed out" % method)
                response = self._pipe.recv()
                if response and "error" in response:
                    raise RuntimeError(response["error"])
                return response.get("result") if response else None
            except (OSError, EOFError, TimeoutError) as exc:
                self._detail = str(exc)
                self.close()
                raise RuntimeError(self._detail) from exc

    def connect(self, name: str, password: str) -> dict:
        with self._lock:
            try:
                if self._process is None:
                    if not os.path.isfile(self.library):
                        raise ValueError("Cwtch library not found")
                    ctx = multiprocessing.get_context("spawn")
                    self._pipe, child = ctx.Pipe()
                    self._process = ctx.Process(target=_worker, args=(child, self.library, self.directory, self.tor))
                    self._process.start()
                    child.close()
                    if not self._pipe.poll(10):
                        raise TimeoutError("Cwtch worker startup timeout")
                    ready = self._pipe.recv()
                    if not ready.get("ready"):
                        raise RuntimeError(ready.get("error", "worker startup failed"))
                result = self._rpc("connect", name, password, timeout=110)
                return result if isinstance(result, dict) else {"connected": False, "detail": "worker returned no status"}
            except Exception as exc:
                self._detail = str(exc)
                self.close()
                return {"connected": False, "detail": self._detail}

    def status(self) -> dict:
        try:
            return self._rpc("status")
        except RuntimeError as exc:
            return {"connected": False, "detail": self._detail or str(exc)}

    def open(self, handle: str) -> dict:
        try:
            result = self._rpc("open", handle)
            return result if isinstance(result, dict) else {"error": "Provider returned no conversation."}
        except RuntimeError as exc:
            return {"error": str(exc)}

    def send(self, conversation_id: str, text: str) -> dict:
        try:
            return self._rpc("send", conversation_id, text)
        except RuntimeError as exc:
            return {"ok": False, "error": str(exc)}

    def history(self, conversation_id: str, limit: int = 100) -> list:
        return self._rpc("history", conversation_id, limit)

    def poll(self) -> list:
        return self._rpc("poll")

    def contacts(self) -> list:
        return self._rpc("contacts")

    def address(self) -> str:
        return self._rpc("address")

    def close(self) -> None:
        with self._lock:
            proc, pipe = self._process, self._pipe
            if proc is None:
                return
            if proc.is_alive():
                try:
                    pipe.send(("close", ()))
                    if pipe.poll(3):
                        pipe.recv()
                except (OSError, EOFError):
                    pass
                proc.join(1)
            # Native shutdown can deadlock; terminate only this worker's new process group.
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(proc.pid, sig)
                except ProcessLookupError:
                    pass
                proc.join(1)
            if proc.is_alive():
                proc.kill()
                proc.join(2)
            pipe.close()
            proc.close()
            self._process = self._pipe = None
