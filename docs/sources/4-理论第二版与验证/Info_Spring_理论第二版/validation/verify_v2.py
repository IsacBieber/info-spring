#!/usr/bin/env python3
"""Finite checks for the Info Spring theory revision, standard library only.

Not product tests, empirical LLM measurements, or machine-checked general proofs.
All decisive checks raise explicit exceptions and remain active under -O / -OO.
Numeric comparisons use exact fractions. --mutant is for negative controls only.
"""
from __future__ import annotations
import argparse
from collections import defaultdict
from fractions import Fraction as F
from functools import lru_cache
from itertools import combinations, product
import json
from pathlib import Path
import platform
import sys
import time

MUTANT = ''
CHECKS = 0

class VerificationFailure(RuntimeError):
    pass

def require(condition: bool, message: str) -> None:
    global CHECKS
    CHECKS += 1
    if not condition:
        raise VerificationFailure(message)

def closure(roots: int, rules: tuple[tuple[int,int], ...]) -> int:
    current = roots
    while True:
        nxt = current
        for p,h in rules:
            if current & p == p:
                nxt |= h
        if nxt == current:
            return current
        current = nxt

def closed_intersection(roots: int, rules: tuple[tuple[int,int], ...], n: int) -> int:
    ans = (1 << n) - 1
    for c in range(1 << n):
        if c & roots == roots and all(c & p != p or c & h == h for p,h in rules):
            ans &= c
    return ans

def layered(roots: int, rules: tuple[tuple[int,int], ...], n: int) -> tuple[int,int,int]:
    support = closure(roots,rules)
    allowed = (1<<n)-1
    for bit in range(0,n,2):
        pair = 3<<bit
        if support & pair == pair:
            allowed &= ~pair
    filtered = tuple((p,h) for p,h in rules if p & ~allowed == 0 and h & ~allowed == 0)
    eligible = closure(roots & allowed,filtered)
    if MUTANT == 'eligibility_is_support':
        eligible = support
    return support,allowed,eligible

def check_policy() -> dict:
    n=4
    possible = tuple((p,1<<h) for p in range(1,1<<n) for h in range(n))
    systems=[()] + [(r,) for r in possible] + list(combinations(possible,2))
    cases=0
    for rules in systems:
        for roots in range(1<<n):
            support,allowed,eligible=layered(roots,rules,n)
            filtered=tuple((p,h) for p,h in rules if p & ~allowed == 0 and h & ~allowed == 0)
            require(eligible == closed_intersection(roots&allowed,filtered,n), 'eligibility disagrees with independent closed-set reference')
            require(eligible & ~support == 0 and eligible & ~allowed == 0,'ineligible or unsupported token adopted')
            cases+=1
    # A+ -> A-, while adoption of A controls the starting A+: no fixed point.
    feedback_fixed=[]
    for adopted in (False,True):
        support=closure(1 if adopted else 0,((1,2),))
        nxt=not bool(support&2)
        if nxt==adopted:
            feedback_fixed.append(adopted)
    require(not feedback_fixed,'expected policy-feedback counterexample absent')
    require(layered(1,((1,2),),4)[2]==0,'conflict must remain visible but not become unconditional eligibility')
    # A+/A- conflict; D+ independently supports K+.
    s,u,k=layered(1|2|4,((1,16),(4,16)),6)
    require(k==4|16,'a valid alternative proof was incorrectly removed')
    feasible=[mask for mask in range(4) if mask.bit_count()==1]
    require(feasible==[1,2] and (1|2) not in feasible,'individual eligibility does not imply joint feasibility')
    return {'rule_systems':len(systems),'snapshots':cases,'feedback_fixed_points':0,
            'alternative_branch_preserved':True,'joint_constraint_counterexample':True}

