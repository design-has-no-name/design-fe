import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import { parse } from "@babel/parser";
import traverseModule from "@babel/traverse";

const traverse = traverseModule.default || traverseModule;
const scannerDirectory = path.dirname(fileURLToPath(import.meta.url));

const LANGUAGE_BY_EXTENSION = new Map([
  [".js", "javascript"],
  [".jsx", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".py", "python"],
  [".go", "go"],
  [".java", "java"],
  [".cs", "csharp"],
  [".rb", "ruby"],
  [".php", "php"],
]);

const SEMANTIC_LANGUAGES = new Set(["javascript", "typescript", "python"]);
const IGNORED_DIRECTORIES = new Set([
  ".git", ".hg", ".svn", ".idea", ".vscode", "node_modules", "vendor", "dist",
  "build", "target", "bin", "obj", ".next", ".nuxt", ".vite", "coverage",
  ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
  ".turbo", ".cache", "generated", "migrations",
  "tests", "test", "__tests__", "__snapshots__",
]);
const SECRET_NAMES = new Set([
  ".env", ".env.local", ".env.development", ".env.production", ".npmrc", ".pypirc",
  "credentials.json", "secrets.json",
]);
const DEFAULT_MAX_FILES = Number(process.env.CODEBASE_SCAN_MAX_FILES || 1200);
const DEFAULT_MAX_BYTES = Number(process.env.CODEBASE_SCAN_MAX_FILE_BYTES || 400000);
const MAX_FLOW_NODES = Number(process.env.CODEBASE_FLOW_MAX_NODES || 80);
const analysisCache = new Map();

const QUERY_SYNONYMS = {
  payment: ["pay", "paid", "checkout", "charge", "transaction", "billing", "invoice", "stripe", "paystack"],
  auth: ["login", "logout", "session", "token", "jwt", "oauth", "password", "identity", "user"],
  shipment: ["shipping", "booking", "quote", "carrier", "tracking", "parcel", "delivery"],
  upload: ["file", "blob", "s3", "bucket", "storage", "multipart", "attachment"],
  notification: ["email", "mail", "sendgrid", "sms", "twilio", "message", "whatsapp", "push"],
  order: ["cart", "checkout", "purchase", "invoice", "fulfilment", "fulfillment"],
  webhook: ["callback", "event", "consumer", "listener", "handler"],
};
const STOP_WORDS = new Set([
  "show", "find", "give", "diagram", "flow", "flows", "code", "codebase",
  "project", "system", "please", "the", "and", "from", "with", "for", "into", "our", "your", "this", "all", "every", "multiple",
]);

function scannerError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function stableId(prefix, value) {
  return `${prefix}-${crypto.createHash("sha1").update(String(value)).digest("hex").slice(0, 12)}`;
}

function slug(value, fallback = "item") {
  return String(value || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || fallback;
}

function expandHome(inputPath) {
  if (inputPath === "~") return os.homedir();
  if (String(inputPath).startsWith("~/")) return path.join(os.homedir(), String(inputPath).slice(2));
  return String(inputPath || "");
}

function resolveRequestedPath(inputPath) {
  const expanded = expandHome(String(inputPath || "").trim());
  if (!expanded) throw scannerError("Project path is required.");
  const resolved = path.resolve(expanded);
  const parsed = path.parse(resolved);
  const blocked = new Set([
    parsed.root, os.homedir(), path.dirname(os.homedir()), "/System", "/Library", "/Applications",
  ]);
  if (blocked.has(resolved)) throw scannerError("Choose a specific project folder, not a broad system folder.");
  if (!fs.existsSync(resolved)) throw scannerError("That folder does not exist.", 404);
  if (!fs.statSync(resolved).isDirectory()) throw scannerError("Project path must be a folder.");
  return resolved;
}

function runGit(cwd, args, options = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: options.timeout || 15000,
      maxBuffer: 1024 * 1024 * 8,
    }).trim();
  } catch (error) {
    if (options.allowFailure) return "";
    throw scannerError(String(error.stderr || "").trim() || `Git failed: git ${args.join(" ")}`);
  }
}

function listBranches(repoRoot, currentBranch) {
  const branches = [];
  for (const [type, ref] of [["local", "refs/heads"], ["remote", "refs/remotes"]]) {
    const output = runGit(repoRoot, ["for-each-ref", "--format=%(refname:short)|%(objectname)", ref], { allowFailure: true });
    for (const row of output.split("\n").filter(Boolean)) {
      const [name, commit] = row.split("|");
      if (!name || name.endsWith("/HEAD")) continue;
      branches.push({ name, commit, type, current: name === currentBranch });
    }
  }
  const seen = new Set();
  return branches
    .filter((branch) => !seen.has(branch.name) && seen.add(branch.name))
    .sort((a, b) => Number(b.current) - Number(a.current) || a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

function getRepositoryInfo(inputPath) {
  const requestedRoot = resolveRequestedPath(inputPath);
  const repoRoot = runGit(requestedRoot, ["rev-parse", "--show-toplevel"], { allowFailure: true });
  if (!repoRoot) {
    return {
      requestedRoot, repoRoot: "", isGit: false, currentBranch: "", branches: [],
      status: { dirty: false, files: [], count: 0 },
    };
  }
  const currentBranch = runGit(repoRoot, ["branch", "--show-current"], { allowFailure: true })
    || runGit(repoRoot, ["rev-parse", "--short", "HEAD"], { allowFailure: true }) || "detached";
  const statusRows = runGit(repoRoot, ["status", "--short"], { allowFailure: true }).split("\n").filter(Boolean);
  return {
    requestedRoot, repoRoot, isGit: true, currentBranch,
    branches: listBranches(repoRoot, currentBranch),
    status: { dirty: statusRows.length > 0, files: statusRows.slice(0, 80), count: statusRows.length },
  };
}

function ensureInside(child, parent) {
  const relative = path.relative(parent, child);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw scannerError("Scan path must stay inside the selected repository.");
  }
  return relative;
}

function withScanRoot(repoInfo, branchName, callback) {
  const branch = String(branchName || "").trim();
  if (!repoInfo.isGit) {
    if (branch) throw scannerError("Branch selection requires a Git repository.");
    return callback(repoInfo.requestedRoot, { mode: "folder", branch: "", includesUncommitted: true, revision: "folder" });
  }
  if (!branch || branch === repoInfo.currentBranch) {
    const revision = runGit(repoInfo.repoRoot, ["rev-parse", "HEAD"], { allowFailure: true });
    return callback(repoInfo.requestedRoot, {
      mode: "working-tree", branch: repoInfo.currentBranch, includesUncommitted: true, revision,
    });
  }
  if (!repoInfo.branches.some((item) => item.name === branch)) {
    throw scannerError("Branch was not found locally. Fetch it first, then scan again.", 404);
  }
  const tempParent = fs.mkdtempSync(path.join(os.tmpdir(), "function-flow-scan-"));
  const tempRepo = path.join(tempParent, "repo");
  let created = false;
  try {
    runGit(repoInfo.repoRoot, ["worktree", "add", "--detach", tempRepo, branch], { timeout: 30000 });
    created = true;
    const relativeRoot = ensureInside(repoInfo.requestedRoot, repoInfo.repoRoot);
    const scanRoot = path.join(tempRepo, relativeRoot);
    if (!fs.existsSync(scanRoot)) throw scannerError("That subfolder does not exist on the selected branch.", 404);
    return callback(scanRoot, {
      mode: "worktree", branch, includesUncommitted: false,
      revision: runGit(repoInfo.repoRoot, ["rev-parse", branch], { allowFailure: true }),
    });
  } finally {
    if (created) runGit(repoInfo.repoRoot, ["worktree", "remove", "--force", tempRepo], { allowFailure: true, timeout: 30000 });
    fs.rmSync(tempParent, { recursive: true, force: true });
  }
}

function isSecret(fileName) {
  const lower = fileName.toLowerCase();
  return SECRET_NAMES.has(lower) || lower.endsWith(".pem") || lower.endsWith(".key")
    || lower.endsWith(".p12") || lower.endsWith(".pfx") || lower.includes("secret");
}

function collectSourceFiles(root) {
  const files = [];
  const stack = [root];
  let truncated = false;
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith(".git")) stack.push(absolute);
        continue;
      }
      const language = LANGUAGE_BY_EXTENSION.get(path.extname(entry.name).toLowerCase());
      if (!entry.isFile() || !language || isSecret(entry.name) || /\.(?:test|spec)\.[^.]+$/i.test(entry.name)) continue;
      let stat;
      try { stat = fs.statSync(absolute); } catch { continue; }
      if (stat.size > DEFAULT_MAX_BYTES) continue;
      files.push({
        absolute,
        relative: path.relative(root, absolute).split(path.sep).join("/"),
        language,
        size: stat.size,
        mtimeMs: Math.floor(stat.mtimeMs),
      });
      if (files.length >= DEFAULT_MAX_FILES) {
        truncated = true;
        stack.length = 0;
        break;
      }
    }
  }
  files.sort((a, b) => a.relative.localeCompare(b.relative));
  const fingerprint = crypto.createHash("sha1")
    .update(files.map((item) => `${item.relative}:${item.size}:${item.mtimeMs}`).join("|"))
    .digest("hex");
  return { files, truncated, fingerprint };
}

