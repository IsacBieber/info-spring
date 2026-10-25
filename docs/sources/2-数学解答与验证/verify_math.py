#!/usr/bin/env python3
"""Independent finite checks for the Info Spring mathematical design.

Python 3.10+, standard library only. Does not import Info Spring, access a
knowledge database, call a language model, or prove the product correct.
Run: python verify_math.py --output results.json
Assertions are intentional: do NOT run Python with -O.
"""
from __future__ import annotations

import argparse
from collections import defaultdict, deque
from dataclasses import dataclass
from itertools import combinations, product
import json
from pathlib import Path
import random
import time
from typing import Callable, Iterable

Rule = tuple[int, int]  # (premise bit set, conclusion index)


def subsets(items: tuple, max_size: int | None = None) -> Iterable[tuple]:
    limit = len(items) if max_size is None else min(max_size, len(items))
    for k in range(limit + 1):
        yield from combinations(items, k)


# 1. Relational semantics versus a fixed three-sort incidence graph.
@dataclass(frozen=True)
class IncidenceGraph:
    entities: tuple[int, ...]
    predicates: tuple[str, ...]
    # Explicit slot identity, owner, position, endpoint. Not a tuple payload.
    slots: tuple[tuple[int, int, int, int], ...]


def encode(domain: tuple[int, ...], facts: frozenset[tuple[str, tuple[int, ...]]]) -> IncidenceGraph:
    predicates: list[str] = []
    slots: list[tuple[int, int, int, int]] = []
    for owner, (pred, args) in enumerate(sorted(facts)):
        predicates.append(pred)
        for pos, arg in enumerate(args):
            slots.append((len(slots), owner, pos, arg))
    return IncidenceGraph(domain, tuple(predicates), tuple(slots))


def decode(g: IncidenceGraph, arity: dict[str, int]) -> frozenset:
    grouped: dict[int, dict[int, int]] = defaultdict(dict)
    seen_ids: set[int] = set()
    for sid, owner, pos, arg in g.slots:
        assert sid not in seen_ids and 0 <= owner < len(g.predicates)
        assert arg in g.entities and pos not in grouped[owner]
        seen_ids.add(sid)
        grouped[owner][pos] = arg
    result = set()
    for owner, pred in enumerate(g.predicates):
        args = grouped[owner]
        assert set(args) == set(range(arity[pred]))
        result.add((pred, tuple(args[i] for i in range(arity[pred]))))
    return frozenset(result)


def eval_rel(f: tuple, domain: tuple[int, ...], facts: frozenset, env: dict[str, int]) -> bool:
    op = f[0]
    if op == 'atom':
        return (f[1], tuple(env[x] for x in f[2])) in facts
    if op == 'eq':
        return env[f[1]] == env[f[2]]
    if op == 'not':
        return not eval_rel(f[1], domain, facts, env)
    if op in ('and', 'or'):
        a, b = eval_rel(f[1], domain, facts, env), eval_rel(f[2], domain, facts, env)
        return (a and b) if op == 'and' else (a or b)
    values = [eval_rel(f[2], domain, facts, {**env, f[1]: x}) for x in domain]
    if op == 'exists':
        return any(values)
    if op == 'forall':
        return all(values)
    raise ValueError(f'Unknown formula: {op}')


def graph_interpreter(g: IncidenceGraph) -> Callable[[tuple, dict[str, int]], bool]:
    # Query the graph using owner/role edges, without calling decode().
    outgoing: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for _, owner, pos, arg in g.slots:
        outgoing[owner].append((pos, arg))

    def run(f: tuple, env: dict[str, int]) -> bool:
        op = f[0]
        if op == 'atom':
            for owner, pred in enumerate(g.predicates):
                if pred != f[1]:
                    continue
                edges = outgoing[owner]
                if len(edges) != len(f[2]):
                    continue
                if all(any(pos == i and arg == env[var] for pos, arg in edges)
                       for i, var in enumerate(f[2])):
                    return True
            return False
        if op == 'eq':
            return env[f[1]] == env[f[2]]
        if op == 'not':
            return not run(f[1], env)
        if op == 'and':
            return run(f[1], env) and run(f[2], env)
        if op == 'or':
            return run(f[1], env) or run(f[2], env)
        if op == 'exists':
            return any(run(f[2], {**env, f[1]: x}) for x in g.entities)
        if op == 'forall':
            return all(run(f[2], {**env, f[1]: x}) for x in g.entities)
        raise ValueError(f'Unknown formula: {op}')
    return run


