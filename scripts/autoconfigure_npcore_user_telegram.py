#!/usr/bin/env python3
"""Reuse only the Telegram application configuration of the existing local service."""
import ast
import base64
import configparser
import json
import os
import re
import shlex
import stat
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path("/root/tg_userbot")
DEST = Path("/etc/npcore/user-telegram.env")
PAIR_NAMES = (
    ("API_ID", "API_HASH"), ("TG_API_ID", "TG_API_HASH"),
    ("TELEGRAM_API_ID", "TELEGRAM_API_HASH"), ("TELETHON_API_ID", "TELETHON_API_HASH"),
    ("APP_ID", "APP_HASH"), ("NPCORE_TELEGRAM_API_ID", "NPCORE_TELEGRAM_API_HASH"),
)
PROXY_NAMES = {"PROXY", "TG_PROXY", "TELEGRAM_PROXY", "SOCKS_PROXY", "ALL_PROXY",
               "SOCKS5_PROXY", "TELETHON_PROXY", "PROXY_URL"}
PORT_NAMES = {"SOCKS_PORT", "SOCKS5_PORT", "TG_PROXY_PORT", "TELEGRAM_PROXY_PORT"}
HOST_NAMES = {"SOCKS_HOST", "SOCKS5_HOST", "TG_PROXY_HOST", "TELEGRAM_PROXY_HOST"}
ALLOWED = {k for pair in PAIR_NAMES for k in pair} | PROXY_NAMES | PORT_NAMES | HOST_NAMES | {
    "PROXY_HOST", "PROXY_PORT", "PROXY_TYPE", "PROXYCHAINS_CONF_FILE", "LD_PRELOAD"
}
FILES = (
    ".env", "config.env", "settings.env", "config.py", "settings.py", "tg_userbot.py",
    "main.py", "config.json", "settings.json", "config.ini", "settings.ini",
    "Data/config.py", "Data/settings.py", "Data/config.json", "Data/settings.json",
    "Data/.env", "Data/config.ini"
)

class ConfigError(Exception):
    pass

def allowed(mapping):
    return {str(k).upper(): v for k,v in mapping.items() if str(k).upper() in ALLOWED}

def pairs(mapping):
    mapping = allowed(mapping)
    result = set()
    for a,b in PAIR_NAMES:
        i,h = mapping.get(a),mapping.get(b)
        if type(i) not in (str,int) or type(h) is not str:
            continue
        i = str(i).strip()
        h = h.strip()
        if re.fullmatch(r"[1-9][0-9]{0,9}",i) and int(i) <= 2147483647 and re.fullmatch(r"[a-fA-F0-9]{32}",h):
            result.add((i,h.lower()))
    return result

def safe_read(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd,"rb") as f:
        st = os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022 or st.st_size > 2*1024*1024:
            raise ConfigError("UNSAFE_SOURCE")
        raw = f.read(2*1024*1024+1)
    if len(raw)>2*1024*1024:
        raise ConfigError("SOURCE_TOO_LARGE")
    return raw.decode("utf-8-sig")

def env_values(raw):
    result = {}
    for line in raw.splitlines():
        m = re.fullmatch(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)",line)
        if not m or m[1].upper() not in ALLOWED:
            continue
        try:
            values = shlex.split(m[2],comments=True,posix=True)
        except ValueError:
            continue
        if len(values)==1 and "$" not in values[0] and "\x00" not in values[0]:
            result[m[1].upper()] = values[0]
    return result

def literal(node, env, local):
    if isinstance(node,ast.BinOp) and isinstance(node.op,ast.Mult):
        left = literal(node.left,env,local)
        right = literal(node.right,env,local)
        if type(left) is int and type(right) is str:
            left,right = right,left
        if type(left) is str and type(right) is int and 0<=right<=4096 and len(left)*right<=4096:
            return left*right
        return None
    if isinstance(node,ast.Name):
        return local.get(node.id)
    if isinstance(node,ast.Attribute) and isinstance(node.value,ast.Name) and node.value.id in ("socks","python_socks") and node.attr=="SOCKS5":
        return "socks5"
    if isinstance(node,(ast.Tuple,ast.List)):
        return tuple(literal(n,env,local) for n in node.elts)
    if isinstance(node,ast.Dict):
        return {literal(k,env,local):literal(v,env,local) for k,v in zip(node.keys,node.values)}
    if isinstance(node,ast.Call):
        name = ast.unparse(node.func)
        if name in ("os.getenv","getenv","os.environ.get") and 1<=len(node.args)<=2 and not node.keywords:
            key = literal(node.args[0],env,local)
            if type(key) is str and key.upper() in ALLOWED:
                return env.get(key.upper(),literal(node.args[1],env,local) if len(node.args)==2 else None)
        if name in ("int","str") and len(node.args)==1 and not node.keywords:
            value = literal(node.args[0],env,local)
            if type(value) in (str,int):
                return int(value) if name=="int" else str(value)
        return None
    if isinstance(node,ast.Subscript) and ast.unparse(node.value)=="os.environ":
        key=literal(node.slice,env,local)
        return env.get(key.upper()) if type(key) is str and key.upper() in ALLOWED else None
    try:
        return ast.literal_eval(node)
    except (ValueError,TypeError):
        return None

