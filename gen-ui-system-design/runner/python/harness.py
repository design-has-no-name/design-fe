#!/usr/bin/env python3
"""Runs one function from a user project with sys.settrace probes.

Spawned by the server as:
  python3 harness.py --root /abs/repo --file app/service.py --fn create_payment --args '[{"order_id": "o1"}]'

Trace events (see runner/protocol.md) are written to FF_TRACE_FD (default 3);
the user program's own stdout/stderr are untouched.
"""

import argparse
import asyncio
import importlib.util
import inspect
import json
import os
import re
import sys
import time

SECRET_KEY = re.compile(r"secret|token|passw|api[_-]?key|authorization|credential|private[_-]?key", re.I)
SKIP_SEGMENTS = re.compile(r"/(site-packages|node_modules|dist|build|\.venv|venv|vendor|\.git)/")
MAX_EVENTS = int(os.environ.get("FF_MAX_EVENTS", "5000"))

parser = argparse.ArgumentParser()
parser.add_argument("--root", required=True)
parser.add_argument("--file", required=True)
parser.add_argument("--fn", required=True)
parser.add_argument("--args", default="[]")
options = parser.parse_args()

ROOT = os.path.realpath(options.root)
TRACE_FD = int(os.environ.get("FF_TRACE_FD", "3"))

_event_count = 0
_truncated = False
_fd_ok = True


def emit(event):
    global _event_count, _truncated, _fd_ok
    if _truncated:
        return
    _event_count += 1
    if _event_count > MAX_EVENTS:
        _truncated = True
        event = {"kind": "error", "message": f"Trace truncated after {MAX_EVENTS} events."}
    line = (json.dumps(event, default=lambda o: repr(o)[:200]) + "\n").encode()
    try:
        if _fd_ok:
            os.write(TRACE_FD, line)
            return
    except OSError:
        _fd_ok = False
    try:
        os.write(2, line)
    except OSError:
        pass


def safe(value, depth=0, seen=None):
    if seen is None:
        seen = set()
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value if len(value) <= 400 else f"{value[:400]}…({len(value)})"
    if depth >= 4:
        return "[deep]"
    if id(value) in seen:
        return "[circular]"
    seen.add(id(value))
    try:
        if isinstance(value, dict):
            out = {}
            for index, (key, item) in enumerate(value.items()):
                if index >= 24:
                    out["…"] = "more keys"
                    break
                key_text = str(key)
                out[key_text] = "•••" if SECRET_KEY.search(key_text) else safe(item, depth + 1, seen)
            return out
        if isinstance(value, (list, tuple, set)):
            items = [safe(item, depth + 1, seen) for item in list(value)[:20]]
            if len(value) > 20:
                items.append(f"…{len(value) - 20} more")
            return items
        if isinstance(value, bytes):
            return f"[bytes {len(value)}]"
        if isinstance(value, BaseException):
            return {"name": type(value).__name__, "message": str(value)[:400]}
        if inspect.isfunction(value) or inspect.ismethod(value) or inspect.isclass(value):
            return f"[{type(value).__name__}: {getattr(value, '__name__', 'anonymous')}]"
        if hasattr(value, "__dict__") and not inspect.ismodule(value):
            summary = {k: v for k, v in list(vars(value).items())[:12] if not k.startswith("_")}
            return {"__class__": type(value).__name__, **{
                k: ("•••" if SECRET_KEY.search(k) else safe(v, depth + 1, seen)) for k, v in summary.items()
            }}
        return repr(value)[:200]
    finally:
        seen.discard(id(value))


_seq = 0
_frames = {}
_stack = []


def _project_file(frame):
    filename = frame.f_code.co_filename
    try:
        real = os.path.realpath(filename)
    except (OSError, ValueError):
        return None
    if not real.startswith(ROOT + os.sep):
        return None
    if SKIP_SEGMENTS.search(real):
        return None
    if os.path.basename(real) == os.path.basename(__file__):
        return None
    return os.path.relpath(real, ROOT)


NOISE_FRAMES = {"<genexpr>", "<listcomp>", "<dictcomp>", "<setcomp>", "<module>"}


def tracer(frame, event, arg):
    global _seq
    if frame.f_code.co_name in NOISE_FRAMES:
        return None
    relative = _project_file(frame)
    if relative is None:
        return None

    if event == "call":
        _seq += 1
        seq = _seq
        code = frame.f_code
        try:
            arg_info = inspect.getargvalues(frame)
            args = {
                name: safe(arg_info.locals.get(name))
                for name in arg_info.args
                if name not in ("self", "cls")
            }
            if arg_info.varargs:
                args[f"*{arg_info.varargs}"] = safe(arg_info.locals.get(arg_info.varargs))
            if arg_info.keywords:
                args[f"**{arg_info.keywords}"] = safe(arg_info.locals.get(arg_info.keywords))
        except Exception:
            args = {}
        emit({
            "kind": "call", "seq": seq,
            "parentSeq": _stack[-1][0] if _stack else None,
            "ts": int(time.time() * 1000),
            "file": relative, "line": code.co_firstlineno, "fn": code.co_name,
            "args": args,
        })
        record = (seq, time.perf_counter())
        _frames[id(frame)] = record
        _stack.append(record)
        return tracer

    record = _frames.get(id(frame))
    if record is None:
        return tracer

    if event == "return":
        seq, start = record
        emit({
            "kind": "return", "of": seq, "result": safe(arg),
            "durationMs": round((time.perf_counter() - start) * 1000, 2),
        })
        _frames.pop(id(frame), None)
        if _stack and _stack[-1][0] == seq:
            _stack.pop()
    elif event == "exception":
        seq, _start = record
        exc_type, exc_value, _tb = arg
        emit({"kind": "throw", "of": seq, "error": {"name": exc_type.__name__, "message": str(exc_value)[:400]}})

    return tracer


def main():
    target_path = os.path.realpath(os.path.join(ROOT, options.file))
    if not target_path.startswith(ROOT + os.sep):
        emit({"kind": "error", "message": "Target file must be inside the repository root."})
        sys.exit(1)

    sys.path.insert(0, ROOT)
    sys.path.insert(0, os.path.dirname(target_path))

    module_name = os.path.splitext(os.path.basename(target_path))[0]
    spec = importlib.util.spec_from_file_location(module_name, target_path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)

    fn = getattr(module, options.fn, None)
    if not callable(fn):
        exported = ", ".join(n for n in dir(module) if not n.startswith("_")) or "(none)"
        emit({"kind": "error", "message": f'"{options.fn}" is not a callable in {options.file}. Names: {exported}'})
        sys.exit(1)

    call_args = json.loads(options.args)

    sys.settrace(tracer)
    try:
        if inspect.iscoroutinefunction(fn):
            result = asyncio.run(fn(*call_args))
        else:
            result = fn(*call_args)
    except Exception as error:  # noqa: BLE001 — reported, then propagated as exit code
        sys.settrace(None)
        emit({"kind": "error", "message": f"{type(error).__name__}: {error}"})
        sys.exit(1)
    finally:
        sys.settrace(None)

    emit({"kind": "done", "result": safe(result)})


if __name__ == "__main__":
    main()
