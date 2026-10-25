#!/usr/bin/env python3
"""Small, independent models for the convergence note. Not Info Spring product code.
Python standard library only. Critical checks are explicit and survive -O / -OO.
Run: python verify_convergence.py --suite
"""
from __future__ import annotations
import argparse
import itertools as it
import json
import math
import random
import subprocess
import sys
from dataclasses import dataclass, replace
from fractions import Fraction as F
from pathlib import Path

class VerificationFailure(Exception):
    def __init__(self, check_id: str, message: str):
        self.check_id = check_id
        super().__init__(message)

def require(condition: bool, check_id: str, message: str) -> None:
    if not condition:
        raise VerificationFailure(check_id, message)

Env = frozenset[int]
EMPTY: Env = frozenset()
@dataclass(frozen=True)
class Root:
    ident: str
    head: str
    env: Env = EMPTY
    allowed: bool = True
@dataclass(frozen=True)
class Rule:
    ident: str
    body: tuple[str, ...]
    head: str
    env: Env = EMPTY
    allowed: bool = True

def compatible(env: Env) -> bool:
    return all(-x not in env for x in env)

def labels(roots: tuple[Root, ...], rules: tuple[Rule, ...], mutation: str = '') -> dict[str, set[Env]]:
    """Fixed-snapshot reference: keep all derived finite environments, not proof history."""
    out: dict[str, set[Env]] = {}
    for r in roots:
        if (r.allowed or mutation == 'root_filter') and compatible(r.env):
            out.setdefault(r.head, set()).add(r.env)
    changed = True
    while changed:
        changed = False
        for g in rules:
            if not g.allowed:
                continue
            choices = [tuple(out.get(p, ())) for p in g.body]
            for es in it.product(*choices):
                env = g.env.union(*es)
                if mutation == 'assumption_mix':
                    env = EMPTY  # deliberately erase conditional provenance
                if compatible(env) and env not in out.get(g.head, set()):
                    out.setdefault(g.head, set()).add(env)
                    changed = True
    return {h: {e for e in envs if not any(d < e for d in envs)} for h, envs in out.items()}

def context_reference(roots: tuple[Root, ...], rules: tuple[Rule, ...], env: Env) -> set[str]:
    known = {r.head for r in roots if r.allowed and r.env <= env}
    while True:
        nxt = known | {g.head for g in rules if g.allowed and g.env <= env and set(g.body) <= known}
        if nxt == known:
            return known
        known = nxt

def test_roots(mutation: str) -> dict:
    roots = (Root('untrusted-A', 'A', allowed=False),)
    rules = (Rule('A-to-C', ('A',), 'C'),)
    require('C' not in labels(roots, rules, mutation), 'ROOT_INSTANCE', 'An allowed token must not whitelist a forbidden root instance.')
    roots += (Root('trusted-B', 'B'),)
    rules += (Rule('B-to-A', ('B',), 'A'),)
    require(EMPTY in labels(roots, rules).get('C', set()), 'ROOT_DERIVED', 'A forbidden root must not forbid an independently derived A.')
    # Stored input identities remain intact; label minimisation does not delete roots.
    both = roots + (Root('trusted-A-2', 'A'),)
    require(len({r.ident for r in both}) == 3, 'ROOT_HISTORY', 'Source identities are distinct.')
    require('C' not in labels((), (Rule('x', ('A',), 'C'), Rule('y', ('C',), 'A'))), 'NO_SELF_BOOTSTRAP', 'Cycles cannot self-start.')
    return {'cases': 4}