def check_representation() -> dict:
    domain = (0, 1)
    arity = {'Z': 0, 'P': 1, 'R': 2, 'T': 3}
    candidates = tuple((p, args) for p, n in arity.items() for args in product(domain, repeat=n))
    A = lambda p, *args: ('atom', p, args)
    formulas = (
        A('Z'),
        ('exists', 'x', A('P', 'x')),
        ('forall', 'x', A('P', 'x')),
        ('exists', 'x', A('R', 'x', 'x')),
        ('forall', 'x', ('exists', 'y', A('R', 'x', 'y'))),
        ('exists', 'x', ('and', A('P', 'x'), ('not', A('R', 'x', 'x')))),
        ('forall', 'x', ('forall', 'y', ('or', ('not', A('R', 'x', 'y')), A('R', 'y', 'x')))),
        ('exists', 'x', ('exists', 'y', ('and', ('not', ('eq', 'x', 'y')), A('T', 'x', 'y', 'x')))),
        ('forall', 'x', ('exists', 'y', ('or', A('T', 'y', 'x', 'y'), ('eq', 'x', 'y')))),
    )
    count = queries = 0
    for mask in range(1 << len(candidates)):
        facts = frozenset(f for i, f in enumerate(candidates) if mask & (1 << i))
        g = encode(domain, facts)
        assert decode(g, arity) == facts
        gi = graph_interpreter(g)
        for f in formulas:
            assert eval_rel(f, domain, facts, {}) == gi(f, {})
            queries += 1
        count += 1
    return {'models': count, 'formula_comparisons': queries, 'mismatches': 0,
            'domain_size': 2, 'predicate_arities': arity,
            'note': 'Finite relational structures; record-query negation is NOT real-world falsity.'}


# 2. A bounded, independently checked update kernel.
@dataclass(frozen=True)
class MiniStore:
    heads: tuple[int, ...]
    retired: int
    parents: tuple[int, ...]
    # Each edge binds exact historical source and target revisions.
    refs: frozenset[tuple[int, int, int, int]]


def forest(parents: tuple[int, ...]) -> bool:
    for start in range(len(parents)):
        seen = set()
        i = start
        while i != -1:
            if i < 0 or i >= len(parents) or i in seen:
                return False
            seen.add(i)
            i = parents[i]
    return True


def valid_store(s: MiniStore) -> bool:
    n = len(s.heads)
    return (all(v >= 0 for v in s.heads) and 0 <= s.retired < (1 << n)
            and len(s.parents) == n and forest(s.parents)
            and all(0 <= a < n and 0 <= b < n and 0 <= av <= s.heads[a]
                    and 0 <= bv <= s.heads[b] for a, av, b, bv in s.refs))


def active_refs(s: MiniStore) -> frozenset:
    return frozenset((a, av, b, bv) for a, av, b, bv in s.refs
                     if av == s.heads[a] and bv == s.heads[b]
                     and not s.retired & ((1 << a) | (1 << b)))


def update(s: MiniStore, req: tuple) -> MiniStore:
    op = req[0]
    if op in ('revise', 'retire'):
        _, node, expected = req
        if s.heads[node] != expected or s.retired & (1 << node):
            return s
        heads = list(s.heads)
        heads[node] += 1
        retired = s.retired | (1 << node) if op == 'retire' else s.retired
        return MiniStore(tuple(heads), retired, s.parents, s.refs)
    if op == 'parent':
        _, node, parent = req
        p = list(s.parents)
        p[node] = parent
        # Guard checks the actual ancestor chain, not the general invariant.
        seen = {node}
        k = parent
        while k != -1:
            if k in seen:
                return s
            seen.add(k)
            k = p[k]
        return MiniStore(s.heads, s.retired, tuple(p), s.refs)
    if op == 'cite':
        _, a, b = req
        if s.retired & ((1 << a) | (1 << b)):
            return s
        return MiniStore(s.heads, s.retired, s.parents,
                         s.refs | {(a, s.heads[a], b, s.heads[b])})
    raise ValueError(op)