function sourceSlice(source, node, limit = 180) {
  if (!node || !Number.isFinite(node.start) || !Number.isFinite(node.end)) return "";
  return source.slice(node.start, node.end).replace(/\s+/g, " ").trim().slice(0, limit);
}

function propertyName(node) {
  if (!node) return "";
  if (node.type === "Identifier" || node.type === "PrivateName") return node.name || propertyName(node.id);
  if (node.type === "StringLiteral" || node.type === "NumericLiteral") return String(node.value);
  return "";
}

function calleeName(node) {
  if (!node) return "";
  if (node.type === "Identifier" || node.type === "ThisExpression" || node.type === "Super") {
    return node.type === "ThisExpression" ? "this" : node.type === "Super" ? "super" : node.name;
  }
  if (["MemberExpression", "OptionalMemberExpression"].includes(node.type)) {
    const left = calleeName(node.object);
    const right = node.computed ? propertyName(node.property) : propertyName(node.property);
    return [left, right].filter(Boolean).join(".");
  }
  if (["CallExpression", "OptionalCallExpression", "TSNonNullExpression", "AwaitExpression"].includes(node.type)) {
    return calleeName(node.callee || node.expression || node.argument);
  }
  return "";
}

function bindingName(node) {
  if (!node) return "";
  if (node.type === "Identifier") return node.name;
  if (node.type === "AssignmentPattern") return bindingName(node.left);
  if (node.type === "RestElement") return bindingName(node.argument);
  if (node.type === "ObjectPattern") return `{ ${node.properties.map((item) => bindingName(item.value || item.argument)).filter(Boolean).join(", ")} }`;
  if (node.type === "ArrayPattern") return `[${node.elements.map(bindingName).filter(Boolean).join(", ")}]`;
  return "";
}

function typeText(source, annotation) {
  const target = annotation?.typeAnnotation || annotation;
  return sourceSlice(source, target, 120).replace(/^:\s*/, "");
}

function assignedResult(callPath, source) {
  let current = callPath;
  while (current.parentPath && ["AwaitExpression", "TSAsExpression", "TSTypeAssertion", "ParenthesizedExpression"].includes(current.parentPath.node.type)) {
    current = current.parentPath;
  }
  const parent = current.parentPath?.node;
  if (parent?.type === "VariableDeclarator") return sourceSlice(source, parent.id, 100);
  if (parent?.type === "AssignmentExpression") return sourceSlice(source, parent.left, 100);
  return "";
}

function javascriptParserPlugins(language, relative) {
  const plugins = ["decorators-legacy", "classProperties", "classPrivateProperties", "classPrivateMethods", "dynamicImport", "importMeta", "topLevelAwait"];
  if (language === "typescript") plugins.push("typescript");
  if (/\.[jt]sx$/i.test(relative)) plugins.push("jsx");
  return plugins;
}