def test_assumptions(mutation: str) -> dict:
    roots = (Root('rC', 'C', frozenset({1})), Root('rD', 'D', frozenset({-1})))
    rules = (Rule('and', ('C', 'D'), 'E'),)
    require('E' not in labels(roots, rules, mutation), 'ASSUMPTION_MIX', 'Incompatible branches cannot supply one joint witness.')
    rs = (Rule('C-to-Z', ('C',), 'Z'), Rule('D-to-Z', ('D',), 'Z'))
    z = labels(roots, rs)['Z']
    require(z == {frozenset({1}), frozenset({-1})} and EMPTY not in z, 'NO_DISCHARGE', 'Alternative hypotheses are not silently discharged.')
    envs = [frozenset((i+1)*v for i, v in enumerate(vs) if v) for vs in it.product((-1, 0, 1), repeat=3)]
    rng = random.Random(20261024)
    comparisons = 0
    for _ in range(64):
        rr = tuple(Root(f'r{i}', f'p{rng.randrange(6)}', rng.choice(envs), bool(rng.randrange(2))) for i in range(6))
        gg = tuple(Rule(f'g{i}', tuple(f'p{rng.randrange(6)}' for _ in range(rng.randrange(1, 3))), f'p{rng.randrange(6)}', rng.choice(envs), bool(rng.randrange(2))) for i in range(9))
        lab = labels(rr, gg)
        for env in envs:
            projected = {h for h, es in lab.items() if any(e <= env for e in es)}
            require(projected == context_reference(rr, gg, env), 'CONTEXT_REFERENCE', 'Label projection differs from direct per-context closure.')
            comparisons += 1
    return {'generated_rule_systems': 64, 'contexts_per_system': 27, 'context_comparisons': comparisons}

@dataclass(frozen=True)
class Task:
    ident: str
    revision: int
    cases: tuple[str, ...]
    environment: str
    ksim_revision: str
    ca_revision: str
    threshold: F = F(1, 5)
@dataclass(frozen=True)
class Row:
    case: str
    ksim: int
    ca: int
    environment: str = 'env-v1'
    ksim_revision: str = 'k-v1'
    ca_revision: str = 'ca-v1'
    unit: str = 'cycles'
    complete: bool = True

def check_batch(t: Task, rows: tuple[Row, ...], mutation: str = '') -> str:
    """Checks a statement ABOUT the frozen records, not simulator fidelity to silicon."""
    if not t.cases or len(set(t.cases)) != len(t.cases) or t.threshold < 0:
        return 'blocked'
    ids = tuple(r.case for r in rows)
    if mutation != 'manifest_gap' and (len(ids) != len(set(ids)) or set(ids) != set(t.cases)):
        return 'blocked'
    for r in rows:
        if (type(r.ksim) is not int or type(r.ca) is not int or r.ksim < 0 or r.ca <= 0
            or r.unit != 'cycles' or r.complete is not True or r.environment != t.environment
            or r.ksim_revision != t.ksim_revision or r.ca_revision != t.ca_revision):
            return 'blocked'
    q, p = t.threshold.denominator, t.threshold.numerator
    return 'refuted' if any(q * abs(r.ksim-r.ca) > p*r.ca for r in rows) else 'checked_pass'

def test_bridge(mutation: str) -> dict:
    task = Task('T', 1, ('s1', 's2'), 'env-v1', 'k-v1', 'ca-v1')
    rows = (Row('s1', 120, 100), Row('s2', 80, 100))
    require(check_batch(task, rows[:1], mutation) == 'blocked', 'MANIFEST_COVERAGE', 'Missing cases are not universal success.')
    require(check_batch(task, rows) == 'checked_pass', 'EXACT_BOUNDARY', 'Boundary equality must pass exactly.')
    require(check_batch(task, (replace(rows[0], ksim=121), rows[1])) == 'refuted', 'COUNTEREXAMPLE', 'An above-threshold value refutes the batch claim.')
    invalid = [rows + (rows[0],), (replace(rows[0], ca=0), rows[1]), (replace(rows[0], unit='ns'), rows[1]),
               (replace(rows[0], environment='env-v2'), rows[1]), (replace(rows[0], complete=False), rows[1]),
               (replace(rows[0], ksim_revision='k-v2'), rows[1]), (replace(rows[0], ksim=True), rows[1])]
    for rr in invalid:
        require(check_batch(task, rr) == 'blocked', 'BRIDGE_INVALID', 'Invalid evidence must remain blocked.')
    comparisons = 0
    for a in range(1, 41):
        for k in range(0, 81):
            got = check_batch(replace(task, cases=('s1',)), (Row('s1', k, a),))
            expected = 'checked_pass' if abs(F(k, a)-1) <= F(1, 5) else 'refuted'
            require(got == expected, 'ARITHMETIC_REFERENCE', 'Integer cross multiplication differs from rational arithmetic.')
            comparisons += 1
    return {'invalid_shapes': len(invalid)+1, 'rational_comparisons': comparisons}

