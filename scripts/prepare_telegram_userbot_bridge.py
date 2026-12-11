"""Prepare the live Userbot source for its existing Telethon loop; no secrets are read."""
import argparse
import ast
import os
import stat
import tempfile
from pathlib import Path


def patched(source):
    tree = ast.parse(source)
    mains = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "main"]
    if len(mains) != 1:
        raise ValueError("Expected one main")
    runs = [n for n in mains[0].body if isinstance(n, ast.AsyncFunctionDef) and n.name == "run"]
    if len(runs) != 1:
        raise ValueError("Expected one async run inside main")
    run = runs[0]
    starts = [n for n in run.body if isinstance(n, ast.Expr) and isinstance(n.value, ast.Await)
              and ast.unparse(n.value.value) == "client.start()"]
    if len(starts) != 1:
        raise ValueError("Expected one authenticated client start")
    contexts = [n for n in run.body if isinstance(n, ast.AsyncWith) and any(
        isinstance(i.context_expr, ast.Call) and
        ast.unparse(i.context_expr.func) == "_dm_media.read_gate" for i in n.items)]
    if len(contexts) != 1 or contexts[0].lineno <= starts[0].lineno:
        raise ValueError("Unexpected DM monitor lifecycle")
    ctx = contexts[0]
    if any(isinstance(i.context_expr, ast.Call) and
           ast.unparse(i.context_expr.func) == "npcore_telegram_bridge.optional_serve"
           for i in ctx.items):
        return source
    if "npcore_telegram_bridge" in source:
        raise ValueError("Existing unknown bridge modification")
    first = ctx.items[0].context_expr
    if first.lineno != ctx.lineno or ast.unparse(first.func) != "_dm_media.read_gate":
        raise ValueError("Unexpected DM context layout")
    lines = source.splitlines(keepends=True)
    line = lines[ctx.lineno - 1]
    raw = line.encode("utf-8")
    prefix = raw[:ctx.col_offset].decode("utf-8")
    if prefix.strip() or raw[ctx.col_offset:first.col_offset] != b"async with ":
        raise ValueError("Unexpected indentation or context")
    new_line = raw[:first.col_offset] + b"npcore_telegram_bridge.optional_serve(client), " + raw[first.col_offset:]
    lines[ctx.lineno - 1] = prefix + "import npcore_telegram_bridge\n" + new_line.decode("utf-8")
    result = "".join(lines)
    compile(result, "tg_userbot.py", "exec")
    if patched_once_check(result) != 1:
        raise ValueError("Bridge insertion failed")
    return result


def patched_once_check(source):
    return sum(isinstance(n, ast.Call) and
               ast.unparse(n.func) == "npcore_telegram_bridge.optional_serve"
               for n in ast.walk(ast.parse(source)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    st = args.source.lstat()
    if not stat.S_ISREG(st.st_mode):
        raise SystemExit("Unsafe source")
    result = patched(args.source.read_text(encoding="utf-8"))
    fd = os.open(args.output, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as file:
        file.write(result)
    print("USERBOT_PATCH_CHECK=PASS")


if __name__ == "__main__":
    main()