def python_values(raw,env):
    tree=ast.parse(raw)
    local={}
    found=[]
    for node in tree.body:
        if isinstance(node,ast.Assign):
            names=[t.id for t in node.targets if isinstance(t,ast.Name)]
            value=node.value
        elif isinstance(node,ast.AnnAssign) and isinstance(node.target,ast.Name) and node.value is not None:
            names=[node.target.id]
            value=node.value
        else:
            continue
        # Do not evaluate unrelated assignments or execute imported modules.
        for name in names:
            if name.upper() in ALLOWED:
                try:
                    local[name]=literal(value,env,local)
                except (ValueError,TypeError,KeyError):
                    continue
    found.append(allowed(local))
    # Also handle explicit literal keyword arguments to a TelegramClient constructor.
    for node in ast.walk(tree):
        if not isinstance(node,ast.Call) or ast.unparse(node.func).split(".")[-1]!="TelegramClient":
            continue
        entry={}
        try:
            if len(node.args)>=3:
                entry["API_ID"]=literal(node.args[1],env,local)
                entry["API_HASH"]=literal(node.args[2],env,local)
            for item in node.keywords:
                if item.arg and item.arg.upper() in ALLOWED:
                    entry[item.arg.upper()]=literal(item.value,env,local)
        except (ValueError,TypeError,KeyError):
            continue
        found.append(entry)
    return found

def source_values(root,env,reader=safe_read):
    result=[]
    for name in FILES:
        path=root/name
        # Never traverse symlinked configuration directories.
        if path.parent!=root and path.parent.is_symlink():
            continue
        try:
            raw=reader(path)
            if raw is None:
                continue
            if name.endswith(".py"):
                result.extend(python_values(raw,env))
            elif name.endswith(".json"):
                value=json.loads(raw)
                if isinstance(value,dict):
                    result.append(allowed(value))
                    for key in ("telegram","telethon","api","userbot"):
                        if isinstance(value.get(key),dict):
                            result.append(allowed(value[key]))
            elif name.endswith(".ini"):
                parser=configparser.ConfigParser(interpolation=None)
                parser.read_string(raw)
                result.append(allowed(parser.defaults()))
                for section in parser.sections():
                    if section.lower() in ("telegram","telethon","api","userbot","proxy"):
                        result.append(allowed(dict(parser[section])))
            else:
                result.append(env_values(raw))
        except (OSError,UnicodeError,ValueError,SyntaxError,configparser.Error):
            continue
    return result

def local_port(host,port):
    if host not in ("127.0.0.1","localhost"):
        raise ConfigError("UNSUPPORTED_PROXY")
    if type(port) not in (str,int) or not re.fullmatch(r"[0-9]{1,5}",str(port)) or not 1<=int(port)<=65535:
        raise ConfigError("INVALID_PROXY")
    return int(port)

def proxy_value(value):
    if value is None or value is False or value=="":
        return None
    if type(value) is str:
        # Only an explicitly configured SOCKS5 address, without credentials.
        if "://" not in value:
            return None
        u=urlsplit(value)
        if u.scheme not in ("socks5","socks5h") or u.username is not None or u.password is not None or u.path not in ("","/") or u.query or u.fragment:
            raise ConfigError("UNSUPPORTED_PROXY")
        return local_port(u.hostname,u.port)
    if isinstance(value,(tuple,list)) and len(value)>=3:
        if value[0] not in ("socks5","socks5h",2) or any(x is not None for x in value[4:]):
            raise ConfigError("UNSUPPORTED_PROXY")
        return local_port(value[1],value[2])
    if isinstance(value,dict):
        kind=value.get("proxy_type",value.get("type"))
        if kind not in ("socks5","socks5h",2) or value.get("username") or value.get("password"):
            raise ConfigError("UNSUPPORTED_PROXY")
        return local_port(value.get("addr",value.get("host")),value.get("port"))
    return None

def proxy_ports(mapping):
    mapping=allowed(mapping)
    result=set()
    for name in PROXY_NAMES:
        port=proxy_value(mapping.get(name))
        if port is not None:
            result.add(port)
    for name in PORT_NAMES:
        if name in mapping and mapping[name] is not None:
            host=next((mapping[k] for k in sorted(HOST_NAMES) if mapping.get(k)),None)
            if host is not None:
                result.add(local_port(host,mapping[name]))
    if mapping.get("PROXY_PORT") and mapping.get("PROXY_HOST") and str(mapping.get("PROXY_TYPE","")).lower() in ("socks5","socks5h","2"):
        result.add(local_port(mapping["PROXY_HOST"],mapping["PROXY_PORT"]))
    return result

