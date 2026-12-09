"""Vendas: contextual primary action, compact navigation and mobile geometry."""
import asyncio
from pathlib import Path
import os

from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN

PAGES = [("desempenho", "Desempenho"), ("funil", "Funil"), ("acompanhamento", "Acompanhamento")]

async def run():
    harness = Harness()
    evidence = os.environ.get("FUNIX_SALES_EVIDENCE")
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
            for width, height in [(320, 740), (390, 844), (1366, 768)]:
                context = await browser.new_context(viewport={"width": width, "height": height})
                await harness.watch(context)
                page = await context.new_page()
                await harness.attach(page)
                await page.goto(ORIGIN + "/vendas/funil")
                await harness.login(page)
                nav = page.get_by_role("navigation", name="Páginas de Vendas")
                assert await nav.get_by_role("link").all_text_contents() == [name for _, name in PAGES] + ["Conversas", "Cilia"]
                fab = page.get_by_role("button", name="+ Novo Atendimento", exact=True)
                copilot = page.get_by_role("button", name="Abrir Copiloto FUNIX")
                await expect(page.locator(".workspace-task-count")).to_have_count(0)
                await nav.get_by_role("link", name="Cilia", exact=True).click()
                await expect(page.get_by_role("region", name="Central de Validação Cilia")).to_be_visible()
                await expect(page.get_by_text("A prévia Cilia está desabilitada neste ambiente.")).to_be_visible()
                assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
                for href, name in PAGES + [("conversas", "Conversas")]:
                    await nav.get_by_role("link", name=name, exact=True).click()
                    await expect(fab).to_be_visible()
                    await expect(copilot).to_have_count(0)
                    await expect(page.get_by_role("button", name="Sair", exact=True)).to_have_count(0)
                    if href == "funil":
                        selector = page.get_by_role("group", name="Filtrar por etapa")
                        await expect(selector.get_by_role("button")).to_have_count(6)
                        controls = page.locator(".erp-funnel-controls")
                        assert await controls.evaluate("""bar => {
                            const stages = [...bar.querySelectorAll('.erp-funnel-stages button')].map(button => button.getBoundingClientRect())
                            const filter = bar.querySelector('.erp-funnel-more').getBoundingClientRect()
                            const width = bar.getBoundingClientRect().width
                            const stageWidth = bar.querySelector('.erp-funnel-stages').getBoundingClientRect().width
                            return stages.length === 6 && stages.every(box => box.y === stages[0].y && box.height >= 44)
                                && Math.abs(width - stageWidth) < 1
                                && stages.every(box => Math.abs(box.width - stages[0].width) < 1)
                                && filter.y >= stages[0].bottom
                                && [...bar.children, bar].every(element => element.scrollWidth <= element.clientWidth + 1)
                        }""")
                        await expect(page.locator(".erp-funnel-board > li")).to_have_count(6)
                        await selector.get_by_role("button", name="Novo contato", exact=True).click()
                        await expect(selector.get_by_role("button", name="Novo contato", exact=True)).to_have_attribute("aria-pressed", "true")
                        await selector.get_by_role("button", name="Todas", exact=True).click()
                        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
                    if href == "desempenho":
                        await page.get_by_role("button", name="Aplicar", exact=True).wait_for()
                        cards = page.locator(".erp-sales-dashboard-cards").first
                        await expect(cards.locator("> section")).not_to_have_count(0)
                        if width < 761:
                            columns = await cards.evaluate("el => getComputedStyle(el).gridTemplateColumns")
                            assert len(columns.split()) == 2, columns
                        first = cards.locator("> section").first
                        await expect(first.locator("> strong")).to_be_visible()
                        await expect(first.locator("details")).to_have_count(0)
                        await expect(page.locator(".sales-chart svg")).to_be_visible()
                    if width < 761:
                        box = await fab.bounding_box()
                        bottom = await nav.bounding_box()
                        assert box["y"] + box["height"] <= bottom["y"]
                        assert box["x"] + box["width"] <= width
                    for control in await page.locator(".erp-sales-fields input:visible, .erp-sales-fields select:visible").all():
                        assert await control.evaluate("""el => {
                          const bounds = el.getBoundingClientRect(), parent = el.parentElement.getBoundingClientRect()
                          return bounds.right <= parent.right + 1 && bounds.left >= parent.left - 1
                        }""")
                    await fab.click()
                    await expect(page.get_by_role("form", name="Novo Atendimento")).to_be_visible()
                    await expect(fab).to_have_count(0)
                    form = page.get_by_role("form", name="Novo Atendimento")
                    for label in ["Finalidade", "Motivo / descrição do ocorrido", "Data prevista de entrega (opcional)"]:
                        await expect(form.get_by_label(label, exact=True)).to_have_count(0)
                    vehicle = form.get_by_role("region", name="Veículo", exact=True)
                    await expect(vehicle.get_by_role("button", name="+ Adicionar", exact=True)).to_have_count(0)
                    await expect(vehicle.get_by_role("button", name="Cadastrar veículo", exact=True)).to_have_count(0)
                    if width == 390 and href == "funil":
                        await form.get_by_label("Pessoa de referência").fill("Cliente placa QA")
                        await form.get_by_label("Placa", exact=True).fill("QAZ1A39")
                        await form.get_by_label("Canal de aquisição").select_option("WhatsApp")
                        async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/atendimentos")) as response_info:
                            await form.get_by_role("button", name="Criar Atendimento").click()
                        created = await response_info.value
                        assert created.ok, await created.text()
                        original = await created.json()
                        persisted = await context.request.get(ORIGIN + "/api/atendimentos/" + original["id"])
                        persisted = await persisted.json()
                        assert persisted["references"]["vehicle"][0]["id"], persisted
                        assert persisted["channel"] == "WhatsApp"
                        await expect(form).to_have_count(0)
                        await page.goto(ORIGIN + "/vendas/funil")
                        await fab.click()
                        await form.get_by_label("Pessoa de referência").fill("Cliente segundo QA")
                        await form.get_by_label("Placa", exact=True).fill("QAZ1A39")
                        await form.get_by_label("Montadora", exact=True).fill("Fiat")
                        await form.get_by_label("Modelo", exact=True).fill("Punto")
                        await form.get_by_label("Ano de fabricação", exact=True).fill("19")
                        await form.get_by_role("group", name="Ano do modelo").get_by_role("radio", name="2020", exact=True).check()
                        async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/atendimentos")) as response_info:
                            await form.get_by_role("button", name="Criar Atendimento").click()
                        second = await response_info.value
                        assert second.ok, await second.text()
                        detail = await context.request.get(ORIGIN + "/api/atendimentos/" + (await second.json())["id"])
                        detail = await detail.json()
                        assert detail["references"]["vehicle"][0]["id"] == persisted["references"]["vehicle"][0]["id"], detail
                        assert detail["fabricationYear"] == "2019" and detail["modelYear"] == "2020", detail
                        await expect(form).to_have_count(0)
                        await page.goto(ORIGIN + "/vendas/funil")
                    else:
                        await page.get_by_role("button", name="Fechar formulário").click()
                    if evidence and width == 390:
                        Path(evidence).mkdir(parents=True, exist_ok=True)
                        await page.screenshot(path=str(Path(evidence) / (href + ".png")))
                if width < 761:
                    await expect(page.get_by_role("button", name="Selecionar módulo")).to_have_count(0)
                    await page.locator(".workspace-header").get_by_role("button", name="Minha conta").click()
                else:
                    await expect(page.locator(".workspace-header").get_by_role("button", name="Minha conta")).to_have_count(0)
                    await page.get_by_role("button", name="Recolher menu lateral").click()
                    await page.locator(".workspace-sidebar").get_by_role("button", name="Minha conta").click()
                account = page.get_by_role("dialog", name="Minha conta")
                await expect(account.get_by_role("button", name="Sair", exact=True)).to_be_visible()
                await account.get_by_role("button", name="Fechar conta").click()
                if width > 760:
                    await page.get_by_role("button", name="Expandir menu lateral").click()
                await page.goto(ORIGIN + "/oficina/patio")
                await expect(fab).to_have_count(0)
                await expect(copilot).to_have_count(0)
                await page.goto(ORIGIN + "/financeiro/contas-a-receber")
                await expect(fab).to_have_count(0)
                await expect(copilot).to_have_count(0)
                created = await context.request.post(ORIGIN + "/api/atendimentos",
                    data={"name": f"Cliente QA {width}", "phone": f"3199999{width:04d}"}, headers={"Origin": ORIGIN})
                assert created.ok, await created.text()
                await page.goto(ORIGIN + "/atendimentos/" + (await created.json())["id"])
                await expect(copilot).to_be_visible()
                await page.get_by_role("button", name="Diagnóstico", exact=True).click()
                await expect(copilot).to_be_visible()
                await expect(fab).to_have_count(0)
                await context.close()
                harness.mark(f"Vendas: navegação, atalhos, formulários e geometria {width}×{height}")
            await browser.close()
            assert not harness.external and not harness.page_errors, (harness.external, harness.page_errors)
    finally:
        harness.cleanup()

if __name__ == "__main__":
    asyncio.run(run())