function analyzeJavascriptFile(file) {
  const source = fs.readFileSync(file.absolute, "utf8");
  const result = { symbols: [], imports: [], routes: [], errors: [] };
  let ast;
  try {
    ast = parse(source, {
      sourceType: "unambiguous",
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      errorRecovery: true,
      plugins: javascriptParserPlugins(file.language, file.relative),
    });
  } catch (error) {
    result.errors.push({ file: file.relative, message: error.message });
    return result;
  }

  const functionSymbols = new WeakMap();
  const lines = source.split(/\r?\n/);
  const makeSymbol = (node, name, kind, pathRef) => {
    if (!node || functionSymbols.has(node)) return functionSymbols.get(node);
    const classParent = pathRef?.findParent((item) => item.isClassDeclaration?.() || item.isClassExpression?.());
    const className = classParent?.node?.id?.name || "";
    const qualifiedName = className ? `${className}.${name}` : name;
    const params = (node.params || []).map((param) => ({
      name: bindingName(param) || sourceSlice(source, param, 80),
      type: typeText(source, param.typeAnnotation),
      default: param.type === "AssignmentPattern" ? sourceSlice(source, param.right, 100) : "",
    })).filter((item) => item.name && !["this"].includes(item.name));
    const parent = pathRef?.parentPath?.node;
    const exportedDefault = parent?.type === "ExportDefaultDeclaration" || pathRef?.parentPath?.parentPath?.node?.type === "ExportDefaultDeclaration";
    const symbol = {
      rawId: `js:${file.relative}:${qualifiedName}:${node.loc?.start.line || 1}:${node.start}`,
      file: file.relative,
      line: node.loc?.start.line || 1,
      endLine: node.loc?.end.line || node.loc?.start.line || 1,
      name,
      qualifiedName,
      kind,
      language: file.language,
      params,
      returnType: typeText(source, node.returnType),
      returns: [], calls: [], operations: [], envVars: [],
      signature: (lines[(node.loc?.start.line || 1) - 1] || sourceSlice(source, node)).trim().slice(0, 240),
      exportedDefault,
    };
    result.symbols.push(symbol);
    functionSymbols.set(node, symbol);
    return symbol;
  };

  traverse(ast, {
    ImportDeclaration(importPath) {
      for (const specifier of importPath.node.specifiers) {
        result.imports.push({
          file: file.relative,
          line: importPath.node.loc?.start.line || 1,
          local: specifier.local.name,
          imported: specifier.type === "ImportDefaultSpecifier" ? "default"
            : specifier.type === "ImportNamespaceSpecifier" ? "*" : propertyName(specifier.imported),
          source: importPath.node.source.value,
        });
      }
    },
    FunctionDeclaration(functionPath) {
      makeSymbol(functionPath.node, functionPath.node.id?.name || "default", functionPath.node.async ? "async function" : "function", functionPath);
    },
    VariableDeclarator(variablePath) {
      const init = variablePath.node.init;
      if (!["ArrowFunctionExpression", "FunctionExpression"].includes(init?.type)) return;
      makeSymbol(init, bindingName(variablePath.node.id) || "anonymous", init.async ? "async function" : "function", variablePath.get("init"));
    },
    ClassMethod(methodPath) {
      makeSymbol(methodPath.node, propertyName(methodPath.node.key) || "method", methodPath.node.async ? "async method" : "method", methodPath);
    },
    ObjectMethod(methodPath) {
      makeSymbol(methodPath.node, propertyName(methodPath.node.key) || "method", methodPath.node.async ? "async method" : "method", methodPath);
    },
  });

  function ownerFor(pathRef) {
    const ownerPath = pathRef.getFunctionParent();
    return ownerPath ? functionSymbols.get(ownerPath.node) : null;
  }

  function ensureInlineHandler(callPath, functionNode, method, routePath) {
    return makeSymbol(functionNode, `${method}_${slug(routePath, "route")}`, "route handler", callPath.get("arguments").find((item) => item.node === functionNode));
  }

  traverse(ast, {
    ReturnStatement(returnPath) {
      const owner = ownerFor(returnPath);
      if (!owner || !returnPath.node.argument) return;
      const value = sourceSlice(source, returnPath.node.argument, 160);
      if (value && !owner.returns.includes(value)) owner.returns.push(value);
    },
    MemberExpression(memberPath) {
      const owner = ownerFor(memberPath);
      if (!owner) return;
      const full = calleeName(memberPath.node);
      const match = full.match(/^(?:process|import\.meta)\.env\.([A-Z][A-Z0-9_]*)$/);
      if (match && !owner.envVars.some((item) => item.name === match[1])) {
        owner.envVars.push({ name: match[1], line: memberPath.node.loc?.start.line || owner.line });
      }
    },
    CallExpression(callPath) {
      const callee = calleeName(callPath.node.callee);
      if (!callee) return;
      const parts = callee.split(".");
      const method = parts.at(-1)?.toLowerCase();
      const routeMethods = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all"]);
      const firstArg = callPath.node.arguments[0];
      const isRoute = parts.length >= 2 && routeMethods.has(method)
        && ["app", "router", "server", "route"].some((name) => parts.at(-2)?.toLowerCase().includes(name))
        && ["StringLiteral", "TemplateLiteral"].includes(firstArg?.type);
      if (isRoute) {
        const routePath = firstArg.type === "StringLiteral" ? firstArg.value : sourceSlice(source, firstArg, 120).replace(/^`|`$/g, "");
        const handler = callPath.node.arguments[1];
        let handlerRawId = "";
        let handlerName = handler?.type === "Identifier" ? handler.name : "";
        if (["ArrowFunctionExpression", "FunctionExpression"].includes(handler?.type)) {
          const symbol = ensureInlineHandler(callPath, handler, method.toUpperCase(), routePath);
          handlerRawId = symbol?.rawId || "";
          handlerName = symbol?.name || handlerName;
        }
        result.routes.push({
          file: file.relative,
          line: callPath.node.loc?.start.line || 1,
          method: method.toUpperCase(), path: routePath, handlerRawId, handlerName,
        });
      }

      const owner = ownerFor(callPath);
      if (!owner) return;
      const args = callPath.node.arguments.slice(0, 8).map((arg) => sourceSlice(source, arg, 120));
      const call = {
        callee,
        line: callPath.node.loc?.start.line || owner.line,
        args,
        assignedTo: assignedResult(callPath, source),
        snippet: sourceSlice(source, callPath.node, 240),
      };
      const lower = callee.toLowerCase();
      const root = lower.split(".")[0];
      const databaseRoot = /^(db|database|prisma|supabase|repository|repo|knex|sequelize|mongoose|redis|sql|pool|connection)$/i.test(root);
      const databaseAction = /\.(find|findone|findmany|findunique|create|insert|update|delete|upsert|select|query|execute|transaction|from|table|get|set|hget|hset|save)(\.|$)/i.test(`.${lower}`);
      const externalRoot = /^(fetch|axios|stripe|paystack|twilio|sendgrid|openai|anthropic|boto3|s3|googleapis)$/i.test(root);
      if (databaseRoot && databaseAction) {
        owner.operations.push({ ...call, kind: "database", label: callee });
      } else if (externalRoot) {
        const url = args[0]?.replace(/^['"`]|['"`]$/g, "");
        owner.operations.push({ ...call, kind: "external", label: root === "fetch" || root === "axios" ? (url || root) : root });
      } else {
        owner.calls.push(call);
      }
    },
  });
  return result;
}

function analyzePythonFiles(root, files) {
  if (!files.length) return { symbols: [], imports: [], routes: [], errors: [] };
  try {
    const output = execFileSync("python3", [path.join(scannerDirectory, "python_analyzer.py")], {
      input: JSON.stringify({ root, files: files.map((item) => item.relative) }),
      encoding: "utf8",
      timeout: 60000,
      maxBuffer: 1024 * 1024 * 20,
    });
    return JSON.parse(output);
  } catch (error) {
    return {
      symbols: [], imports: [], routes: [],
      errors: [{ file: "(python analyzer)", message: String(error.stderr || error.message).trim() }],
    };
  }
}

function analyzeGenericFiles(files) {
  const output = { symbols: [], imports: [], routes: [], errors: [] };
  const definitions = {
    go: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(([^)]*)\)/,
    ruby: /^\s*def\s+([A-Za-z_]\w*[!?=]?)\s*(?:\(([^)]*)\))?/,
    php: /^\s*(?:public\s+|private\s+|protected\s+|static\s+)*function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/i,
    java: /^\s*(?:public|private|protected|static|final|synchronized|abstract|native|\s)+[\w<>,.?[\]]+\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:throws[^{]+)?\{/,
    csharp: /^\s*(?:public|private|protected|internal|static|async|virtual|override|sealed|\s)+[\w<>,.?[\]]+\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/,
  };
  for (const file of files) {
    const pattern = definitions[file.language];
    if (!pattern) continue;
    const lines = fs.readFileSync(file.absolute, "utf8").split(/\r?\n/);
    const symbols = [];
    lines.forEach((line, index) => {
      const match = line.match(pattern);
      if (!match) return;
      const symbol = {
        rawId: `generic:${file.relative}:${match[1]}:${index + 1}`,
        file: file.relative, line: index + 1, endLine: index + 1, name: match[1], qualifiedName: match[1],
        kind: "function", language: file.language,
        params: String(match[2] || "").split(",").map((part) => ({ name: part.trim().split(/\s+/).at(-1) || "arg", type: "", default: "" })).filter((item) => item.name),
        returnType: "", returns: [], calls: [], operations: [], envVars: [], signature: line.trim().slice(0, 240),
        confidence: 0.45,
      };
      symbols.push(symbol);
      output.symbols.push(symbol);
    });
    for (let i = 0; i < symbols.length; i += 1) {
      symbols[i].endLine = (symbols[i + 1]?.line || lines.length + 1) - 1;
      for (let lineIndex = symbols[i].line; lineIndex < symbols[i].endLine; lineIndex += 1) {
        const callPattern = /\b([A-Za-z_]\w*)\s*\(/g;
        for (const match of lines[lineIndex]?.matchAll(callPattern) || []) {
          if (match[1] !== symbols[i].name) {
            symbols[i].calls.push({ callee: match[1], line: lineIndex + 1, args: [], assignedTo: "", snippet: lines[lineIndex].trim().slice(0, 240), confidence: 0.4 });
          }
        }
      }
    }
  }
  return output;
}

function resolveImportFile(fromFile, importSource, existingFiles, language) {
  if (!importSource) return "";
  const fromDirectory = path.posix.dirname(fromFile);
  let base;
  if (language === "python") {
    const relativeDots = importSource.match(/^\.+/)?.[0].length || 0;
    const module = importSource.replace(/^\.+/, "").replace(/\./g, "/");
    base = relativeDots
      ? path.posix.join(fromDirectory, ...Array(Math.max(0, relativeDots - 1)).fill(".."), module)
      : module;
    const candidates = [`${base}.py`, `${base}/__init__.py`];
    return candidates.find((item) => existingFiles.has(path.posix.normalize(item))) || "";
  }
  if (!importSource.startsWith(".")) return "";
  base = path.posix.normalize(path.posix.join(fromDirectory, importSource));
  const withoutRuntimeExtension = base.replace(/\.(?:mjs|cjs|js|jsx)$/i, "");
  const candidates = [base,
    ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].flatMap((ext) => [`${base}${ext}`, `${withoutRuntimeExtension}${ext}`]),
    ...["index.ts", "index.tsx", "index.js", "index.jsx"].map((name) => `${base}/${name}`)];
  return candidates.find((item) => existingFiles.has(item)) || "";
}

function normalizeGraph(raw, files, root, truncated, errors) {
  const symbols = raw.symbols.map((symbol) => ({
    ...symbol,
    id: stableId("symbol", `${symbol.file}:${symbol.qualifiedName}:${symbol.line}`),
    confidence: symbol.confidence ?? (SEMANTIC_LANGUAGES.has(symbol.language) ? 0.96 : 0.45),
  }));
  const rawToId = new Map(symbols.map((symbol) => [symbol.rawId, symbol.id]));
  const byFile = new Map();
  for (const symbol of symbols) {
    if (!byFile.has(symbol.file)) byFile.set(symbol.file, []);
    byFile.get(symbol.file).push(symbol);
  }
  const existingFiles = new Set(files.map((item) => item.relative));
  const importsByFile = new Map();
  for (const imported of raw.imports) {
    const language = files.find((item) => item.relative === imported.file)?.language || "javascript";
    let resolvedFile = resolveImportFile(imported.file, imported.source, existingFiles, language);
    if (language === "python" && resolvedFile.endsWith("/__init__.py") && imported.imported !== "*") {
      const moduleFile = `${path.posix.dirname(resolvedFile)}/${imported.imported}.py`;
      if (existingFiles.has(moduleFile)) resolvedFile = moduleFile;
    }
    if (!importsByFile.has(imported.file)) importsByFile.set(imported.file, new Map());
    importsByFile.get(imported.file).set(imported.local, { ...imported, resolvedFile });
  }

  function symbolNamed(file, name, preferDefault = false) {
    const candidates = byFile.get(file) || [];
    if (preferDefault) {
      const found = candidates.find((item) => item.exportedDefault);
      if (found) return found;
    }
    return candidates.find((item) => item.name === name || item.qualifiedName === name || item.qualifiedName.endsWith(`.${name}`));
  }

  function resolveCall(owner, call) {
    const parts = call.callee.split(".");
    const rootName = parts[0];
    const leafName = parts.at(-1);
    if (["this", "self", "cls", "super"].includes(rootName)) return symbolNamed(owner.file, leafName);
    const local = symbolNamed(owner.file, leafName) || symbolNamed(owner.file, rootName);
    if (local && (parts.length === 1 || ["this", "self", "cls", "super"].includes(rootName))) return local;
    const imported = importsByFile.get(owner.file)?.get(rootName);
    if (imported?.resolvedFile) {
      const desired = imported.imported === "default" ? rootName
        : imported.imported === "*" ? leafName : imported.imported;
      return symbolNamed(imported.resolvedFile, desired, imported.imported === "default")
        || symbolNamed(imported.resolvedFile, leafName);
    }
    return parts.length === 1 ? local : null;
  }

  const edges = [];
  const unresolvedCalls = [];
  for (const symbol of symbols) {
    for (const call of symbol.calls || []) {
      const target = resolveCall(symbol, call);
      if (!target || target.id === symbol.id) {
        unresolvedCalls.push({ ownerId: symbol.id, ...call });
        continue;
      }
      edges.push({
        id: stableId("call", `${symbol.id}:${target.id}:${call.line}:${call.callee}`),
        source: symbol.id,
        target: target.id,
        kind: "call",
        label: call.assignedTo
          ? `${call.assignedTo} = ${target.name}(${(call.args || []).slice(0, 2).join(", ")})`
          : `${target.name}(${(call.args || []).slice(0, 2).join(", ")})`,
        arguments: call.args || [], result: call.assignedTo || "", line: call.line,
        evidence: `${symbol.file}:${call.line} ${call.snippet || ""}`.trim(),
        confidence: Math.min(symbol.confidence, call.confidence ?? 0.92),
      });
    }
  }
  const uniqueEdges = [...new Map(edges.map((edge) => [`${edge.source}:${edge.target}:${edge.line}`, edge])).values()];

  const routes = raw.routes.map((route) => {
    const handlerId = rawToId.get(route.handlerRawId)
      || symbolNamed(route.file, route.handlerName)?.id || "";
    return { ...route, id: stableId("route", `${route.file}:${route.line}:${route.method}:${route.path}`), handlerId };
  });

  const incoming = new Map(symbols.map((item) => [item.id, 0]));
  uniqueEdges.forEach((edge) => incoming.set(edge.target, (incoming.get(edge.target) || 0) + 1));
  const routeHandlers = new Set(routes.map((route) => route.handlerId).filter(Boolean));
  const entrySignals = /^(main|run|start|handle|on[A-Z_]|process|consume|listen|dispatch|execute|webhook|cron|schedule|job|command)/;
  const entrypoints = [];
  for (const route of routes) {
    if (!route.handlerId) continue;
    const symbol = symbols.find((item) => item.id === route.handlerId);
    if (!symbol) continue;
    entrypoints.push({
      id: route.id, symbolId: symbol.id, kind: "HTTP route",
      label: `${route.method} ${route.path}`, detail: symbol.qualifiedName,
      file: route.file, line: route.line,
    });
  }
  for (const symbol of symbols) {
    if (routeHandlers.has(symbol.id)) continue;
    const noIncoming = (incoming.get(symbol.id) || 0) === 0;
    const signalled = entrySignals.test(symbol.name) || /(?:handler|consumer|listener|controller|command|job|task)$/i.test(symbol.name);
    if (!noIncoming && !signalled) continue;
    if (!signalled && !symbol.exportedDefault && symbol.params.length === 0 && (symbol.calls?.length || 0) === 0) continue;
    entrypoints.push({
      id: stableId("entry", symbol.id), symbolId: symbol.id,
      kind: signalled ? "handler/job" : "public/root function",
      label: symbol.qualifiedName, detail: symbol.signature,
      file: symbol.file, line: symbol.line,
    });
  }
  if (!entrypoints.length) {
    symbols.slice(0, 30).forEach((symbol) => entrypoints.push({
      id: stableId("entry", symbol.id), symbolId: symbol.id, kind: "function",
      label: symbol.qualifiedName, detail: symbol.signature, file: symbol.file, line: symbol.line,
    }));
  }

  return {
    root,
    files: files.map(({ relative, language, size }) => ({ path: relative, language, size })),
    symbols, edges: uniqueEdges, routes, entrypoints, unresolvedCalls,
    truncated, errors,
    stats: {
      files: files.length,
      symbols: symbols.length,
      calls: uniqueEdges.length,
      unresolvedCalls: unresolvedCalls.length,
      routes: routes.length,
      databaseOperations: symbols.reduce((sum, item) => sum + item.operations.filter((op) => op.kind === "database").length, 0),
      externalOperations: symbols.reduce((sum, item) => sum + item.operations.filter((op) => op.kind === "external").length, 0),
      languages: Object.fromEntries([...new Set(files.map((item) => item.language))].map((language) => [language, files.filter((item) => item.language === language).length])),
    },
  };
}

function analyzeCodebase(root, cachePrefix) {
  const collected = collectSourceFiles(root);
  const cacheKey = `${cachePrefix}:${collected.fingerprint}`;
  if (analysisCache.has(cacheKey)) return { graph: analysisCache.get(cacheKey), cached: true };
  const raw = { symbols: [], imports: [], routes: [] };
  const errors = [];
  const jsFiles = collected.files.filter((item) => ["javascript", "typescript"].includes(item.language));
  for (const file of jsFiles) {
    const result = analyzeJavascriptFile(file);
    raw.symbols.push(...result.symbols);
    raw.imports.push(...result.imports);
    raw.routes.push(...result.routes);
    errors.push(...result.errors);
  }
  const python = analyzePythonFiles(root, collected.files.filter((item) => item.language === "python"));
  raw.symbols.push(...python.symbols);
  raw.imports.push(...python.imports);
  raw.routes.push(...python.routes);
  errors.push(...python.errors);
  const generic = analyzeGenericFiles(collected.files.filter((item) => !SEMANTIC_LANGUAGES.has(item.language)));
  raw.symbols.push(...generic.symbols);
  raw.imports.push(...generic.imports);
  raw.routes.push(...generic.routes);
  errors.push(...generic.errors);
  const graph = normalizeGraph(raw, collected.files, root, collected.truncated, errors);
  analysisCache.set(cacheKey, graph);
  if (analysisCache.size > 12) analysisCache.delete(analysisCache.keys().next().value);
  return { graph, cached: false };
}

function queryTerms(query) {
  const terms = new Set();
  for (const word of String(query || "").toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean)) {
    if (word.length < 3 || STOP_WORDS.has(word)) continue;
    terms.add(word);
    for (const [key, related] of Object.entries(QUERY_SYNONYMS)) {
      if (word.includes(key) || key.includes(word) || related.includes(word)) {
        terms.add(key);
        related.forEach((item) => terms.add(item));
      }
    }
  }
  return [...terms];
}

