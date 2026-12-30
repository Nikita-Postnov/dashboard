"""Local Telegram RPC, using the existing authorized Telethon client."""
import asyncio
import base64
import io
import errno
import fcntl
import logging
import socket
import json
import os
import sqlite3
import stat
import subprocess
import secrets
import time
from contextlib import asynccontextmanager, AsyncExitStack
from pathlib import Path

DIRECTORY = Path("/var/lib/npcore/telegram-chats")
MAX_FILE = 8 * 1024 * 1024
MAX_PREVIEW = 2 * 1024 * 1024
MAX_AVATAR = 256 * 1024
MAX_REQUEST = 12 * 1024 * 1024
MAX_RESPONSE = 12 * 1024 * 1024


def capture_trim(value, kind):
    if kind not in ("audio", "video") or type(value) is not dict or set(value) != {"start_ms", "end_ms"}:
        raise ValueError("Invalid recording interval")
    start, end = value["start_ms"], value["end_ms"]
    limit = 121000 if kind == "audio" else 46000
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= limit or end-start < 500:
        raise ValueError("Invalid recording interval")
    return start, end


def normalize_capture(raw, name, kind, trim=None):
    """Bounded local conversion of browser media; no persistent files or network inputs."""
    if kind not in ("audio", "video"):
        raise ValueError()
    ext = name.rsplit(".", 1)[-1].lower()
    if ext not in (("ogg", "webm", "m4a") if kind == "audio" else ("webm", "mp4")):
        raise ValueError()
    if ext == "ogg":
        if not raw.startswith(b"OggS") or b"OpusHead" not in raw[:256]:
            raise ValueError()
        demux = "ogg"
    elif ext == "webm":
        if not raw.startswith(bytes.fromhex("1a45dfa3")):
            raise ValueError()
        demux = "matroska"
    else:
        if len(raw)<12 or raw[4:8]!=b"ftyp":
            raise ValueError()
        demux = "mov"
    if not 0 < len(raw) <= MAX_FILE:
        raise ValueError()
    interval = capture_trim(trim, kind) if trim is not None else None
    limit = (interval[1]-interval[0])/1000 if interval else (120 if kind=="audio" else 45)
    fd = os.memfd_create("npcore-capture", os.MFD_CLOEXEC)
    source_fd = None
    try:
        source = ["-protocol_whitelist", "pipe", "-threads", "1", "-f", demux, "-i", "pipe:0"]
        if demux == "mov":
            source_fd = os.memfd_create("npcore-capture-source", os.MFD_CLOEXEC)
            with os.fdopen(os.dup(source_fd), "wb") as stream:
                stream.write(raw)
            os.lseek(source_fd, 0, os.SEEK_SET)
            source = ["-protocol_whitelist", "file", "-threads", "1", "-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0", "-i", "/proc/self/fd/"+str(source_fd)]
        args = ["/usr/bin/ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *source,
                "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn", "-filter_threads", "1",
                "-map", "0:a:0"]
        if interval:
            args += ["-ss", f"{interval[0]/1000:.3f}"]
        if kind == "audio":
            args += ["-vn", "-t", str(limit), "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "48k", "-f", "ogg"]
        else:
            args += ["-map", "0:v:0", "-t", str(limit), "-vf", "crop=min(iw\\,ih):min(iw\\,ih),scale=384:384,setsar=1,fps=20",
                     "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                     "-b:v", "550k", "-maxrate", "650k", "-bufsize", "1300k",
                     "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-movflags", "+faststart", "-f", "mp4"]
        args += ["-fs", str(MAX_FILE), "/proc/self/fd/"+str(fd)]
        subprocess.run(args, input=raw if source_fd is None else b"", stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       pass_fds=(fd,) if source_fd is None else (fd, source_fd), timeout=25, check=True)
        size = os.fstat(fd).st_size
        if not 0 < size < MAX_FILE:
            raise ValueError()
        os.lseek(fd,0,os.SEEK_SET)
        with os.fdopen(os.dup(fd),"rb") as f:
            data=f.read(MAX_FILE+1)
        probe=subprocess.run(["/usr/bin/ffprobe","-v","error","-protocol_whitelist","file",
                              "-show_entries","format=duration:stream=codec_type,codec_name,width,height",
                              "-of","json","/proc/self/fd/"+str(fd)], pass_fds=(fd,), stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, timeout=5, check=True)
        info=json.loads(probe.stdout)
        duration=float(info["format"]["duration"])
        if not 0 < duration <= (121 if kind=="audio" else 46):
            raise ValueError()
        if interval and not max(0.01, limit-0.25) <= duration <= limit+0.25:
            raise ValueError("Recording interval outside source")
        streams=info["streams"]
        if kind=="audio":
            if len(streams)!=1 or streams[0]["codec_name"]!="opus" or not data.startswith(b"OggS"):
                raise ValueError()
        elif not any(s.get("codec_name")=="h264" and s.get("width")==s.get("height")==384 for s in streams) or not any(s.get("codec_name")=="aac" for s in streams):
            raise ValueError()
        return data, max(1, int(duration+0.5))
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        raise ValueError("Recording conversion failed") from None
    finally:
        if source_fd is not None:
            os.close(source_fd)
        os.close(fd)


class Denied(Exception):
    pass


class Uncertain(Exception):
    pass


def private_dir(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    st = directory.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
        raise Denied()


def selected(directory, owner, peer):
    path = directory / "selected.sqlite3"
    try:
        st = path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            return False
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)
        try:
            return conn.execute("SELECT 1 FROM selected WHERE owner=? AND peer=?",
                                (str(owner), peer)).fetchone() is not None
        finally:
            conn.close()
    except (OSError, sqlite3.Error):
        return False


def selected_peers(directory, owner):
    path = directory / "selected.sqlite3"
    try:
        st = path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            return set()
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)
        try:
            return {str(row[0]) for row in conn.execute(
                "SELECT peer FROM selected WHERE owner=?", (str(owner),))}
        finally:
            conn.close()
    except (OSError, sqlite3.Error):
        return set()


def read_locked(directory, owner):
    path = directory / "selected.sqlite3"
    try:
        st = path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise Denied()
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)
        try:
            if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='privacy'").fetchone():
                return False
            row = conn.execute("SELECT read_lock FROM privacy WHERE owner=?", (str(owner),)).fetchone()
            return bool(row and row[0])
        finally:
            conn.close()
    except (OSError, sqlite3.Error):
        raise Denied() from None


def outgoing_record(directory, owner, token, op, peer, destination, finish=False):
    private_dir(directory)
    path = directory / "outgoing.sqlite3"
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise Denied()
    finally:
        os.close(fd)
    conn = sqlite3.connect(path, timeout=3)
    try:
        with conn:
            conn.execute("CREATE TABLE IF NOT EXISTS operations (owner TEXT NOT NULL, token TEXT NOT NULL, op TEXT NOT NULL, peer TEXT NOT NULL, dest TEXT NOT NULL, done INTEGER NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(owner,token))")
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT op,peer,dest,done FROM operations WHERE owner=? AND token=?", (str(owner),token)).fetchone()
            if row:
                if tuple(row[:3]) != (op,peer,destination):
                    raise ValueError()
                if finish:
                    conn.execute("UPDATE operations SET done=1 WHERE owner=? AND token=?", (str(owner),token))
                    return True
                if row[3]:
                    return True
                raise Uncertain()
            if finish:
                raise Uncertain()
            now = int(time.time())
            conn.execute("DELETE FROM operations WHERE created < ?", (now - 7*86400,))
            if conn.execute("SELECT count(*) FROM operations").fetchone()[0] >= 10000:
                raise Uncertain()
            conn.execute("INSERT INTO operations VALUES(?,?,?,?,?,0,?)", (str(owner),token,op,peer,destination,now))
            return False
    finally:
        conn.close()


def number(value, lower, upper):
    if type(value) is not int or not lower <= value <= upper:
        raise ValueError()
    return value


class BoundedMedia(io.BytesIO):
    def __init__(self, limit=MAX_FILE):
        super().__init__()
        self.limit = limit

    def write(self, data):
        if self.tell() + len(data) > self.limit:
            raise ValueError("Attachment too large")
        return super().write(data)


