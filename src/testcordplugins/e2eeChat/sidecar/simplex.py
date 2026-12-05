"""Headless SimpleX core bindings. No GUI, CLI parsing, or control-server listener.

Official ABI: Simplex.Chat.Mobile chat_migrate_init/chat_send_cmd/chat_recv_msg_wait.
The owning private stdio sidecar provides process isolation and the OS-keyring DB key.
"""
import ctypes
import json
import os
import re
import threading
import time


class SimpleXError(RuntimeError):
    pass


_RUNTIME_LOCK = threading.Lock()
_LIBRARIES = {}


def _library(path):
    with _RUNTIME_LOCK:
        canonical = os.path.realpath(path)
        if canonical in _LIBRARIES:
            return _LIBRARIES[canonical]
        lib = ctypes.CDLL(canonical, mode=ctypes.RTLD_GLOBAL)
        P, V, I = ctypes.c_char_p, ctypes.c_void_p, ctypes.c_int
        init = lib.hs_init
        init.argtypes, init.restype = [ctypes.POINTER(I), ctypes.POINTER(ctypes.POINTER(P))], None
        strings = (P * 2)(b"testcord-private-chat", None)
        argv, argc = ctypes.cast(strings, ctypes.POINTER(P)), I(1)
        init(ctypes.byref(argc), ctypes.byref(argv))
        for name, args in (("chat_migrate_init", [P, P, P, ctypes.POINTER(V)]),
                           ("chat_send_cmd", [V, P]), ("chat_recv_msg_wait", [V, I]),
                           ("chat_close_store", [V])):
            fn = getattr(lib, name)
            fn.argtypes, fn.restype = args, V
        _LIBRARIES[canonical] = lib  # never dlclose a running Haskell runtime
        return lib


_FREE = ctypes.CDLL(None).free
_FREE.argtypes, _FREE.restype = [ctypes.c_void_p], None


def _take(pointer):
    if not pointer:
        return ""
    try:
        return ctypes.string_at(pointer).decode("utf8")
    finally:
        _FREE(pointer)


def _item(item):
    content = item.get("content", {})
    if content.get("type") not in ("sndMsgContent", "rcvMsgContent"):
        return None
    message = content.get("msgContent", {})
    if message.get("type") != "text" or not isinstance(message.get("text"), str):
        return None
    meta = item.get("meta", {})
    return {"id": str(meta.get("itemId")), "text": message["text"],
            "timestamp": meta.get("itemTs", ""),
            "outgoing": item.get("chatDir", {}).get("type") == "directSnd"}


def _cid(value):
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{0,17}", value):
        raise SimpleXError("Invalid SimpleX contact id.")
    return value


