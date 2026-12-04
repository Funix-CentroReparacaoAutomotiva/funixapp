"""Synthetic Cilia XML/PDF preview QA, no persistent writes or external calls."""
import asyncio
import json
import os
import subprocess

from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN, ROOT


async def run():
    h = Harness()
    h.check_ports()
    old_flag = os.environ.get("FUNIX_CILIA_PREVIEW_ENABLED")
    os.environ["FUNIX_CILIA_PREVIEW_ENABLED"] = "true"
    try:
        seed = """
import {openDatabase} from './server/database.ts'
import {commercialFixture} from './server/tests/fixtures/commercial.ts'
import {xml,pdf} from './server/tests/fixtures/cilia-preview.ts'
import {writeFileSync} from 'node:fs'
const db=openDatabase(process.argv[1])
const f=commercialFixture(db)
f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
writeFileSync(process.argv[2],xml())
writeFileSync(process.argv[3],pdf())
console.log(JSON.stringify({at:f.at.id,service:f.service.id,dimension:f.dimension.id}))
db.close()
"""
        xml_file, pdf_file = h.folder / "qa-cilia.xml", h.folder / "qa-cilia.pdf"
        data = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", seed,
            str(h.folder / "atendimentos.sqlite"), str(xml_file), str(pdf_file)
        ], cwd=ROOT, timeout=60))
        await h.start_api()
        vite = h.start(["node", "node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1",
                        "--port", "5173", "--strictPort"], "preview")
        await h.ready(ORIGIN, vite)
        route = f'/atendimentos/{data["at"]}'
        api = ORIGIN + "/api" + route
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(
                executable_path=os.getenv("CHROMIUM_EXECUTABLE", "/usr/bin/chromium"),
                args=["--no-sandbox"]
            )
            for width in [1440, 390, 320]:
                ctx = await browser.new_context(viewport={"width": width, "height": 900},
                                                is_mobile=width < 600, has_touch=width < 600)
                try:
                    await h.watch(ctx)
                    page = await ctx.new_page()
                    await h.attach(page)
                    await page.goto(ORIGIN + route + "?aba=diagnosticos&tela=orcamentos")
                    await h.login(page)
                    before = await (await ctx.request.get(api + "/cenarios")).json()
                    originals = await (await ctx.request.get(api + "/orcamentos")).json()
                    panel = page.get_by_role("region", name="Importação Cilia")
                    await panel.get_by_role("button", name="Importar orçamento Cilia").click()
                    await panel.get_by_label("Arquivo Cilia").set_input_files(str(xml_file))
                    await panel.get_by_label("Posição do volante").select_option("left")
                    await panel.get_by_role("button", name="Conferir prévia").click()
                    result = panel.get_by_role("region", name="Prévia do orçamento Cilia")
                    await expect(result.get_by_role("heading", name="Prévia · XML")).to_be_visible()
                    await expect(result.get_by_text("Valores informados pelo Cilia")).to_be_visible()
                    await expect(result.get_by_text("Equivalência candidata", exact=False)).to_be_visible()
                    await expect(result.get_by_text("Preço FUNIX: aguardando revisão técnica")).to_be_visible()
                    await expect(result.get_by_text("R$ 280,00", exact=True)).to_be_visible()
                    async def simulate(expected, quantity, comparable=False):
                        await panel.get_by_role("button", name="Revisar composição FUNIX").click()
                        editor = panel.get_by_role("region", name="Revisão técnica Cilia")
                        await editor.get_by_label("Conferi o veículo e o arquivo para esta simulação").check()
                        await editor.get_by_label("Simular esta operação").check()
                        await editor.get_by_label("Serviço FUNIX", exact=False).select_option(data["service"])
                        await editor.get_by_label("Dimensão FUNIX", exact=False).select_option(data["dimension"])
                        await editor.get_by_label("Quantidade nativa").fill(quantity)
                        await editor.get_by_label("Justificativa técnica", exact=False).fill("Revisão técnica sintética")
                        await editor.get_by_role("button", name="Simular composição FUNIX").click()
                        simulation = editor.get_by_role("region", name="Simulação financeira FUNIX").first
                        await expect(simulation.get_by_text("Total simulado", exact=True).locator("..").get_by_text(expected, exact=True)).to_be_visible()
                        if comparable:
                            optimizer = editor.get_by_role("region", name="Otimização de alternativas técnicas")
                            await optimizer.get_by_label("Grupo a revisar").select_option("0")
                            await optimizer.get_by_role("button", name="Adicionar alternativa revisada").click()
                            await optimizer.get_by_label("Serviço alternativo").select_option(data["service"])
                            await optimizer.get_by_label("Dimensão alternativa").select_option(data["dimension"])
                            await optimizer.get_by_label("Quantidade alternativa").fill("0,8")
                            await optimizer.get_by_label("Justificativa da equivalência técnica").fill("Equivalência sintética")
                            await expect(optimizer.get_by_role("button", name="Buscar melhor combinação")).to_be_disabled()
                            await optimizer.get_by_label("Confirmei que todas as alternativas", exact=False).check()
                            await optimizer.get_by_role("button", name="Buscar melhor combinação").click()
                            await expect(optimizer.get_by_text("Melhor combinação revisada", exact=False)).to_be_visible()
                            await expect(optimizer.get_by_text("2 de 2 combinações examinadas.")).to_be_visible()
                            await expect(optimizer.get_by_text("Total simulado", exact=True).locator("..").get_by_text("R$ 80,04", exact=True)).to_be_visible()
                            await optimizer.get_by_label("Quantidade alternativa").fill("0,9")
                            await expect(optimizer.get_by_text("Melhor combinação revisada", exact=False)).to_have_count(0)
                            await expect(optimizer.get_by_role("button", name="Buscar melhor combinação")).to_be_disabled()
                        else:
                            await expect(simulation.get_by_text("Comparação financeira integral indisponível", exact=False)).to_be_visible()
                            await expect(editor.get_by_text("Otimização financeira indisponível", exact=False)).to_be_visible()
                        await editor.get_by_label("Quantidade nativa").fill("3")
                        await expect(simulation).to_have_count(0)
                    await simulate("R$ 100,05", "1", comparable=True)
                    await panel.get_by_label("Arquivo Cilia").set_input_files(str(pdf_file))
                    await expect(result).to_have_count(0)
                    await panel.get_by_role("button", name="Conferir prévia").click()
                    await expect(result.get_by_role("heading", name="Prévia · PDF")).to_be_visible()
                    await expect(result.get_by_text("Preço líquido informado: Não informado")).to_be_visible()
                    await expect(result.get_by_text("Pintura · 0,80 h")).to_be_visible()
                    await expect(result.get_by_text("Placa da origem não comprovada.", exact=False)).to_be_visible()
                    await simulate("R$ 200,10", "2")
                    assert await panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
                    assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
                    await panel.get_by_role("button", name="Fechar prévia").click()
                    await expect(result).to_have_count(0)
                    assert await (await ctx.request.get(api + "/cenarios")).json() == before
                    assert await (await ctx.request.get(api + "/orcamentos")).json() == originals
                    h.mark(f"{width}px: XML e PDF, comparação e otimização revisada, invalidação e composição intacta")
                finally:
                    await ctx.close()
            await browser.close()
        assert not h.external and not h.page_errors, (h.external, h.page_errors)
    finally:
        if old_flag is None:
            os.environ.pop("FUNIX_CILIA_PREVIEW_ENABLED", None)
        else:
            os.environ["FUNIX_CILIA_PREVIEW_ENABLED"] = old_flag
        h.cleanup()


if __name__ == "__main__":
    asyncio.run(run())