def miss_probability(n: int, bad: int, k: int, mutation: str = '') -> F:
    if not (n > 0 and 0 <= bad <= n and 0 <= k <= n):
        raise ValueError('Invalid finite-population parameters')
    if mutation == 'audit_optimism':
        return F(0)
    return F(math.comb(n-bad, k) if k <= n-bad else 0, math.comb(n, k))

def test_sampling(mutation: str) -> dict:
    require(miss_probability(40, 1, 10, mutation) == F(3, 4), 'AUDIT_EXACT_BOUND', 'One hidden defect survives a 10-of-40 audit with probability 3/4.')
    cases = 0
    # Exhaustive bad sets and inspected subsets, not Monte Carlo.
    for n in range(1, 9):
        for k in range(n+1):
            subsets = tuple(frozenset(s) for s in it.combinations(range(n), k))
            worst = F(0)
            for mask in range(1, 1 << n):
                bad = frozenset(i for i in range(n) if mask >> i & 1)
                exact = F(sum(not (s & bad) for s in subsets), len(subsets))
                require(exact == miss_probability(n, len(bad), k), 'HYPERGEOMETRIC_ENUM', 'Finite counting mismatch.')
                worst = max(worst, exact)
                cases += 1
            require(worst == F(n-k, n), 'SINGLE_DEFECT_WORST', 'Worst case is one defect.')
    return {'finite_population_cases': cases, 'example_40_10': '3/4', 'one_percent_all_pass_min_k_40': 40}