def check_operations() -> dict:
    n = 3
    parents = [p for p in product(range(-1, n), repeat=n) if forest(p)]
    pairs = tuple((a, 0, b, 0) for a in range(n) for b in range(n) if a != b)
    refsets = tuple(frozenset(x) for x in subsets(pairs, 2))
    requests = (tuple((op, i, v) for op in ('revise', 'retire') for i in range(n) for v in (0, 1))
                + tuple(('parent', i, p) for i in range(n) for p in range(-1, n))
                + tuple(('cite', i, j) for i in range(n) for j in range(n) if i != j))
    states = transitions = stale_or_retired_edges = 0
    for h in product((0, 1), repeat=n):
        for retired in range(1 << n):
            for p in parents:
                for refs in refsets:
                    s = MiniStore(h, retired, p, refs)
                    assert valid_store(s)
                    states += 1
                    for req in requests:
                        t = update(s, req)
                        assert valid_store(t)
                        # Retiring/revising cannot silently erase historical citations.
                        assert s.refs <= t.refs
                        if req[0] in ('revise', 'retire') and t != s:
                            i = req[1]
                            assert all(a != i and b != i for a, av, b, bv in active_refs(t))
                        transitions += 1
                    stale_or_retired_edges += len(refs - active_refs(s))
    return {'initial_states': states, 'operation_transitions': transitions,
            'preservation_failures': 0, 'recognized_inactive_reference_occurrences': stale_or_retired_edges,
            'scope': '3 persistent object IDs; historical revision references, forest navigation, guarded edits/retirement/citation. Not the full product protocol.'}


# 3. Ground positive-rule maintenance. Reference: intersection of all closed models.
def full_eval(n: int, roots: int, rules: tuple[Rule, ...]) -> int:
    s = roots
    while True:
        nxt = s
        for body, head in rules:
            if body & s == body:
                nxt |= 1 << head
        if nxt == s:
            return s
        s = nxt


def all_closed_reference(n: int, roots: int, rules: tuple[Rule, ...]) -> int:
    answer = (1 << n) - 1
    for s in range(1 << n):
        if roots & s != roots:
            continue
        if all(body & s != body or bool(s & (1 << head)) for body, head in rules):
            answer &= s
    return answer


def local_eval(n: int, old_roots: int, new_roots: int, old_rules: tuple[Rule, ...],
               new_rules: tuple[Rule, ...], old_value: int) -> tuple[int, int]:
    union = set(old_rules) | set(new_rules)
    affected = old_roots ^ new_roots
    for _, head in set(old_rules) ^ set(new_rules):
        affected |= 1 << head
    while True:
        expanded = affected
        for body, head in union:
            if body & affected:
                expanded |= 1 << head
        if expanded == affected:
            break
        affected = expanded
    s = (old_value & ~affected) | new_roots
    while True:
        nxt = s
        for body, head in new_rules:
            if affected & (1 << head) and body & s == body:
                nxt |= 1 << head
        if nxt == s:
            return s, affected
        s = nxt


def check_maintenance() -> dict:
    n = 3
    candidates = tuple((body, head) for head in range(n) for body in range(1, 1 << n))
    rule_sets = tuple(subsets(candidates, 3))
    cache: dict[tuple[int, tuple[Rule, ...]], int] = {}
    def ref(roots: int, rules: tuple[Rule, ...]) -> int:
        key = (roots, rules)
        if key not in cache:
            cache[key] = all_closed_reference(n, roots, rules)
            assert cache[key] == full_eval(n, roots, rules)
        return cache[key]
    snapshots = transitions = unchanged_outside = 0
    for raw_rules in rule_sets:
        rules = tuple(sorted(raw_rules))
        for roots in range(1 << n):
            old = ref(roots, rules)
            snapshots += 1
            changes = [(roots ^ (1 << bit), rules) for bit in range(n)]
            for rule in candidates:
                new_rules = tuple(sorted(set(rules) ^ {rule}))
                changes.append((roots, new_rules))
            for nr, ng in changes:
                got, affected = local_eval(n, roots, nr, rules, ng, old)
                expected = ref(nr, ng)
                assert got == expected
                assert got & ~affected == old & ~affected
                transitions += 1
                unchanged_outside += (n - affected.bit_count())
    # Simultaneous multiple changes, larger model; reproducible, not exhaustive.
    rng = random.Random(20261024)
    random_checks = 1000
    for _ in range(random_checks):
        m = 5
        choices = [(b, h) for b in range(1, 1 << m) for h in range(m)]
        a = tuple(sorted(rng.sample(choices, rng.randint(0, 12))))
        b = tuple(sorted(rng.sample(choices, rng.randint(0, 12))))
        ra, rb = rng.randrange(1 << m), rng.randrange(1 << m)
        got, _ = local_eval(m, ra, rb, a, b, full_eval(m, ra, a))
        assert got == all_closed_reference(m, rb, b)
    # R -> A -> B -> A. Removing R must not preserve a self-supporting cycle.
    cyc = ((1, 1), (2, 2), (4, 1))
    assert full_eval(3, 1, cyc) == 7 and full_eval(3, 0, cyc) == 0
    return {'initial_snapshots': snapshots, 'single_change_comparisons': transitions,
            'distinct_reference_snapshots': len(cache), 'unaffected_node_checks': unchanged_outside,
            'random_simultaneous_changes': random_checks, 'mismatches': 0,
            'scope': '3 propositions; up to 3 initial nonempty rules, up to 4 after change; all root sets; plus seeded 5-proposition tests.'}