class Simplex:
    def __init__(self, binary, directory):
        self.binary, self.directory = binary, os.path.abspath(directory)
        self._lib, self._ctrl, self._thread = None, None, None
        self._stop = threading.Event()
        self._lock = threading.RLock()
        self._event_lock = threading.Lock()
        self._events = []
        self.user_id = None
        self.name = ""

    def connect(self, name, password=""):
        if self.status()["connected"]:
            return {"connected": True, "handle": str(self.user_id)}
        if not name or len(name) > 64 or any(ord(c) < 32 for c in name):
            return {"connected": False, "detail": "Invalid profile display name."}
        try:
            os.makedirs(self.directory, mode=0o700, exist_ok=True)
            os.chmod(self.directory, 0o700)
            self._lib = _library(self.binary)
            controller = ctypes.c_void_p()
            migration = json.loads(_take(self._lib.chat_migrate_init(
                os.fsencode(os.path.join(self.directory, "simplex")), password.encode(),
                b"yesUp", ctypes.byref(controller))))
            if migration.get("type") != "ok" or not controller.value:
                raise SimpleXError("Encrypted SimpleX database could not be opened; check its key and version.")
            self._ctrl = controller
            try:
                user = self._cmd("/user", "activeUser")
            except SimpleXError:
                # Create a profile only if the existing DB contains no users.
                users = self._cmd("/users")
                if users.get("users"):
                    raise SimpleXError("Existing SimpleX profile is not active.")
                profile = json.dumps({"profile": {"displayName": name, "fullName": ""}, "sameServers": True, "pastTimestamp": False}, ensure_ascii=False)
                user = self._cmd("/_create user " + profile, "activeUser")
            self.user_id = int(user["user"]["userId"])
            self.name = user["user"].get("localDisplayName", name)
            self._cmd("/_start")
            self._stop.clear()
            self._thread = threading.Thread(target=self._receive, daemon=True)
            self._thread.start()
            return {"connected": True, "handle": str(self.user_id)}
        except Exception:
            self.close()
            return {"connected": False, "detail": "SimpleX core or its encrypted profile could not start."}

    def _cmd(self, command, expect=None, timeout=None):
        if not self._ctrl or not self._lib:
            raise SimpleXError("SimpleX is not connected.")
        with self._lock:
            raw = json.loads(_take(self._lib.chat_send_cmd(self._ctrl, command.encode())))
        response = raw.get("result")
        if not isinstance(response, dict):
            error = raw.get("error") or {}
            kind = (error.get("errorType") or error.get("agentError") or {}).get("type", error.get("type", "unknown"))
            raise SimpleXError("SimpleX rejected the operation (" + str(kind) + ").")
        if expect and response.get("type") != expect:
            raise SimpleXError("Unexpected SimpleX response: " + str(response.get("type")))
        return response

    def _receive(self):
        lib, controller = self._lib, self._ctrl
        if lib is None or controller is None:
            return
        while not self._stop.is_set():
            try:
                raw = _take(lib.chat_recv_msg_wait(controller, 500000))
                if not raw:
                    continue
                event = json.loads(raw).get("result")
                if isinstance(event, dict):
                    with self._event_lock:
                        self._events.append(event)
            except Exception:
                return

    def status(self):
        return {"connected": bool(self._ctrl and self.user_id and self._thread and self._thread.is_alive()),
                "name": self.name, "handle": str(self.user_id or ""), "version": "SimpleX Core FFI"}

    def address(self):
        try:
            result = self._cmd("/_show_address %d" % self.user_id)
        except SimpleXError:
            result = self._cmd("/_address %d" % self.user_id)
        contact = result.get("connLinkContact") or result.get("contactLink", {}).get("connLinkContact") or {}
        link = contact.get("connShortLink") or contact.get("connFullLink")
        if not isinstance(link, str) or not ("/a#" in link or link.startswith("simplex:/contact#/?")):
            raise SimpleXError("SimpleX returned no reusable public address.")
        self._cmd('/_address_settings %d %s' % (self.user_id, json.dumps({"businessAddress": False, "autoAccept": {"acceptIncognito": False}})), "userContactLinkUpdated")
        return link

    def contacts(self):
        if self.user_id is None:
            return []
        contacts = self._cmd("/_contacts %d" % self.user_id).get("contacts", [])
        return [{"conversationId": str(c["contactId"]), "handle": str(c["contactId"]),
                 "name": c.get("localDisplayName") or c.get("profile", {}).get("displayName", "Private contact"),
                 "connected": (c.get("activeConn") or {}).get("connStatus", {}).get("type") in ("ready", "sndReady")}
                for c in contacts]

    def open(self, handle):
        try:
            if isinstance(handle, str) and handle.isdecimal():
                cid = _cid(handle)
                if any(c["conversationId"] == cid for c in self.contacts()):
                    return {"conversationId": cid}
                raise SimpleXError("Unknown local contact.")
            if not isinstance(handle, str) or any(c.isspace() for c in handle):
                raise SimpleXError("Invalid contact address.")
            response = self._cmd("/connect " + handle)
            contact_id = response.get("contact", {}).get("contactId")
            connection_id = response.get("connection", {}).get("pccConnId")
            if contact_id is None and connection_id is None:
                raise SimpleXError("Provider returned no exact contact correlation.")
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                contacts = self._cmd("/_contacts %d" % self.user_id).get("contacts", [])
                for c in contacts:
                    active = c.get("activeConn") or {}
                    matches = str(c.get("contactId")) == str(contact_id) if contact_id is not None else str(active.get("connId")) == str(connection_id)
                    if matches and active.get("connStatus", {}).get("type") in ("ready", "sndReady"):
                        return {"conversationId": str(c["contactId"])}
                time.sleep(.25)
            raise SimpleXError("Contact connection timed out.")
        except Exception:
            return {"error": "SimpleX contact could not connect. Confirm the address and network."}

    def send(self, conversation_id, text):
        try:
            body = json.dumps([{"msgContent": {"type": "text", "text": text}}], ensure_ascii=False)
            response = self._cmd("/_send @%s live=off json %s" % (_cid(conversation_id), body), "newChatItems")
            return {"ok": True, "messageId": str(response["chatItems"][0]["chatItem"]["meta"]["itemId"])}
        except Exception:
            return {"ok": False, "error": "SimpleX did not confirm this send. Check history before retrying."}

    def history(self, conversation_id, limit=200):
        limit = min(1000, max(1, int(limit)))
        response = self._cmd("/_get chat @%s count=%d" % (_cid(conversation_id), limit), "apiChat")
        return [row for item in response["chat"]["chatItems"] if (row := _item(item)) is not None]

    def poll(self):
        with self._event_lock:
            events, self._events = self._events, []
        messages = []
        for event in events:
            if event.get("type") != "newChatItems":
                continue
            for value in event.get("chatItems", []):
                info = value.get("chatInfo", {})
                row = _item(value.get("chatItem", {}))
                if info.get("type") != "direct" or row is None or row["outgoing"]:
                    continue
                cid = str(info["contact"]["contactId"])
                messages.append({"conversationId": cid, "providerMessageId": row["id"],
                                 "fromHandle": cid, "text": row["text"], "timestamp": row["timestamp"]})
        return messages

    def close(self):
        self._stop.set()
        if self._thread and self._thread is not threading.current_thread():
            self._thread.join(2)
        if self._ctrl and self._lib:
            try:
                self._cmd("/_stop")
                _take(self._lib.chat_close_store(self._ctrl))
            except Exception:
                pass
        self._ctrl = None
        self._thread = None
        self.user_id = None
