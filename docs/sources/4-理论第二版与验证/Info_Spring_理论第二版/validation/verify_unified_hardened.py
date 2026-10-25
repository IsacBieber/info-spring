#!/usr/bin/env python3
"""Independent finite checks for Info Spring's proposed unified theory.

Python >=3.10, standard library only. This is NOT product code, a proof
assistant, or an evaluation of any language model. No network or database I/O.
The explicit checks intentionally compare several constructions to independent
finite reference definitions; counterexamples are reported as expected cases.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from fractions import Fraction as F
from functools import lru_cache
from itertools import combinations, product
import json
import math
from pathlib import Path
import platform
import random
import time
from typing import Iterable

Rule = tuple[int, int]  # bitmask premises, single-bit conclusion


def closure(roots: int, rules: tuple[Rule, ...]) -> int:
    state = roots
    while True:
        nxt = state
        for premises, head in rules:
            if state & premises == premises:
                nxt |= head
        if nxt == state:
            return state
        state = nxt


def reference_closed_intersection(roots: int, rules: tuple[Rule, ...], n: int) -> int:
    """Intersection of ALL closed interpretations; does not call closure()."""
    answer = (1 << n) - 1
    for candidate in range(1 << n):
        if candidate & roots != roots:
            continue
        if all((candidate & p != p) or (candidate & h == h) for p, h in rules):
            answer &= candidate
    return answer


def local_recompute(old_roots: int, new_roots: int, old_rules: tuple[Rule, ...],
                    new_rules: tuple[Rule, ...], old_answer: int) -> int:
    dirty = old_roots ^ new_roots
    for _, h in set(old_rules) ^ set(new_rules):
        dirty |= h
    union = set(old_rules) | set(new_rules)
    while True:
        prev = dirty
        for p, h in union:
            if p & dirty:
                dirty |= h
        if dirty == prev:
            break
    outside = old_answer & ~dirty
    return closure(outside | (new_roots & dirty),
                   tuple((p, h) for p, h in new_rules if h & dirty))


def check_signed_support() -> dict:
    # Four tokens: A+, A-, B+, B-. Negative literals are NOT absence of positives.
    n = 4
    possible = [(p, 1 << h) for p in range(1, 1 << n) for h in range(n)]
    systems = [()] + [(r,) for r in possible] + list(combinations(possible, 2))
    snapshots = maintenance = 0
    for rules in systems:
        for roots in range(1 << n):
            full = closure(roots, rules)
            expected = reference_closed_intersection(roots, rules, n)
            if not (full == expected):
                raise RuntimeError('Baseline predicate failed at original line 78: full == expected')
            snapshots += 1
            for bit in range(n):
                changed = roots ^ (1 << bit)
                local = local_recompute(roots, changed, rules, rules, full)
                if not (local == reference_closed_intersection(changed, rules, n)):
                    raise RuntimeError('Baseline predicate failed at original line 83: local == reference_closed_intersection(changed, rules, n)')
                maintenance += 1
    # Additional signed systems with changing rules and roots, deterministic seed.
    rng = random.Random(20261024)
    possible6 = [(p, 1 << h) for p in range(1, 64) for h in range(6)]
    random_updates = 1000
    for _ in range(random_updates):
        r0, r1 = rng.randrange(64), rng.randrange(64)
        g0 = tuple(rng.sample(possible6, rng.randrange(0, 12)))
        g1 = tuple(rng.sample(possible6, rng.randrange(0, 12)))
        got = local_recompute(r0, r1, g0, g1, closure(r0, g0))
        if not (got == reference_closed_intersection(r1, g1, 6)):
            raise RuntimeError('Baseline predicate failed at original line 94: got == reference_closed_intersection(r1, g1, 6)')
    # Contradictory A does not spontaneously derive B or not-B.
    if not (closure(0b0011, ()) == 0b0011):
        raise RuntimeError('Baseline predicate failed at original line 96: closure(3, ()) == 3')
    # Unsupported circular support remains empty; external grounding can enable it.
    cycle = ((1, 4), (4, 1))
    if not (closure(0, cycle) == 0):
        raise RuntimeError('Baseline predicate failed at original line 99: closure(0, cycle) == 0')
    if not (closure(1, cycle) == 5):
        raise RuntimeError('Baseline predicate failed at original line 100: closure(1, cycle) == 5')
    # The empty candidate-world set must NOT be accepted as a universal proof.
    return {"signed_tokens": n, "rule_sets": len(systems),
            "snapshots": snapshots, "root_updates": maintenance,
            "random_compound_updates": random_updates, "differences": 0,
            "counterexamples_checked": ["conflict_does_not_explode", "cycle_cannot_self_ground"]}


def check_abstraction() -> dict:
    universe = 255  # eight concrete states
    queries = refinements = true_state_checks = 0
    for candidates in range(1, 256):
        for property_set in range(256):
            safe = candidates & ~property_set == 0
            if safe:
                for w in range(8):
                    if candidates & (1 << w):
                        if not (property_set & (1 << w)):
                            raise RuntimeError('Baseline predicate failed at original line 117: property_set & 1 << w')
            queries += 1
            refined = candidates & property_set
            if refined:
                if not (refined & ~candidates == 0):
                    raise RuntimeError('Baseline predicate failed at original line 121: refined & ~candidates == 0')
                refinements += 1
                for w in range(8):
                    if candidates & property_set & (1 << w):
                        if not (refined & (1 << w)):
                            raise RuntimeError('Baseline predicate failed at original line 125: refined & 1 << w')
                        true_state_checks += 1
    # Fixed short abstraction can omit a true concrete state: formal guard alone
    # cannot repair an UNSOUND input abstraction.
    true_state = 1 << 1
    bad_summary = 1 << 0
    apparently_safe = 1 << 0
    if not (bad_summary & ~apparently_safe == 0):
        raise RuntimeError('Baseline predicate failed at original line 132: bad_summary & ~apparently_safe == 0')
    if not (true_state & apparently_safe == 0):
        raise RuntimeError('Baseline predicate failed at original line 133: true_state & apparently_safe == 0')
    # Explicit empty-state guard.
    def usable_safe(c: int, p: int) -> bool:
        return bool(c) and c & ~p == 0
    if not (not usable_safe(0, universe)):
        raise RuntimeError('Baseline predicate failed at original line 137: not usable_safe(0, universe)')
    return {"candidate_sets": 255, "query_checks": queries,
            "nonempty_refinements": refinements, "truth_retention_checks": true_state_checks,
            "differences": 0, "expected_counterexamples": ["unsound_summary", "empty_set_vacuity_blocked"]}


def joint_counts() -> Iterable[tuple[int, ...]]:
    for counts in product(range(3), repeat=8):
        if sum(counts):
            yield counts


def check_correlated_risk() -> dict:
    checked = 0
    for counts in joint_counts():
        # Primitive failures F0,F1,F2, arbitrary correlation.
        a = [sum(c for w, c in enumerate(counts) if (w >> bit) & 1) for bit in range(3)]
        # A conclusion has alternatives: proof (0 AND 1) or proof 2.
        bad = sum(c for w, c in enumerate(counts) if ((w & 1) or (w & 2)) and (w & 4))
        if not (bad <= min(a[0] + a[1], a[2])):
            raise RuntimeError('Baseline predicate failed at original line 156: bad <= min(a[0] + a[1], a[2])')
        checked += 1
    p = F(1, 4)
    if not (p > p * p):
        raise RuntimeError('Baseline predicate failed at original line 159: p > p * p')
    # A review J=f(H,U), with no additional truth information, cannot change an
    # ideal conditional posterior. Enumerate Y,H,U bits for a concrete example.
    mass = {(y, h, u): F(1, 8) for y, h, u in product(range(2), repeat=3)}
    posterior_checks = 0
    for h, j in product(range(2), repeat=2):
        den = sum(v for (y, hh, u), v in mass.items() if hh == h and (h ^ u) == j)
        num = sum(v for (y, hh, u), v in mass.items() if hh == h and (h ^ u) == j and y)
        if not (num / den == F(1, 2)):
            raise RuntimeError('Baseline predicate failed at original line 167: num / den == F(1, 2)')
        posterior_checks += 1
    return {"joint_distributions": checked, "violations": 0,
            "posterior_checks": posterior_checks,
            "shared_failure_example": {"actual": float(p), "invalid_product": float(p*p)}}


def binom_cdf(k: int, n: int, p: float) -> float:
    if not (0 <= k <= n and 0 <= p <= 1):
        raise ValueError("Invalid binomial arguments")
    if p == 0:
        return 1.0
    if p == 1:
        return float(k == n)
    return math.fsum(math.comb(n, j) * p**j * (1-p)**(n-j) for j in range(k+1))


@lru_cache(None)
def upper(k: int, n: int, delta: float) -> float:
    if n <= 0 or not (0 <= k <= n) or not 0 < delta < 1:
        raise ValueError("n > 0, 0 <= k <= n, 0 < delta < 1 required")
    if k == n:
        return 1.0
    lo, hi = 0.0, 1.0
    for _ in range(70):
        mid = (lo + hi) / 2
        if binom_cdf(k, n, mid) > delta:
            lo = mid
        else:
            hi = mid
    return hi


def check_statistics() -> dict:
    checks, max_excess = 0, 0.0
    for n in range(1, 41):
        for delta in (0.01, 0.05, 0.1):
            us = [upper(k, n, delta) for k in range(n+1)]
            for ix in range(101):
                p = ix / 100
                miss = math.fsum(math.comb(n,k)*p**k*(1-p)**(n-k)
                                for k in range(n+1) if p > us[k] + 1e-12)
                max_excess = max(max_excess, miss - delta)
                if not (miss <= delta + 1e-10):
                    raise RuntimeError('Baseline predicate failed at original line 210: miss <= delta + 1e-10')
                checks += 1
    # Dependent prefixes of one IID sequence; spending delta_t makes repeated
    # inspection safe by a union bound, without independence between inspections.
    nmax, total_delta = 10, 0.05
    sequence_checks = 0
    seq_max_probability = 0.0
    budget_used = sum(total_delta/(n*(n+1)) for n in range(1, nmax+1))
    for ix in range(1, 20):
        p = ix / 20
        failure_prob = 0.0
        for bits in product((0,1), repeat=nmax):
            k, ever = 0, False
            for n, bit in enumerate(bits, 1):
                k += bit
                if p > upper(k, n, total_delta/(n*(n+1))) + 1e-12:
                    ever = True
            if ever:
                k = sum(bits)
                failure_prob += p**k*(1-p)**(nmax-k)
            sequence_checks += 1
        if not (failure_prob <= budget_used + 1e-10):
            raise RuntimeError('Baseline predicate failed at original line 231: failure_prob <= budget_used + 1e-10')
        seq_max_probability = max(seq_max_probability, failure_prob)
    # Imperfect reference labels: E[pred!=Y] <= E[pred!=Z] + P[Y!=Z].
    label_checks = 0
    for counts in joint_counts():
        true_err = ref_err = ref_noise = 0
        for w, c in enumerate(counts):
            pred, y, z = w & 1, (w >> 1) & 1, (w >> 2) & 1
            true_err += c * (pred != y)
            ref_err += c * (pred != z)
            ref_noise += c * (y != z)
        if not (true_err <= ref_err + ref_noise):
            raise RuntimeError('Baseline predicate failed at original line 242: true_err <= ref_err + ref_noise')
        label_checks += 1
    return {"fixed_n_coverage_checks": checks, "largest_excess_over_delta": max_excess,
            "sequential_binary_paths": sequence_checks, "sequential_horizon": nmax,
            "spent_error_budget": budget_used, "largest_sequential_failure_prob": seq_max_probability,
            "noisy_reference_checks": label_checks,
            "zero_observed_failures_examples": {str(n): 1 - 0.05**(1/n) for n in (100, 1000, 3000)},
            "violations": 0}


def check_review_dynamics() -> dict:
    comparisons = 0
    for p in (F(1,10), F(1,3), F(1,2), F(3,4), F(1)):
        for q in (F(0), F(1,100), F(1,5), F(1,2)):
            e0 = F(2,3)
            e = e0
            equilibrium = q / (p + q)
            for t in range(21):
                exact = equilibrium + (1-p-q)**t * (e0 - equilibrium)
                if not (e == exact):
                    raise RuntimeError('Baseline predicate failed at original line 261: e == exact')
                comparisons += 1
                e = (1-p)*e + q*(1-e)
    # Enumerate the full distribution of four finite audit obligations.
    # At each step, with epsilon choose uniformly; repair success is d;
    # otherwise state unchanged. Corrected obligations cannot regress here.
    n, epsilon, d = 4, F(1,2), F(1,2)
    dist = {(1 << n) - 1: F(1)}
    coverage_checks = 0
    for t in range(31):
        fail_any = 1 - dist.get(0, F(0))
        bound = min(F(1), n * (1-epsilon*d/n)**t)
        if not (fail_any <= bound):
            raise RuntimeError('Baseline predicate failed at original line 273: fail_any <= bound')
        for i in range(n):
            marginal = sum(prob for state, prob in dist.items() if state & (1 << i))
            if not (marginal == (1-epsilon*d/n)**t):
                raise RuntimeError('Baseline predicate failed at original line 276: marginal == (1 - epsilon * d / n) ** t')
            coverage_checks += 1
        nxt: dict[int,F] = defaultdict(F)
        for state, prob in dist.items():
            nxt[state] += prob * (1-epsilon)
            for i in range(n):
                bit = 1 << i
                nxt[state & ~bit] += prob * epsilon / n * d
                nxt[state] += prob * epsilon / n * (1-d)
        dist = dict(nxt)
    b, d2, m = F(1,5), F(1,2), 30
    blind_floor = b + (1-b)*(1-d2)**m
    if not (blind_floor >= b):
        raise RuntimeError('Baseline predicate failed at original line 288: blind_floor >= b')
    return {"two_state_exact_checks": comparisons, "coverage_marginal_checks": coverage_checks,
            "joint_coverage_timepoints": 31, "violations": 0,
            "example_p_0_5_q_0_01_equilibrium": float(F(1,100)/(F(1,2)+F(1,100))),
            "shared_blind_spot_example_after_30_reviews": float(blind_floor)}


def check_adaptive_decision() -> dict:
    # Finite exact reference problem: Y=A XOR B. Both bits independent/uniform.
    # Reading a bit costs 0.1; abstention costs 0.3; wrong decision costs 1.
    worlds = tuple(product((0,1), repeat=2))
    cost, abstain = F(1,10), F(3,10)

    def stop_loss(possible: tuple[int, ...]) -> F:
        p = F(sum(worlds[w][0] ^ worlds[w][1] for w in possible), len(possible))
        return min(p, 1-p, abstain)

    @lru_cache(None)
    def dp(possible: tuple[int, ...], observed: int, budget: int) -> F:
        value = stop_loss(possible)
        if budget == 0:
            return value
        for bit in range(2):
            if observed & (1 << bit):
                continue
            val = cost
            for outcome in range(2):
                subset = tuple(w for w in possible if worlds[w][bit] == outcome)
                if subset:
                    val += F(len(subset), len(possible)) * dp(subset, observed|(1<<bit), budget-1)
            value = min(value, val)
        return value

    # Independent decision-tree enumeration, returning ALL feasible costs;
    # no call to dp or its recurrence-minimum helper.
    def trees(possible: tuple[int, ...], observed: int, budget: int) -> list[F]:
        p = F(sum(worlds[w][0] ^ worlds[w][1] for w in possible), len(possible))
        values = [p, 1-p, abstain]
        if budget:
            for bit in range(2):
                if observed & (1 << bit):
                    continue
                s0 = tuple(w for w in possible if worlds[w][bit] == 0)
                s1 = tuple(w for w in possible if worlds[w][bit] == 1)
                left = trees(s0, observed|(1<<bit), budget-1) if s0 else [F(0)]
                right = trees(s1, observed|(1<<bit), budget-1) if s1 else [F(0)]
                for a,b in product(left, right):
                    values.append(cost + F(len(s0),len(possible))*a + F(len(s1),len(possible))*b)
        return values

    comparisons = 0
    counts = {}
    for budget in range(3):
        candidates = trees((0,1,2,3), 0, budget)
        if not (min(candidates) == dp((0,1,2,3), 0, budget)):
            raise RuntimeError('Baseline predicate failed at original line 342: min(candidates) == dp((0, 1, 2, 3), 0, budget)')
        comparisons += 1
        counts[str(budget)] = len(candidates)
    if not (dp((0,1,2,3), 0, 1) == F(3,10)):
        raise RuntimeError('Baseline predicate failed at original line 345: dp((0, 1, 2, 3), 0, 1) == F(3, 10)')
    if not (dp((0,1,2,3), 0, 2) == F(1,5)):
        raise RuntimeError('Baseline predicate failed at original line 346: dp((0, 1, 2, 3), 0, 2) == F(1, 5)')
    return {"worlds": 4, "decision_tree_counts_by_budget": counts,
            "dynamic_program_vs_enumeration": comparisons,
            "optimal_loss_no_review": 0.3, "optimal_loss_one_review": 0.3,
            "optimal_loss_two_reviews": 0.2, "differences": 0}


def check_version_and_omission() -> dict:
    # An all-claims review cannot discover an omitted condition without access
    # to an independently constructed source-side obligation set.
    source_obligations = {"latency", "version", "warm_cache_only", "single_run"}
    saved = {"latency", "version", "single_run"}
    claim_side_ok = all(item in source_obligations for item in saved)
    missing = source_obligations - saved
    if not (claim_side_ok and missing == {"warm_cache_only"}):
        raise RuntimeError("Baseline predicate failed at original line 360: claim_side_ok and missing == {'warm_cache_only'}")
    # Existing row revisions do not protect against newly inserted conflicts.
    current = {"claim_revision": 1, "source_revision": 1, "relation_epoch": 1}
    read = dict(current)
    current["relation_epoch"] += 1
    naive_ok = all(current[x] == read[x] for x in ("claim_revision", "source_revision"))
    complete_ok = current == read
    if not (naive_ok and not complete_ok):
        raise RuntimeError('Baseline predicate failed at original line 367: naive_ok and (not complete_ok)')
    return {"claim_only_review_passes": claim_side_ok, "source_side_missing": sorted(missing),
            "row_only_freshness_passes": naive_ok, "complete_scope_freshness_passes": complete_ok,
            "expected_counterexamples": 2}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path(__file__).with_name("results.json"))
    args = parser.parse_args()
    args.out.unlink(missing_ok=True)  # remove a previous PASS before rerunning
    tests = [("signed_support", check_signed_support), ("abstraction", check_abstraction),
             ("correlated_risk", check_correlated_risk), ("statistical_audit", check_statistics),
             ("review_dynamics", check_review_dynamics), ("finite_decision", check_adaptive_decision),
             ("omission_and_versions", check_version_and_omission)]
    result = {"kind": "independent_finite_model_checks", "python": platform.python_version(),
              "product_executed": False, "llm_evaluated": False, "proof_assistant_used": False,
              "tests": {}}
    start = time.perf_counter()
    for name, fn in tests:
        t0 = time.perf_counter()
        value = fn()
        value["elapsed_seconds"] = round(time.perf_counter() - t0, 6)
        result["tests"][name] = value
        print(name, json.dumps(value, ensure_ascii=False), flush=True)
    result["elapsed_seconds"] = round(time.perf_counter()-start, 6)
    result["status"] = "PASS"
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print("RESULT", args.out, flush=True)


if __name__ == "__main__":
    main()