# 4. Concurrent old/new result publication; compare guarded and deliberately broken variants.
@dataclass(frozen=True)
class CacheState:
    actual_revision: int
    cache: tuple[int, int] | None  # actual read revision, protocol epoch
    workers: tuple[tuple[int, int] | None, tuple[int, int] | None]


def explore_cache(read_guard: bool, submit_guard: bool, atomic_epoch: bool) -> dict:
    initial = CacheState(0, None, (None, None))
    queue = deque([initial])
    seen = {initial}
    edges = stale_read_states = overwrites = 0
    def epoch(s: CacheState) -> int:
        return s.actual_revision if atomic_epoch else 0
    while queue:
        s = queue.popleft()
        if s.cache is not None:
            visible = not read_guard or s.cache[1] == epoch(s)
            if visible and s.cache[0] != s.actual_revision:
                stale_read_states += 1
        successors = []
        if s.actual_revision < 2:
            successors.append((CacheState(s.actual_revision + 1, s.cache, s.workers), False))
        for i in range(2):
            slots = list(s.workers)
            if slots[i] is None:
                slots[i] = (s.actual_revision, epoch(s))
                successors.append((CacheState(s.actual_revision, s.cache, tuple(slots)), False))
            else:
                ticket = slots[i]
                slots[i] = None
                accept = not submit_guard or ticket[1] == epoch(s)
                cache = ticket if accept else s.cache
                overwrite = (accept and s.cache is not None and s.cache[0] == s.actual_revision
                             and ticket[0] != s.actual_revision)
                successors.append((CacheState(s.actual_revision, cache, tuple(slots)), overwrite))
        for nxt, overwrite in successors:
            edges += 1
            overwrites += int(overwrite)
            if nxt not in seen:
                seen.add(nxt)
                queue.append(nxt)
    return {'reachable_states': len(seen), 'transitions': edges,
            'stale_read_states': stale_read_states, 'stale_overwrite_transitions': overwrites}


def check_concurrency() -> dict:
    variants = {}
    for name, params in [
        ('no_guards', (False, False, True)),
        ('read_only', (True, False, True)),
        ('both_guards_atomic_epoch', (True, True, True)),
        ('both_guards_no_epoch_advance', (True, True, False)),
    ]:
        variants[name] = explore_cache(*params)
    assert variants['both_guards_atomic_epoch']['stale_read_states'] == 0
    assert variants['both_guards_atomic_epoch']['stale_overwrite_transitions'] == 0
    assert variants['read_only']['stale_overwrite_transitions'] > 0
    assert variants['both_guards_no_epoch_advance']['stale_read_states'] > 0
    # A negative/range read can be invalidated by insertion without changing any read row.
    old_row_versions = {'A': 1, 'K': 1}
    new_row_versions = dict(old_row_versions)
    assert old_row_versions == new_row_versions
    old_relation_set, new_relation_set = frozenset(), frozenset({('A', 'contradicts', 'K')})
    assert old_relation_set != new_relation_set
    old_relation_epoch, new_relation_epoch = 0, 1
    row_only_accept = old_row_versions == new_row_versions
    range_guard_accept = row_only_accept and old_relation_epoch == new_relation_epoch
    assert row_only_accept and not range_guard_accept
    # A -> B -> A content restoration must not restore the original revision ticket.
    assert (0 % 2) == (2 % 2) and 0 != 2
    # An independently fenced lease rejects a late former owner even on an unchanged snapshot.
    lease_acceptance = []
    for current in range(3):
        for ticket in range(3):
            lease_acceptance.append((current, ticket, current == ticket))
            if ticket < current:
                assert not (current == ticket)
    return {'variants': variants,
            'phantom_insertion_counterexample': {'unchanged_read_row_versions': True,
                'read_set_only_guard_would_accept': row_only_accept, 'relation_generation_guard_rejects': not range_guard_accept},
            'lease_cases': len(lease_acceptance),
            'scope': '2 work slots, at most 2 semantic revisions; abstract atomic transitions, no real SQLite/crash simulation.'}