def ceil_f(x: F) -> int:
    return -((-x.numerator)//x.denominator)

def feasible_interval(n: int, c0: F, c: F, t0: F, d: F, budget: F, deadline: F, risk: F, coverage: F, mutation: str = '') -> tuple[int, int]:
    if n <= 0 or c <= 0 or d <= 0 or c0 < 0 or t0 < 0 or not 0 <= risk <= 1 or not 0 <= coverage <= 1:
        raise ValueError('Invalid planning parameters')
    lower = max(0, ceil_f(n*coverage), ceil_f(n*(1-risk)))
    time_limit = n if mutation == 'ignore_time' else math.floor((deadline-t0)/d)
    upper = min(n, math.floor((budget-c0)/c), time_limit)
    return lower, upper

def test_feasibility(mutation: str) -> dict:
    args = (40, F(4), F(1), F(2), F(1,2), F(40), F(19), F(1,10), F(4,5))
    low, high = feasible_interval(*args, mutation)
    require(low > high, 'FEASIBILITY_TIME', 'A sufficient cost budget cannot hide an insufficient deadline.')
    count = 0
    for n, budget, deadline, risk, coverage in it.product(range(1, 9), (F(0), F(4), F(8)), (F(0), F(3), F(6)), (F(0), F(1,4), F(1)), (F(0), F(1,2), F(1))):
        c0, c, t0, d = F(1), F(1,2), F(1), F(1,3)
        lo, hi = feasible_interval(n,c0,c,t0,d,budget,deadline,risk,coverage)
        direct = [k for k in range(n+1) if c0+c*k <= budget and t0+d*k <= deadline and F(n-k,n) <= risk and F(k,n) >= coverage]
        require(list(range(lo,hi+1)) == direct, 'JOINT_FRONTIER', 'Closed form differs from full finite policy enumeration.')
        count += 1
    lo, hi = feasible_interval(40,F(4),F(1),F(2),F(1,2),F(40),F(20),F(1,10),F(4,5))
    require((lo,hi) == (36,36), 'FEASIBLE_EXAMPLE', 'The boundary example must have exactly k=36.')
    return {'parameter_sets': count, 'boundary_example': {'k_min': lo, 'k_max': hi, 'cost': 40, 'time': 20}}

@dataclass(frozen=True)
class State:
    revision: int = 1
    checked_revision: int | None = None
    receipts: tuple[tuple[str, int], ...] = ()
    remaining: int = 20
    history: tuple[str, ...] = ()

def step(s: State, action: str, mutation: str = '') -> tuple[State, str]:
    if action.startswith('publish:'):
        key = action.split(':',1)[1]
        previous = dict(s.receipts).get(key)
        if previous is not None:
            return s, f'historical_receipt:{previous}'
    if s.remaining == 0:
        return s, 'budget_exhausted'
    s = replace(s, remaining=s.remaining-1, history=s.history+(action,))
    if action == 'check':
        return replace(s, checked_revision=s.revision), 'checked'
    if action == 'change':
        return replace(s, revision=s.revision+1), 'changed'
    if action.startswith('publish:'):
        if s.checked_revision != s.revision and mutation != 'stale_current':
            return s, 'needs_recheck'
        return replace(s, receipts=s.receipts+((key,s.revision),)), f'published:{s.revision}'
    return s, 'recorded'

def handoff(s: State, mutation: str = '') -> State:
    # History is not consulted by these declared operations. Sources are retained separately.
    return replace(s, history=(), receipts=() if mutation == 'forget_receipts' else s.receipts)

def test_versions(mutation: str) -> dict:
    s,_ = step(State(),'check')
    s,_ = step(s,'change')
    s,out = step(s,'publish:o1',mutation)
    require(out == 'needs_recheck' and not s.receipts, 'STALE_CURRENT', 'Old checks may be history, not current authority.')
    s,_ = step(s,'check')
    s,out = step(s,'publish:o1')
    old_receipts = s.receipts
    s,_ = step(s,'change')
    s,out = step(s,'publish:o1')
    require(out == 'historical_receipt:2' and s.receipts == old_receipts, 'PAST_ACTION_RETAINED', 'A historical receipt is not a new action or current certificate.')
    return {'scenarios': 2}

def test_handoff(mutation: str) -> dict:
    s,_ = step(State(),'check')
    s,_ = step(s,'publish:o1')
    resumed,out = step(handoff(s,mutation),'publish:o1')
    require(out == 'historical_receipt:1', 'HANDOFF_RECEIPT', 'A resumed task must retain an already executed action.')
    actions = ('check','change','publish:o1','publish:o2')
    count = 0
    for hist in it.product(actions,repeat=4):
        s = State()
        for a in hist:
            s,_ = step(s,a)
        for future in it.product(actions,repeat=2):
            original, restored = s, handoff(s)
            for a in future:
                original,o1 = step(original,a)
                restored,o2 = step(restored,a)
                require(o1 == o2 and handoff(original) == handoff(restored), 'FUTURE_ACTION_EQUIVALENCE', 'Declared future behavior differs after handoff.')
            count += 1
    return {'histories': 256, 'future_sequences_per_history': 16, 'continuation_comparisons': count}

def bounded_review(budget: int, inputs: tuple[str, ...], mutation: str = '') -> tuple[str,int]:
    for i, response in enumerate(inputs[:budget],start=1):
        if response == 'current_witness':
            return 'ready',i
        if response == 'counterexample':
            return 'refuted',i
        if response == 'missing':
            return 'blocked',i
    if len(inputs) < budget:
        return 'awaiting_input',len(inputs)
    return ('ready' if mutation == 'budget_success' else 'budget_exhausted'),budget

def test_stop(mutation: str) -> dict:
    status, used = bounded_review(3,('changed',)*10,mutation)
    require(status == 'budget_exhausted' and used == 3, 'BUDGET_STOP', 'Repeated conflicts must stop without becoming a success.')
    require(bounded_review(3,('timeout',)) == ('awaiting_input',1), 'PARTIAL_INPUT', 'An incomplete observation prefix has not exhausted the budget.')
    count = 0
    choices = ('changed','timeout','current_witness','counterexample','missing')
    for b in range(0,5):
        for inputs in it.product(choices,repeat=b):
            status,used = bounded_review(b,inputs)
            require(used <= b, 'FINITE_STOP', 'Consumed more rounds than permitted.')
            if status == 'ready':
                require('current_witness' in inputs[:used], 'NO_FAKE_SUCCESS', 'Ready requires an actual witness.')
            count += 1
    return {'finite_sequences': count}

TESTS = [('root_instances',test_roots),('assumption_contexts',test_assumptions),('typed_bridge',test_bridge),
         ('finite_audit',test_sampling),('joint_feasibility',test_feasibility),('version_and_use',test_versions),
         ('task_handoff',test_handoff),('bounded_stop',test_stop)]
MUTATIONS = {'root_filter':'ROOT_INSTANCE','assumption_mix':'ASSUMPTION_MIX','manifest_gap':'MANIFEST_COVERAGE',
             'audit_optimism':'AUDIT_EXACT_BOUND','ignore_time':'FEASIBILITY_TIME','stale_current':'STALE_CURRENT',
             'forget_receipts':'HANDOFF_RECEIPT','budget_success':'BUDGET_STOP'}

def atomic_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp = path.with_suffix(path.suffix+'.tmp')
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    tmp.replace(path)

def run_one(mutation: str) -> dict:
    return {'status':'PASS','groups':{name:fn(mutation) for name,fn in TESTS}}

def suite(directory: Path) -> dict:
    script = Path(__file__).resolve()
    positives, negatives = [], []
    reference = None
    for mode, flags in [('normal',[]),('optimized',['-O']),('double_optimized',['-OO'])]:
        args = [sys.executable,*flags,str(script)]
        p = subprocess.run(args,capture_output=True,text=True,timeout=45)
        data = json.loads(p.stdout)
        require(p.returncode == 0 and data.get('status') == 'PASS','SUITE_POSITIVE',f'{mode}: {p.stderr}')
        if reference is None:
            reference = data
        require(data == reference,'OPTIMIZATION_INVARIANCE','Semantic results changed under optimisation.')
        atomic_json(directory/f'{mode}.json',data)
        positives.append({'mode':mode,'status':'PASS','groups':len(TESTS)})
        for mutation,expected in MUTATIONS.items():
            p = subprocess.run(args+['--mutate',mutation],capture_output=True,text=True,timeout=45)
            data = json.loads(p.stdout)
            require(p.returncode == 1 and data.get('status') == 'FAIL' and data.get('check_id') == expected,
                    'MUTATION_IDENTITY',f'{mode}/{mutation}: expected {expected}, got {p.stdout} {p.stderr}')
            negatives.append({'mode':mode,'mutation':mutation,'expected':expected,'observed':data['check_id'],'exit_code':p.returncode})
    result = {'status':'PASS','scope':'independent finite models, not product or model evaluation',
              'python':sys.version,'positive_runs':positives,'negative_controls':negatives,'semantic_results':reference}
    atomic_json(directory/'runner.json',result)
    return result

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mutate',choices=tuple(MUTATIONS),default='')
    parser.add_argument('--suite',action='store_true')
    parser.add_argument('--results',type=Path,default=Path(__file__).resolve().parent/'results')
    ns = parser.parse_args()
    if ns.suite:
        (ns.results/'runner.json').unlink(missing_ok=True)
    try:
        output = suite(ns.results) if ns.suite else run_one(ns.mutate)
        print(json.dumps(output,ensure_ascii=False,sort_keys=True))
        return 0
    except VerificationFailure as e:
        print(json.dumps({'status':'FAIL','check_id':e.check_id,'message':str(e)},ensure_ascii=False))
        return 1
    except Exception as e:
        print(json.dumps({'status':'ERROR','type':type(e).__name__,'message':str(e)},ensure_ascii=False))
        return 2

if __name__ == '__main__':
    raise SystemExit(main())
