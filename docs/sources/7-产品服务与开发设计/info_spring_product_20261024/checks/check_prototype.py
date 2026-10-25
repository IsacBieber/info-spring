"""Render and exercise the static prototype, not Info Spring itself.

Requires Playwright and a Chromium executable. No model, server, or knowledge
base is used. Critical checks use explicit exceptions and work under python -O.
"""
from __future__ import annotations
import json
import os
from pathlib import Path
import platform
import shutil
import sys
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = ROOT / 'prototype' / '交互原型.html'
RESULT = ROOT / 'checks' / '原型检查结果.json'

class CheckFailure(RuntimeError):
    pass

def main() -> int:
    checks: list[dict] = []
    errors: list[str] = []
    requests: list[str] = []
    result: dict = {
        'scope': 'Static, synthetic-data HTML prototype only. No product/Agent/backend tests.',
        'render_mode': 'page.set_content (in-memory). file:// navigation is blocked by this environment policy; it was not bypassed or tested.',
        'python': sys.version,
        'platform': platform.platform(),
        'limitations': [
            'Not a product implementation or performance benchmark.',
            'No real API, database, model, worker, backup or migration was executed.',
            'Narrow CSS viewport tests are not native browser zoom or OS scaling tests.',
            'No Windows/browser/IME/screen-reader certification.',
            'Synthetic check receipts in the UI are fixture data, not real experiment evidence.'
        ],
        'checks': checks,
    }
    def require(cond: bool, cid: str, description: str) -> None:
        row={'id':cid,'description':description,'passed':bool(cond)}
        checks.append(row)
        if not cond:
            raise CheckFailure(cid + ': ' + description)
    try:
        with sync_playwright() as p:
            executable=os.getenv('CHROMIUM_EXECUTABLE') or shutil.which('chromium') or shutil.which('google-chrome')
            kwargs={'headless':True}
            if executable:
                kwargs['executable_path']=executable
            browser=p.chromium.launch(**kwargs)
            result['browser_version']=browser.version
            page=browser.new_page(viewport={'width':1440,'height':1000},device_scale_factor=1)
            page.set_default_timeout(5000)
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.on('request',lambda r:requests.append(r.url))
            def fresh(width=1440,height=1000):
                nonlocal page
                page.close()
                page=browser.new_page(viewport={'width':width,'height':height},device_scale_factor=1)
                page.set_default_timeout(5000)
                page.on('pageerror',lambda e:errors.append(str(e)))
                page.on('request',lambda r:requests.append(r.url))
                page.set_content(HTML.read_text(encoding='utf-8'),wait_until='load')
            fresh()
            require(page.locator('h1').inner_text()=='三个固定场景的周期差异检查','UI-01','Initial knowledge record renders.')
            require('不连接真实知识库' in page.locator('.demo').inner_text(),'UI-02','Prototype boundary is visible.')
            page.screenshot(path=str(ROOT/'prototype/知识阅读_1440.png'),full_page=True)
            page.locator('#main [data-open="src1"]').first.click()
            require(page.locator('#inspector').is_visible() and 'k=120' in page.locator('#inspector').inner_text(),'UI-03','Stored v1 source opens, with its original numeric input.')
            require(page.locator('#main h1').inner_text()=='三个固定场景的周期差异检查','UI-04','Preview does not silently recenter or change the selected record.')
            page.screenshot(path=str(ROOT/'prototype/原文并排_1440.png'),full_page=True)
            page.keyboard.press('Escape')
            require(page.locator('#inspector').is_hidden(),'UI-05','Escape closes the inspector.')
            page.locator('#main [data-tab="evidence"]').first.click()
            page.locator('#expandGroup').click()
            require(page.locator('#graphViewport [data-open="src1"]').count()==0,'UI-06','Collapsing a demonstration group hides its source card.')
            page.locator('#expandGroup').click()
            require(page.locator('#graphViewport [data-open="src1"]').count()==1,'UI-07','Reopening restores the source without semantic deletion.')
            page.locator('#graphViewport [data-open="src1"]').click()
            page.locator('#inspector [data-center="src1"]').click()
            require('实验清单与运行数据 v1' in page.locator('.crumb').inner_text(),'UI-08','Explicit recenter records the browsing route.')
            page.locator('#graphBack').click()
            require(page.locator('#expandGroup').is_visible(),'UI-09','Graph return restores the previous center and expansion state.')
            page.screenshot(path=str(ROOT/'prototype/依据结构_1440.png'),full_page=True)
            page.locator('[data-view="maintenance"]').click()
            page.locator('#simulateChange').click()
            require(page.locator('#prepareProposal').is_enabled(),'UI-10','A source-version change enables review, not automatic rewriting.')
            page.locator('#prepareProposal').click()
            require('候选修改' in page.locator('.compare').inner_text(),'UI-11','Proposal and original are presented separately.')
            page.screenshot(path=str(ROOT/'prototype/复核比较_1440.png'),full_page=True)
            page.locator('#applyProposal').click()
            page.locator('#main [data-knowledge="k1"]').click()
            require('50%' in page.locator('.result').inner_text(),'UI-12','Explicit demo application presents the v2 counterexample.')
            page.locator('#main [data-open="src2"]').click()
            require('k=150' in page.locator('#inspector').inner_text() and 'SRC-DEMO-2' in page.locator('#inspector').inner_text(),'UI-13','New record links to the new source instance, not old identity.')
            page.keyboard.press('Escape')
            page.locator('#main [data-open="check2"]').click()
            require('FAIL for v2' in page.locator('#inspector').inner_text(),'UI-14','New counterexample uses its own v2 check fixture.')
            page.keyboard.press('Escape')
            page.locator('#main [data-tab="history"]').click()
            page.locator('#main [data-open="original"]').click()
            require('清单 v1 的三个场景均满足' in page.locator('#inspector').inner_text(),'UI-15','Old source conclusion remains accessible as history.')
            page.keyboard.press('Escape')
            page.locator('[data-view="tasks"]').click()
            page.locator('#main [data-open="handoff"]').click()
            require('record_bodies_read: 0' in page.locator('#inspector').inner_text() and '来源已有 v2' in page.locator('#inspector').inner_text(),'UI-16','Resume preview exposes read coverage and changed input.')
            page.keyboard.press('Escape')
            page.locator('#quickNote').click()
            page.locator('#noteBody').fill('新的想法：无需先填写依据。')
            page.locator('#saveNote').click()
            require('刷新会丢失' in page.locator('#noteSaveState').inner_text(),'UI-17','Demo note storage does not claim durable product saving.')
            page.locator('[data-view="knowledge"]').click()
            page.locator('#listSearch').fill('缓存')
            require(page.locator('#listEntries .item').count()==1,'UI-18','Local list filtering works.')
            page.locator('#listEntries [data-item="k3"]').click()
            page.locator('#main [data-tab="evidence"]').first.click()
            require('未声明完整依据组合' in page.locator('#main').inner_text(),'UI-19','Exploration note does not inherit another record’s qualification.')
            page.locator('#themeToggle').click()
            require(page.locator('html').get_attribute('data-theme')=='dark','UI-20','Dark theme is switchable.')
            page.screenshot(path=str(ROOT/'prototype/探索记录_深色.png'),full_page=True)
            for width in [1920,1440,1100,768,480,320]:
                fresh(width,900)
                require(page.locator('h1').inner_text()=='三个固定场景的周期差异检查',f'UI-C{width}','Fresh document rendered at CSS width '+str(width)+'.')
                overflow=page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')
                require(not overflow,f'UI-W{width}','No document-level horizontal overflow at CSS width '+str(width)+'.')
                require(page.locator('#main').bounding_box()['width']>0,f'UI-R{width}','Reading area remains available at CSS width '+str(width)+'.')
            fresh(768,900)
            page.locator('#main [data-open="src1"]').click()
            require(page.locator('#inspector').get_attribute('aria-modal')=='true' and page.locator('#main').evaluate('(e)=>e.inert'),'UI-21','Narrow source panel is modal and blocks background focus.')
            require(page.locator('.close-inspector').evaluate('(e)=>e===document.activeElement'),'UI-22','Narrow inspector receives initial focus.')
            page.screenshot(path=str(ROOT/'prototype/窄窗口_768.png'),full_page=True)
            page.keyboard.press('Escape')
            require(not page.locator('#main').evaluate('(e)=>e.inert'),'UI-23','Closing modal restores background interaction.')
            require(not errors,'UI-24','No JavaScript page errors during the exercised paths.')
            require(not requests,'UI-25','Prototype makes no external network requests.')
            result['network_requests']=requests
            result['page_errors']=errors
            browser.close()
        result['status']='PASS'
        result['check_count']=len(checks)
        RESULT.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps({'status':result['status'],'checks':len(checks),'browser':result['browser_version']},ensure_ascii=False))
        return 0
    except Exception as exc:
        result['status']='FAIL'
        result['error']=f'{type(exc).__name__}: {exc}'
        result['page_errors']=errors
        result['network_requests']=requests
        RESULT.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
        print(result['error'],file=sys.stderr)
        return 1
if __name__=='__main__':
    raise SystemExit(main())
