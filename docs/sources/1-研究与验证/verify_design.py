#!/usr/bin/env python3
"""Independent finite models for the Info Spring design proposal.

Python standard library only. No imports from Info Spring, no network access,
no access to a user's knowledge base, and no LLM calls.

Run: python verify_design.py --output model-results.json
All counts are exhaustive only within the finite bounds described in output.
They are not product tests, semantic accuracy estimates, or fault probabilities.
"""
from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import math
import platform
import sys
import time
from collections import deque
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Iterable

Rule = tuple[int, int]  # (premise bitmask, conclusion index)


def closure_scan(n: int, roots: int, rules: tuple[Rule, ...]) -> int:
    """Simple synchronous fixed-point implementation, not the worklist."""
    current = roots
    while True:
        nxt = current
        for premises, head in rules:
            if current & premises == premises:
                nxt |= 1 << head
        if nxt == current:
            return current
        current = nxt


def closure_worklist(n: int, roots: int, rules: tuple[Rule, ...]) -> tuple[int, dict[int, int]]:
    """Counter/worklist implementation; premise masks are nonempty sets."""
    watchers: list[list[int]] = [[] for _ in range(n)]
    remaining = [mask.bit_count() for mask, _ in rules]
    for rid, (mask, _) in enumerate(rules):
        for atom in range(n):
            if mask & (1 << atom):
                watchers[atom].append(rid)
    reached = roots
    queue = deque(atom for atom in range(n) if roots & (1 << atom))
    levels = {atom: 0 for atom in queue}
    while queue:
        atom = queue.popleft()
        for rid in watchers[atom]:
            remaining[rid] -= 1
            mask, head = rules[rid]
            if remaining[rid] == 0 and not reached & (1 << head):
                reached |= 1 << head
                levels[head] = 1 + max(levels[p] for p in range(n) if mask & (1 << p))
                queue.append(head)
    return reached, levels


def closure_intersection(n: int, roots: int, rules: tuple[Rule, ...]) -> int:
    """Independent denotational reference: intersection of all closed models."""
    answer = (1 << n) - 1
    for interpretation in range(1 << n):
        if interpretation & roots != roots:
            continue
        if all(interpretation & pre != pre or interpretation & (1 << head)
               for pre, head in rules):
            answer &= interpretation
    return answer


def affected_region(n: int, seed: int, rules: tuple[Rule, ...]) -> int:
    affected = seed
    while True:
        nxt = affected
        for pre, head in rules:
            if pre & affected:
                nxt |= 1 << head
        if nxt == affected:
            return affected
        affected = nxt


def region_recompute(n: int, old: int, new_roots: int,
                     rules: tuple[Rule, ...], affected: int) -> int:
    """Valid ONLY for root changes with fixed rules and fixed policy.

    Clear all derived membership in a forward-closed affected region, then
    recompute from new accepted roots plus the unchanged outside boundary.
    Structural or policy edits require a separately complete impact region.
    """
    outside = old & ~affected
    local_rules = tuple(rule for rule in rules if affected & (1 << rule[1]))
    return closure_scan(n, outside | new_roots, local_rules)


def test_positive_rules() -> dict:
    n = 3
    all_rules = tuple((mask, head) for mask in range(1, 1 << n) for head in range(n))
    systems = snapshots = updates = 0
    for k in range(5):
        for rules in itertools.combinations(all_rules, k):
            systems += 1
            regions = [affected_region(n, 1 << bit, rules) for bit in range(n)]
            for roots in range(1 << n):
                fast, levels = closure_worklist(n, roots, rules)
                reference = closure_intersection(n, roots, rules)
                assert fast == reference, (rules, roots, fast, reference)
                for atom, level in levels.items():
                    if level == 0:
                        assert roots & (1 << atom)
                    else:
                        assert any(head == atom and pre & fast == pre and
                                   all(levels[p] < level for p in range(n) if pre & (1 << p))
                                   for pre, head in rules)
                snapshots += 1
                for bit in range(n):
                    new_roots = roots ^ (1 << bit)
                    actual = region_recompute(n, fast, new_roots, rules, regions[bit])
                    expected = closure_intersection(n, new_roots, rules)
                    assert actual == expected, (rules, roots, bit, actual, expected)
                    updates += 1
    return {
        'scope': '3 atoms; 21 possible nonempty-premise rules including self/cyclic rules; 0..4 rules; all 8 root sets',
        'rule_systems': systems, 'snapshots_compared': snapshots,
        'root_toggle_region_updates_compared': updates,
        'differences': 0,
        'limitation': 'Positive, finite, already-ground rules only. Region update test changes roots, not rules/policy.'
    }


