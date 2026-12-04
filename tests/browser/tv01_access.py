"""TV01: real local API and disposable SQLite; isolated browser contexts."""
import asyncio, shutil, sqlite3
from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN

async def run():
    h=Harness()
    try:
        h.check_ports()
        await h.start_api()
        vite=h.start(['node','node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5173','--strictPort'],'vite')
        await h.ready(ORIGIN,vite)
        async with async_playwright() as p:
            system=shutil.which('chromium')
            browser=await p.chromium.launch(headless=True,args=['--no-sandbox'],**({'executable_path':system} if system else {'channel':'chromium'}))
            admin=await browser.new_context(viewport={'width':1440,'height':900})
            tv=await browser.new_context(viewport={'width':1280,'height':720})
            await h.watch(admin);await h.watch(tv)
            page=await admin.new_page();screen=await tv.new_page()
            await h.attach(page);await h.attach(screen)
            await screen.goto(ORIGIN+'/tv/1')
            await expect(screen.locator('#rows')).to_contain_text('Autorize este aparelho')
            await expect(screen.locator('#kpis')).to_be_empty()
            assert (await tv.request.get(ORIGIN+'/api/tv/1/data')).status==401
            await page.goto(ORIGIN);await h.login(page)
            await page.goto(ORIGIN+'/gestao/gestao-a-vista')
            await expect(page.get_by_role('region',name='Acesso das televisões')).to_be_visible()
            await page.get_by_label('Nome do aparelho').fill('TV QA')
            await page.get_by_role('button',name='Gerar link de ativação').click()
            link=page.get_by_label('Link de uso único')
            await expect(link).to_be_visible()
            url=await link.input_value()
            assert url.startswith(ORIGIN+'/tv/1#')
            await screen.goto(url)
            await expect(screen.locator('#rows')).to_contain_text('Nenhum veículo no pátio')
            await expect(screen.locator('#kpis')).to_contain_text('No pátio')
            assert screen.url==ORIGIN+'/tv/1'
            cookies=await tv.cookies()
            cookie=next(c for c in cookies if c['name']=='funix_tv1')
            assert cookie['httpOnly'] and cookie['path']=='/api/tv/1' and cookie['sameSite']=='Strict'
            assert not any(c['name']=='funix_session' for c in cookies)
            for path in ['/api/atendimentos','/api/erp/workshop/yard','/api/erp/tv/devices','/api/tv/2/data']:
                assert (await tv.request.get(ORIGIN+path)).status==401
            assert (await tv.request.post(ORIGIN+'/api/tv/1/data',data={})).status==405
            await screen.set_viewport_size({'width':1920,'height':1080})
            await screen.reload()
            await expect(screen.locator('#rows')).to_contain_text('Nenhum veículo no pátio')
            await h.restart_api()
            await screen.reload()
            await expect(screen.locator('#rows')).to_contain_text('Nenhum veículo no pátio')
            await page.goto(ORIGIN);await h.login(page)
            await page.goto(ORIGIN+'/gestao/gestao-a-vista')
            await expect(page.get_by_role('region',name='Acesso das televisões')).to_contain_text('TV QA')
            await page.get_by_role('button',name='Revogar').click()
            await expect(page.get_by_role('region',name='Acesso das televisões')).not_to_contain_text('TV QA')
            await expect(screen.locator('#rows')).to_contain_text('Autorize este aparelho',timeout=22000)
            await expect(screen.locator('#kpis')).to_be_empty()
            assert (await tv.request.get(ORIGIN+'/api/tv/1/data')).status==401
            assert (await admin.request.get(ORIGIN+'/api/atendimentos')).status==200
            assert not h.page_errors and not h.external
            with sqlite3.connect(h.folder/'atendimentos.sqlite') as db:
                assert db.execute('SELECT MAX(version) FROM schema_migrations').fetchone()[0]==36
                assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
            h.mark('TV01: isolated activation, clean URL, revocation, reboot, two viewport sizes, V36')
            await browser.close()
    finally:
        h.cleanup()

if __name__=='__main__':
    asyncio.run(run())