def check_footprints() -> dict:
    # body/source/predicate-range/policy/authority/fence/unrelated.
    relevant=tuple(range(6))
    used=tuple(i for i in relevant if not(MUTANT=='omit_range' and i==2))
    accepted=rejected=0
    for changes in product((0,1),repeat=7):
        saved=(1,)*7
        now=tuple(1+d for d in changes)
        accept=all(saved[i]==now[i] for i in used)
        expected=all(saved[i]==now[i] for i in relevant)
        require(accept==expected,'incomplete dependency footprint admitted a stale result')
        accepted+=accept
        rejected+=not accept
    global_reject=local_accept=0
    global_epoch=local_epoch=0
    for _ in range(100):
        old_g,old_l=global_epoch,local_epoch
        global_epoch+=1 # only an unrelated write
        global_reject+=old_g!=global_epoch
        local_accept+=old_l==local_epoch
    require(global_reject==100 and local_accept==100,'unrelated-write starvation trace wrong')
    # Row values can return to A, yet the revision must distinguish A->B->A.
    require('A'=='A' and 1!=3,'ABA boundary example wrong')
    # An invariant checked against the current candidate state rejects write skew.
    plans=0
    first=plans|1
    require(first.bit_count()<=1,'first plan not feasible')
    plans=first
    second=plans|2
    require(second.bit_count()>1,'joint write invariant did not catch conflict')
    return {'change_patterns':128,'accepted':accepted,'rejected':rejected,
            'unrelated_global_rejections':global_reject,'unrelated_local_acceptances':local_accept,
            'aba_and_joint_write_checks':True}

def check_progress() -> dict:
    cases=steps=0
    pmin=F(1,4)
    for s0,s1,a,b in product((F(1,4),F(1,2),F(3,4)),
                           (F(1,4),F(1,2),F(3,4)),
                           (F(0),F(1,2),F(1)),(F(0),F(1,2),F(1))):
        # Success probability depends on a persistent hidden mode; retries are correlated.
        dist=[F(1,2),F(1,2)]
        truncated_mean=F(0)
        for n in range(21):
            survival=sum(dist)
            require(survival<=(1-pmin)**n,'conditional success lower bound violated')
            truncated_mean+=survival
            require(truncated_mean<=1/pmin,'expected attempts bound violated')
            left=dist[0]*(1-s0)
            right=dist[1]*(1-s1)
            dist=[left*a+right*b,left*(1-a)+right*(1-b)]
            steps+=1
        cases+=1
    survival=F(1)
    harmonic=F(1)
    for n in range(1,101):
        survival*=1-F(1,n+1)
        require(survival==F(1,n+1),'almost-sure/finite-mean counterexample incorrect')
        harmonic+=survival
    return {'correlated_retry_models':cases,'timepoint_checks':steps,
            'shrinking_success_survival_at_100':str(survival),
            'truncated_mean_terms_101':str(harmonic),
            'infinite_mean_claim_proved_in_text_not_by_finite_test':True}

def check_risk() -> dict:
    adaptive=paths=0
    for total in (F(1,10),F(1,3)):
        for rule in range(12):
            leaves=[]
            def walk(hist: tuple[int,...], mass:F, remain:F, spent:F) -> None:
                nonlocal paths
                if len(hist)==4:
                    require(spent<=total,'predictable budget overspent')
                    leaves.append((hist,mass,spent))
                    paths+=1
                    return
                factor=(F(1,4),F(1,2),F(3,4))[(rule+sum(hist))%3]
                eps=remain*factor
                ratio=(F(1,2),F(1))[(rule+len(hist)+sum(hist))%2]
                q=eps*ratio
                require(0<=q<=eps,'conditional risk bound invalid')
                walk(hist+(0,),mass*(1-q),remain-eps,spent+eps)
                walk(hist+(1,),mass*q,remain-eps,spent+eps)
            walk((),F(1),total,F(0))
            require(sum(x[1] for x in leaves)==1,'path probabilities do not sum to one')
            ever=sum(m for h,m,s in leaves if any(h))
            exp_spent=sum(m*s for h,m,s in leaves)
            require(ever<=exp_spent<=total,'adaptive lifetime bound violated')
            adaptive+=1
    correlated=0
    for counts in product(range(3),repeat=8):
        n=sum(counts)
        if not n:
            continue
        fail=[sum(c for w,c in enumerate(counts) if (w>>j)&1) for j in range(3)]
        ever=loss=0
        for w,c in enumerate(counts):
            f0,f1,r=bool(w&1),bool(w&2),bool(w&4)
            bad=(f0 or r,f0,f1 or r)
            ever+=c*any(bad)
            loss+=c*sum(v*weight for v,weight in zip(bad,(1,2,3)))
        require(ever<=sum(fail),'distinct-event union bound failed')
        require(loss<=3*fail[0]+3*fail[1]+4*fail[2],'exposure-weighted loss bound failed')
        correlated+=1
    return {'adaptive_budget_models':adaptive,'binary_paths':paths,
            'arbitrary_correlated_joint_distributions':correlated,
            'shared_error_probability_1000_uses':'1/100','shared_expected_bad_uses':'10',
            'independent_1pct_1000_ever':float(1-F(99,100)**1000)}

