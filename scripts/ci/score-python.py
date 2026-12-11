#!/usr/bin/env python3
from __future__ import annotations

import ast
import json
import sys
from typing import Any


def _is_fn(node: ast.AST) -> bool:
    return isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))


def _walk_this_function(fn: ast.AST):
    for child in ast.iter_child_nodes(fn):
        yield from _walk_skipping_nested(child)


def _walk_skipping_nested(node: ast.AST):
    yield node
    if _is_fn(node):
        return
    for child in ast.iter_child_nodes(node):
        yield from _walk_skipping_nested(child)


def cyclomatic(fn: ast.AST) -> int:
    score = 1
    for node in _walk_this_function(fn):
        if isinstance(
            node,
            (ast.If, ast.IfExp, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler),
        ):
            score += 1
        elif isinstance(node, ast.BoolOp):
            score += max(0, len(node.values) - 1)
        elif isinstance(node, ast.comprehension):
            score += 1 + len(node.ifs)
        elif isinstance(node, ast.Assert):
            score += 1
    return score


def _logical_op(node: ast.AST):
    if isinstance(node, ast.BoolOp):
        return type(node.op)
    return None


def cognitive(fn: ast.AST) -> int:
    score = 0

    def visit(node: ast.AST, nest: int, parent: ast.AST | None = None) -> None:
        nonlocal score
        if node is not fn and _is_fn(node):
            return

        if isinstance(node, ast.If):
            visit_if(node, nest)
            return
        if isinstance(node, (ast.For, ast.AsyncFor, ast.While)):
            score += 1 + nest
            for child in ast.iter_child_nodes(node):
                visit(child, nest + 1, node)
            return
        if isinstance(node, ast.ExceptHandler):
            score += 1 + nest
            for child in ast.iter_child_nodes(node):
                visit(child, nest + 1, node)
            return
        if isinstance(node, ast.IfExp):
            score += 1 + nest
            visit(node.test, nest, node)
            visit(node.body, nest + 1, node)
            visit(node.orelse, nest + 1, node)
            return
        if isinstance(node, ast.BoolOp):
            continues = _logical_op(parent) is type(node.op)
            if not continues:
                score += 1
            for child in node.values:
                visit(child, nest, node)
            return
        for child in ast.iter_child_nodes(node):
            visit(child, nest, node)

    def visit_if(node: ast.If, nest: int, is_else_if: bool = False) -> None:
        nonlocal score
        score += 1 if is_else_if else 1 + nest
        visit(node.test, nest, node)
        for stmt in node.body:
            visit(stmt, nest + 1, node)
        if not node.orelse:
            return
        if len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If):
            visit_if(node.orelse[0], nest, True)
            return
        score += 1
        for stmt in node.orelse:
            visit(stmt, nest + 1, node)

    for child in ast.iter_child_nodes(fn):
        visit(child, 0, fn)
    return score


def functions_in(tree: ast.AST) -> list[dict[str, Any]]:
    found: list[dict[str, Any]] = []

    class Collector(ast.NodeVisitor):
        def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
            self._record(node)
            self.generic_visit(node)

        def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
            self._record(node)
            self.generic_visit(node)

        def _record(self, node: ast.AST) -> None:
            end = getattr(node, "end_lineno", node.lineno) or node.lineno
            found.append(
                {
                    "name": node.name,
                    "line": node.lineno,
                    "loc": end - node.lineno + 1,
                    "cyclomatic": cyclomatic(node),
                    "cognitive": cognitive(node),
                }
            )

    Collector().visit(tree)
    return found


def score_path(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8", errors="replace") as handle:
        text = handle.read()
    try:
        tree = ast.parse(text, filename=path)
        parse_errors = 0
    except SyntaxError:
        return {
            "fileName": path,
            "parseErrors": 1,
            "functions": [],
        }
    return {
        "fileName": path,
        "parseErrors": parse_errors,
        "functions": functions_in(tree),
    }


def main() -> None:
    paths = json.load(sys.stdin)
    if not isinstance(paths, list):
        raise SystemExit("expected a JSON array of paths on stdin")
    json.dump([score_path(path) for path in paths], sys.stdout)


if __name__ == "__main__":
    main()