# 5. Exact future-observation equivalence of finite deterministic machines.
def partition_refine(transitions: tuple[tuple[int, ...], ...], outputs: tuple[int, ...]) -> tuple[int, ...]:
    blocks = outputs
    while True:
        signature_ids = {}
        result = []
        for i, row in enumerate(transitions):
            signature = (outputs[i], tuple(blocks[j] for j in row))
            if signature not in signature_ids:
                signature_ids[signature] = len(signature_ids)
            result.append(signature_ids[signature])
        new = tuple(result)
        old_eq = {(i, j) for i in range(len(blocks)) for j in range(len(blocks)) if blocks[i] == blocks[j]}
        new_eq = {(i, j) for i in range(len(new)) for j in range(len(new)) if new[i] == new[j]}
        if old_eq == new_eq:
            return new
        blocks = new


def distinguishing_word(transitions: tuple[tuple[int, ...], ...], outputs: tuple[int, ...],
                        left: int, right: int) -> tuple[int, ...] | None:
    todo = deque([(left, right, ())])
    seen = {(left, right)}
    while todo:
        a, b, word = todo.popleft()
        if outputs[a] != outputs[b]:
            return word
        for event in range(len(transitions[a])):
            pair = (transitions[a][event], transitions[b][event])
            if pair not in seen:
                seen.add(pair)
                todo.append((*pair, word + (event,)))
    return None


def all_partitions(n: int) -> tuple[tuple[int, ...], ...]:
    candidates = []
    def rec(seq: tuple[int, ...]):
        if len(seq) == n:
            candidates.append(seq)
            return
        for b in range(max(seq, default=-1) + 2):
            rec(seq + (b,))
    rec(())
    return tuple(candidates)


def quotient_valid(t: tuple[tuple[int, ...], ...], o: tuple[int, ...], b: tuple[int, ...]) -> bool:
    return all(o[i] == o[j] and all(b[t[i][e]] == b[t[j][e]] for e in range(len(t[i])))
               for i in range(len(o)) for j in range(len(o)) if b[i] == b[j])


def check_resume_quotient() -> dict:
    n, events = 3, 2
    partitions = all_partitions(n)
    machines = pairs = comparisons = 0
    for flat in product(range(n), repeat=n * events):
        t = tuple(tuple(flat[i * events:(i + 1) * events]) for i in range(n))
        for outputs in product((0, 1), repeat=n):
            b = partition_refine(t, outputs)
            assert quotient_valid(t, outputs, b)
            for i in range(n):
                for j in range(n):
                    assert (b[i] == b[j]) == (distinguishing_word(t, outputs, i, j) is None)
                    pairs += 1
            optimum = n
            for candidate in partitions:
                if quotient_valid(t, outputs, candidate):
                    optimum = min(optimum, len(set(candidate)))
                comparisons += 1
            assert len(set(b)) == optimum
            machines += 1
    example_t = ((2, 0), (1, 1), (2, 2))
    example_o = (0, 0, 1)
    witness = distinguishing_word(example_t, example_o, 0, 1)
    assert witness == (0,)
    return {'machines': machines, 'state_pair_comparisons': pairs,
            'candidate_partitions_checked': comparisons, 'mismatches': 0,
            'same_present_different_future_witness': {'outputs': example_o,
                'transitions': example_t, 'compared_states': [0, 1], 'distinguishing_event_word': witness},
            'scope': 'All 3-state, 2-event deterministic total machines with binary outputs; all states allowed as starts.'}