function textScore(text, terms) {
  if (!terms.length) return 0;
  const value = String(text || "").toLowerCase();
  return terms.reduce((score, term) => score + (value.includes(term) ? (value.split(term).length - 1) : 0), 0);
}

function reachableSymbols(graph, startId, maxDepth = 10) {
  const outgoing = new Map();
  for (const edge of graph.edges) {
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
    outgoing.get(edge.source).push(edge);
  }
  const depth = new Map([[startId, 0]]);
  const queue = [startId];
  while (queue.length && depth.size < MAX_FLOW_NODES) {
    const current = queue.shift();
    const currentDepth = depth.get(current);
    if (currentDepth >= maxDepth) continue;
    for (const edge of outgoing.get(current) || []) {
      if (depth.has(edge.target)) continue;
      depth.set(edge.target, currentDepth + 1);
      queue.push(edge.target);
    }
  }
  return depth;
}

function buildCatalog(graph) {
  const symbolsById = new Map(graph.symbols.map((item) => [item.id, item]));
  return graph.entrypoints.map((entry) => {
    const depth = reachableSymbols(graph, entry.symbolId);
    const reachable = [...depth.keys()].map((id) => symbolsById.get(id)).filter(Boolean);
    const operations = reachable.flatMap((item) => item.operations || []);
    const searchText = [entry.label, entry.detail, entry.file,
      ...reachable.map((item) => `${item.name} ${item.qualifiedName} ${item.file} ${item.signature}`),
      ...operations.map((item) => `${item.label} ${item.callee} ${(item.args || []).join(" ")}`),
    ].join(" ");
    return {
      ...entry,
      nodeCount: depth.size,
      callCount: graph.edges.filter((edge) => depth.has(edge.source) && depth.has(edge.target)).length,
      databaseCount: operations.filter((item) => item.kind === "database").length,
      externalCount: operations.filter((item) => item.kind === "external").length,
      searchText,
    };
  }).sort((a, b) => b.nodeCount - a.nodeCount || a.label.localeCompare(b.label));
}

function chooseCatalogFlows(catalog, query, requestedIds = []) {
  if (requestedIds.length) {
    const requested = new Set(requestedIds);
    return catalog.filter((item) => requested.has(item.id));
  }
  const terms = queryTerms(query);
  const ranked = catalog.map((item) => ({
    ...item,
    queryScore: textScore(`${item.label} ${item.file}`, terms) * 4 + textScore(item.searchText, terms),
  })).sort((a, b) => b.queryScore - a.queryScore || b.nodeCount - a.nodeCount);
  if (!terms.length) return ranked.slice(0, 1);
  const matches = ranked.filter((item) => item.queryScore > 0);
  if (!matches.length) return [];
  if (/\b(all|every|multiple)\b/i.test(query)) return matches.slice(0, 30);
  return matches.slice(0, Math.min(5, Math.max(1, matches.filter((item) => item.queryScore === matches[0]?.queryScore).length)));
}

function operationNode(owner, operation, index) {
  const id = stableId(operation.kind === "database" ? "db" : "external", `${owner.id}:${operation.kind}:${operation.label}:${operation.line}`);
  const note = [
    `Source: ${owner.file}:${operation.line}`,
    `Call: ${operation.snippet || operation.callee}`,
    operation.args?.length ? `Inputs: ${operation.args.join(", ")}` : "",
    operation.assignedTo ? `Result: ${operation.assignedTo}` : "",
  ].filter(Boolean).join("\n");
  if (operation.kind === "database") {
    return {
      id, type: "databaseNode", position: { x: 0, y: 0 },
      data: { label: operation.label, engine: "database", description: operation.snippet, note, source: { file: owner.file, line: operation.line }, confidence: owner.confidence },
      _ownerId: owner.id, _index: index,
    };
  }
  return {
    id, type: "externalNode", position: { x: 0, y: 0 },
    data: { label: operation.label, service: operation.callee.split(".")[0], description: operation.snippet, note, source: { file: owner.file, line: operation.line }, confidence: owner.confidence },
    _ownerId: owner.id, _index: index,
  };
}

