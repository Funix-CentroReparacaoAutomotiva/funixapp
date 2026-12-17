"""Synthetic end-to-end commercial switch, mobile and desktop."""
import asyncio
import subprocess
from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN

async def run():
    h = Harness()
    try:
        h.check_ports()
        xp = subprocess.check_output(["node","--input-type=module","-e","""
import {openDatabase} from './server/database.ts'
import {commercialFixture} from './server/tests/fixtures/commercial.ts'
import {ProductionRepository} from './server/production.ts'
import {identifyForProduction,scheduleInput} from './server/tests/fixtures/production.ts'
const db=openDatabase(process.argv[1])
const {at:{id}}=commercialFixture(db)
identifyForProduction(db,id)
console.log(new ProductionRepository(db).schedule(id,scheduleInput(db,id,[])).experience.id)
db.close()
""",str(h.folder/'atendimentos.sqlite')],text=True).strip()
        await h.start_api()
        vite = h.start(["node","node_modules/vite/bin/vite.js","--host","127.0.0.1","--port","5173","--strictPort"], "vite")
        await h.ready(ORIGIN,vite)
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path="/usr/bin/chromium",args=["--no-sandbox"])
            page = await browser.new_page()
            page.set_default_timeout(8000)
            await page.goto(ORIGIN + "/vendas/funil")
            await h.login(page)
            await page.goto(ORIGIN+"/vendas/experiencias/"+xp+"?aba=orcamentos")
            group = page.get_by_role("group",name="Modalidade comercial")
            for width in (1440,390,320):
                await page.set_viewport_size({"width":width,"height":850})
                await group.get_by_text("Valor fechado").click()
                await expect(page.get_by_text("Formalizar valor",exact=True)).to_be_visible()
                await expect(page.locator(".experience-budget")).to_have_count(0)
                assert await page.evaluate("document.documentElement.scrollWidth<=innerWidth")
                await group.get_by_text("Orçamentos").click()
                await expect(page.get_by_text("Nenhum orçamento emitido.")).to_be_visible()
                await expect(page.locator('input[name=amount]')).to_have_count(0)
            await group.get_by_text("Valor fechado").click()
            await page.locator('input[name=amount]').fill("825,15")
            await page.get_by_text("Formalizar valor",exact=True).click()
            await expect(page.get_by_text("Formalizado ·",exact=False)).to_be_visible()
            await page.reload()
            await expect(page.get_by_text("Retificar valor",exact=True)).to_be_visible()
            await browser.close()
    finally:
        h.cleanup()

asyncio.run(run())