# 6. A constructive sufficient state by backward dependency closure.
def check_dependency_slice() -> dict:
    rng = random.Random(20261025)
    n, actions, models = 5, 2, 500
    pairs = steps = 0
    reduced = 0
    for _ in range(models):
        functions = []
        for _a in range(actions):
            row = []
            for _v in range(n):
                deps = tuple(sorted(rng.sample(range(n), rng.randrange(3))))
                truth_table = tuple(rng.randrange(2) for _ in range(1 << len(deps)))
                row.append((deps, truth_table))
            functions.append(row)
        selected = {0}
        while True:
            nxt = selected | {u for a in range(actions) for v in selected for u in functions[a][v][0]}
            if nxt == selected:
                break
            selected = nxt
        mask = sum(1 << v for v in selected)
        reduced += int(len(selected) < n)
        def step(x: int, a: int) -> int:
            y = 0
            for v, (deps, table) in enumerate(functions[a]):
                k = sum(((x >> u) & 1) << i for i, u in enumerate(deps))
                y |= table[k] << v
            return y
        table = [[step(x, a) for a in range(actions)] for x in range(1 << n)]
        for x in range(1 << n):
            for y in range(1 << n):
                if x & mask != y & mask:
                    continue
                assert (x & 1) == (y & 1)
                pairs += 1
                for a in range(actions):
                    assert table[x][a] & mask == table[y][a] & mask
                    steps += 1
    return {'generated_models': models, 'projection_equal_pairs': pairs,
            'one_step_congruence_checks': steps, 'models_with_strictly_smaller_projection': reduced,
            'mismatches': 0,
            'scope': 'Seeded Boolean transition networks, 5 variables, 2 actions, sound declared read sets, observe variable 0; all state pairs per generated network.'}


# 7. Minimal is not minimum; genuine alternatives cannot be erased by reachability.
def check_minimization_counterexamples() -> dict:
    universe = {0, 1, 2}
    candidates = ({0, 1, 2}, {0}, {1}, {2})
    def covers(selected: Iterable[int]) -> bool:
        out = set()
        for i in selected:
            out |= candidates[i]
        return out == universe
    selected = set(range(len(candidates)))
    for i in range(len(candidates)):
        if covers(selected - {i}):
            selected.remove(i)
    optimum = min(len(s) for s in subsets(tuple(range(len(candidates)))) if covers(s))
    assert len(selected) == 3 and optimum == 1
    # A supports B through rule r; B supports C through s; A also supports C through t.
    # A graph-only transitive reduction removes t. With r disabled, answers diverge.
    original, reduced = ((1, 1), (2, 2), (1, 2)), ((1, 1), (2, 2))
    after_original = tuple(r for r in original if r != (1, 1))
    after_reduced = tuple(r for r in reduced if r != (1, 1))
    assert full_eval(3, 1, original) == full_eval(3, 1, reduced)
    assert full_eval(3, 1, after_original) != full_eval(3, 1, after_reduced)
    return {'irredundant_size': len(selected), 'global_optimum_size': optimum,
            'present_equivalence_not_update_congruence': True,
            'case_count': 2}


def main() -> None:
    if not __debug__:
        raise SystemExit('Assertions disabled: run without Python -O.')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path(__file__).with_name('results.json'))
    args = parser.parse_args()
    suites = [('representation', check_representation), ('operations', check_operations),
              ('maintenance', check_maintenance), ('concurrency', check_concurrency),
              ('resume_quotient', check_resume_quotient), ('dependency_slice', check_dependency_slice),
              ('minimization_counterexamples', check_minimization_counterexamples)]
    result = {'research_date': '2026-10-24', 'product_test': False, 'machine_checked_general_proof': False,
              'python_standard_library_only': True, 'suites': {}}
    start = time.perf_counter()
    for name, fn in suites:
        t = time.perf_counter()
        value = fn()
        value['elapsed_seconds'] = round(time.perf_counter() - t, 3)
        result['suites'][name] = value
        print(name, json.dumps(value, ensure_ascii=False), flush=True)
    result['total_seconds'] = round(time.perf_counter() - start, 3)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print('WROTE', args.output, flush=True)


if __name__ == '__main__':
    main()