function functionNode(symbol) {
  const returnValue = symbol.returns?.[0] || "result";
  return {
    id: symbol.id, type: "functionNode", position: { x: 0, y: 0 },
    data: {
      variableName: returnValue.length <= 40 && /^[\w.[\]{}]+$/.test(returnValue) ? returnValue : "result",
      functionName: symbol.qualifiedName,
      source: { file: symbol.file, line: symbol.line, endLine: symbol.endLine },
      confidence: symbol.confidence,
      states: [{
        id: `state-${symbol.id}`,
        name: `${symbol.kind} · ${symbol.language}`,
        parentStateKey: null,
        args: symbol.params.map((param, index) => ({
          id: `${symbol.id}-arg-${index + 1}`, name: param.name, spec: param.type || "unknown", note: param.default ? `default: ${param.default}` : "",
        })),
        returns: [{
          id: `${symbol.id}-return-1`, name: returnValue.length < 80 ? returnValue : "result",
          spec: symbol.returnType || "inferred/unknown", note: symbol.returns?.length > 1 ? `Other returns: ${symbol.returns.slice(1).join(" | ")}` : "",
        }],
        extraNote: [`Source: ${symbol.file}:${symbol.line}`, `Signature: ${symbol.signature}`, `Confidence: ${Math.round(symbol.confidence * 100)}%`].join("\n"),
      }],
    },
  };
}

// ----- Abstraction ------------------------------------------------------------
// Instead of rendering every reachable symbol as a top-level node, the builder
// keeps only the "trunk" (the heaviest call path from each entrypoint) at the
// top level. Everything else folds into its caller's data.subflow — the canvas
// expands it in place on double-click. High fan-in helpers collapse into one
// "shared helpers" module envelope, and calls that cross envelope boundaries
// are bundled into single counted edges. Nothing is dropped, only folded.

const TRUNK_MAX_HOPS = Number(process.env.CODEBASE_TRUNK_MAX_HOPS || 8);
const FLAT_MAX_SYMBOLS = Number(process.env.CODEBASE_FLAT_MAX_SYMBOLS || 8);
const UTILITY_MIN_CALLERS = 3;
const HELPERS_ID = "module-shared-helpers";
const ROOT_SCOPE = "";

function buildHierarchy(graph, selectedFlows) {
  const selectedDepth = new Map();
  const membership = new Map();
  const entryIds = new Set();
  selectedFlows.forEach((flow) => {
    const depths = reachableSymbols(graph, flow.symbolId);
    if (!depths.size && flow.symbolId) depths.set(flow.symbolId, 0);
    entryIds.add(flow.symbolId);
    for (const [id, depth] of depths) {
      selectedDepth.set(id, Math.min(selectedDepth.get(id) ?? Infinity, depth));
      if (!membership.has(id)) membership.set(id, []);
      membership.get(id).push(flow.id);
    }
  });

  const callEdges = graph.edges.filter(
    (edge) => selectedDepth.has(edge.source) && selectedDepth.has(edge.target)
  );

  // Primary parent: the deterministic first caller exactly one depth up. This
  // turns the reachable graph into a tree we can fold into subflows.
  const parentOf = new Map();
  for (const edge of [...callEdges].sort((a, b) => a.id.localeCompare(b.id))) {
    if (entryIds.has(edge.target) || parentOf.has(edge.target)) continue;
    if (selectedDepth.get(edge.target) === selectedDepth.get(edge.source) + 1) {
      parentOf.set(edge.target, edge.source);
    }
  }
  const childrenOf = new Map();
  for (const [child, parent] of parentOf) {
    if (!childrenOf.has(parent)) childrenOf.set(parent, []);
    childrenOf.get(parent).push(child);
  }

  // Subtree weight, bottom-up (used to pick the trunk).
  const weight = new Map();
  const byDepthDesc = [...selectedDepth.keys()].sort(
    (a, b) => selectedDepth.get(b) - selectedDepth.get(a)
  );
  for (const id of byDepthDesc) {
    weight.set(id, 1 + (childrenOf.get(id) || []).reduce((sum, child) => sum + (weight.get(child) || 1), 0));
  }

  const callersOf = new Map();
  for (const edge of callEdges) {
    if (!callersOf.has(edge.target)) callersOf.set(edge.target, new Set());
    callersOf.get(edge.target).add(edge.source);
  }

  const symbolsById = new Map(graph.symbols.map((item) => [item.id, item]));
  const flat = selectedDepth.size <= FLAT_MAX_SYMBOLS;

  // High fan-in leaves (loggers, validators, formatters) become one shared
  // envelope instead of hubs with edges from everywhere.
  const utilities = new Set();
  if (!flat) {
    for (const id of selectedDepth.keys()) {
      if (entryIds.has(id)) continue;
      const symbol = symbolsById.get(id);
      if (!symbol) continue;
      const isUtility =
        (callersOf.get(id)?.size || 0) >= UTILITY_MIN_CALLERS &&
        (weight.get(id) || 1) <= 2 &&
        !(symbol.operations || []).length;
      if (isUtility) utilities.add(id);
    }
    // A utility whose parent chain is itself utility stays with its parent.
    for (const id of utilities) {
      let parent = parentOf.get(id);
      if (parent && utilities.has(parent)) utilities.delete(id);
    }
  }

  // Trunk: from each entry, follow the heaviest non-utility child.
  const trunk = new Set();
  const trunkPosition = new Map(); // id -> { row, col } at the root level
  selectedFlows.forEach((flow, flowIndex) => {
    let current = flow.symbolId;
    let column = 0;
    while (current && selectedDepth.has(current) && !trunk.has(current) && column < TRUNK_MAX_HOPS) {
      trunk.add(current);
      trunkPosition.set(current, { row: flowIndex, col: column });
      const next = (childrenOf.get(current) || [])
        .filter((child) => !utilities.has(child) && !trunk.has(child))
        .sort((a, b) => (weight.get(b) || 0) - (weight.get(a) || 0) || a.localeCompare(b))[0];
      current = next;
      column += 1;
    }
  });
  if (flat) {
    // Small flows stay fully visible: everything becomes top-level.
    let extra = 0;
    for (const id of [...selectedDepth.keys()].sort(
      (a, b) => selectedDepth.get(a) - selectedDepth.get(b) || a.localeCompare(b)
    )) {
      if (trunk.has(id)) continue;
      trunk.add(id);
      trunkPosition.set(id, { row: selectedFlows.length + Math.floor(extra / TRUNK_MAX_HOPS), col: extra % TRUNK_MAX_HOPS });
      extra += 1;
    }
  }

  // Orphans (no parent, not entry — e.g. depth ties) also render at the root.
  let orphanCount = 0;
  for (const id of selectedDepth.keys()) {
    if (trunk.has(id) || utilities.has(id) || parentOf.has(id)) continue;
    trunk.add(id);
    trunkPosition.set(id, { row: selectedFlows.length + 1, col: orphanCount % TRUNK_MAX_HOPS });
    orphanCount += 1;
  }

  // Direct scope for every symbol: root, the helpers envelope, or the parent
  // function whose subflow renders it.
  function placementOf(id) {
    if (trunk.has(id)) return ROOT_SCOPE;
    if (utilities.has(id)) return HELPERS_ID;
    const parent = parentOf.get(id);
    if (!parent) return ROOT_SCOPE;
    return parent;
  }

  // Chain of containers from the symbol up to its root-level container.
  function ancestryOf(id) {
    const chain = [id];
    let current = id;
    while (true) {
      const scope = placementOf(current);
      if (scope === ROOT_SCOPE) return chain;
      if (scope === HELPERS_ID) {
        chain.push(HELPERS_ID);
        return chain;
      }
      chain.push(scope);
      current = scope;
    }
  }

  return {
    selectedDepth, membership, entryIds, callEdges, parentOf, childrenOf,
    weight, callersOf, utilities, trunk, trunkPosition, symbolsById, flat,
    placementOf, ancestryOf,
  };
}

// Lay a scope's nodes on a grid: function nodes in call order, each directly
// followed by its op satellites, three columns wide.
function layoutScope(nodes, edges) {
  const incoming = new Set(edges.map((edge) => edge.target));
  const ordered = [];
  const seen = new Set();
  const queue = nodes.filter((node) => !incoming.has(node.id)).map((node) => node.id);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    ordered.push(byId.get(id));
    for (const edge of edges) {
      if (edge.source === id && !seen.has(edge.target) && byId.has(edge.target)) queue.push(edge.target);
    }
  }
  for (const node of nodes) if (!seen.has(node.id)) ordered.push(node);
  ordered.forEach((node, index) => {
    node.position = { x: 30 + (index % 3) * 340, y: 74 + Math.floor(index / 3) * 230 };
  });
  return ordered;
}

