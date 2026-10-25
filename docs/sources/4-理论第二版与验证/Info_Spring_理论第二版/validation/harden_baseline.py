#!/usr/bin/env python3
"""Replace baseline assert statements without changing their predicates.

Uses AST locations but edits original text, preserving ordinary comments and code.
Does not overwrite the original. The generated test rejects mutations under -O too.
"""
import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
source = ROOT / 'inputs' / 'verify_unified_original.py'
target = ROOT / 'validation' / 'verify_unified_hardened.py'
text = source.read_text(encoding='utf-8')
lines = text.splitlines(keepends=True)
changes = []
for node in ast.walk(ast.parse(text)):
    if isinstance(node, ast.Assert):
        condition = ast.get_source_segment(text, node.test)
        if condition is None:
            raise RuntimeError('Missing source segment')
        indent = ' ' * node.col_offset
        diagnostic = f'Baseline predicate failed at original line {node.lineno}: {ast.unparse(node.test)}'
        replacement = (indent + f'if not ({condition}):\n' + indent + '    ' +
                       f'raise RuntimeError({diagnostic!r})\n')
        changes.append((node.lineno - 1, node.end_lineno, replacement))
for start, end, replacement in sorted(changes, reverse=True):
    lines[start:end] = [replacement]
patched = ''.join(lines)
patched = patched.replace('    args = parser.parse_args()\n', '    args = parser.parse_args()\n    args.out.unlink(missing_ok=True)  # remove a previous PASS before rerunning\n')
patched = patched.replace('The assertions intentionally compare', 'The explicit checks intentionally compare')
if any(isinstance(n, ast.Assert) for n in ast.walk(ast.parse(patched))):
    raise RuntimeError('An assert statement survived')
target.write_text(patched, encoding='utf-8')
print({'replaced_asserts':len(changes), 'target':str(target)})