def visible_fixedpoint(n: int, roots: int, edges: tuple[tuple[int, int], ...]) -> int:
    """Expansion handles are enabled edges; only root-reachable handles activate."""
    visible = roots
    while True:
        nxt = visible
        for source, target in edges:
            if visible & (1 << source):
                nxt |= 1 << target
        if nxt == visible:
            return visible
        visible = nxt


def visible_reference(n: int, roots: int, edges: tuple[tuple[int, int], ...]) -> int:
    adjacency: list[list[int]] = [[] for _ in range(n)]
    for source, target in edges:
        adjacency[source].append(target)
    seen = set()
    stack = [atom for atom in range(n) if roots & (1 << atom)]
    while stack:
        atom = stack.pop()
        if atom in seen:
            continue
        seen.add(atom)
        stack.extend(adjacency[atom])
    return sum(1 << atom for atom in seen)


def test_view_reachability() -> dict:
    n = 4
    universe = tuple((u, v) for u in range(n) for v in range(n) if u != v)
    views = collapses = 0
    for mask in range(1 << len(universe)):
        enabled = tuple(e for idx, e in enumerate(universe) if mask & (1 << idx))
        for pins in range(1 << (n - 1)):
            roots = 1 | (pins << 1)  # node 0 is center; any subset of others pinned
            before = visible_fixedpoint(n, roots, enabled)
            assert before == visible_reference(n, roots, enabled)
            views += 1
            for i, edge in enumerate(enabled):
                after_edges = enabled[:i] + enabled[i + 1:]
                after = visible_fixedpoint(n, roots, after_edges)
                assert after == visible_reference(n, roots, after_edges)
                assert after & ~before == 0
                assert after & roots == roots
                restored = visible_fixedpoint(n, roots, after_edges + (edge,))
                assert restored == before
                collapses += 1
    # Parallel branch handles with the same semantic edge are distinct view operations.
    duplicated = ((0, 1), (0, 1), (1, 2), (2, 3), (3, 2))
    assert visible_fixedpoint(n, 1, duplicated) == 15
    assert visible_fixedpoint(n, 1, duplicated[1:]) == 15
    assert visible_fixedpoint(n, 1, duplicated[2:]) == 1  # orphan cycle does not persist
    return {
        'scope': '4 nodes; all 4096 directed non-self edge subsets; center=0; all 8 pin sets; every single-edge collapse and undo',
        'views_compared': views, 'collapse_and_undo_pairs': collapses,
        'parallel_handle_regressions': 3, 'differences': 0,
        'limitation': 'No layout, camera, version mixing, pagination, UI rendering or real browser measured.'
    }


# Finite maintenance-task protocol. Generation aggregates relevant data/relationship/
# policy changes; lease expiry and reissue are represented by a strictly newer epoch.
@dataclass(frozen=True)
class ProtocolState:
    generation: int = 0
    epoch: int = 0
    jobs: tuple[tuple[int, int] | None, tuple[int, int] | None] = (None, None)
    attempts: tuple[int, int] = (0, 0)
    finished: bool = False
    current_generation: int = -1