function buildFlowDocument(graph, selectedFlows, query, scanMeta, repoInfo) {
  const hierarchy = buildHierarchy(graph, selectedFlows);
  const {
    selectedDepth, membership, callEdges, childrenOf, utilities, trunk,
    trunkPosition, symbolsById, placementOf, ancestryOf,
  } = hierarchy;

  const opEdgesByScope = new Map(); // scope id -> edges created for op satellites
  const scopeNodeLists = new Map(); // scope id -> nodes rendered in that scope

  function pushScopeNode(scope, node) {
    if (!scopeNodeLists.has(scope)) scopeNodeLists.set(scope, []);
    scopeNodeLists.get(scope).push(node);
  }
  function pushOpEdge(scope, edge) {
    if (!opEdgesByScope.has(scope)) opEdgesByScope.set(scope, []);
    opEdgesByScope.get(scope).push(edge);
  }

  // Operation satellites always sit next to their owner, in the owner's scope.
  function attachOperations(symbol, scope, limit) {
    (symbol.operations || []).slice(0, limit).forEach((operation, index) => {
      const node = operationNode(symbol, operation, index);
      delete node._ownerId;
      delete node._index;
      pushScopeNode(scope, node);
      pushOpEdge(scope, {
        id: stableId("edge", `${symbol.id}:${node.id}`), source: symbol.id, target: node.id,
        type: "step", animated: true,
        label: operation.assignedTo ? `${operation.assignedTo} ← ${operation.callee}` : operation.callee,
        data: { flow: { arguments: operation.args || [], result: operation.assignedTo || "", evidence: `${symbol.file}:${operation.line} ${operation.snippet}`, confidence: symbol.confidence } },
      });
    });
  }

  // Build one symbol's node, recursively folding its subtree into a subflow.
  function buildSymbolNode(symbolId, scope) {
    const symbol = symbolsById.get(symbolId);
    const node = functionNode(symbol);
    const children = (childrenOf.get(symbolId) || []).filter(
      (child) => !trunk.has(child) && !utilities.has(child) && placementOf(child) === symbolId
    );
    if (children.length) {
      for (const child of children) buildSymbolNode(child, symbolId);
      const innerNodes = scopeNodeLists.get(symbolId) || [];
      const innerFunctions = innerNodes.filter((item) => item.type === "functionNode").length;
      node.data.subflow = { nodes: innerNodes, edges: [] }; // edges attached later
      node.data.abstract = {
        functions: innerFunctions,
        nodes: innerNodes.length,
      };
      node.data.states[0].extraNote += `\nAbstracted: ${innerFunctions} inner function(s) folded here. Double-click to open, or ask the chat about "${symbol.name}".`;
    }
    const envNames = (symbol.envVars || []).map((env) => env.name);
    if (envNames.length && scope !== ROOT_SCOPE) {
      node.data.states[0].extraNote += `\nEnv: ${envNames.join(", ")}`;
    }
    pushScopeNode(scope, node);
    attachOperations(symbol, scope, scope === ROOT_SCOPE ? 12 : 8);
    return node;
  }

  // Root-level function nodes (trunk + orphans).
  for (const id of trunk) buildSymbolNode(id, ROOT_SCOPE);

  // Shared helpers envelope.
  if (utilities.size) {
    for (const id of utilities) buildSymbolNode(id, HELPERS_ID);
  }

  // Call edges: same scope → real edge in that scope; crossing scopes → one
  // bundled edge between the boundary containers, with the calls listed.
  const edgesByScope = new Map();
  const bundles = new Map();
  for (const edge of callEdges) {
    const sourceChain = ancestryOf(edge.source);
    const targetChain = ancestryOf(edge.target);
    if (sourceChain.includes(edge.target) || targetChain.includes(edge.source)) continue; // containment
    let i = sourceChain.length - 1;
    let j = targetChain.length - 1;
    let scope = ROOT_SCOPE;
    if (sourceChain[i] === targetChain[j]) {
      while (i > 0 && j > 0 && sourceChain[i - 1] === targetChain[j - 1]) { i -= 1; j -= 1; }
      scope = sourceChain[i];
      i -= 1;
      j -= 1;
    }
    const source = sourceChain[Math.max(i, 0)];
    const target = targetChain[Math.max(j, 0)];
    if (source === target) continue;
    const key = `${scope}|${source}|${target}`;
    if (!bundles.has(key)) {
      bundles.set(key, {
        scope, source, target,
        direct: source === edge.source && target === edge.target,
        label: edge.label.slice(0, 100),
        calls: [],
        confidence: edge.confidence,
      });
    }
    const bundle = bundles.get(key);
    bundle.calls.push({ label: edge.label.slice(0, 100), arguments: edge.arguments, result: edge.result, evidence: edge.evidence });
    bundle.confidence = Math.max(bundle.confidence, edge.confidence);
  }
  for (const bundle of bundles.values()) {
    const count = bundle.calls.length;
    const first = bundle.calls[0];
    const edge = {
      id: stableId("edge", `${bundle.scope}:${bundle.source}:${bundle.target}`),
      source: bundle.source, target: bundle.target, type: "step", animated: true,
      label: count === 1 ? bundle.label : `${count} calls`,
      data: {
        flow: {
          arguments: first.arguments || [], result: first.result || "",
          evidence: bundle.calls.slice(0, 3).map((call) => call.evidence).join("\n"),
          confidence: bundle.confidence,
          ...(count > 1 ? { bundled: { count, calls: bundle.calls.slice(0, 8) } } : {}),
        },
      },
    };
    if (!edgesByScope.has(bundle.scope)) edgesByScope.set(bundle.scope, []);
    edgesByScope.get(bundle.scope).push(edge);
  }
  for (const [scope, opEdges] of opEdgesByScope) {
    if (!edgesByScope.has(scope)) edgesByScope.set(scope, []);
    edgesByScope.get(scope).push(...opEdges);
  }

  // Attach subflow edges + lay out every nested scope.
  const allNodesById = new Map();
  for (const list of scopeNodeLists.values()) {
    for (const node of list) allNodesById.set(node.id, node);
  }
  for (const [scope, list] of scopeNodeLists) {
    if (scope === ROOT_SCOPE || scope === HELPERS_ID) continue;
    const owner = allNodesById.get(scope);
    if (!owner) continue;
    const scopeEdges = (edgesByScope.get(scope) || []).filter(
      (edge) => list.some((node) => node.id === edge.source) && list.some((node) => node.id === edge.target)
    );
    layoutScope(list, scopeEdges);
    owner.data.subflow = { nodes: list, edges: scopeEdges };
  }

  // Root layout: trunk columns left→right, satellites stacked under each owner,
  // helpers envelope at the bottom.
  const rootNodes = scopeNodeLists.get(ROOT_SCOPE) || [];
  const satelliteRows = new Map();
  const envNodes = new Map();
  const rootEdges = edgesByScope.get(ROOT_SCOPE) || [];
  let maxRow = 0;
  for (const position of trunkPosition.values()) maxRow = Math.max(maxRow, position.row);
  const rowY = (row) => 140 + row * 720;

  for (const node of rootNodes) {
    if (node.type === "functionNode" && trunkPosition.has(node.id)) {
      const position = trunkPosition.get(node.id);
      node.position = { x: 80 + position.col * 400, y: rowY(position.row) };
    }
  }
  // Env vars for trunk symbols render as satellites too.
  for (const id of trunk) {
    const symbol = symbolsById.get(id);
    for (const env of symbol?.envVars || []) {
      const envId = stableId("env", env.name);
      if (!envNodes.has(envId)) {
        envNodes.set(envId, {
          id: envId, type: "variableNode", position: { x: 0, y: 0 },
          data: { name: env.name, valueType: "environment variable", value: "", note: "Referenced from source code; value intentionally not read.", source: { file: symbol.file, line: env.line } },
          _ownerId: id,
        });
      }
      rootEdges.push({
        id: stableId("edge", `${envId}:${id}`), source: envId, target: id,
        type: "step", animated: true, label: "configuration",
        data: { flow: { arguments: [env.name], result: "", evidence: `${symbol.file}:${env.line}`, confidence: symbol.confidence } },
      });
    }
  }
  const satellites = [...rootNodes.filter((node) => node.type !== "functionNode"), ...envNodes.values()];
  for (const node of satellites) {
    const ownerId = node._ownerId
      || rootEdges.find((edge) => edge.target === node.id && trunkPosition.has(edge.source))?.source
      || rootEdges.find((edge) => edge.source === node.id && trunkPosition.has(edge.target))?.target;
    const owner = trunkPosition.get(ownerId) || { row: 0, col: 0 };
    const key = `${owner.row}:${owner.col}`;
    const stacked = satelliteRows.get(key) || 0;
    node.position = { x: 80 + owner.col * 400, y: rowY(owner.row) + 280 + stacked * 200 };
    satelliteRows.set(key, stacked + 1);
    delete node._ownerId;
  }
  rootNodes.push(...envNodes.values());

  if (utilities.size) {
    const helperNodes = scopeNodeLists.get(HELPERS_ID) || [];
    const helperEdges = (edgesByScope.get(HELPERS_ID) || []).filter(
      (edge) => helperNodes.some((node) => node.id === edge.source) && helperNodes.some((node) => node.id === edge.target)
    );
    layoutScope(helperNodes, helperEdges);
    rootNodes.push({
      id: HELPERS_ID, type: "moduleNode",
      position: { x: 80, y: rowY(maxRow) + 280 + 3 * 200 + 120 },
      data: {
        label: "shared helpers",
        description: `${utilities.size} high fan-in function(s) used across this flow`,
        count: utilities.size,
        subflow: { nodes: helperNodes, edges: helperEdges },
      },
    });
  }

  // Instruction-driven opening: query terms that name a folded symbol expand
  // its envelope chain on load.
  const expandedNodeIds = new Set();
  const terms = queryTerms(query);
  if (terms.length) {
    let expanded = 0;
    for (const id of selectedDepth.keys()) {
      if (expanded >= 5) break;
      if (placementOf(id) === ROOT_SCOPE) continue;
      const symbol = symbolsById.get(id);
      if (!symbol || !textScore(`${symbol.name} ${symbol.qualifiedName}`, terms)) continue;
      for (const container of ancestryOf(id).slice(1)) expandedNodeIds.add(container);
      expanded += 1;
    }
  }

  const functionIds = [...selectedDepth.keys()];
  const selectedStateByNodeId = Object.fromEntries(functionIds.map((id) => [id, `state-${id}`]));
  const trunkNames = [...trunkPosition.entries()]
    .filter(([id, position]) => position.row === 0 && symbolsById.has(id))
    .sort((a, b) => a[1].col - b[1].col)
    .map(([id]) => symbolsById.get(id).name);

  return {
    name: selectedFlows.length > 1
      ? `${path.basename(repoInfo.requestedRoot)} · ${selectedFlows.length} flows`
      : `${path.basename(repoInfo.requestedRoot)} · ${selectedFlows[0]?.label || query || "code flow"}`,
    summary: {
      functions: functionIds.length,
      shownAtTopLevel: trunk.size,
      folded: functionIds.length - trunk.size,
      helpers: utilities.size,
      trunk: trunkNames,
      databases: [...new Set(functionIds.flatMap((id) => (symbolsById.get(id)?.operations || []).filter((op) => op.kind === "database").map((op) => op.label)))],
      externals: [...new Set(functionIds.flatMap((id) => (symbolsById.get(id)?.operations || []).filter((op) => op.kind === "external").map((op) => op.label)))],
    },
    document: {
      nodes: rootNodes,
      edges: rootEdges,
      selectedStateByNodeId,
      expandedNodeIds: [...expandedNodeIds],
      flows: selectedFlows.map((item) => {
        const flow = { ...item };
        delete flow.searchText;
        delete flow._index;
        flow.nodeIds = [...membership.entries()].filter(([, ids]) => ids.includes(flow.id)).map(([id]) => id);
        return flow;
      }),
      scan: {
        rootPath: repoInfo.requestedRoot, repoRoot: repoInfo.repoRoot,
        branch: scanMeta.branch, mode: scanMeta.mode, includesUncommitted: scanMeta.includesUncommitted,
        query, filesScanned: graph.stats.files, truncated: graph.truncated,
        generatedAt: new Date().toISOString(), languages: graph.stats.languages,
      },
    },
  };
}