def attachment(m):
    f = getattr(m, "file", None)
    if f is None and not getattr(m, "photo", None):
        return None
    mime = getattr(f, "mime_type", None)
    if type(mime) is not str or not mime.strip():
        mime = "image/jpeg" if getattr(m, "photo", None) else "application/octet-stream"
    name = getattr(f, "name", None)
    ext = getattr(f, "ext", None)
    if not name:
        suffix = ext if type(ext) is str and ext in (".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp4", ".ogg", ".mp3", ".wav", ".webm", ".m4a", ".pdf") else ""
        if not suffix and mime == "image/jpeg":
            suffix = ".jpg"
        name = "telegram-" + str(m.id) + suffix
    name = str(name).replace(chr(92), "/").split("/")[-1]
    name = "".join(c for c in name if ord(c) >= 32 and c != ":")[:160]
    if name in ("", ".", ".."):
        name = "telegram-" + str(m.id)
    size = getattr(f, "size", None)
    return {"name": name, "size": size if type(size) is int and size > 0 else None,
            "mime": mime[:128]}


def sender_name(m):
    sender = getattr(m, "sender", None)
    if sender is None:
        return None
    title = getattr(sender, "title", None)
    if not title:
        title = " ".join(str(x) for x in (getattr(sender, "first_name", None),
                                           getattr(sender, "last_name", None)) if x)
    return (title or getattr(sender, "username", None) or "")[:160] or None


def short_message(m):
    a = attachment(m)
    text = (getattr(m, "message", None) or "").strip()
    if not text and a:
        mime = a["mime"].lower()
        text = ("Фото" if mime.startswith("image/") else
                "Видео" if mime.startswith("video/") else
                "Аудио" if mime.startswith("audio/") else a["name"])
    return text[:240] or ("Вложение" if getattr(m, "media", None) else "Сообщение")


def quote(m):
    return {"id": m.id, "text": short_message(m), "out": bool(m.out),
            "sender_name": sender_name(m)}


def formats(m):
    kinds = {"MessageEntityBold": "bold", "MessageEntityItalic": "italic", "MessageEntityCode": "code", "MessageEntityPre": "pre", "MessageEntityStrike": "strike", "MessageEntityUnderline": "underline"}
    return [{"kind": kinds[type(e).__name__], "offset": e.offset, "length": e.length}
            for e in (getattr(m, "entities", None) or []) if type(e).__name__ in kinds][:100]


def message(m):
    a = attachment(m)
    group = getattr(m, "grouped_id", None)
    return {"id": m.id, "text": (m.message or "")[:16384],
            "date": m.date.isoformat() if m.date else None,
            "out": bool(m.out), "sender_id": str(m.sender_id) if m.sender_id else None,
            "reply_to": m.reply_to_msg_id,
            "sender_name": sender_name(m),
            "reply_external": getattr(getattr(m, "reply_to", None), "reply_to_peer_id", None) is not None,
            "forwarded": bool(getattr(m, "fwd_from", None)),
            "edited": bool(getattr(m, "edit_date", None)),
            "pinned": bool(getattr(m, "pinned", False)), "formats": formats(m),
            "reactions": [{"emoji": r.reaction.emoticon, "count": r.count, "chosen": getattr(r, "chosen_order", None) is not None}
                          for r in (getattr(getattr(m, "reactions", None), "results", None) or [])
                          if isinstance(getattr(getattr(r, "reaction", None), "emoticon", None), str)][:20],
            "media": bool(m.media), "voice": bool(getattr(m, "voice", None)),
            "file_name": a["name"] if a else None,
            "file_size": a["size"] if a else None,
            "attachment": a, "group_id": str(group) if type(group) is int else None}


def forum_message_topic(m):
    header = getattr(m, "reply_to", None)
    if type(getattr(m, "action", None)).__name__ == "MessageActionTopicCreate":
        return m.id
    if getattr(header, "forum_topic", False):
        value = getattr(header, "reply_to_top_id", None)
        if not value and not getattr(header, "reply_to_peer_id", None):
            value = getattr(header, "reply_to_msg_id", None)
        return value if type(value) is int and value > 0 else None
    return 1


def forum_request(functions, name, entity, **args):
    cls = getattr(functions.messages, name, None)
    if cls is not None:
        return cls(peer=entity, **args)
    return getattr(functions.channels, name)(channel=entity, **args)


def forum_row(t, messages=(), peer=None):
    until = getattr(getattr(t, "notify_settings", None), "mute_until", None)
    muted = (until.timestamp() if hasattr(until, "timestamp") else until or 0) > time.time()
    unread = getattr(t, "unread_count", None)
    unread = unread if type(unread) is int and unread >= 0 else None
    row = {"id": t.id, "title": str(t.title or "")[:256],
           "unread": unread, "last_id": t.top_message,
           "closed": bool(t.closed), "hidden": bool(t.hidden),
           "pinned": bool(t.pinned), "my": bool(t.my), "muted": muted}
    # A short/inconsistent topic response must not invent a numeric unread count.
    # An incoming top message above the topic's own read watermark proves that
    # at least one message is unread even if Telegram returns a zero counter.
    watermark = getattr(t, "read_inbox_max_id", None)
    if unread in (0, None) and type(watermark) is int and 0 <= watermark < t.top_message:
        row["unread_unknown"] = any(
            getattr(m, "id", None) == t.top_message and str(getattr(m, "chat_id", "")) == peer
            and not getattr(m, "out", True) and forum_message_topic(m) == t.id
            for m in messages)
    return row


def forum_page_cursor(result, topics, offset):
    if not topics:
        return None
    count = getattr(result, "count", None)
    if len(result.topics) < 50 and (type(count) is not int or count <= len(topics)):
        return None
    last = topics[-1]
    dates = {m.id: m.date for m in result.messages if getattr(m, "date", None)}
    value = last.date if getattr(result, "order_by_create_date", False) else dates.get(last.top_message)
    if value is None:
        return None
    stamp = int(value.timestamp()) if hasattr(value, "timestamp") else int(value)
    cursor = {"date": stamp, "message": last.top_message, "topic": last.id}
    return cursor if cursor != offset else None


def user_presence(entity, peer):
    """Expose only Telegram's account-visible status for the selected private peer."""
    if not isinstance(peer, str) or not peer.isdigit() or entity is None:
        return None
    if str(getattr(entity, "id", "")) != peer or getattr(entity, "bot", False) or getattr(entity, "deleted", False):
        return None
    status = getattr(entity, "status", None)
    kind = type(status).__name__
    if kind in ("UserStatusOnline", "UserStatusOffline"):
        value = getattr(status, "expires" if kind == "UserStatusOnline" else "was_online", None)
        try:
            if value.tzinfo is None:
                return None
            stamp = int(value.timestamp())
        except (AttributeError, ValueError, OverflowError, OSError):
            return None
        if not 0 < stamp <= 4102444800:
            return None
        if kind == "UserStatusOnline":
            return {"kind": "online", "expires_at": stamp} if stamp > time.time() else {"kind": "unknown"}
        return {"kind": "offline", "last_seen": stamp} if stamp <= time.time() else {"kind": "unknown"}
    approx = {"UserStatusRecently": "recently", "UserStatusLastWeek": "last_week",
              "UserStatusLastMonth": "last_month", "UserStatusEmpty": "unknown"}
    return {"kind": approx.get(kind, "unknown")} if status is not None else None


