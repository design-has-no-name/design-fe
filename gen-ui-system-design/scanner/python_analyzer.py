#!/usr/bin/env python3
"""Extract a conservative, source-grounded Python symbol/call graph using stdlib ast."""

import ast
import json
import sys
from pathlib import Path


def text(node):
    try:
        return ast.unparse(node)
    except Exception:
        return ""


def callee_name(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        left = callee_name(node.value)
        return f"{left}.{node.attr}" if left else node.attr
    if isinstance(node, ast.Call):
        return callee_name(node.func)
    if isinstance(node, ast.Subscript):
        return callee_name(node.value)
    return ""


def parameter(arg, default=None):
    return {
        "name": arg.arg,
        "type": text(arg.annotation),
        "default": text(default) if default is not None else "",
    }


class Analyzer(ast.NodeVisitor):
    def __init__(self, root, file_path, source):
        self.root = root
        self.file_path = file_path
        self.relative = file_path.relative_to(root).as_posix()
        self.source = source
        self.lines = source.splitlines()
        self.symbols = []
        self.imports = []
        self.routes = []
        self.scope = []
        self.class_scope = []
        self.route_prefixes = {}
        self.counter = 0

    def snippet(self, node):
        line = getattr(node, "lineno", 1)
        return self.lines[line - 1].strip()[:240] if 0 < line <= len(self.lines) else ""

    def symbol_id(self, name, line):
        self.counter += 1
        return f"py:{self.relative}:{name}:{line}:{self.counter}"

    def visit_Import(self, node):
        for alias in node.names:
            self.imports.append({
                "file": self.relative,
                "line": node.lineno,
                "local": alias.asname or alias.name.split(".")[0],
                "imported": "*",
                "source": alias.name,
            })

    def visit_ImportFrom(self, node):
        prefix = "." * node.level
        module = prefix + (node.module or "")
        for alias in node.names:
            self.imports.append({
                "file": self.relative,
                "line": node.lineno,
                "local": alias.asname or alias.name,
                "imported": alias.name,
                "source": module,
            })

    def visit_ClassDef(self, node):
        self.class_scope.append(node.name)
        self.generic_visit(node)
        self.class_scope.pop()

    def visit_Assign(self, node):
        if isinstance(node.value, ast.Call) and callee_name(node.value.func).endswith("APIRouter"):
            prefix = next((kw.value.value for kw in node.value.keywords if kw.arg == "prefix" and isinstance(kw.value, ast.Constant)), "")
            for target in node.targets:
                if isinstance(target, ast.Name):
                    self.route_prefixes[target.id] = str(prefix)
        self.generic_visit(node)

    def _visit_function(self, node, async_kind=False):
        qualified = ".".join(self.class_scope + [node.name])
        positional = list(node.args.posonlyargs) + list(node.args.args)
        defaults = [None] * (len(positional) - len(node.args.defaults)) + list(node.args.defaults)
        params = [parameter(arg, default) for arg, default in zip(positional, defaults)]
        if node.args.vararg:
            params.append(parameter(node.args.vararg))
        params.extend(parameter(arg, default) for arg, default in zip(node.args.kwonlyargs, node.args.kw_defaults))
        if node.args.kwarg:
            params.append(parameter(node.args.kwarg))

        symbol = {
            "rawId": self.symbol_id(qualified, node.lineno),
            "file": self.relative,
            "line": node.lineno,
            "endLine": getattr(node, "end_lineno", node.lineno),
            "name": node.name,
            "qualifiedName": qualified,
            "kind": "async function" if async_kind else ("method" if self.class_scope else "function"),
            "language": "python",
            "params": [item for item in params if item["name"] not in {"self", "cls"}],
            "returnType": text(node.returns),
            "returns": [],
            "calls": [],
            "operations": [],
            "envVars": [],
            "signature": self.snippet(node),
            "decorators": [text(item) for item in node.decorator_list],
        }
        self.symbols.append(symbol)
        self.scope.append(symbol)

        for decorator in node.decorator_list:
            if not isinstance(decorator, ast.Call):
                continue
            name = callee_name(decorator.func)
            method = name.rsplit(".", 1)[-1].lower()
            if method not in {"get", "post", "put", "patch", "delete", "options", "head", "api_route"}:
                continue
            route_path = text(decorator.args[0]).strip("'\"") if decorator.args else ""
            router_name = name.rsplit(".", 1)[0]
            route_path = f"{self.route_prefixes.get(router_name, '')}{route_path}" or "/"
            self.routes.append({
                "file": self.relative,
                "line": decorator.lineno,
                "method": method.upper(),
                "path": route_path,
                "handlerRawId": symbol["rawId"],
                "handlerName": node.name,
            })

        for statement in node.body:
            self.visit(statement)
        self.scope.pop()

    def visit_FunctionDef(self, node):
        self._visit_function(node, False)

    def visit_AsyncFunctionDef(self, node):
        self._visit_function(node, True)

    def visit_Return(self, node):
        if self.scope and node.value is not None:
            value = text(node.value)
            if value and value not in self.scope[-1]["returns"]:
                self.scope[-1]["returns"].append(value[:160])
        self.generic_visit(node)

    def assigned_to(self, node):
        parent = getattr(node, "_parent", None)
        if isinstance(parent, ast.Await):
            parent = getattr(parent, "_parent", None)
        if isinstance(parent, ast.Assign):
            return ", ".join(text(target) for target in parent.targets)[:120]
        if isinstance(parent, ast.AnnAssign):
            return text(parent.target)[:120]
        if isinstance(parent, ast.NamedExpr):
            return text(parent.target)[:120]
        return ""

    def visit_Call(self, node):
        if not self.scope:
            self.generic_visit(node)
            return

        callee = callee_name(node.func)
        if not callee:
            self.generic_visit(node)
            return

        args = [text(arg)[:120] for arg in node.args]
        args.extend(f"{kw.arg}={text(kw.value)[:100]}" for kw in node.keywords if kw.arg)
        call = {
            "callee": callee,
            "line": node.lineno,
            "args": args[:8],
            "assignedTo": self.assigned_to(node),
            "snippet": self.snippet(node),
        }
        lower = callee.lower()
        root = lower.split(".")[0]

        db_roots = {"db", "database", "session", "cursor", "repository", "repo", "redis", "prisma"}
        db_actions = {"execute", "query", "add", "commit", "insert", "update", "delete", "filter", "get", "all", "first", "find_one", "find_many"}
        external_roots = {"requests", "httpx", "boto3", "stripe", "openai", "anthropic", "twilio", "sendgrid"}

        if root in db_roots and any(part in db_actions for part in lower.split(".")):
            self.scope[-1]["operations"].append({
                "kind": "database",
                "callee": callee,
                "label": callee,
                "line": node.lineno,
                "args": args[:8],
                "assignedTo": call["assignedTo"],
                "snippet": call["snippet"],
            })
        elif root in external_roots:
            self.scope[-1]["operations"].append({
                "kind": "external",
                "callee": callee,
                "label": root,
                "line": node.lineno,
                "args": args[:8],
                "assignedTo": call["assignedTo"],
                "snippet": call["snippet"],
            })
        elif callee in {"os.getenv", "os.environ.get"}:
            if node.args and isinstance(node.args[0], ast.Constant):
                self.scope[-1]["envVars"].append({"name": str(node.args[0].value), "line": node.lineno})
        else:
            self.scope[-1]["calls"].append(call)

        self.generic_visit(node)


def analyze(root, relative_path):
    file_path = root / relative_path
    try:
        source = file_path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(file_path))
        for parent in ast.walk(tree):
            for child in ast.iter_child_nodes(parent):
                child._parent = parent
        analyzer = Analyzer(root, file_path, source)
        analyzer.visit(tree)
        return {
            "symbols": analyzer.symbols,
            "imports": analyzer.imports,
            "routes": analyzer.routes,
            "error": None,
        }
    except Exception as error:
        return {
            "symbols": [],
            "imports": [],
            "routes": [],
            "error": {"file": relative_path, "message": str(error)},
        }


def main():
    payload = json.load(sys.stdin)
    root = Path(payload["root"]).resolve()
    results = [analyze(root, item) for item in payload.get("files", [])]
    output = {"symbols": [], "imports": [], "routes": [], "errors": []}
    for result in results:
        output["symbols"].extend(result["symbols"])
        output["imports"].extend(result["imports"])
        output["routes"].extend(result["routes"])
        if result["error"]:
            output["errors"].append(result["error"])
    json.dump(output, sys.stdout)


if __name__ == "__main__":
    main()
