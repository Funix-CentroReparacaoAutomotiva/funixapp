"""Exercise the Sales workflow in Chromium with a synthetic SQLite database."""

import asyncio
import os
from pathlib import Path

from playwright.async_api import async_playwright, expect

from m1_atendimentos import Harness, ORIGIN


async def run():
    harness = Harness()
    try:
        harness.check_ports()
        await harness.start_api()
        vite = harness.start(["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "5173", "--strictPort"], "vite")
        await harness.ready(ORIGIN, vite)
        options = {"headless": True, "args": ["--no-sandbox"]}
        if os.environ.get("FUNIX_CHROMIUM"):
            options["executable_path"] = os.environ["FUNIX_CHROMIUM"]
        elif Path("/usr/bin/chromium").exists():
            options["executable_path"] = "/usr/bin/chromium"
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(**options)
            context = await browser.new_context(viewport={"width": 390, "height": 844})
            await harness.watch(context)
            page = await context.new_page()
            page.set_default_timeout(8000)
            await harness.attach(page)
            await page.goto(ORIGIN + "/vendas/funil")
            await harness.login(page)
            record = await context.request.post(ORIGIN + "/api/atendimentos",
                                                 data={"name": "Vendas QA", "phone": "31999990109", "purpose": "commercial", "plate": "QAQ1A09", "brand": "Fiat", "model": "Punto"},
                                                 headers={"Origin": ORIGIN})
            assert record.ok, await record.text()
            record_id = (await record.json())["id"]
            await page.reload()
            board = page.get_by_role("list", name="Fluxo comercial")
            await board.locator(".erp-funnel-chip").click()
            stage = page.get_by_label("Etapa comercial", exact=True)
            await page.get_by_role("button", name="Encerrar atendimento").click()
            await page.get_by_label("Preço", exact=True).check()
            await page.get_by_label("Distância", exact=True).check()
            await page.wait_for_timeout(900)
            before = await (await context.request.get(ORIGIN + "/api/atendimentos/" + record_id)).json()
            assert before["stage"] == "novo-lead" and not before.get("closedAt")
            await page.get_by_role("button", name="Confirmar encerramento").click()
            await expect(page.get_by_text("Encerramento salvo.", exact=True)).to_be_visible()
            closed = await (await context.request.get(ORIGIN + "/api/atendimentos/" + record_id)).json()
            assert closed["stage"] == "rejeitados" and closed["closedAt"] and not closed["explicitRefusal"]
            assert closed["rejectionReason"] == "Preço\nDistância"
            await page.get_by_role("button", name="Voltar à visão anterior").click()
            await expect(board.get_by_role("button", name="Vendas QA")).to_have_count(0)
            await page.get_by_role("button", name="Filtros", exact=True).click()
            await page.get_by_label("Histórico comercial", exact=True).select_option("rejeitados")
            await page.get_by_role("button", name="Aplicar filtros").click()
            rejected = board.get_by_role("region", name="Finalizado")
            await rejected.get_by_role("button", name="Vendas QA").click()
            await page.get_by_role("button", name="Retornar à negociação").click()
            await expect(stage).to_have_value("em-negociacao")
            reopened = await (await context.request.get(ORIGIN + "/api/atendimentos/" + record_id)).json()
            assert reopened["stage"] == "em-negociacao" and not reopened.get("closedAt") and not reopened["rejectionReason"]
            await page.get_by_role("button", name="Voltar à visão anterior").click()
            await page.goto(ORIGIN + "/vendas/funil")
            await expect(board.get_by_role("region", name="Em negociação").locator(".erp-funnel-chip")).to_have_count(1)
            await expect(rejected.locator(".erp-funnel-chip")).to_have_count(0)
            assert not harness.external and not harness.page_errors, (harness.external, harness.page_errors)
            await browser.close()
            harness.mark("Encerramento comercial direto e reabertura no funil")
    finally:
        harness.cleanup()


if __name__ == "__main__":
    asyncio.run(run())