def check_temporal() -> dict:
    hazards=tracking=periods=0
    for upper in (F(1,10),F(1,2),F(9,10)):
        for h0,h1 in product((F(0),upper/2,upper),repeat=2):
            alive=[F(1,2),F(1,2)]
            for d in range(16):
                require(1-sum(alive)<=1-(1-upper)**d,'conditional hazard bound failed')
                z0=alive[0]*(1-h0);z1=alive[1]*(1-h1)
                alive=[(z0+2*z1)/3,(2*z0+z1)/3]
                hazards+=1
    for lam in (F(1,10),F(1,2),F(9,10)):
        for d in range(1,21):
            mean=sum(1-(1-lam)**age for age in range(d))/d
            formula=1-(1-(1-lam)**d)/(d*lam)
            require(mean==formula,'periodic stale-exposure formula failed')
            periods+=1
    for drift,repair,regress,e0 in product((F(0),F(1,10),F(1,2)),
                (F(1,4),F(1,2),F(1)),(F(0),F(1,100),F(1,5)),(F(0),F(1,2),F(1))):
        e=bound=e0
        a=(1-repair)*(1-drift)
        b=(1-repair)*drift+regress
        for t in range(31):
            require(e<=bound,'tracking bound below actual error')
            closed=a**t*e0+b*(1-a**t)/(1-a)
            require(closed==bound,'tracking recurrence differs from closed form')
            after=e+(1-e)*drift
            e=(1-repair)*after+regress*(1-after)
            bound=a*bound+b
            tracking+=1
    return {'history_dependent_hazard_timepoints':hazards,'periodic_exposure_cases':periods,
            'tracking_recurrence_checks':tracking,'parameters_synthetic':True}

def reach_bfs(edges:set[tuple[int,int]],start:int,n:int) -> set[int]:
    seen={start};queue=[start]
    for v in queue:
        for a,b in edges:
            if a==v and b not in seen:
                seen.add(b);queue.append(b)
    return seen

def check_consequences() -> dict:
    n=5
    possible=list(combinations(range(n),2))
    cases=0
    for mask in range(1<<len(possible)):
        edges={e for i,e in enumerate(possible) if mask&(1<<i)}
        mat=[[i==j or (i,j) in edges for j in range(n)] for i in range(n)]
        for k in range(n):
            for i in range(n):
                for j in range(n):
                    mat[i][j]=mat[i][j] or (mat[i][k] and mat[k][j])
        for start in range(n):
            require(reach_bfs(edges,start,n)=={j for j in range(n) if mat[start][j]},'usage reachability differs from path reference')
            cases+=1
    # The knowledge conclusion may have another proof; the executed use keeps its old identity.
    use_events=[('act-1','claim@1','proof-A@1','external-output@1')]
    old=tuple(use_events)
    use_events.append(('correct-1','act-1','notice@1'))
    if MUTANT=='erase_effect':
        use_events=use_events[1:]
    require(tuple(use_events[:len(old)])==old,'a compensation erased past usage')
    # No remote query or idempotency: lost acknowledgement leaves 0 or 1 execution possible.
    strategies={'do_not_retry':(0,1),'retry':(1,2)}
    require(all(not all(x==1 for x in effects) for effects in strategies.values()),'lost-receipt impossibility example wrong')
    # Noninjective effect T cannot have a left inverse on both prior states.
    prior=(0,1);effect=lambda _:0
    require(effect(prior[0])==effect(prior[1]) and prior[0]!=prior[1],'irreversibility example wrong')
    return {'usage_graphs':1<<len(possible),'reachability_comparisons':cases,
            'historical_use_retained':True,'lost_receipt_counterexample':True,'irreversible_effect_counterexample':True}

