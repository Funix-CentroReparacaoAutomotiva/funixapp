"""Synthetic batch selection → native simulation → isolated scenario."""
import asyncio
import json
import os
import subprocess
from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN, ROOT

async def device(browser, width):
    h = Harness()
    h.check_ports()
    ctx = None
    try:
        seed = """
import {openDatabase} from './server/database.ts'
import {ciliaBatchFixture} from './server/tests/fixtures/cilia-batch.ts'
import {pdf,pdfBatchLines} from './server/tests/fixtures/cilia-preview.ts'
import {writeFileSync} from 'node:fs'
const db=openDatabase(process.argv[1]),f=ciliaBatchFixture(db)
const unavailable=f.commercial.saveCatalog({kind:'dimensao',name:'Sem etapas QA',serviceId:f.batchService,status:'validado'})
writeFileSync(process.argv[2],pdf(pdfBatchLines()))
console.log(JSON.stringify({at:f.at.id,service:f.batchService,dimension:f.batchDimension,original:f.scenario.id,originalLine:f.item.services[0].id,unavailable:unavailable.id}))
db.close()
"""
        pdf_file = h.folder / "qa-cilia-batch.pdf"
        data = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", seed, str(h.folder / "atendimentos.sqlite"), str(pdf_file)], cwd=ROOT, timeout=60))
        await h.start_api()
        vite = h.start(["node", "node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", "5173", "--strictPort"], "preview")
        await h.ready(ORIGIN, vite)
        route = f'/atendimentos/{data["at"]}'
        api = ORIGIN + "/api" + route
        ctx = await browser.new_context(viewport={"width": width, "height": 900}, is_mobile=width < 600, has_touch=width < 600)
        await h.watch(ctx)
        page = await ctx.new_page()
        await h.attach(page)
        await page.goto(ORIGIN + route + "?aba=diagnosticos&tela=orcamentos")
        await h.login(page)
        async def read(path):
            response = await ctx.request.get(api + path)
            assert response.ok
            return await response.json()
        before = await read("/cenarios")
        originals = await read("/orcamentos")
        panel = page.get_by_role("region", name="Importação Cilia")
        await panel.get_by_role("button", name="Importar orçamento Cilia").click()
        await panel.get_by_label("Arquivo Cilia").set_input_files(str(pdf_file))
        await panel.get_by_role("button", name="Conferir prévia").click()
        await panel.get_by_role("button", name="Revisar composição FUNIX").click()
        editor = panel.get_by_role("region", name="Revisão técnica Cilia")
        batch = editor.get_by_role("region", name="Revisão em lote Cilia")
        await batch.get_by_role("button", name="Revisar operações em lote").click()
        choice = batch.get_by_label("Lote e serviço comum")
        await expect(choice).to_be_disabled()
        await editor.get_by_label("Conferi o veículo e o arquivo para esta simulação").check()
        await choice.select_option(index=1)
        await expect(batch.get_by_text("0 de 2 operações selecionadas.")).to_be_visible()
        await batch.get_by_role("button", name="Selecionar todas deste lote").click()
        await expect(batch.get_by_text("2 de 2 operações selecionadas.")).to_be_visible()
        apply = batch.get_by_role("button", name="Preencher 2 operações no rascunho")
        await expect(apply).to_be_disabled()
        dimensions = batch.get_by_label("Dimensão comum do lote")
        await expect(dimensions.locator('option[value="%s"]' % data["unavailable"])).to_have_count(0)
        await dimensions.select_option(data["dimension"])
        await batch.get_by_label("Quantidade por operação do lote").fill("2")
        await batch.get_by_label("Justificativa comum do lote").fill("Revisão sintética de cada operação")
        confirm = batch.get_by_label("Confirmei a peça, serviço", exact=False)
        await confirm.check()
        await expect(apply).to_be_enabled()
        await batch.get_by_label("Quantidade por operação do lote").fill("1")
        await expect(confirm).not_to_be_checked()
        await expect(apply).to_be_disabled()
        await confirm.check()
        await apply.click()
        await expect(batch.get_by_text("2 operações preenchidas no rascunho.", exact=False)).to_be_visible()
        await expect(editor.get_by_text("2 operações e 0 componentes selecionados para simulação.")).to_be_visible()
        assert await read("/cenarios") == before
        assert await read("/orcamentos") == originals
        row_filter = editor.get_by_label("Exibir itens da revisão")
        await row_filter.select_option("pending")
        await expect(editor.locator(".cilia-review-row")).to_have_count(0)
        await row_filter.select_option("selected")
        await expect(editor.locator(".cilia-review-row")).to_have_count(2)
        await editor.get_by_role("button", name="Simular composição FUNIX").click()
        simulation = editor.get_by_role("region", name="Simulação financeira FUNIX")
        await expect(simulation.get_by_text("Total simulado", exact=True).locator("..").get_by_text("R$ 200,10", exact=True)).to_be_visible()
        # Native lines are direct articles; the commercial reference is a
        # separate nested summary and not an additional priced service.
        lines = simulation.locator(":scope > article.cilia-priced")
        await expect(lines).to_have_count(2)
        await expect(lines.filter(has_text="Pintura QA")).to_have_count(2)
        await expect(lines.filter(has_text="R$ 100,05")).to_have_count(2)
        create = editor.get_by_role("region", name="Criar cenário Cilia")
        button = create.get_by_role("button", name="Criar cenário Cilia")
        await expect(button).to_be_disabled()
        await create.get_by_label("Confirmo a composição", exact=False).check()
        assert await panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        await button.click()
        await expect(page.get_by_text("Cenário Cilia disponível. Confira no diagnóstico antes de emitir.", exact=True)).to_be_visible(timeout=15000)
        receipts = await read("/importar-cilia/recibos")
        assert len(receipts) == 1 and receipts[0]["serviceCount"] == 2 and receipts[0]["originalTotal"] == "200.1"
        after = await read("/cenarios")
        old = next(s for s in after["scenarios"] if s["id"] == data["original"])
        assert old["serviceFlags"][data["originalLine"]] is True
        new = next(s for s in after["scenarios"] if s["id"] == receipts[0]["scenarioId"])
        assert sum(new["serviceFlags"].values()) == 2 and new["serviceFlags"][data["originalLine"]] is False
        assert await read("/orcamentos") == originals
        assert not h.external and not h.page_errors, (h.external, h.page_errors)
        h.mark(f"{width}px: escolha explícita em lote, filtros, simulação e cenário independente")
    finally:
        if ctx is not None:
            await ctx.close()
        h.cleanup()

async def run():
    old = {k: os.environ.get(k) for k in ("FUNIX_CILIA_PREVIEW_ENABLED", "FUNIX_CILIA_APPLY_ENABLED")}
    os.environ.update({"FUNIX_CILIA_PREVIEW_ENABLED": "true", "FUNIX_CILIA_APPLY_ENABLED": "true"})
    try:
        async with async_playwright() as p:
            options = {"executable_path": os.environ["CHROMIUM_EXECUTABLE"]} if "CHROMIUM_EXECUTABLE" in os.environ else {}
            browser = await p.chromium.launch(**options, args=["--no-sandbox"])
            try:
                for width in (1440, 390, 320):
                    await device(browser, width)
            finally:
                await browser.close()
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

if __name__ == "__main__":
    asyncio.run(run())
