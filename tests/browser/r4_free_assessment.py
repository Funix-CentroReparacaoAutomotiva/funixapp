"""Run after npm run build, against temporary synthetic SQLite only."""
import asyncio
import os
from pathlib import Path
import subprocess
from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ROOT, ORIGIN


async def run():
    h = Harness()
    try:
        h.check_ports()
        setup = """
        import {openDatabase} from './server/database.ts'
        import {commercialFixture} from './server/tests/fixtures/commercial.ts'
        const db=openDatabase(process.argv[1])
        console.log(commercialFixture(db).at.id)
        db.close()
        """
        record = subprocess.check_output(
            ['node', '--input-type=module', '-e', setup, str(h.folder/'atendimentos.sqlite')],
            cwd=ROOT, text=True).strip()
        await h.start_api()
        vite = h.start(['node', 'node_modules/vite/bin/vite.js', 'preview', '--host',
                        '127.0.0.1', '--port', '5173', '--strictPort'], 'preview')
        await h.ready(ORIGIN, vite)
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
            ctx = await browser.new_context(viewport={'width':1440,'height':900})
            await h.watch(ctx)
            page = await ctx.new_page()
            page.set_default_timeout(5000)
            await h.attach(page)
            await page.goto(ORIGIN+'/atendimentos/'+record+'?aba=diagnosticos')
            await h.login(page)
            opener = page.locator('.diagnosis-open').first
            await opener.click()
            editor = page.locator('.approved-editor')
            qty = editor.get_by_label('Quantidade do serviço', exact=True)
            name = editor.get_by_label('Descrição do componente', exact=True)

            async def saved():
                await expect(editor).to_have_attribute('data-save-state', 'confirmed')

            await qty.fill('')
            await editor.get_by_label('Adicionar primeiro componente').click()
            await name.fill('Componente QA')
            await expect(editor).to_have_attribute('data-save-state', 'incomplete')
            response = await ctx.request.get(ORIGIN+'/api/atendimentos/'+record+'/cenarios')
            data = await response.json()
            assert data['components'][0]['name'] == 'Componente QA'
            assert data['items'][0]['services'][0]['quantity'] == '3'
            await qty.fill('2,5')
            await saved()
            await name.fill('Componente editado')
            await saved()
            for width in (1440, 390, 320):
                await page.set_viewport_size({'width':width,'height':900})
                await expect(name).to_be_visible()
                assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                await editor.screenshot(path=str(Path(os.getenv('R4_SCREENSHOTS', h.folder))/f'editor-{width}.png'))
            await page.reload()
            await editor.or_(opener).or_(page.get_by_label('Senha de acesso')).first.wait_for()
            if await page.get_by_label('Senha de acesso').is_visible():
                await h.login(page)
            if not await editor.is_visible():
                await opener.click()
            await expect(name).to_have_value('Componente editado')
            await expect(qty).to_have_value('2.5')
            await editor.get_by_label('Excluir componente').click()
            await expect(name).to_have_count(0)
            await qty.fill('4')
            await saved()
            response = await ctx.request.get(ORIGIN+'/api/atendimentos/'+record+'/cenarios')
            final = await response.json()
            assert not final['components']
            line = final['items'][0]['services'][0]
            assert line['id'] == data['items'][0]['services'][0]['id'] and line['quantity'] == '4'
            await editor.get_by_label('Adicionar serviço', exact=True).click()
            added = editor.locator('.service').last
            writes = []

            async def lose_first_reply(route):
                if route.request.method != 'PATCH':
                    return await route.continue_()
                writes.append(route.request.method)
                if len(writes) == 1:
                    response = await route.fetch()
                    assert response.ok
                    return await route.abort()
                await route.continue_()

            await page.route('**/diagnosticos/*', lose_first_reply)
            await added.get_by_label('Serviço', exact=True).select_option(label='Serviço sintético')
            await expect(editor).to_have_attribute('data-save-state', 'error')
            await editor.get_by_text('Tentar novamente', exact=True).click()
            await saved()
            assert len(writes) == 1
            await added.get_by_label('Dimensão', exact=True).select_option(label='Dimensão sintética')
            await saved()
            await added.get_by_label('Excluir serviço').click()
            await saved()
            await expect(qty).to_have_count(1)
            response = await ctx.request.get(ORIGIN+'/api/atendimentos/'+record+'/cenarios')
            assert (await response.json())['items'][0]['services'] == [line]
            assert not h.external and not h.page_errors
            await browser.close()
            h.mark('R4 avaliação livre')
    finally:
        h.cleanup()


if __name__ == '__main__':
    asyncio.run(run())