def proxychains_port(raw):
    active=False
    ports=[]
    for line in raw.splitlines():
        line=line.split("#",1)[0].strip()
        if line=="[ProxyList]":
            active=True
            continue
        if not active or not line:
            continue
        fields=line.split()
        if len(fields)!=3 or fields[0]!="socks5":
            raise ConfigError("UNSUPPORTED_PROXYCHAINS")
        ports.append(local_port(fields[1],fields[2]))
    if len(ports)!=1:
        raise ConfigError("AMBIGUOUS_PROXYCHAINS")
    return ports[0]

def choose(env,sources,chains=None):
    running=pairs(env)
    static=set().union(*(pairs(m) for m in sources))
    candidates=running or static
    if len(candidates)!=1:
        raise ConfigError("API_CONFIG_NOT_FOUND" if not candidates else "AMBIGUOUS_API_CONFIG")
    ports=proxy_ports(env)
    if not ports:
        ports=set().union(*(proxy_ports(m) for m in sources))
    if chains is not None:
        ports.add(proxychains_port(chains))
    if len(ports)>1:
        raise ConfigError("AMBIGUOUS_PROXY")
    return (*next(iter(candidates)),next(iter(ports),None))

def existing(path):
    if not os.path.lexists(path):
        return False
    st=path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or stat.S_IMODE(st.st_mode)!=0o600:
        raise ConfigError("UNSAFE_EXISTING_CONFIG")
    return True

def write_config(path,values):
    api_id,api_hash,port=values
    path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    st=path.parent.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_mode&0o022:
        raise ConfigError("UNSAFE_DESTINATION")
    fd,tmp=tempfile.mkstemp(prefix=".user-telegram.",dir=path.parent)
    try:
        with os.fdopen(fd,"w",encoding="ascii") as f:
            os.fchmod(f.fileno(),0o600)
            f.write("NPCORE_USER_TELEGRAM_API_ID="+api_id+"\n")
            f.write("NPCORE_USER_TELEGRAM_API_HASH="+api_hash+"\n")
            f.write("NPCORE_USER_TELEGRAM_SESSION_KEY="+base64.urlsafe_b64encode(os.urandom(32)).decode()+"\n")
            if port is not None:
                f.write("NPCORE_USER_TELEGRAM_SOCKS_PORT="+str(port)+"\n")
            f.flush()
            os.fsync(f.fileno())
        os.link(tmp,path)
    finally:
        os.unlink(tmp)

def main():
    if os.geteuid()!=0:
        raise ConfigError("ROOT_REQUIRED")
    if existing(DEST):
        print("USER_TELEGRAM_CONFIG_EXISTS")
        return
    pid=int(subprocess.check_output(["systemctl","show","tg_userbot.service","-p","MainPID","--value"],text=True,timeout=10).strip())
    if pid<=1:
        raise ConfigError("USERBOT_NOT_RUNNING")
    proc=Path("/proc")/str(pid)
    raw=(proc/"environ").read_bytes()
    env=allowed(dict(item.decode("utf-8","replace").split("=",1) for item in raw.split(b"\0") if b"=" in item))
    del raw
    sources=source_values(ROOT,env)
    chains=None
    cmdline=(proc/"cmdline").read_bytes().split(b"\0")
    if "proxychains" in str(env.get("LD_PRELOAD","")).lower() or any(b"proxychains" in x.lower() for x in cmdline) or env.get("PROXYCHAINS_CONF_FILE"):
        path=Path(env.get("PROXYCHAINS_CONF_FILE") or "/etc/proxychains4.conf")
        if not path.is_absolute():
            raise ConfigError("UNSUPPORTED_PROXYCHAINS_PATH")
        chains=safe_read(path)
        if chains is None:
            raise ConfigError("PROXYCHAINS_CONFIG_NOT_FOUND")
    values=choose(env,sources,chains)
    write_config(DEST,values)
    print("USER_TELEGRAM_CONFIG_CREATED=PASS")
    print("USER_TELEGRAM_API_SOURCE="+("service_environment" if pairs(env) else "static_service_configuration"))
    print("USER_TELEGRAM_NETWORK="+("local_socks5" if values[2] is not None else "direct"))
    print("OWNER_SESSION_UNCHANGED=PASS")

if __name__=="__main__":
    try:
        main()
    except ConfigError as exc:
        print("USER_TELEGRAM_CONFIG_BLOCKED="+str(exc))
        raise SystemExit(2) from None
    except Exception as exc:
        # Never expose credential values, source lines or process environment.
        print("USER_TELEGRAM_CONFIG_BLOCKED="+type(exc).__name__)
        raise SystemExit(2) from None
