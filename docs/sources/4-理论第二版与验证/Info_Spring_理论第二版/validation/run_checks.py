#!/usr/bin/env python3
"""Reproduce checks and negative controls; Python >=3.10, no dependencies.

Exits nonzero if a positive test fails OR an injected fault escapes detection.
Original buggy -O behavior is deliberately reproduced as a boundary observation,
not counted as a positive verification. No Python assert statements are used.
"""
import ast
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[1]
RESULTS=ROOT/'results'
RESULTS.mkdir(exist_ok=True)

def need(ok,msg):
    if not ok:raise RuntimeError(msg)

def run(cmd, log, timeout=42):
    p=subprocess.run(cmd,cwd=ROOT,text=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=timeout)
    (RESULTS/log).write_text(p.stdout,encoding='utf-8')
    return p

def normalize(obj):
    if isinstance(obj,dict):
        return {k:normalize(v) for k,v in obj.items() if k not in ('python','elapsed_seconds','optimize')}
    if isinstance(obj,list):return [normalize(v) for v in obj]
    return obj

def read(name):return json.loads((RESULTS/name).read_text(encoding='utf-8'))

def main():
    result={'python':platform.python_version(),'positive_runs':[],'negative_controls':[],
            'original_bug_reproduction':[],'product_executed':False}
    out=RESULTS/'runner.json';out.unlink(missing_ok=True)
    p=run([sys.executable,'validation/harden_baseline.py'],'harden.log')
    need(p.returncode==0,'baseline hardening failed')
    for path in (ROOT/'validation').glob('*.py'):
        need(not any(isinstance(n,ast.Assert) for n in ast.walk(ast.parse(path.read_text()))),f'assert left in {path.name}')
    p=run([sys.executable,'inputs/verify_unified_original.py','--out','results/baseline_original_normal.json'],'baseline_original_normal.log')
    need(p.returncode==0,'original ordinary-mode checks failed')
    expected=normalize(json.loads((ROOT/'inputs/original_results.json').read_text()))
    need(normalize(read('baseline_original_normal.json'))==expected,'original data differs from supplied results')
    for flag,label in ((None,'normal'),('-O','optimized'),('-OO','double_optimized')):
        flags=[] if flag is None else [flag]
        for script,stem in (('verify_unified_hardened.py','baseline_hardened'),('verify_v2.py','v2')):
            name=f'{stem}_{label}'
            p=run([sys.executable,*flags,f'validation/{script}','--out',f'results/{name}.json'],name+'.log')
            need(p.returncode==0,f'{name} positive test failed')
            data=read(name+'.json')
            need(data['status']=='PASS',f'{name} lacks PASS')
            target=expected if stem=='baseline_hardened' else normalize(read('v2_normal.json'))
            need(normalize(data)==target,f'{name} data differs by optimization mode')
            result['positive_runs'].append({'name':name,'exit':0,'semantic_results_match':True})
        for mutant,only in (('eligibility_is_support','policy'),('omit_range','footprints'),('erase_effect','consequences'),('fake_upper','anytime')):
            name=f'mutation_{mutant}_{label}'
            p=run([sys.executable,*flags,'validation/verify_v2.py','--only',only,'--mutant',mutant,'--out',f'results/{name}.json'],name+'.log')
            need(p.returncode!=0 and 'VerificationFailure' in p.stdout,f'{name} mutation escaped')
            need(not (RESULTS/(name+'.json')).exists(),f'{name} left a false PASS')
            result['negative_controls'].append({'name':name,'exit':p.returncode,'detected':True})
        for script,stem in (('inputs/verify_unified_original.py','original'),('validation/verify_unified_hardened.py','hardened')):
            code=("import runpy; n=runpy.run_path("+repr(str(ROOT/script))+"); "
                  "f=n['check_signed_support']; f.__globals__['reference_closed_intersection']=lambda *a:0; "
                  "print('MUTANT_RETURNED',f())")
            name=f'reference_mutation_{stem}_{label}'
            p=run([sys.executable,*flags,'-c',code],name+'.log')
            escaped=p.returncode==0
            expected_escape=(stem=='original' and flag is not None)
            need(escaped==expected_escape,f'unexpected negative-control behavior: {name}')
            result['original_bug_reproduction'].append({'name':name,'exit':p.returncode,'fault_escaped':escaped})
    result['status']='PASS'
    out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
