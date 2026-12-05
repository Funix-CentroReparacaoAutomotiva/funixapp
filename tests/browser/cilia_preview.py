"""Synthetic Cilia XML/PDF QA, only explicit dictionary writes; no budget writes or external calls."""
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
import {CILIA_HOURLY_NATIVE_SERVICES,ciliaHourlyLabels} from './shared/cilia-hourly.ts'
const db=openDatabase(process.argv[1])
const f=commercialFixture(db)
f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
// Commercial adherence is certified only for the three actual service identities.
// Keep the generic fixture line as an unrelated sentinel; add native synthetic prices.
const config=f.pricing.get().config,dimensions={}
for(const key of ['assembly','paint']){
 const id=CILIA_HOURLY_NATIVE_SERVICES[key]
 db.prepare("INSERT INTO catalog_items(id,kind,code,name,status,source,suggestion,side,service_id,active,revision,created_at,updated_at) SELECT ?,kind,code,?,status,source,suggestion,side,service_id,active,revision,created_at,updated_at FROM catalog_items WHERE id=?").run(id,ciliaHourlyLabels[key],f.service.id)
 const dimension=f.commercial.saveCatalog({kind:'dimensao',name:'Dimensão Cilia QA '+key,serviceId:id,status:'validado'})
 dimensions[key]=dimension.id
 const copy=structuredClone(config.services[0]);copy.serviceId=id;copy.dimensions[0].dimensionId=dimension.id;config.services.push(copy)
}
f.pricing.save({revision:f.pricing.get().revision,config})
writeFileSync(process.argv[2],xml())
writeFileSync(process.argv[3],pdf())
console.log(JSON.stringify({at:f.at.id,service:CILIA_HOURLY_NATIVE_SERVICES.assembly,dimension:dimensions.assembly,paintService:CILIA_HOURLY_NATIVE_SERVICES.paint,paintDimension:dimensions.paint,genericService:f.service.id,genericDimension:f.dimension.id}))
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
                        await editor.get_by_label("Serviço FUNIX", exact=False).select_option(data["genericService" if comparable else "paintService"])
                        await editor.get_by_label("Dimensão FUNIX", exact=False).select_option(data["genericDimension" if comparable else "paintDimension"])
                        await editor.get_by_label("Quantidade nativa").fill(quantity)
                        await editor.get_by_label("Justificativa técnica", exact=False).fill("Revisão técnica sintética")
                        await editor.get_by_role("button", name="Simular composição FUNIX").click()
                        simulation = editor.get_by_role("region", name="Simulação financeira FUNIX").first
                        await expect(simulation.get_by_text("Total simulado", exact=True).locator("..").get_by_text(expected, exact=True)).to_be_visible()
                        if comparable:
                            adherence = simulation.get_by_text("Aderência da mão de obra Cilia ao FUNIX", exact=True).locator("..")
                            await expect(adherence.get_by_text("Indisponível", exact=True)).to_be_visible()
                            await editor.get_by_label("Serviço FUNIX", exact=False).select_option(data["service"])
                            await editor.get_by_label("Dimensão FUNIX", exact=False).select_option(data["dimension"])
                            await editor.get_by_role("button", name="Simular composição FUNIX").click()
                            await expect(adherence.get_by_text("79,96%", exact=True)).to_be_visible()
                            await expect(editor.get_by_role("region", name="Otimização de alternativas técnicas")).to_have_count(0)
                            remember = editor.get_by_role("region", name="Memorizar equivalências")
                            await remember.get_by_role("checkbox").first.check()
                            await expect(remember.get_by_role("button", name="Memorizar equivalências selecionadas")).to_be_disabled()
                            await remember.get_by_label("Confirmo que as equivalências selecionadas", exact=False).check()
                            await remember.get_by_role("button", name="Memorizar equivalências selecionadas").click()
                            await expect(remember.get_by_text("1 equivalência(s) memorizada(s)", exact=False)).to_be_visible()
                        else:
                            await expect(simulation.get_by_text("Comparação financeira integral indisponível", exact=False)).to_be_visible()
                            await expect(editor.get_by_role("region", name="Otimização de alternativas técnicas")).to_have_count(0)
                        await editor.get_by_label("Quantidade nativa").fill("3")
                        await expect(simulation).to_have_count(0)
                    await simulate("R$ 100,05", "1", comparable=True)
                    second_xml = h.folder / "qa-cilia-next.xml"
                    second_xml.write_text(xml_file.read_text().replace("QA-CILIA", "QA-CILIA-NEXT"))
                    await panel.get_by_label("Arquivo Cilia").set_input_files(str(second_xml))
                    await panel.get_by_role("button", name="Conferir prévia").click()
                    await expect(result.get_by_text("Dicionário revisado:", exact=False)).to_be_visible()
                    await panel.get_by_role("button", name="Revisar composição FUNIX").click()
                    editor = panel.get_by_role("region", name="Revisão técnica Cilia")
                    await expect(editor.get_by_text("Equivalência memorizada:", exact=False)).to_be_visible()
                    await expect(editor.get_by_label("Simular esta operação")).not_to_be_checked()
                    await editor.get_by_label("Simular esta operação").check()
                    await expect(editor.get_by_label("Serviço FUNIX", exact=False)).to_have_value(data["service"])
                    await expect(editor.get_by_label("Dimensão FUNIX", exact=False)).to_have_value("")
                    await expect(editor.get_by_label("Quantidade nativa")).to_have_value("")
                    manager = panel.get_by_role("region", name="Dicionário de equivalências")
                    await manager.get_by_role("button", name="Consultar dicionário de equivalências").click()
                    await expect(manager.get_by_text("1 equivalência(s) memorizada(s)", exact=False)).to_be_visible()
                    await manager.get_by_role("button", name="Revogar equivalência").click()
                    await manager.get_by_role("button", name="Confirmar revogação").click()
                    await expect(manager.get_by_text("0 equivalência(s) memorizada(s)", exact=False)).to_be_visible()
                    await expect(result).to_have_count(0)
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
                    h.mark(f"{width}px: XML e PDF, dicionário persistente, reutilização sem dimensionamento, revogação e composição intacta")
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