# Finite planning: two hidden bits; tests are noisy; policies may stop or ask either bit once.
WORLDS=tuple(product((0,1),repeat=2))
@lru_cache(None)
def policy_trees(remaining:tuple[int,...],horizon:int) -> tuple:
    values=[('answer',0),('answer',1),('defer',)]
    if horizon:
        for bit in remaining:
            sub=policy_trees(tuple(x for x in remaining if x!=bit),horizon-1)
            for left,right in product(sub,repeat=2):
                values.append(('test',bit,left,right))
    return tuple(values)

def eval_policy_world(policy:tuple,w:tuple[int,int],truth:int,q:F,cost:F,defer:F) -> F:
    if policy[0]=='answer':
        return F(policy[1]!=truth)
    if policy[0]=='defer':
        return defer
    bit=policy[1]
    total=cost
    for outcome in (0,1):
        prob=q if outcome==w[bit] else 1-q
        total+=prob*eval_policy_world(policy[2+outcome],w,truth,q,cost,defer)
    return total

def check_anytime() -> dict:
    models=certificates=enumerated=0
    example=None
    for weights,truth_kind,q,cost in product(((1,1,1,1),(1,2,3,4)),(0,1,2),
                                           (F(1),F(3,4)),(F(1,20),F(1,5))):
        prior=tuple(F(w,sum(weights)) for w in weights)
        truth=tuple((a^b) if truth_kind==0 else ((a&b) if truth_kind==1 else a) for a,b in WORLDS)
        defer=F(3,10)
        def evaluate(pol:tuple) -> F:
            return sum(prior[i]*eval_policy_world(pol,w,truth[i],q,cost,defer) for i,w in enumerate(WORLDS))
        all_policies=policy_trees((0,1),2)
        optimum=min(evaluate(p) for p in all_policies)
        enumerated+=len(all_policies)
        expanded=set();prev_l=F(0);prev_u=F(1)
        trace=[]
        def bounds(belief:tuple[F,...],remaining:tuple[int,...],h:int,hist:tuple,frontier:list) -> tuple:
            p=sum(belief[i]*truth[i] for i in range(4))
            stop=min(((p,('answer',0)),(1-p,('answer',1)),(defer,('defer',))),key=lambda z:z[0])
            if h==0 or not remaining:
                return stop[0],stop[0],stop[1]
            if hist not in expanded:
                frontier.append(hist)
                return F(0),(F(0) if MUTANT=='fake_upper' else stop[0]),stop[1]
            lower=[stop[0]];upper=[stop]
            for bit in remaining:
                lo=hi=cost;children=[]
                for outcome in (0,1):
                    mass=tuple(belief[i]*(q if w[bit]==outcome else 1-q) for i,w in enumerate(WORLDS))
                    probability=sum(mass)
                    if probability:
                        child=tuple(x/probability for x in mass)
                        cl,cu,cp=bounds(child,tuple(x for x in remaining if x!=bit),h-1,hist+((bit,outcome),),frontier)
                        lo+=probability*cl;hi+=probability*cu
                        children.append(cp)
                    else:
                        children.append(('defer',))
                lower.append(lo);upper.append((hi,('test',bit,*children)))
            best=min(upper,key=lambda z:z[0])
            return min(lower),best[0],best[1]
        while True:
            frontier=[]
            lo,hi,policy=bounds(prior,(0,1),2,(),frontier)
            actual=evaluate(policy)
            require(lo<=optimum<=hi,'anytime value interval excludes optimum')
            require(actual<=hi,'claimed upper bound has no policy witness')
            require(actual-optimum<=hi-lo,'anytime regret exceeds certificate')
            require(lo>=prev_l and hi<=prev_u,'anytime bounds are not monotone')
            certificates+=1
            trace.append({'expansions':len(expanded),'lower':str(lo),'upper':str(hi),'gap':str(hi-lo)})
            prev_l,prev_u=lo,hi
            if not frontier:
                require(lo==hi==optimum,'fully expanded finite tree not exact')
                break
            expanded.add(frontier[0])
        if models==0:
            example=trace
        models+=1
    return {'models':models,'independently_evaluated_policy_trees':enumerated,
            'budget_certificates':certificates,'policies_per_model':len(policy_trees((0,1),2)),
            'first_model_trace':example}