function publicCatalog(catalog, query = "") {
  const terms = queryTerms(query);
  return catalog.map(({ searchText, ...item }) => ({
    ...item,
    relevance: terms.length ? textScore(`${item.label} ${item.file}`, terms) * 4 + textScore(searchText, terms) : 0,
  })).sort((a, b) => b.relevance - a.relevance || b.nodeCount - a.nodeCount);
}

function analyzeForRequest(repoInfo, branch, callback) {
  return withScanRoot(repoInfo, branch, (scanRoot, scanMeta) => {
    const relative = repoInfo.repoRoot ? ensureInside(repoInfo.requestedRoot, repoInfo.repoRoot) : repoInfo.requestedRoot;
    const cachePrefix = `${repoInfo.repoRoot || repoInfo.requestedRoot}:${relative}:${scanMeta.branch}:${scanMeta.revision}:${scanMeta.includesUncommitted}`;
    const { graph, cached } = analyzeCodebase(scanRoot, cachePrefix);
    return callback(graph, scanMeta, cached);
  });
}

export function inspectRepository(inputPath) {
  const info = getRepositoryInfo(inputPath);
  return {
    name: path.basename(info.requestedRoot), rootPath: info.requestedRoot, repoRoot: info.repoRoot,
    isGit: info.isGit, currentBranch: info.currentBranch, branches: info.branches, status: info.status,
  };
}

export function discoverRepositoryFlows({ inputPath, branch = "", query = "" }) {
  const repoInfo = getRepositoryInfo(inputPath);
  return analyzeForRequest(repoInfo, branch, (graph, scanMeta, cached) => {
    const catalog = buildCatalog(graph);
    return {
      name: path.basename(repoInfo.requestedRoot), rootPath: repoInfo.requestedRoot,
      branch: scanMeta.branch, mode: scanMeta.mode, includesUncommitted: scanMeta.includesUncommitted,
      cached, stats: graph.stats, truncated: graph.truncated, errors: graph.errors,
      semanticLanguages: [...SEMANTIC_LANGUAGES],
      flows: publicCatalog(catalog, query).slice(0, 100),
      suggestions: publicCatalog(catalog).slice(0, 6).map((item) => `show me the ${item.label} flow`),
    };
  });
}

// Loose symbol lookup used for "what happens inside X" style requests.
function findSymbol(graph, reference) {
  const needle = String(reference || "").trim().toLowerCase();
  if (!needle) return null;
  return (
    graph.symbols.find((symbol) => symbol.id === reference) ||
    graph.symbols.find((symbol) => symbol.qualifiedName.toLowerCase() === needle) ||
    graph.symbols.find((symbol) => symbol.name.toLowerCase() === needle) ||
    graph.symbols.find((symbol) => symbol.qualifiedName.toLowerCase().includes(needle)) ||
    null
  );
}

function focusFlowFor(symbol) {
  return {
    id: `focus-${symbol.id}`, symbolId: symbol.id, kind: "function focus",
    label: symbol.qualifiedName, detail: symbol.signature,
    file: symbol.file, line: symbol.line,
  };
}

export function scanRepository({ inputPath, branch = "", query = "", flowIds = [], focusSymbol = "" }) {
  const repoInfo = getRepositoryInfo(inputPath);
  return analyzeForRequest(repoInfo, branch, (graph, scanMeta, cached) => {
    const catalog = buildCatalog(graph);
    let selected;
    if (focusSymbol) {
      const symbol = findSymbol(graph, focusSymbol);
      if (!symbol) throw scannerError(`No function matching “${focusSymbol}” was found in the index.`, 422);
      selected = [focusFlowFor(symbol)];
    } else {
      selected = chooseCatalogFlows(catalog, query, Array.isArray(flowIds) ? flowIds : []);
    }
    if (!selected.length) {
      throw scannerError(
        query
          ? `No discovered flow matched “${query}”. Refresh the catalogue and select an entrypoint explicitly.`
          : "No executable entrypoints were found in this folder.",
        422
      );
    }
    const payload = buildFlowDocument(graph, selected, query, scanMeta, repoInfo);
    return {
      ...payload,
      scan: {
        rootPath: repoInfo.requestedRoot, repoRoot: repoInfo.repoRoot,
        branch: scanMeta.branch, mode: scanMeta.mode, includesUncommitted: scanMeta.includesUncommitted,
        cached, stats: graph.stats, truncated: graph.truncated, errors: graph.errors,
        selectedFlows: selected.map((selectedFlow) => {
          const item = { ...selectedFlow };
          delete item.searchText;
          delete item._index;
          return item;
        }),
      },
    };
  });
}

// Compact symbol records for external consumers (the live-attach prober).
export function getSymbols({ inputPath, branch = "", ids = [] }) {
  const repoInfo = getRepositoryInfo(inputPath);
  return analyzeForRequest(repoInfo, branch, (graph) => {
    const wanted = ids?.length ? new Set(ids) : null;
    return {
      rootPath: repoInfo.requestedRoot,
      symbols: graph.symbols
        .filter((symbol) => !wanted || wanted.has(symbol.id))
        .map((symbol) => ({
          id: symbol.id,
          name: symbol.name,
          qualifiedName: symbol.qualifiedName,
          file: symbol.file,
          line: symbol.line,
          endLine: symbol.endLine,
          params: (symbol.params || []).map((param) => ({ name: param.name })),
        })),
    };
  });
}

// ----- Runtime traces -----------------------------------------------------------
// Annotate harness events (runner/protocol.md) with the symbol ids of the
// indexed functions they hit, so a trace can be laid onto a canvas document.

export function mapTraceEvents({ inputPath, branch = "", events = [] }) {
  const repoInfo = getRepositoryInfo(inputPath);
  return analyzeForRequest(repoInfo, branch, (graph) => {
    const byFile = new Map();
    for (const symbol of graph.symbols) {
      if (!byFile.has(symbol.file)) byFile.set(symbol.file, []);
      byFile.get(symbol.file).push(symbol);
    }

    const symbolBySeq = new Map();
    const mapped = events.map((event) => {
      if (event.kind !== "call") return event;
      let best = null;
      let bestScore = Infinity;
      for (const symbol of byFile.get(event.file) || []) {
        const nameMatch = symbol.name === event.fn || symbol.qualifiedName.endsWith(`.${event.fn}`);
        const startDelta = Math.abs(event.line - symbol.line);
        const inRange = event.line >= symbol.line && event.line <= (symbol.endLine || symbol.line + 2);
        let score = Infinity;
        if (nameMatch && startDelta <= 3) score = startDelta;
        else if (nameMatch && inRange) score = 20 + startDelta;
        else if (startDelta <= 1) score = 40 + startDelta;
        else if (inRange) score = 200 + startDelta;
        if (score < bestScore) {
          bestScore = score;
          best = symbol;
        }
      }
      const symbolId = bestScore === Infinity ? null : best.id;
      if (symbolId) symbolBySeq.set(event.seq, symbolId);
      return { ...event, symbolId };
    });

    return {
      events: mapped.map((event) =>
        event.kind === "return" || event.kind === "throw"
          ? { ...event, symbolId: symbolBySeq.get(event.of) || null }
          : event
      ),
    };
  });
}