class Bridge:
    def __init__(self, client, directory=DIRECTORY):
        self.client = client
        self.directory = Path(directory)
        self.lock = asyncio.Lock()
        self.revision = secrets.token_hex(16)
        self.changed = asyncio.Event()
        self.watchers = 0
        self.transcripts = {}
        self.incoming_activity = {}
        self.verified_owner = None
        self.searching = False
        self.transcribing = False

    def invalidate(self):
        previous = self.changed
        self.changed = asyncio.Event()
        self.revision = secrets.token_hex(16)
        previous.set()

    async def on_update(self, update):
        if type(update).__name__ == "UpdateUserTyping":
            try:
                owner = self.verified_owner
                uid = getattr(update, "user_id", None)
                if type(owner) is not int or type(uid) is not int or uid <= 0 or uid == owner:
                    return
                key = (owner, str(uid))
                if not selected(self.directory, owner, key[1]):
                    self.incoming_activity.pop(key, None)
                    return
                action = type(getattr(update, "action", None)).__name__
                kind = {"SendMessageTypingAction": "typing", "SendMessageRecordAudioAction": "recording_audio",
                        "SendMessageRecordRoundAction": "recording_video", "SendMessageRecordVideoAction": "recording_video"}.get(action)
                now = time.monotonic()
                self.incoming_activity = {k: v for k, v in self.incoming_activity.items() if v[1] > now}
                if kind:
                    value = (kind, now + 6)
                    self.incoming_activity[key] = value
                    def expire():
                        if self.incoming_activity.get(key) == value:
                            self.incoming_activity.pop(key, None)
                    asyncio.get_running_loop().call_later(6, expire)
                else:
                    self.incoming_activity.pop(key, None)
            except Exception:
                pass
            return
        if type(update).__name__ == "UpdateTranscribedAudio":
            try:
                from telethon.utils import get_peer_id
                me = await self.client.get_me()
                if not me or me.bot:
                    return
                key = (me.id, str(get_peer_id(update.peer)), update.msg_id)
                if not selected(self.directory, me.id, key[1]):
                    self.transcripts.pop(key, None)
                    return
                current = self.transcripts.get(key)
                if current and current[0] > time.monotonic() and current[1] == update.transcription_id:
                    self.transcripts[key] = (current[0], current[1], str(update.text or "")[:16384], bool(update.pending))
            except Exception:
                pass
            return
        if type(update).__name__ in {
            'UpdateNewMessage', 'UpdateNewChannelMessage', 'UpdateEditMessage',
            'UpdateEditChannelMessage', 'UpdateDeleteMessages', 'UpdateDeleteChannelMessages',
            'UpdateReadHistoryInbox', 'UpdateReadHistoryOutbox', 'UpdateReadChannelInbox',
            'UpdateReadChannelOutbox', 'UpdateMessageReactions', 'UpdatePinnedMessages',
            'UpdatePinnedChannelMessages', 'UpdateShortMessage', 'UpdateShortChatMessage',
            'UpdateNewScheduledMessage', 'UpdateDeleteScheduledMessages', 'UpdateUserName',
            'UpdateUserPhoto', 'UpdateDialogPinned', 'UpdatePinnedDialogs', 'UpdateFolderPeers', 'UpdateDialogUnreadMark'
        }:
            self.invalidate()

    async def watch(self, req):
        if set(req) != {'owner', 'op', 'since'}:
            raise ValueError()
        owner, since = req['owner'], req['since']
        if since is not None and (type(since) is not str or len(since) != 32 or any(ch not in '0123456789abcdef' for ch in since)):
            raise ValueError()
        if type(owner) is not int or owner <= 0:
            raise Denied()
        me = await self.client.get_me()
        if not me or me.id != owner or me.bot:
            raise Denied()
        if since == self.revision:
            if self.watchers >= 4:
                raise ValueError()
            self.watchers += 1
            try:
                event = self.changed
                try:
                    await asyncio.wait_for(event.wait(), timeout=20)
                except asyncio.TimeoutError:
                    pass
            finally:
                self.watchers -= 1
        me = await self.client.get_me()
        if not me or me.id != owner or me.bot:
            raise Denied()
        return {'revision': self.revision}

    async def outgoing(self, req, invoke):
        token = req.get("request_id")
        if token is None:
            return False, await invoke()
        if type(token) is not str or len(token) != 32 or any(ch not in "0123456789abcdef" for ch in token):
            raise ValueError()
        key = (self.directory, req["owner"], token, req["op"], req["peer"], req.get("target_peer", ""))
        if outgoing_record(*key):
            return True, None
        try:
            result = await invoke()
            outgoing_record(*key, finish=True)
        except Exception:
            raise Uncertain() from None
        return False, result

    async def dispatch(self, req):
        if isinstance(req, dict) and req.get('op') == 'watch':
            return await self.watch(req)
        if isinstance(req, dict) and req.get('op') in ('search_selected', 'transcribe'):
            flag = 'searching' if req['op'] == 'search_selected' else 'transcribing'
            if getattr(self, flag):
                raise ValueError()
            setattr(self, flag, True)
            try:
                return await self._dispatch(req)
            finally:
                setattr(self, flag, False)
        async with self.lock:
            result = await self._dispatch(req)
            if req.get('op') == 'forum' and req.get('action') not in ('list', 'history', 'download', 'resolve'):
                self.invalidate()
            if req.get('op') in ('send', 'edit', 'read', 'mark_unread', 'delete', 'upload', 'album', 'react', 'pin', 'schedule', 'forward', 'forward_many'):
                self.invalidate()
            return result

    async def search_selected(self, owner, req):
        peers, query = req.get("peers"), req.get("query")
        if type(peers) is not list or not 1 <= len(peers) <= 5 or type(query) is not str or not 1 <= len(query.strip()) <= 256:
            raise ValueError()
        if any(type(p) is not str or not selected(self.directory, owner, p) for p in peers):
            raise Denied()
        wanted = set(peers)
        entities = {str(owner): "me"} if str(owner) in wanted else {}
        async for d in self.client.iter_dialogs(limit=500, ignore_migrated=True):
            ident = str(d.id)
            if ident in wanted and ident not in entities:
                entities[ident] = d.input_entity
            if len(entities) == len(wanted):
                break
        matches, failed, capped = [], [], []
        for peer in dict.fromkeys(peers):
            if peer not in entities or not selected(self.directory, owner, peer):
                failed.append(peer)
                continue
            try:
                rows = await asyncio.wait_for(self.client.get_messages(entities[peer], limit=11, search=query.strip()), timeout=6)
            except Exception:
                failed.append(peer)
                continue
            if not selected(self.directory, owner, peer):
                failed.append(peer)
                continue
            current = [m for m in rows if m and str(m.chat_id) == peer]
            if len(current) > 10:
                capped.append(peer)
            matches.extend({"peer_id": peer, "id": m.id, "text": short_message(m),
                            "date": m.date.isoformat() if m.date else None} for m in current[:10])
        return {"matches": [m for m in matches if selected(self.directory, owner, m["peer_id"])],
                "failed": failed, "capped": capped}

    async def transcribe_voice(self, owner, peer, entity, req):
        if req.get("confirm") is not True:
            raise ValueError()
        mid = number(req.get("message_id"), 1, 2147483647)
        old = await self.client.get_messages(entity, ids=mid)
        if not old or str(old.chat_id) != peer or not selected(self.directory, owner, peer):
            raise Denied()
        if not getattr(old, "voice", None):
            raise ValueError()
        now = time.monotonic()
        for key in list(self.transcripts):
            if self.transcripts[key][0] <= now:
                self.transcripts.pop(key, None)
        key = (owner, peer, mid)
        entry = self.transcripts.get(key)
        if entry:
            return {"text": entry[2], "pending": entry[3]}
        if len(self.transcripts) >= 32:
            raise ValueError()
        from telethon import functions
        result = await asyncio.wait_for(self.client(functions.messages.TranscribeAudioRequest(peer=entity, msg_id=mid)), timeout=20)
        if not selected(self.directory, owner, peer):
            raise Denied()
        text = str(result.text or "")[:16384]
        pending = bool(result.pending)
        expires = time.monotonic() + 180
        self.transcripts[key] = (expires, result.transcription_id, text, pending)
        def expire():
            value = self.transcripts.get(key)
            if value and value[0] == expires:
                self.transcripts.pop(key, None)
        asyncio.get_running_loop().call_later(180, expire)
        return {"text": text, "pending": pending}

    async def forum_command(self, owner, peer, entity, profile, req, dialog=None):
        from telethon import functions, types
        action = req.get("action")
        fields = {
            "list": {"query", "cursor"}, "history": {"topic_id", "offset", "query"},
            "resolve": {"topic_id", "message_id"}, "read_all": {"confirm"},
            "send": {"topic_id", "text", "reply_to", "request_id"},
            "upload": {"topic_id", "name", "base64", "text", "request_id", "capture"},
            "download": {"topic_id", "message_id"}, "read": {"topic_id", "message_id", "confirm"},
            "react": {"topic_id", "message_id", "emoji"}, "pin_message": {"topic_id", "message_id", "enabled", "confirm"},
            "create": {"title", "confirm"}, "rename": {"topic_id", "title", "confirm"},
            "close": {"topic_id", "enabled", "confirm"}, "pin": {"topic_id", "enabled", "confirm"},
            "mute": {"topic_id", "enabled", "confirm"},
        }
        if type(action) is not str or action not in fields or set(req) - {"owner", "op", "peer", "action"} - fields[action]:
            raise ValueError()
        def check():
            if not selected(self.directory, owner, peer):
                raise Denied()
        rights = getattr(profile, "admin_rights", None)
        manager = bool(getattr(profile, "creator", False) or getattr(rights, "manage_topics", False))
        async def page(offset, query=""):
            result = await self.client(forum_request(functions, "GetForumTopicsRequest", entity,
                offset_date=offset["date"], offset_id=offset["message"], offset_topic=offset["topic"],
                limit=50, q=query or None))
            check()
            topics = [t for t in result.topics if isinstance(t, types.ForumTopic)]
            return result, topics, forum_page_cursor(result, topics, offset)

        group_unread = getattr(dialog, "unread_count", None)
        group_unread = group_unread if type(group_unread) is int and group_unread >= 0 else None
        if action == "list":
            offset = req.get("cursor")
            query = req.get("query", "")
            if type(query) is not str or len(query) > 256:
                raise ValueError()
            if offset is None:
                offset = {"date": 0, "message": 0, "topic": 0}
            if type(offset) is not dict or set(offset) != {"date", "message", "topic"}:
                raise ValueError()
            for value in offset.values():
                number(value, 0, 2147483647)
            result, topics, cursor = await page(offset, query)
            messages = list(result.messages)
            # If the aggregate and the initial topic counters disagree, ask
            # Telegram for complete current states rather than trusting a
            # potentially short/stale topic listing.
            if topics and (any(getattr(t, "short", False) for t in topics) or
                           (group_unread and not query and not cursor and
                            sum(max(0, getattr(t, "unread_count", 0) or 0) for t in topics) < group_unread)):
                try:
                    fresh = await self.client(forum_request(functions, "GetForumTopicsByIDRequest", entity,
                        topics=[t.id for t in topics]))
                    check()
                    by_id = {t.id: t for t in fresh.topics if isinstance(t, types.ForumTopic)}
                    topics = [by_id.get(t.id, t) for t in topics]
                    messages.extend(getattr(fresh, "messages", []) or [])
                except Denied:
                    raise
                except Exception:
                    # Keep the original result, explicitly reporting any discrepancy.
                    check()
            rows = [forum_row(t, messages if group_unread else (), peer) for t in topics]
            state = getattr(dialog, "dialog", None)
            watermark = getattr(state, "read_inbox_max_id", None)
            # In Telegram's "view as messages" mode, the dialog's read watermark
            # can be newer/different from topic counters. Reconcile only an
            # exact, bounded set of known incoming message IDs with the dialog
            # count. No message content is returned by this fallback.
            if (getattr(state, "view_forum_as_messages", False) and
                    type(watermark) is int and watermark >= 0 and
                    group_unread and group_unread <= 100 and not query and not cursor and
                    sum(r["unread"] or 0 for r in rows) < group_unread):
                try:
                    recent = await self.client.get_messages(entity, min_id=watermark, limit=201)
                    check()
                    grouped = {r["id"]: 0 for r in rows}
                    incoming = {m.id: m for m in recent if m and type(getattr(m, "id", None)) is int
                                and m.id > watermark and str(getattr(m, "chat_id", "")) == peer
                                and not getattr(m, "out", True)}
                    if len(recent) < 201 and len(incoming) == group_unread:
                        for m in incoming.values():
                            tid = forum_message_topic(m)
                            if tid not in grouped:
                                break
                            grouped[tid] += 1
                        else:
                            if all((r["unread"] or 0) <= grouped[r["id"]] for r in rows):
                                for r in rows:
                                    r["unread"] = grouped[r["id"]]
                                    r.pop("unread_unknown", None)
                except Denied:
                    raise
                except Exception:
                    check()
            return {"topics": rows, "cursor": cursor, "manage": manager, "group_unread": group_unread}
        if action == "read_all":
            if req.get("confirm") is not True:
                raise ValueError()
            def can_read():
                check()
                if read_locked(self.directory, owner):
                    raise Denied()
            can_read()
            # Collect a bounded snapshot before writing. Never mark another peer
            # or claim that a partially enumerated forum has been fully read.
            offset = {"date": 0, "message": 0, "topic": 0}
            targets = {}
            cursors = set()
            complete = False
            for _ in range(10):
                result, topics, cursor = await page(offset)
                for t in topics:
                    if type(t.id) is int and 0 < t.id <= 2147483647 and type(t.top_message) is int and 0 < t.top_message <= 2147483647:
                        targets[t.id] = t
                if cursor is None:
                    count = getattr(result, "count", None)
                    complete = (len(targets) >= count if type(count) is int else len(result.topics) < 50)
                    break
                key = tuple(cursor.values())
                if key in cursors:
                    break
                cursors.add(key)
                offset = cursor
            if not complete:
                return {"ok": False, "partial": True, "read_topics": 0, "reason": "topic_list_incomplete"}
            can_read()
            read_topics, failed = 0, 0
            # Use topic-specific read acknowledgements (including closed/hidden
            # topics) and then reset the group's ordinary history watermark.
            # Both operations are explicit and use the captured maximum IDs.
            deadline = time.monotonic() + 55
            for t in targets.values():
                watermark = getattr(t, "read_inbox_max_id", None)
                if getattr(t, "unread_count", 0) == 0 and type(watermark) is int and watermark >= t.top_message:
                    continue
                can_read()
                try:
                    timeout = min(8, deadline - time.monotonic())
                    if timeout <= 0:
                        failed += 1
                        break
                    done = await asyncio.wait_for(self.client(functions.messages.ReadDiscussionRequest(
                        peer=entity, msg_id=t.id, read_max_id=t.top_message)), timeout)
                    if done is True:
                        read_topics += 1
                    else:
                        failed += 1
                except Exception:
                    failed += 1
            top = max([getattr(getattr(dialog, "message", None), "id", 0) or 0] +
                      [t.top_message for t in targets.values()])
            history_ok = False
            if top > 0 and deadline > time.monotonic():
                can_read()
                try:
                    history_ok = await asyncio.wait_for(self.client(functions.channels.ReadHistoryRequest(
                        channel=entity, max_id=number(top, 1, 2147483647))), min(8, deadline-time.monotonic())) is True
                    if history_ok and getattr(getattr(dialog, "dialog", None), "unread_mark", False):
                        can_read()
                        history_ok = await self.client(functions.messages.MarkDialogUnreadRequest(
                            peer=types.InputDialogPeer(peer=entity), unread=False)) is True
                except Denied:
                    raise
                except Exception:
                    history_ok = False
            # Do not fake the badge as zero; the client refreshes server counts.
            return {"ok": history_ok and failed == 0, "partial": not history_ok or failed > 0,
                    "read_topics": read_topics, "failed_topics": failed}
        if action == "create":
            title = req.get("title")
            if req.get("confirm") is not True or type(title) is not str or not 1 <= len(title.strip()) <= 128:
                raise ValueError()
            check()
            await self.client(forum_request(functions, "CreateForumTopicRequest", entity,
                title=title.strip(), random_id=secrets.randbits(63)))
            return {"ok": True}
        topic = number(req.get("topic_id"), 1, 2147483647)
        result = await self.client(forum_request(functions, "GetForumTopicsByIDRequest", entity, topics=[topic]))
        row = next((t for t in result.topics if isinstance(t, types.ForumTopic) and t.id == topic), None)
        if row is None:
            raise Denied()
        check()
        def belongs(m):
            return bool(m and str(m.chat_id) == peer and forum_message_topic(m) == topic)
        async def exact(mid):
            number(mid, 1, 2147483647)
            m = await self.client.get_messages(entity, ids=mid)
            if not belongs(m):
                raise Denied()
            check()
            return m
        if action == "resolve":
            await exact(req.get("message_id"))
            return {"topic": forum_row(row), "manage": manager}
        if action == "history":
            offset = number(req.get("offset", 0), 0, 2147483647)
            query = req.get("query", "")
            if type(query) is not str or len(query) > 256:
                raise ValueError()
            if topic != 1 and not query:
                raw = await self.client.get_messages(entity, reply_to=topic, offset_id=offset, limit=30)
                rows = raw
            else:
                result = await self.client(functions.messages.SearchRequest(peer=entity, q=query,
                    filter=types.InputMessagesFilterEmpty(), min_date=0, max_date=0,
                    offset_id=offset, add_offset=0, limit=30, max_id=0, min_id=0, hash=0, top_msg_id=topic))
                raw = result.messages
                ids = [m.id for m in raw if type(getattr(m, "id", None)) is int and m.id > 0]
                rows = await self.client.get_messages(entity, ids=ids) if ids else []
            check()
            ids = [m.id for m in raw if type(getattr(m, "id", None)) is int and m.id > 0]
            cursor = min(ids) if len(raw) >= 30 and ids else 0
            if offset and cursor >= offset:
                cursor = 0
            return {"topic": forum_row(row), "messages": [message(m) for m in rows if belongs(m) and not getattr(m, "action", None)],
                    "next_offset": cursor}
        if action in ("send", "upload"):
            if row.closed or row.hidden:
                raise Denied()
            text = req.get("text", "")
            if type(text) is not str or len(text) > (4096 if action == "send" else 1024):
                raise ValueError()
            if action == "send":
                if not text.strip():
                    raise ValueError()
                reply = req.get("reply_to")
                if reply is not None:
                    await exact(reply)
                if topic != 1 and reply is not None and reply != topic:
                    invoke = lambda: self.client(functions.messages.SendMessageRequest(peer=entity, message=text,
                        random_id=secrets.randbits(63), reply_to=types.InputReplyToMessage(reply_to_msg_id=reply, top_msg_id=topic)))
                else:
                    invoke = lambda: self.client.send_message(entity, text, reply_to=reply or (topic if topic != 1 else None), parse_mode=None)
            else:
                name, encoded = req.get("name"), req.get("base64")
                if type(name) is not str or not 1 <= len(name) <= 160 or name in (".", "..") or any(ord(c) < 32 or c in "/\\:" for c in name):
                    raise ValueError()
                if type(encoded) is not str or len(encoded) > (MAX_FILE + 2) // 3 * 4:
                    raise ValueError()
                raw = base64.b64decode(encoded, validate=True)
                if not 0 < len(raw) <= MAX_FILE:
                    raise ValueError()
                capture = req.get("capture")
                extra = {}
                if capture is not None:
                    if capture not in ("audio", "video") or (capture == "video" and text.strip()):
                        raise ValueError()
                    raw, duration = await asyncio.to_thread(normalize_capture, raw, name, capture)
                    from telethon.tl.types import DocumentAttributeAudio, DocumentAttributeVideo
                    if capture == "audio":
                        name = "voice.ogg"
                        extra = {"voice_note": True, "attributes": [DocumentAttributeAudio(duration=duration, voice=True)], "mime_type": "audio/ogg"}
                    else:
                        name = "video.mp4"
                        extra = {"video_note": True, "supports_streaming": True, "mime_type": "video/mp4",
                                 "attributes": [DocumentAttributeVideo(duration=duration, w=384, h=384, round_message=True, supports_streaming=True)]}
                    me = await self.client.get_me()
                    if not me or me.id != owner or me.bot:
                        raise Denied()
                    refreshed = await self.client(forum_request(functions, "GetForumTopicsByIDRequest", entity, topics=[topic]))
                    if not any(isinstance(t, types.ForumTopic) and t.id == topic and not t.closed and not t.hidden for t in refreshed.topics):
                        raise Denied()
                stream = io.BytesIO(raw)
                stream.name = name
                invoke = lambda: self.client.send_file(entity, stream, caption=text, reply_to=topic if topic != 1 else None, parse_mode=None, **extra)
            if type(req.get("request_id")) is not str:
                raise ValueError()
            check()
            replay, _ = await self.outgoing({**req, "op": "forum_" + action, "target_peer": str(topic)}, invoke)
            return {"ok": True, "deduplicated": replay}
        if action == "download":
            m = await exact(req.get("message_id"))
            info = attachment(m)
            if info is None or (info["size"] is not None and info["size"] > MAX_FILE):
                raise ValueError()
            buffer = BoundedMedia()
            result = await self.client.download_media(m, file=buffer)
            check()
            if result is None or not 0 < buffer.tell() <= MAX_FILE:
                raise ValueError()
            if getattr(m, "document", None) and info["size"] is not None and buffer.tell() != info["size"]:
                raise ValueError()
            return {**info, "base64": base64.b64encode(buffer.getvalue()).decode("ascii")}
        if action == "read":
            if req.get("confirm") is not True:
                raise ValueError()
            m = await exact(req.get("message_id"))
            if read_locked(self.directory, owner):
                raise Denied()
            result = await self.client(functions.messages.ReadDiscussionRequest(peer=entity, msg_id=topic, read_max_id=m.id))
            if result is not True:
                raise Uncertain()
        elif action == "react":
            m = await exact(req.get("message_id"))
            emoji = req.get("emoji")
            if emoji not in ("", "👍", "❤️", "😂", "🔥", "👎"):
                raise ValueError()
            await self.client(functions.messages.SendReactionRequest(peer=entity, msg_id=m.id,
                reaction=[types.ReactionEmoji(emoticon=emoji)] if emoji else []))
        elif action == "pin_message":
            if req.get("confirm") is not True or type(req.get("enabled")) is not bool:
                raise ValueError()
            m = await exact(req.get("message_id"))
            if req["enabled"]:
                await self.client.pin_message(entity, m.id, notify=False)
            else:
                await self.client.unpin_message(entity, m.id)
        elif action in ("rename", "close", "pin", "mute"):
            if req.get("confirm") is not True:
                raise ValueError()
            if action in ("rename", "close"):
                if not manager and not row.my:
                    raise Denied()
                args = {"topic_id": topic}
                if action == "rename":
                    title = req.get("title")
                    if type(title) is not str or not 1 <= len(title.strip()) <= 128:
                        raise ValueError()
                    args["title"] = title.strip()
                else:
                    if type(req.get("enabled")) is not bool:
                        raise ValueError()
                    args["closed"] = req["enabled"]
                await self.client(forum_request(functions, "EditForumTopicRequest", entity, **args))
            else:
                if type(req.get("enabled")) is not bool:
                    raise ValueError()
                if action == "pin":
                    await self.client(forum_request(functions, "UpdatePinnedForumTopicRequest", entity,
                        topic_id=topic, pinned=req["enabled"]))
                else:
                    result = await self.client(functions.account.UpdateNotifySettingsRequest(
                        peer=types.InputNotifyForumTopic(peer=entity, top_msg_id=topic),
                        settings=types.InputPeerNotifySettings(mute_until=2147483647 if req["enabled"] else 0)))
                    if result is not True:
                        raise Uncertain()
        else:
            raise ValueError()
        return {"ok": True}

    async def _dispatch(self, req):
        if not isinstance(req, dict):
            raise ValueError()
        owner = req.get("owner")
        me = await self.client.get_me()
        if type(owner) is not int or owner <= 0 or not me or me.id != owner or me.bot:
            raise Denied()
        if self.verified_owner != owner:
            self.incoming_activity.clear()
            self.verified_owner = owner
        op = req.get("op")
        if op == "identity":
            return {"owner": owner}
        if op == "set_offline":
            if set(req) != {"owner", "op", "confirm"} or req.get("confirm") is not True:
                raise ValueError()
            from telethon import functions
            result = await asyncio.wait_for(
                self.client(functions.account.UpdateStatusRequest(offline=True)), timeout=15
            )
            if result is not True:
                raise Uncertain()
            return {"owner": owner, "ok": True}
        if op == "search_selected":
            return await self.search_selected(owner, req)
        if op not in ("catalog", "history", "search", "transcribe", "send", "edit", "read", "delete", "upload", "download", "preview", "forward", "avatar", "react", "pin", "first_unread", "schedule", "album", "forward_many", "mark_unread", "pinned_messages", "peer_profile", "activity", "forum"):
            raise ValueError()
        peer = req.get("peer")
        if op != "catalog":
            if type(peer) is not str or len(peer) > 20 or not selected(self.directory, owner, peer):
                raise Denied()
        if op == "activity":
            if peer == str(owner) or not peer.isdigit():
                return {"activity": None}
            value = self.incoming_activity.get((owner, peer))
            remaining = value[1] - time.monotonic() if value else 0
            return {"activity": {"kind": value[0], "ttl_ms": int(remaining * 1000)} if remaining > 0 else None}
        dialogs = []
        chosen = selected_peers(self.directory, owner) if op == "catalog" else set()
        self_peer = str(owner)
        entity = None
        profile_entity = None
        dialog_state = None
        forum_dialog = None
        async for d in self.client.iter_dialogs(limit=500, ignore_migrated=True):
            ident = str(d.id)
            if op == "catalog":
                last = getattr(d, "message", None)
                row = {"peer_id": ident, "title": "Избранное" if ident == self_peer else (d.name or "")[:256],
                       "unread": 0 if ident == self_peer else d.unread_count, "last_id": getattr(last, "id", 0)}
                if ident == self_peer:
                    row["is_saved"] = True
                elif ident in chosen:
                    photo = getattr(getattr(d, "entity", None), "photo", None)
                    photo_id = getattr(photo, "photo_id", None)
                    if type(photo_id) is int and photo_id:
                        row["avatar_key"] = str(photo_id)
                # The catalog also feeds the settings screen. Never include a
                # conversation preview for an unselected chat.
                if last and str(getattr(last, "chat_id", "")) == ident and ident in chosen:
                    row.update({"last_text": short_message(last),
                                "last_date": last.date.isoformat() if last.date else None,
                                "last_out": bool(last.out)})
                if ident in chosen:
                    state = getattr(d, "dialog", None)
                    if ident != self_peer and getattr(state, "unread_mark", False):
                        row["unread_mark"] = True
                    outbox = getattr(state, "read_outbox_max_id", None)
                    if last and last.out and type(outbox) is int:
                        row["last_read"] = last.id <= outbox
                    ent = getattr(d, "entity", None)
                    if ident != self_peer:
                        presence = user_presence(ent, ident)
                        if presence is not None:
                            row["presence"] = presence
                    if getattr(ent, "forum", False) and ident.startswith("-"):
                        row["forum"] = True
                        if last and str(getattr(last, "chat_id", "")) == ident and not last.out:
                            topic_id = forum_message_topic(last)
                            if type(topic_id) is int and 0 < topic_id <= 2147483647:
                                row["last_topic_id"] = topic_id
                    row["kind"] = ("saved" if ident == self_peer else "channel" if getattr(ent, "broadcast", False)
                                   else "group" if ident.startswith("-") else "private")
                dialogs.append(row)
            elif ident == peer:
                entity = d.input_entity
                profile_entity = getattr(d, "entity", None)
                dialog_state = getattr(d, "dialog", None)
                forum_dialog = d
                break
        if op == "catalog":
            # Saved Messages is the verified account itself, even if it is
            # absent from the returned dialog page or has never been used.
            saved = next((row for row in dialogs if row["peer_id"] == self_peer), None)
            if saved is None:
                saved = {"peer_id": self_peer, "title": "Избранное", "unread": 0,
                         "last_id": 0, "is_saved": True}
            else:
                dialogs.remove(saved)
            dialogs.insert(0, saved)
            # Recheck selection after awaiting Telegram; revoked chats lose previews.
            still_chosen = selected_peers(self.directory, owner)
            for row in dialogs:
                if row["peer_id"] not in still_chosen:
                    for key in ("last_text", "last_date", "last_out", "avatar_key", "last_read", "kind", "presence", "unread_mark", "forum", "last_topic_id"):
                        row.pop(key, None)
            return {"owner": owner, "dialogs": dialogs, "self_presence": user_presence(me, self_peer)}
        if peer == self_peer:
            entity = "me"
        if entity is None or not selected(self.directory, owner, peer):
            raise Denied()
        forum = bool(getattr(profile_entity, "forum", False) and peer.startswith("-"))
        if op == "forum":
            if not forum:
                raise Denied()
            return await self.forum_command(owner, peer, entity, profile_entity, req, forum_dialog)
        if forum and op in ("history", "search", "send", "upload", "album", "edit", "delete", "read", "mark_unread", "react", "pin", "forward", "forward_many", "schedule", "first_unread", "pinned_messages", "transcribe"):
            raise Denied()
        if op == "mark_unread":
            if peer == self_peer or req.get("confirm") is not True:
                raise ValueError()
            from telethon import functions, types
            result = await self.client(functions.messages.MarkDialogUnreadRequest(
                peer=types.InputDialogPeer(peer=entity), unread=True))
            if result is not True:
                raise ValueError()
            return {"ok": True}
        if op == "peer_profile":
            if peer == self_peer:
                return {"title": "Избранное", "kind": "saved"}
            ent = profile_entity
            kind = "channel" if getattr(ent, "broadcast", False) else "group" if peer.startswith("-") else "bot" if getattr(ent, "bot", False) else "private"
            name = getattr(ent, "title", None) or " ".join(str(getattr(ent, k, "") or "") for k in ("first_name", "last_name")).strip()
            username = getattr(ent, "username", None)
            return {"title": name[:256], "kind": kind, "username": username[:64] if isinstance(username, str) else None,
                    "presence": user_presence(ent, peer), "verified": bool(getattr(ent, "verified", False))}
        if op == "pinned_messages":
            from telethon import types
            offset = number(req.get("offset", 0), 0, 2147483647)
            rows = await self.client.get_messages(entity, limit=30, offset_id=offset, filter=types.InputMessagesFilterPinned)
            if not selected(self.directory, owner, peer):
                raise Denied()
            return {"messages": [{"id": m.id, "text": short_message(m), "date": m.date.isoformat() if m.date else None}
                                 for m in rows if m and str(m.chat_id) == peer], "more": len(rows) == 30}
        if op == "transcribe":
            return await self.transcribe_voice(owner, peer, entity, req)
        if op == "avatar":
            if peer == self_peer or profile_entity is None:
                return {"mime": None, "base64": ""}
            buffer = BoundedMedia(MAX_AVATAR)
            result = await asyncio.wait_for(self.client.download_profile_photo(profile_entity, file=buffer, download_big=False), timeout=12)
            raw = buffer.getvalue()
            if not selected(self.directory, owner, peer):
                raise Denied()
            if result is None or not raw:
                return {"mime": None, "base64": ""}
            if raw.startswith(b"\xff\xd8\xff"):
                mime = "image/jpeg"
            elif raw.startswith(b"\x89PNG\r\n\x1a\n"):
                mime = "image/png"
            elif raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
                mime = "image/webp"
            else:
                raise ValueError()
            return {"mime": mime, "base64": base64.b64encode(raw).decode("ascii")}
        if op == "first_unread":
            inbox = getattr(dialog_state, "read_inbox_max_id", None)
            if type(inbox) is not int:
                return {"message_id": None}
            async for item in self.client.iter_messages(entity, min_id=inbox, reverse=True, limit=200):
                if not selected(self.directory, owner, peer):
                    raise Denied()
                if item and str(item.chat_id) == peer and not item.out:
                    return {"message_id": item.id}
            return {"message_id": None}
        if op in ("react", "pin"):
            mid = number(req.get("message_id"), 1, 2147483647)
            old = await self.client.get_messages(entity, ids=mid)
            if not old or str(old.chat_id) != peer or not selected(self.directory, owner, peer):
                raise Denied()
            if op == "pin":
                if type(req.get("enabled")) is not bool or req.get("confirm") is not True:
                    raise ValueError()
                if req["enabled"]:
                    await self.client.pin_message(entity, mid, notify=False)
                else:
                    await self.client.unpin_message(entity, mid)
            else:
                emoji = req.get("emoji")
                if type(emoji) is not str or emoji not in ("", "👍", "❤️", "🔥", "😂", "😢", "👏", "🎉", "👎", "🥰", "🤔", "🤩", "😱", "🙏", "💯", "🤝", "😍", "😎", "💔", "😡", "👀", "😁", "🤗", "⚡", "👌"):
                    raise ValueError()
                from telethon import functions, types
                await self.client(functions.messages.SendReactionRequest(
                    peer=entity, msg_id=mid, reaction=[types.ReactionEmoji(emoticon=emoji)] if emoji else []))
            return {"ok": True}
        if op in ("forward", "forward_many"):
            if op == "forward_many":
                mids = req.get("message_ids")
                if type(mids) is not list or not 1 <= len(mids) <= 30:
                    raise ValueError()
                mids = sorted(set(number(x, 1, 2147483647) for x in mids))
            else:
                mids = [number(req.get("message_id"), 1, 2147483647)]
            dest = req.get("target_peer")
            if type(dest) is not str or len(dest) > 20 or req.get("confirm") is not True:
                raise ValueError()
            if not selected(self.directory, owner, dest):
                raise Denied()
            for mid in mids:
                old = await self.client.get_messages(entity, ids=mid)
                if not old or str(old.chat_id) != peer:
                    raise Denied()
            target = None
            if dest == peer:
                target = entity
            elif dest == self_peer:
                target = "me"
            else:
                async for d in self.client.iter_dialogs(limit=500, ignore_migrated=True):
                    if str(d.id) == dest:
                        if getattr(getattr(d, "entity", None), "forum", False):
                            raise Denied()
                        target = d.input_entity
                        break
            if target is None or not selected(self.directory, owner, peer) or not selected(self.directory, owner, dest):
                raise Denied()
            await self.outgoing(req, lambda: self.client.forward_messages(target, mids if op == "forward_many" else mids[0], from_peer=entity))
            return {"ok": True}
        if op in ("delete", "download", "preview"):
            mid = number(req.get("message_id"), 1, 2147483647)
            old = await self.client.get_messages(entity, ids=mid)
            if not old or str(old.chat_id) != peer or not selected(self.directory, owner, peer):
                raise Denied()
            if op == "delete":
                if not old.out or req.get("confirm") is not True:
                    raise Denied()
                await self.client.delete_messages(entity, [mid], revoke=True)
                return {"ok": True}
            info = attachment(old)
            if info is None:
                raise ValueError()
            if op == "preview":
                if not (getattr(old, "photo", None) or getattr(old, "document", None)):
                    raise ValueError()
                buffer = BoundedMedia(MAX_PREVIEW)
                # Select a small Telegram thumbnail; do not download the full video/document.
                result = await self.client.download_media(old, file=buffer, thumb=0)
                data = buffer.getvalue()
                if result is None or not data or len(data) > MAX_PREVIEW:
                    raise ValueError()
                if data.startswith(b"\xff\xd8\xff"):
                    mime = "image/jpeg"
                elif data.startswith(b"\x89PNG\r\n\x1a\n"):
                    mime = "image/png"
                elif data.startswith(b"RIFF") and data[8:12] == b"WEBP":
                    mime = "image/webp"
                else:
                    raise ValueError()
                if not selected(self.directory, owner, peer):
                    raise Denied()
                return {"name": info["name"], "mime": mime,
                        "base64": base64.b64encode(data).decode("ascii")}
            if info["size"] is not None and info["size"] > MAX_FILE:
                raise ValueError()
            # Telethon resolves the correct photo size or document location, including
            # refreshed file references. Never allocate an unbounded in-memory result.
            buffer = BoundedMedia()
            result = await self.client.download_media(old, file=buffer)
            size = buffer.tell()
            if result is None or not 0 < size <= MAX_FILE:
                raise ValueError()
            if getattr(old, "document", None) and info["size"] is not None and size != info["size"]:
                raise ValueError()
            if not selected(self.directory, owner, peer):
                raise Denied()
            return {"name": info["name"], "mime": info["mime"],
                    "base64": base64.b64encode(buffer.getbuffer()).decode("ascii")}
        if op == "album":
            files = req.get("files")
            caption = req.get("text", "")
            if type(files) is not list or not 2 <= len(files) <= 10 or type(caption) is not str or len(caption) > 1024:
                raise ValueError()
            streams, total = [], 0
            for item in files:
                if type(item) is not dict or set(item) != {"name", "base64"}:
                    raise ValueError()
                name, encoded = item["name"], item["base64"]
                if (type(name) is not str or not 1 <= len(name) <= 160 or
                    any(ord(c) < 32 or c in "/\\\\:" for c in name) or
                    not name.lower().endswith((".jpg", ".jpeg", ".png")) or
                    type(encoded) is not str or len(encoded) > (MAX_FILE + 2) // 3 * 4):
                    raise ValueError()
                raw = base64.b64decode(encoded, validate=True)
                if not (raw.startswith(b"\xff\xd8\xff") or raw.startswith(b"\x89PNG\r\n\x1a\n")):
                    raise ValueError()
                total += len(raw)
                if total > MAX_FILE:
                    raise ValueError()
                stream = io.BytesIO(raw)
                stream.name = name
                streams.append(stream)
            reply = req.get("reply_to")
            if reply is not None:
                number(reply, 1, 2147483647)
                old = await self.client.get_messages(entity, ids=reply)
                if not old or str(old.chat_id) != peer:
                    raise Denied()
            if not selected(self.directory, owner, peer):
                raise Denied()
            replay, result = await self.outgoing(req, lambda: self.client.send_file(entity, streams, caption=caption, reply_to=reply, parse_mode=None))
            if replay:
                return {"ok": True, "deduplicated": True}
            return {"messages": [message(m) for m in result]}
        if op == "upload":
            name, encoded = req.get("name"), req.get("base64")
            caption, voice = req.get("text", ""), req.get("voice", False)
            force_document = req.get("force_document", False)
            capture = req.get("capture")
            trim = req.get("trim")
            if "trim" in req:
                capture_trim(trim, capture)
            if capture not in (None, "audio", "video") or (capture is not None and (voice or force_document)) or (capture=="video" and isinstance(caption,str) and caption.strip()):
                raise ValueError()
            if type(force_document) is not bool or (voice and force_document):
                raise ValueError()
            if (type(name) is not str or not 1 <= len(name) <= 160 or
                any(ord(c) < 32 or c in "/\\\\:" for c in name) or name in (".", "..") or
                type(encoded) is not str or len(encoded) > (MAX_FILE + 2) // 3 * 4 or
                type(caption) is not str or len(caption) > 1024 or type(voice) is not bool):
                raise ValueError()
            raw = base64.b64decode(encoded, validate=True)
            if not 0 < len(raw) <= MAX_FILE:
                raise ValueError()
            if voice and not (name.lower().endswith(".ogg") and raw.startswith(b"OggS") and b"OpusHead" in raw[:256]):
                raise ValueError()
            reply = req.get("reply_to")
            if reply is not None:
                number(reply, 1, 2147483647)
                old = await self.client.get_messages(entity, ids=reply)
                if not old or str(old.chat_id) != peer:
                    raise Denied()
            if not selected(self.directory, owner, peer):
                raise Denied()
            extra = {}
            if capture:
                raw, duration = await asyncio.to_thread(normalize_capture, raw, name, capture, trim) if trim is not None else await asyncio.to_thread(normalize_capture, raw, name, capture)
                from telethon.tl.types import DocumentAttributeAudio, DocumentAttributeVideo
                if capture == "audio":
                    name, voice = "voice.ogg", True
                    extra = {"attributes": [DocumentAttributeAudio(duration=duration, voice=True)], "mime_type": "audio/ogg"}
                else:
                    name = "video.mp4"
                    extra = {"video_note": True, "supports_streaming": True, "mime_type": "video/mp4",
                             "attributes": [DocumentAttributeVideo(duration=duration, w=384, h=384, round_message=True, supports_streaming=True)]}
                me = await self.client.get_me()
                if not me or me.id != owner or me.bot or not selected(self.directory, owner, peer):
                    raise Denied()
            stream = io.BytesIO(raw)
            stream.name = name
            # An attachment is a complete message, even with no caption.
            replay, result = await self.outgoing(req, lambda: self.client.send_file(entity, stream, caption=caption if caption.strip() else "",
                reply_to=reply, voice_note=voice, parse_mode=None, **extra, **({"force_document": True} if force_document else {})))
            if replay:
                return {"ok": True, "deduplicated": True}
            return {"message": message(result)}
        if op in ("history", "search"):
            limit = number(req.get("limit", 30), 1, 30)
            offset = number(req.get("offset", 0), 0, 2147483647)
            kwargs = {"limit": limit, "offset_id": offset}
            if op == "search":
                query = req.get("query")
                if type(query) is not str or not 1 <= len(query.strip()) <= 256:
                    raise ValueError()
                kwargs["search"] = query
            rows = await self.client.get_messages(entity, **kwargs)
            current = [m for m in rows if m and str(m.chat_id) == peer]
            known = {m.id: m for m in current}
            missing = sorted({m.reply_to_msg_id for m in current
                              if type(m.reply_to_msg_id) is int and m.reply_to_msg_id > 0
                              and m.reply_to_msg_id not in known
                              and getattr(getattr(m, "reply_to", None), "reply_to_peer_id", None) is None})
            # Batch-fetch reply previews only within this selected peer. Replies to
            # external discussion channels are never resolved via another entity.
            if missing:
                try:
                    originals = await self.client.get_messages(entity, ids=missing[:30])
                    for original in originals:
                        if original and str(original.chat_id) == peer and original.id in missing:
                            known[original.id] = original
                except Exception:
                    pass
            if not selected(self.directory, owner, peer):
                raise Denied()
            result = []
            for m in current:
                item = message(m)
                original = known.get(m.reply_to_msg_id)
                # A cross-chat reply may share a numeric ID with a local message.
                reply_header = getattr(m, "reply_to", None)
                external = getattr(reply_header, "reply_to_peer_id", None)
                if original and external is None:
                    item["reply_preview"] = quote(original)
                result.append(item)
            outbox = getattr(dialog_state, "read_outbox_max_id", None)
            inbox = getattr(dialog_state, "read_inbox_max_id", None)
            return {"messages": result,
                    "read_outbox_max_id": outbox if type(outbox) is int else None,
                    "read_inbox_max_id": inbox if type(inbox) is int else None,
                    **({"presence": user_presence(profile_entity, peer)} if peer != self_peer else {})}
        if op == "schedule":
            from datetime import datetime, timezone
            body = req.get("text")
            at = req.get("at")
            if (type(body) is not str or not body.strip() or len(body) > 4096 or
                type(at) is not int or not time.time() + 60 <= at <= time.time() + 365 * 86400 or
                req.get("confirm") is not True or peer == self_peer):
                raise ValueError()
            if not selected(self.directory, owner, peer):
                raise Denied()
            await self.outgoing(req, lambda: self.client.send_message(entity, body, schedule=datetime.fromtimestamp(at, timezone.utc), parse_mode=None))
            return {"ok": True}
        if op in ("send", "edit"):
            body = req.get("text")
            fmt = req.get("format")
            if fmt not in (None, "markdown"):
                raise ValueError()
            parse_mode = "md" if fmt == "markdown" else None
            if type(body) is not str or not body.strip() or len(body) > 4096:
                raise ValueError()
            mid = req.get("message_id" if op == "edit" else "reply_to")
            if mid is not None or op == "edit":
                number(mid, 1, 2147483647)
                old = await self.client.get_messages(entity, ids=mid)
                if not old or str(old.chat_id) != peer or (op == "edit" and not old.out):
                    raise Denied()
            if not selected(self.directory, owner, peer):
                raise Denied()
            if op == "edit":
                result = await self.client.edit_message(entity, mid, body, parse_mode=parse_mode)
            else:
                replay, result = await self.outgoing(req, lambda: self.client.send_message(entity, body, reply_to=mid, parse_mode=parse_mode))
                if replay:
                    return {"ok": True, "deduplicated": True}
            return {"message": message(result)}
        mid = number(req.get("message_id"), 1, 2147483647)
        old = await self.client.get_messages(entity, ids=mid)
        if not old or str(old.chat_id) != peer or not selected(self.directory, owner, peer):
            raise Denied()
        if read_locked(self.directory, owner):
            raise Denied()
        await self.client.send_read_acknowledge(entity, max_id=mid)
        if getattr(dialog_state, "unread_mark", False):
            if not selected(self.directory, owner, peer) or read_locked(self.directory, owner):
                raise Denied()
            from telethon import functions, types
            result = await self.client(functions.messages.MarkDialogUnreadRequest(
                peer=types.InputDialogPeer(peer=entity), unread=False))
            if result is not True:
                raise ValueError()
        return {"ok": True}

    async def handle(self, reader, writer):
        try:
            raw = await asyncio.wait_for(reader.readline(), timeout=5)
            if len(raw) > MAX_REQUEST or not raw.endswith(b"\n"):
                raise ValueError()
            result = await asyncio.wait_for(self.dispatch(json.loads(raw)), timeout=90)
            payload = {"ok": True, "data": result}
        except Denied:
            payload = {"ok": False, "error": "denied"}
        except Uncertain:
            payload = {"ok": False, "error": "uncertain"}
        except (ValueError, TypeError):
            payload = {"ok": False, "error": "invalid"}
        except Exception:
            payload = {"ok": False, "error": "unavailable"}
        try:
            raw = json.dumps(payload, ensure_ascii=False).encode() + b"\n"
            if len(raw) > MAX_RESPONSE:
                raw = b'{"ok":false,"error":"unavailable"}\n'
            writer.write(raw)
            await asyncio.wait_for(writer.drain(), timeout=5)
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass


@asynccontextmanager
async def serve(client, directory=DIRECTORY):
    directory = Path(directory)
    private_dir(directory)
    sock = directory / "bridge.sock"
    fd = os.open(directory / "bridge.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    server = None
    inode = None
    bridge = Bridge(client, directory)
    handler_registered = False
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise Denied()
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if os.path.lexists(sock):
            st = sock.lstat()
            if not stat.S_ISSOCK(st.st_mode) or st.st_uid != os.geteuid():
                raise Denied()
            with socket.socket(socket.AF_UNIX) as probe:
                probe.settimeout(1)
                try:
                    probe.connect(str(sock))
                except OSError as exc:
                    if exc.errno != errno.ECONNREFUSED:
                        raise
                else:
                    raise OSError("Telegram bridge already active")
            sock.unlink()
        if callable(getattr(client, 'add_event_handler', None)):
            client.add_event_handler(bridge.on_update)
            handler_registered = True
        server = await asyncio.start_unix_server(bridge.handle,
                                                 path=str(sock), limit=MAX_REQUEST)
        inode = sock.lstat().st_ino
        os.chmod(sock, 0o600)
        yield
    finally:
        if handler_registered:
            client.remove_event_handler(bridge.on_update)
        if server is not None:
            server.close()
            await server.wait_closed()
            try:
                if sock.lstat().st_ino == inode:
                    sock.unlink()
            except FileNotFoundError:
                pass
        os.close(fd)


@asynccontextmanager
async def optional_serve(client):
    # A bridge startup failure must not stop existing DM monitoring.
    async with AsyncExitStack() as stack:
        try:
            await stack.enter_async_context(serve(client))
        except Exception as exc:
            logging.getLogger("npcore.telegram.bridge").warning(
                "Telegram bridge unavailable: %s", type(exc).__name__)
        yield