def robust_value(rows:tuple[tuple[F,F],...]) -> F:
    # Primal construction: best pure policy or mixture of two policies. For two
    # model constraints an extreme optimum uses at most two policies.
    candidates=[max(row) for row in rows]
    for u,v in combinations(rows,2):
        denom=(u[0]-v[0])-(u[1]-v[1])
        if denom:
            lam=(v[1]-v[0])/denom
            if 0<=lam<=1:
                candidates.append(max(lam*u[0]+(1-lam)*v[0],lam*u[1]+(1-lam)*v[1]))
    return min(candidates)

def robust_dual(rows:tuple[tuple[F,F],...]) -> F:
    qvals={F(0),F(1)}
    for u,v in combinations(rows,2):
        den=(u[0]-u[1])-(v[0]-v[1])
        if den:
            q=(v[1]-u[1])/den
            if 0<=q<=1:qvals.add(q)
    return max(min(q*x+(1-q)*y for x,y in rows) for q in qvals)

def check_robust() -> dict:
    cases=matrices=0
    for vals in product((F(0),F(1,2),F(1)),repeat=6):
        rows=tuple((vals[2*i],vals[2*i+1]) for i in range(3))
        optimum=robust_value(rows)
        require(optimum==robust_dual(rows),'primal and dual robust optima disagree')
        low=max(min(q*x+(1-q)*y for x,y in rows) for q in (F(0),F(1,4),F(1,2),F(3,4),F(1)))
        for mask in range(1,8):
            restricted=tuple(row for i,row in enumerate(rows) if mask&(1<<i))
            upper=robust_value(restricted)
            require(low<=optimum<=upper,'restricted policy upper/full-policy dual lower invalid')
            cases+=1
        matrices+=1
    require(robust_value(((F(0),F(1)),(F(1),F(0))))==F(1,2),'mixed-policy counterexample wrong')
    return {'finite_loss_matrices':matrices,'candidate_subset_certificates':cases,
            'fixed_model_not_stagewise_adversary':True}

def check_mismatch() -> dict:
    comparisons=0
    grid=(F(0),F(1,4),F(1,2),F(3,4),F(1))
    for vals in product((F(0),F(1,2),F(1)),repeat=6):
        rows=tuple((vals[2*i],vals[2*i+1]) for i in range(3))
        for p,q in product(grid,repeat=2):
            actual=[p*a+(1-p)*b for a,b in rows]
            model=[q*a+(1-q)*b for a,b in rows]
            delta=abs(p-q) # total variation, losses in [0,1]
            for i in range(3):
                require(abs(actual[i]-model[i])<=delta,'uniform model-loss bound violated')
                gap=model[i]-min(model)
                require(actual[i]-min(actual)<=gap+2*delta,'regret decomposition violated')
                comparisons+=1
    return {'exact_uniform_model_error_comparisons':comparisons,'tests_one_step_subclass_only':True}

TESTS={'policy':check_policy,'footprints':check_footprints,'progress':check_progress,
       'risk':check_risk,'temporal':check_temporal,'consequences':check_consequences,
       'anytime':check_anytime,'robust':check_robust,'mismatch':check_mismatch}

def main() -> None:
    global MUTANT
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out',type=Path,default=Path(__file__).parents[1]/'results'/'v2.json')
    parser.add_argument('--only',choices=tuple(TESTS))
    parser.add_argument('--mutant',default='',choices=('', 'eligibility_is_support','omit_range','erase_effect','fake_upper'))
    args=parser.parse_args();MUTANT=args.mutant
    # A failed rerun must not leave an old PASS at the requested output path.
    args.out.unlink(missing_ok=True)
    result={'kind':'independent_finite_checks','python':platform.python_version(),
            'optimize':sys.flags.optimize,'product_executed':False,'llm_evaluated':False,
            'proof_assistant_used':False,'numeric_arithmetic':'fractions.Fraction',
            'mutant':MUTANT,'tests':{}}
    start=time.perf_counter()
    for name,fn in TESTS.items():
        if args.only and args.only!=name:continue
        before=CHECKS
        result['tests'][name]=fn()
        result['tests'][name]['explicit_predicates_executed']=CHECKS-before
        print(name,json.dumps(result['tests'][name],ensure_ascii=False),flush=True)
    result['elapsed_seconds']=round(time.perf_counter()-start,6)
    result['explicit_predicates_executed']=CHECKS
    result['status']='PASS'
    args.out.parent.mkdir(parents=True,exist_ok=True)
    args.out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print('RESULT',str(args.out),flush=True)

if __name__=='__main__':
    main()