// ----- Chat -------------------------------------------------------------------
// Deterministic half of the chat feature: classify the question, build a
// grounded diagram for it, compose a plain-text answer from the graph, and
// prepare a compact context digest an LLM can refine the prose with. No source
// code leaves this function — only symbol names, signatures, and locations.

const FOCUS_PATTERNS = [
  /\b(?:inside|open up|expand|unfold|drill (?:in|into)|zoom (?:in|into)|what happens (?:in|inside)|detail|break down)\s+(?:the\s+)?(?:function\s+)?[`"']?([\w.$/-]+)[`"']?/i,
  /\bhow (?:does|do)\s+[`"']?([\w.$/-]+)[`"']?\s+work/i,
];

function extractFocusReference(question) {
  for (const pattern of FOCUS_PATTERNS) {
    const match = String(question || "").match(pattern);
    if (match?.[1]) return match[1].replace(/[?.!,;:]+$/, "");
  }
  return "";
}

function describeSummary(summary) {
  const parts = [];
  if (summary.trunk?.length) parts.push(`Main path: ${summary.trunk.join(" → ")}.`);
  if (summary.folded > 0) parts.push(`${summary.folded} more function(s) are folded into envelopes — double-click a node with the ⊕ badge to open it, or ask me about one by name.`);
  if (summary.helpers > 0) parts.push(`${summary.helpers} shared helper(s) are grouped in the "shared helpers" envelope.`);
  if (summary.databases?.length) parts.push(`Datastores touched: ${summary.databases.slice(0, 6).join(", ")}.`);
  if (summary.externals?.length) parts.push(`External calls: ${summary.externals.slice(0, 6).join(", ")}.`);
  return parts.join(" ");
}

function buildModelContext(graph, symbolIds, catalog, maxSymbols = 40) {
  const symbolsById = new Map(graph.symbols.map((item) => [item.id, item]));
  const lines = [
    `Languages: ${Object.entries(graph.stats.languages).map(([language, count]) => `${language} (${count} files)`).join(", ")}`,
    `Index: ${graph.stats.symbols} functions, ${graph.stats.calls} resolved calls, ${graph.stats.routes} routes.`,
    `Entrypoints: ${catalog.slice(0, 12).map((item) => `${item.label} [${item.kind}]`).join("; ")}`,
    "",
    "Relevant functions:",
  ];
  const edgesBySource = new Map();
  for (const edge of graph.edges) {
    if (!edgesBySource.has(edge.source)) edgesBySource.set(edge.source, []);
    edgesBySource.get(edge.source).push(edge);
  }
  for (const id of symbolIds.slice(0, maxSymbols)) {
    const symbol = symbolsById.get(id);
    if (!symbol) continue;
    const calls = (edgesBySource.get(id) || []).map((edge) => symbolsById.get(edge.target)?.name).filter(Boolean);
    const operations = (symbol.operations || []).map((operation) => `${operation.kind}:${operation.label}`);
    lines.push(
      `- ${symbol.qualifiedName}${symbol.signature ? ` ${symbol.signature}` : ""} — ${symbol.file}:${symbol.line}` +
      (calls.length ? ` | calls: ${[...new Set(calls)].slice(0, 8).join(", ")}` : "") +
      (operations.length ? ` | ops: ${operations.slice(0, 6).join(", ")}` : "")
    );
  }
  return lines.join("\n").slice(0, 9000);
}

// Execute a diagram plan chosen by the chat model. The model only *scopes*
// the diagram (which flow, which function, what to open); the graph builds it,
// so every node stays grounded in source. Returns null when nothing matches.
export function executeChatAction({ inputPath, branch = "", action = {}, question = "" }) {
  const repoInfo = getRepositoryInfo(inputPath);
  return analyzeForRequest(repoInfo, branch, (graph, scanMeta) => {
    const catalog = buildCatalog(graph);
    let selected = [];

    if (action.kind === "focus" && action.focusSymbol) {
      const symbol = findSymbol(graph, action.focusSymbol);
      if (symbol) selected = [focusFlowFor(symbol)];
    } else if (action.kind === "flow") {
      if (Array.isArray(action.flowIds) && action.flowIds.length) {
        selected = catalog.filter((item) => action.flowIds.includes(item.id)).slice(0, 3);
      }
      if (!selected.length && action.flowQuery) {
        selected = chooseCatalogFlows(catalog, action.flowQuery);
      }
    }

    if (!selected.length) return null;
    // Names in `open` ride the existing query-driven expansion, so the model
    // can unfold specific envelopes on load.
    const openQuery = [question, ...(action.open || [])].filter(Boolean).join(" ");
    return buildFlowDocument(graph, selected, openQuery, scanMeta, repoInfo);
  });
}

export function chatRepository({ inputPath, branch = "", question = "" }) {
  const repoInfo = getRepositoryInfo(inputPath);
  return analyzeForRequest(repoInfo, branch, (graph, scanMeta) => {
    const catalog = buildCatalog(graph);
    const focusReference = extractFocusReference(question);
    const focusSymbolMatch = focusReference ? findSymbol(graph, focusReference) : null;
    const terms = queryTerms(question);

    let intent = "overview";
    let selected = [];
    if (focusSymbolMatch) {
      intent = "focus";
      selected = [focusFlowFor(focusSymbolMatch)];
    } else if (terms.length) {
      selected = chooseCatalogFlows(catalog, question);
      if (selected.length) intent = "flow";
      else {
        // The question may name a non-entrypoint function directly.
        const direct = graph.symbols.find((symbol) => terms.some((term) => symbol.name.toLowerCase() === term))
          || graph.symbols.find((symbol) => terms.some((term) => symbol.name.toLowerCase().includes(term) && term.length >= 4));
        if (direct) {
          intent = "focus";
          selected = [focusFlowFor(direct)];
        }
      }
    }
    if (intent === "overview" && catalog.length) {
      selected = chooseCatalogFlows(catalog, "");
    }

    let payload = null;
    try {
      if (selected.length) payload = buildFlowDocument(graph, selected, question, scanMeta, repoInfo);
    } catch {
      payload = null;
    }

    const answerParts = [];
    if (intent === "focus") {
      const symbol = graph.symbols.find((item) => item.id === selected[0].symbolId);
      answerParts.push(`Here is what happens inside ${symbol.qualifiedName} (${symbol.file}:${symbol.line}).`);
      if (payload?.summary) answerParts.push(describeSummary(payload.summary));
    } else if (intent === "flow") {
      answerParts.push(
        selected.length === 1
          ? `Best match: ${selected[0].label} (${selected[0].kind}, ${selected[0].file}:${selected[0].line}) reaching ${selected[0].nodeCount} function(s).`
          : `Found ${selected.length} matching flows: ${selected.map((flow) => flow.label).join("; ")}.`
      );
      if (payload?.summary) answerParts.push(describeSummary(payload.summary));
    } else {
      answerParts.push(
        `This repository indexes ${graph.stats.files} source files, ${graph.stats.symbols} functions and ${graph.stats.calls} resolved calls` +
        ` (${Object.keys(graph.stats.languages).join(", ")}).`
      );
      const top = catalog.slice(0, 5).map((item) => `${item.label} [${item.kind}]`);
      if (top.length) answerParts.push(`Biggest entrypoints: ${top.join("; ")}. Ask for one of these, or "what happens inside <function>".`);
      if (payload?.summary && selected.length) answerParts.push(`I attached the largest flow (${selected[0].label}) as a starting point. ${describeSummary(payload.summary)}`);
    }

    const contextSymbolIds = payload
      ? (payload.document.flows || []).flatMap((flow) => flow.nodeIds || [])
      : catalog.slice(0, 10).map((item) => item.symbolId);
    const context = buildModelContext(graph, [...new Set(contextSymbolIds)], catalog);

    return {
      intent,
      answer: answerParts.filter(Boolean).join("\n\n"),
      payload,
      context,
      matches: publicCatalog(catalog, question).slice(0, 5),
      // Compact candidate list the LLM can choose diagrams from.
      flowsForModel: publicCatalog(catalog, question).slice(0, 12).map((item) => ({
        id: item.id, label: item.label, kind: item.kind,
        file: item.file, line: item.line, nodeCount: item.nodeCount,
        databaseCount: item.databaseCount, externalCount: item.externalCount,
      })),
      stats: graph.stats,
      branch: scanMeta.branch,
    };
  });
}

export const scannerConfig = {
  supportedLanguages: [...new Set(LANGUAGE_BY_EXTENSION.values())],
  semanticLanguages: [...SEMANTIC_LANGUAGES],
  defaultPath: process.env.CODEBASE_DEFAULT_PATH ? path.resolve(expandHome(process.env.CODEBASE_DEFAULT_PATH)) : "",
};
