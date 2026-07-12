// Babel transform that wraps every function in a project file with
// enter/return/throw/exit probes. The probes are installed on globalThis by
// the harness before any user module loads.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const babel = require("@babel/core");
const presetTypescript = require("@babel/preset-typescript");

const TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);

function functionDisplayName(path, t) {
  const node = path.node;
  if (node.id?.name) return node.id.name;
  if (t.isClassMethod(node) || t.isObjectMethod(node)) {
    if (t.isIdentifier(node.key)) return node.key.name;
    if (t.isStringLiteral(node.key)) return node.key.value;
  }
  const parent = path.parent;
  if (t.isVariableDeclarator(parent) && t.isIdentifier(parent.id)) return parent.id.name;
  if (t.isAssignmentExpression(parent) && t.isIdentifier(parent.left)) return parent.left.name;
  if (t.isObjectProperty(parent) && t.isIdentifier(parent.key)) return parent.key.name;
  if (t.isClassProperty?.(parent) && t.isIdentifier(parent.key)) return parent.key.name;
  return "anonymous";
}

// Best-effort expression that reproduces each parameter's value by name.
function paramCaptures(params, t) {
  const properties = [];
  params.forEach((param, index) => {
    let key = `arg${index + 1}`;
    let value = null;

    const target = t.isAssignmentPattern(param) ? param.left : param;
    if (t.isIdentifier(target)) {
      key = target.name;
      value = t.identifier(target.name);
    } else if (t.isRestElement(target) && t.isIdentifier(target.argument)) {
      key = `...${target.argument.name}`;
      value = t.identifier(target.argument.name);
    } else if (t.isObjectPattern(target)) {
      const shorthand = [];
      for (const property of target.properties) {
        const inner = t.isObjectProperty(property) ? property.value : property.argument;
        const resolved = t.isAssignmentPattern(inner) ? inner.left : inner;
        if (t.isIdentifier(resolved)) {
          shorthand.push(
            t.objectProperty(t.identifier(resolved.name), t.identifier(resolved.name), false, true)
          );
        }
      }
      value = t.objectExpression(shorthand);
    } else if (t.isArrayPattern(target)) {
      const elements = target.elements.map((element) => {
        const resolved = t.isAssignmentPattern(element) ? element?.left : element;
        return t.isIdentifier(resolved) ? t.identifier(resolved.name) : t.nullLiteral();
      });
      value = t.arrayExpression(elements);
    }

    if (value) {
      properties.push(t.objectProperty(t.stringLiteral(key), value));
    } else {
      properties.push(t.objectProperty(t.stringLiteral(key), t.stringLiteral("[complex pattern]")));
    }
  });
  return t.objectExpression(properties);
}

// Names of top-level functions in this module, so the runner can invoke even the
// ones the module never exports.
function topLevelFunctionNames(programPath, t) {
  const names = new Set();
  for (const statement of programPath.node.body) {
    const declaration = t.isExportNamedDeclaration(statement) || t.isExportDefaultDeclaration(statement)
      ? statement.declaration
      : statement;
    if (t.isFunctionDeclaration(declaration) && declaration.id?.name) {
      names.add(declaration.id.name);
    } else if (t.isVariableDeclaration(declaration)) {
      for (const declarator of declaration.declarations) {
        if (
          t.isIdentifier(declarator.id) &&
          (t.isArrowFunctionExpression(declarator.init) || t.isFunctionExpression(declarator.init))
        ) {
          names.add(declarator.id.name);
        }
      }
    }
  }
  return [...names];
}

function instrumentPlugin(relativeFile) {
  return ({ types: t }) => ({
    visitor: {
      Program: {
        exit(programPath) {
          if (programPath.node.__ffRegistered) return;
          programPath.node.__ffRegistered = true;
          const names = topLevelFunctionNames(programPath, t);
          if (!names.length) return;
          programPath.pushContainer(
            "body",
            t.expressionStatement(
              t.logicalExpression(
                "&&",
                t.identifier("__ffRegisterInternals"),
                t.callExpression(t.identifier("__ffRegisterInternals"), [
                  t.stringLiteral(relativeFile),
                  t.objectExpression(
                    names.map((name) =>
                      t.objectProperty(t.identifier(name), t.identifier(name), false, true)
                    )
                  ),
                ])
              )
            )
          );
        },
      },

      Function(path) {
        if (path.node.__ffInstrumented) return;
        path.node.__ffInstrumented = true;

        const line = path.node.loc?.start.line;
        if (!line) return;
        // Wrapping getters/setters and constructors is fine; skip generated
        // helpers without a real body.
        if (!path.node.body) return;

        const name = functionDisplayName(path, t);
        const cid = path.scope.generateUidIdentifier("ffc");

        // Arrow with an expression body -> block body so we can wrap it.
        if (!t.isBlockStatement(path.node.body)) {
          path.node.body = t.blockStatement([t.returnStatement(path.node.body)]);
        }

        // return X  =>  return __ffRet(cid, X)   (this function only)
        path.traverse({
          Function(inner) {
            inner.skip();
          },
          ReturnStatement(returnPath) {
            if (returnPath.node.__ffInstrumented) return;
            returnPath.node.__ffInstrumented = true;
            returnPath.node.argument = t.callExpression(t.identifier("__ffRet"), [
              t.cloneNode(cid),
              returnPath.node.argument || t.identifier("undefined"),
            ]);
          },
        });

        const enter = t.variableDeclaration("const", [
          t.variableDeclarator(
            cid,
            t.callExpression(t.identifier("__ffEnter"), [
              t.stringLiteral(relativeFile),
              t.numericLiteral(line),
              t.stringLiteral(name),
              paramCaptures(path.node.params, t),
            ])
          ),
        ]);

        const catchParam = path.scope.generateUidIdentifier("ffe");
        const wrapped = t.blockStatement([
          enter,
          t.tryStatement(
            t.blockStatement(path.node.body.body),
            t.catchClause(
              catchParam,
              t.blockStatement([
                t.expressionStatement(
                  t.callExpression(t.identifier("__ffThrow"), [t.cloneNode(cid), t.cloneNode(catchParam)])
                ),
                t.throwStatement(t.cloneNode(catchParam)),
              ])
            ),
            t.blockStatement([
              t.expressionStatement(t.callExpression(t.identifier("__ffExit"), [t.cloneNode(cid)])),
            ])
          ),
        ]);

        path.get("body").replaceWith(wrapped);
      },
    },
  });
}

export function instrumentSource(source, { filename, relativeFile }) {
  const isTs = TS_EXTENSIONS.has(filename.slice(filename.lastIndexOf(".")));
  const result = babel.transformSync(source, {
    filename,
    configFile: false,
    babelrc: false,
    sourceMaps: "inline",
    presets: isTs ? [presetTypescript] : [],
    plugins: [instrumentPlugin(relativeFile)],
    parserOpts: {
      sourceType: "unambiguous",
      allowReturnOutsideFunction: true,
      plugins: [
        "jsx",
        "decorators-legacy",
        "classProperties",
        "dynamicImport",
        "importAttributes",
        "topLevelAwait",
      ],
    },
  });
  return result.code;
}