def explore_protocol(guard: bool) -> dict:
    start = ProtocolState()
    queue = deque([start])
    seen = {start}
    predecessor: dict[ProtocolState, tuple[ProtocolState, str]] = {}
    transitions = stale_commits = overwritten_current = 0
    first_bad = None

    def trace(state: ProtocolState, final_action: str) -> list[str]:
        chain = [final_action]
        while state != start:
            prev, action = predecessor[state]
            chain.append(action)
            state = prev
        return list(reversed(chain))

    while queue:
        state = queue.popleft()
        choices: list[tuple[str, ProtocolState, bool, bool]] = []
        if state.generation < 2:
            choices.append(('input_change_and_invalidate', replace(state,
                            generation=state.generation + 1, finished=False,
                            current_generation=-1), False, False))
        if state.epoch < 2:
            choices.append(('lease_expiry_and_reissue', replace(state,
                            epoch=state.epoch + 1), False, False))
        for worker in range(2):
            if state.jobs[worker] is None and state.attempts[worker] < 2 and not state.finished:
                jobs = list(state.jobs)
                jobs[worker] = (state.generation, state.epoch)
                attempts = list(state.attempts)
                attempts[worker] += 1
                choices.append((f'worker{worker}_read(g={state.generation},e={state.epoch})',
                                replace(state, jobs=tuple(jobs), attempts=tuple(attempts)), False, False))
            elif state.jobs[worker] is not None:
                job_generation, job_epoch = state.jobs[worker]
                valid = (job_generation == state.generation and
                         job_epoch == state.epoch and not state.finished)
                accept = valid if guard else True
                jobs = list(state.jobs)
                jobs[worker] = None
                nxt = replace(state, jobs=tuple(jobs))
                stale = accept and (job_generation != state.generation or job_epoch != state.epoch)
                overwrite = accept and state.current_generation == state.generation and job_generation != state.generation
                if accept:
                    nxt = replace(nxt, finished=True, current_generation=job_generation)
                choices.append((f'worker{worker}_submit_{"accepted" if accept else "rejected"}(g={job_generation},e={job_epoch})', nxt, stale, overwrite))
        for action, nxt, stale, overwrite in choices:
            transitions += 1
            stale_commits += stale
            overwritten_current += overwrite
            if stale and first_bad is None:
                first_bad = trace(state, action)
            if nxt not in seen:
                seen.add(nxt)
                predecessor[nxt] = (state, action)
                queue.append(nxt)
    if guard:
        assert stale_commits == overwritten_current == 0
    else:
        assert stale_commits > 0 and overwritten_current > 0
    return {
        'states': len(seen), 'transitions': transitions,
        'stale_or_old_lease_acceptances': stale_commits,
        'old_result_overwrites_of_current': overwritten_current,
        'first_bad_trace': first_bad,
    }


def test_counterexamples() -> dict:
    # A=0,B=1,C=2. Current A->B judgement is invalid; A->C is independently valid.
    surviving_rules = ((2, 2), (1, 2))  # B->C and A->C
    incorrectly_reduced = ((2, 2),)     # deleted A->C merely because a path once existed
    full = closure_scan(3, 1, surviving_rules)
    reduced = closure_scan(3, 1, incorrectly_reduced)
    assert full == 5 and reduced == 1
    # R=0,A=1,B=2. After R is withdrawn, A/B cannot justify one another.
    cycle_rules = ((1, 1), (2, 2), (4, 1))
    assert closure_scan(3, 1, cycle_rules) == 7
    assert closure_scan(3, 0, cycle_rules) == 0
    # The Boolean formula (A AND B) OR D differs from A OR B OR D.
    differing_inputs = []
    for a, b, d in itertools.product((False, True), repeat=3):
        if ((a and b) or d) != (a or b or d):
            differing_inputs.append({'A': a, 'B': b, 'D': d})
    assert len(differing_inputs) == 2
    # Topic membership preserves *topic* grouping with linear membership edges.
    members = 20
    return {
        'transitive_reduction_loses_valid_alternative': {
            'valid_atoms_before': ['A', 'C'], 'after_wrong_reduction': ['A'],
            'note': 'A->B is ineligible now; an independently valid A->C must remain.'},
        'withdraw_external_root_of_cycle': {'before': ['R', 'A', 'B'], 'after': []},
        'AND_OR_flattening_counterexamples': differing_inputs,
        'same_topic_encoding': {
            'members': members, 'pairwise_edges': members * (members - 1) // 2,
            'membership_edges': members,
            'note': 'Navigation only; not a transformation of evidence relations.'}
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('model-results.json'))
    args = parser.parse_args()
    started = time.perf_counter()
    results = {
        'status': 'independent_design_models_not_product_or_LLM_tests',
        'python': sys.version.split()[0], 'platform': platform.platform(),
        'positive_rules': test_positive_rules(),
        'view_reachability': test_view_reachability(),
        'protocol_scope': '2 worker slots, up to 2 reads per slot, up to 2 input changes and 2 epoch advances; atomic abstract transitions; global generation',
        'protocol_guarded': explore_protocol(True),
        'protocol_no_submit_guard': explore_protocol(False),
        'counterexamples': test_counterexamples(),
        'zero_failure_one_sided_95pct_bound': {
            str(n): 1 - 0.05 ** (1 / n) for n in (30, 100, 299, 300)
        },
        'minimum_zero_failure_n_for_1pct_bound': math.ceil(math.log(0.05) / math.log(0.99)),
    }
    results['wall_seconds'] = round(time.perf_counter() - started, 6)
    results['script_sha256'] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
