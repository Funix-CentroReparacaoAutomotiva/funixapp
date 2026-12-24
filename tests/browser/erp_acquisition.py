"""Synthetic acquisition flow through the same API and three ERP views."""
import asyncio
import hashlib
import json
import os
import re
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN


async def run():
    harness = Harness()
    paint_env = {key: os.environ.get(key) for key in ('FUNIX_PAINT_LIBRARY_PATH','FUNIX_PAINT_LIBRARY_SHA256')}
    try:
        harness.check_ports()
        # Isolated test catalog; no actual V18 source data or commercial permission implied.
        source='https://example.invalid/qa-paint'
        fixture={'schema':1,'datasetVersion':'V18','sourceSha256':'0'*64,'approvals':{source:'Synthetic QA only'},'rows':[{'brand':'Montadora QA','model':'Modelo QA','year':2026,'code':'QA/TEST-02','names':['Pintura de teste'],'finishes':['Metálica'],'alerts':['Divergência sintética'],'status':'REVISAR','sources':[source]}]}
        raw=json.dumps(fixture,ensure_ascii=False).encode('utf-8')
        catalog=harness.folder/'paint-qa.json'
        catalog.write_bytes(raw)
        os.environ['FUNIX_PAINT_LIBRARY_PATH']=str(catalog)
        os.environ['FUNIX_PAINT_LIBRARY_SHA256']=hashlib.sha256(raw).hexdigest()
        await harness.start_api()
        seed = harness.start(["node", "--input-type=module", "-e", """
import {randomUUID} from 'node:crypto'
import {openDatabase} from './server/database.ts'
import {commercialFixture} from './server/tests/fixtures/commercial.ts'
import {identifyForProduction,scheduleInput} from './server/tests/fixtures/production.ts'
import {BudgetRepository} from './server/tests/fixtures/budget-renderer.ts'
import {ComponentRepository} from './server/components.ts'
import {ProductionRepository} from './server/production.ts'
import {CustomerRepository} from './server/customers.ts'
const db=openDatabase(process.env.FUNIX_DATABASE_PATH,48)
const f=commercialFixture(db)
const qaVehicle=new CustomerRepository(db).save({kind:'vehicle',text:'Veículo sintético QA',brand:'Montadora QA',model:'Modelo QA',plate:'QAP9Z87',modelYear:'2026'})
const qaRecord=f.atendimentos.get(f.at.id,true)
f.atendimentos.update(f.at.id,{revision:qaRecord.revision,references:{...qaRecord.references,vehicle:[{id:qaVehicle.id,text:qaVehicle.text,brand:qaVehicle.brand,model:qaVehicle.model,plate:qaVehicle.plate,modelYear:qaVehicle.modelYear}]}},true)
new ComponentRepository(db).save(f.at.id,{pieceId:f.item.id,name:'Farol sintético QA',quantity:'1',manualPrice:'20',notes:''})
identifyForProduction(db,f.at.id)
const budgets=new BudgetRepository(db), production=new ProductionRepository(db)
const input={scenarioId:f.scenario.id,negotiation:{mode:'none'}}
const version=await budgets.emit(f.at.id,{...input,previewToken:budgets.preview(f.at.id,input).token,idempotencyKey:randomUUID()})
production.schedule(f.at.id,scheduleInput(db,f.at.id,[version.id]))
db.prepare("INSERT INTO erp_sales_context VALUES(?,?,?,?,?,1)").run(f.at.id,"Vendedor QA",null,"","")
// Separate synthetic records for explicit edit/relink without operational side effects.
const registry=new CustomerRepository(db)
const v1=registry.save({kind:'vehicle',text:'Fiat Uno',brand:'Fiat',model:'Uno',plate:'QAZ1A01',fabricationYear:'2020',modelYear:'2021'})
const v2=registry.save({kind:'vehicle',text:'Ford Ka',brand:'Ford',model:'Ka',plate:'QAZ1A02'})
const ea=registry.save({kind:'entity',text:'Entidade QA Modal Alfa',contacts:[{text:'+5531999999901'}]})
const eb=registry.save({kind:'entity',text:'Entidade QA Modal Beta',contacts:[{text:'+5531999999902'}]})
const make=(v,e,key)=>f.atendimentos.create({references:{person:[{id:e.id,text:e.text,participantKey:key}],contact:registry.contacts(e.id).map(c=>({id:c.id,text:c.text,entityId:e.id,participantKey:key})),vehicle:[{id:v.id,text:v.text}],payer:[]}})
make(v1,ea,'qa-a');make(v1,eb,'qa-shared-v');make(v2,ea,'qa-shared-e')
db.close()
"""], "seed-acquisition")
        assert await asyncio.to_thread(seed.wait, 12) == 0
        vite = harness.start(["node", "node_modules/vite/bin/vite.js", "--port", "5173", "--strictPort"], "vite")
        await harness.ready(ORIGIN, vite)
        async with async_playwright() as playwright:
            options={"headless":True,"args":["--no-sandbox"]}
            if os.environ.get("FUNIX_CHROMIUM"):
                options["executable_path"]=os.environ["FUNIX_CHROMIUM"]
            browser=await playwright.chromium.launch(**options)
            context=await browser.new_context(viewport={"width":390,"height":844},locale="pt-BR")
            await harness.watch(context)
            page=await context.new_page()
            await harness.attach(page)
            await page.goto(ORIGIN+"/vendas/acompanhamento")
            await harness.login(page)
            await page.get_by_role("navigation",name="Visões de acompanhamento").get_by_role("button",name="Componentes").click()
            row=page.locator(".acquisition-list>li").filter(has_text="Farol sintético QA")
            await expect(row).to_contain_text("A1")
            await expect(row).to_contain_text("Identificado")
            filters=page.locator(".acquisition-filter-panel")
            await expect(filters).not_to_have_attribute("open","")
            await expect(page.get_by_role("searchbox")).to_have_count(0)
            await page.get_by_role("button",name="Abrir busca de Componentes").click()
            await page.get_by_role("searchbox",name="Pesquisar em Componentes").fill("termo-inexistente-qa")
            await page.get_by_role("search",name="Busca de Componentes").get_by_role("button",name="Buscar",exact=True).click()
            await expect(row).to_have_count(0)
            await page.get_by_role("button",name="Limpar busca",exact=True).click()
            await expect(row).to_contain_text("Identificado")
            await filters.locator("summary").click()
            await page.get_by_label("Aquisição",exact=True).select_option("received")
            await expect(row).to_have_count(0)
            await page.get_by_label("Aquisição",exact=True).select_option("")
            await expect(row).to_contain_text("Identificado")
            await filters.locator("summary").click()
            await expect(page.get_by_role("navigation",name="Visões de acompanhamento").get_by_role("button",name="Componentes")).to_have_attribute("aria-pressed","true")
            await row.get_by_role("button",name="Atualizar aquisição").click()
            await row.locator('select[name="status"]').select_option("requested")
            await row.get_by_label("Fornecedor",exact=True).fill("Seguradora")
            await row.get_by_label("Registrado por").fill("Vendedor QA")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Solicitado")
            await expect(row.get_by_role("button",name="Registrar aprovação")).to_have_count(0)
            await row.get_by_role("button",name="Abrir componente Farol sintético QA").click()
            await expect(page).to_have_url(re.compile(r"/vendas/experiencias/.*aba=componentes.*componente="))
            await expect(row).to_have_class(re.compile("acquisition-focused"))
            await row.get_by_role("button",name="Definir quem arca com a peça").click()
            await row.get_by_label("Custeado por",exact=True).fill("Cliente QA")
            await row.get_by_role("button",name="Salvar custeio").click()
            await expect(row).to_contain_text("Custeado por: Cliente QA")
            await expect(row).to_contain_text("Fornecedor: Seguradora")
            await row.get_by_role("button",name="Atualizar aquisição").click()
            await row.locator('select[name="status"]').select_option("approved")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Aprovado")
            await row.get_by_role("button",name="Atualizar aquisição").click()
            await row.locator('select[name="status"]').select_option("ordered")
            await row.get_by_label("Previsão de chegada").fill("2026-12-10")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Aguardando entrega")
            await expect(row).to_contain_text("10/12/2026")
            await page.get_by_role("button",name="Voltar ao Acompanhamento").click()
            await expect(page).to_have_url(re.compile(r"/vendas/acompanhamento.*visao=componentes"))
            await expect(row).to_contain_text("Aguardando entrega")
            await expect(row).to_contain_text("Custeado por: Cliente QA")
            await page.get_by_role("button",name=re.compile(r"Central de tarefas")).click()
            pending=page.get_by_role("region",name="Pendências de componentes")
            await expect(pending).to_contain_text("Vendas · Vendedor QA")
            await pending.get_by_role("button",name="Abrir componentes").click()
            await expect(page).to_have_url(re.compile(r"visao=componentes.*experiencia="))
            await expect(row).to_contain_text("Aguardando entrega")
            await page.goto(ORIGIN+"/estoque/componentes")
            await expect(row).to_contain_text("Aguardando entrega")
            await expect(row.get_by_role("button",name="Registrar pedido")).to_have_count(0)
            await row.get_by_role("button",name="Registrar recebimento").click()
            await row.get_by_label("Registrado por").fill("Recepção QA")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Recebido")
            await expect(row).to_contain_text("Armazenado")
            await expect(page.locator(".acquisition-filter-panel")).not_to_have_attribute("open","")
            await page.get_by_role("button",name="Abrir busca de Componentes").click()
            await page.get_by_role("searchbox",name="Pesquisar em Componentes").fill("termo-inexistente-qa")
            await page.get_by_role("search",name="Busca de Componentes").get_by_role("button",name="Buscar",exact=True).click()
            await expect(row).to_have_count(0)
            await page.get_by_role("button",name="Limpar busca",exact=True).click()
            await expect(row).to_contain_text("Armazenado")
            for width in (320,390,1366):
                await page.set_viewport_size({"width":width,"height":844})
                rect=await row.bounding_box()
                assert rect and rect["x"]>=0 and rect["x"]+rect["width"]<=width+1,rect
                assert not await page.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
                if os.environ.get("FUNIX_ERP_ACQUISITION_EVIDENCE"):
                    folder=Path(os.environ["FUNIX_ERP_ACQUISITION_EVIDENCE"])
                    folder.mkdir(parents=True,exist_ok=True)
                    await page.screenshot(path=str(folder/f"componentes-{width}.png"))
            # The sales overview is collapsible and all six phases stay on one row.
            await page.goto(ORIGIN+"/vendas/acompanhamento")
            indicators=page.locator(".erp-tracking-indicators")
            flow=page.get_by_label("Fluxo de acompanhamento",exact=True)
            await expect(indicators).to_be_visible()
            await expect(flow.locator(".erp-tracking-phase")).to_have_count(7)
            await expect(page.get_by_label("Vendedor",exact=True)).to_have_count(0)
            expected_phases=["Agendado","Inspeção","Produção","Acabamento","Finalizado","Fechamento","Todos"]
            for width in (320,390,1366):
                await page.set_viewport_size({"width":width,"height":844})
                phases=flow.locator(".erp-tracking-phase")
                boxes=[await phases.nth(i).bounding_box() for i in range(7)]
                assert all(box and box["x"]>=0 and box["x"]+box["width"]<=width+1 for box in boxes), boxes
                assert max(box["y"] for box in boxes)-min(box["y"] for box in boxes)<=2, boxes
                assert [await phases.nth(i).get_attribute("title") for i in range(7)]==expected_phases
                assert not await page.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
                await indicators.locator("summary").click()
                await expect(indicators.locator("dl")).not_to_be_visible()
                await expect(flow).to_be_visible()
                await indicators.locator("summary").click()
                await expect(indicators.locator("dl")).to_be_visible()
                await phases.first.click()
                await expect(page.locator(".erp-sales-mobile-list-header")).to_contain_text("Agendado")
                await expect(page.locator(".erp-tracking-filtered-cards")).to_be_visible()
                await phases.last.click()
                await expect(phases.last).to_have_attribute("aria-pressed","true")
                if os.environ.get("FUNIX_ERP_ACQUISITION_EVIDENCE"):
                    await page.screenshot(path=str(folder/f"acompanhamento-{width}.png"))
            await page.set_viewport_size({"width":390,"height":844})
            # Real registry + Atendimento transport, only synthetic data.
            search=await context.request.get(ORIGIN+"/api/atendimentos?q=QAZ1A01")
            assert search.ok
            records=(await search.json())["items"]
            at=next(r["id"] for r in records if r["name"]=="Entidade QA Modal Alfa")
            linked=next(r["id"] for r in records if r["name"]=="Entidade QA Modal Beta")
            async def record(id):
                response=await context.request.get(ORIGIN+"/api/erp/sales/records/"+id+"/summary")
                assert response.ok
                return (await response.json())["record"]
            original=await record(at)
            await page.goto(ORIGIN+"/atendimentos/"+at+"?aba=resumo")
            form=page.get_by_role("form",name="Editar Atendimento")
            vehicle=form.get_by_role("region",name="Veículo",exact=True)
            people=form.get_by_role("region",name="Pessoas",exact=True)
            await expect(vehicle.get_by_text("QAZ1A01",exact=True)).to_be_visible()
            await expect(vehicle.get_by_role("textbox",name="Placa",exact=True)).to_have_count(0)
            await expect(people.get_by_role("textbox")).to_have_count(0)
            async def vehicle_modal(action):
                await vehicle.get_by_role("button",name="Editar veículo",exact=True).click()
                await page.get_by_role("button",name=action,exact=True).click()
                return page.get_by_role("dialog",name="Editar veículo" if action=="Editar este veículo" else "Trocar veículo",exact=True)
            modal=await vehicle_modal("Editar este veículo")
            await expect(modal.get_by_role("textbox",name="Placa",exact=True)).to_have_value("QAZ1A01")
            await modal.get_by_role("textbox",name="Placa",exact=True).fill("QAZ1A03")
            await page.wait_for_timeout(1000)
            assert (await record(at))["revision"]==original["revision"]
            await modal.get_by_role("button",name="Cancelar",exact=True).click()
            await expect(vehicle.get_by_text("QAZ1A01",exact=True)).to_be_visible()
            modal=await vehicle_modal("Editar este veículo")
            await modal.get_by_role("textbox",name="Placa",exact=True).fill("QAZ1A03")
            await modal.get_by_role("button",name="Salvar veículo",exact=True).click()
            await expect(modal).to_have_count(0,timeout=12000)
            assert (await record(linked))["plate"]=="QAZ1A03"
            assert (await record(at))["references"]["vehicle"][0]["id"]==original["references"]["vehicle"][0]["id"]
            modal=await vehicle_modal("Trocar de veículo")
            await expect(modal.get_by_role("textbox",name="Placa",exact=True)).to_have_value("")
            await modal.get_by_role("textbox",name="Placa",exact=True).fill("QAZ1A02")
            await modal.get_by_role("button",name=re.compile("QAZ1A02")).click()
            await modal.get_by_role("button",name="Confirmar troca de veículo",exact=True).click()
            await expect(modal).to_have_count(0,timeout=12000)
            await expect(vehicle.get_by_text("QAZ1A02",exact=True)).to_be_visible()
            assert (await record(linked))["plate"]=="QAZ1A03"
            assert (await record(at))["references"]["vehicle"][0]["id"]!=original["references"]["vehicle"][0]["id"]
            async def entity_modal(action):
                await people.get_by_role("button",name="Editar cadastro selecionado",exact=True).click()
                await page.get_by_role("button",name=action,exact=True).click()
                return page.get_by_role("dialog",name="Editar cadastro selecionado" if action=="Editar esta entidade" else "Trocar entidade",exact=True)
            modal=await entity_modal("Editar esta entidade")
            name=modal.get_by_role("textbox",name="Nome da Entidade",exact=True)
            await expect(name).to_have_value("Entidade QA Modal Alfa")
            await name.fill("Entidade QA Modal Alfa revisada")
            await modal.get_by_role("button",name="Fechar cadastro",exact=True).click()
            assert (await record(at))["name"]=="Entidade QA Modal Alfa"
            modal=await entity_modal("Editar esta entidade")
            await modal.get_by_role("textbox",name="Nome da Entidade",exact=True).fill("Entidade QA Modal Alfa revisada")
            await modal.get_by_role("button",name="Salvar pessoa e telefones",exact=True).click()
            await expect(form).to_have_attribute("data-save-state","saved",timeout=12000)
            await expect(people.get_by_text("Entidade QA Modal Alfa revisada",exact=True)).to_be_visible()
            assert (await record(at))["references"]["person"][0]["id"]==original["references"]["person"][0]["id"]
            modal=await entity_modal("Trocar de entidade")
            await expect(modal.get_by_role("textbox",name="Pessoa de referência",exact=True)).to_have_value("")
            await modal.get_by_role("textbox",name="Pessoa de referência",exact=True).fill("Entidade QA Modal Beta")
            await modal.get_by_role("button",name="Entidade QA Modal Beta",exact=True).click()
            await modal.get_by_role("button",name="Confirmar troca de entidade",exact=True).click()
            await expect(modal).to_have_count(0,timeout=12000)
            assert (await record(at))["references"]["person"][0]["id"]==(await record(linked))["references"]["person"][0]["id"]
            assert (await record(at))["phone"]=="+5531999999902"
            assert not await page.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
            if os.environ.get("FUNIX_ERP_ACQUISITION_EVIDENCE"):
                await page.screenshot(path=str(folder/"cards-identidade-390.png"))
            data=await (await context.request.get(ORIGIN+"/api/erp/acquisition/items")).json()
            item=data["items"][0]
            await page.goto(ORIGIN+"/vendas/experiencias/"+item["experienceId"]+"?aba=orcamentos")
            sales_tabs=page.get_by_role("navigation",name="Abas da experiência")
            await expect(sales_tabs.get_by_role("button",name="Orçamentos",exact=True)).to_have_attribute("aria-current","page")
            await expect(sales_tabs.get_by_role("button",name="OSs",exact=True)).to_have_count(0)
            await expect(page.get_by_role("button",name="+ Novo orçamento",exact=True)).to_be_enabled()
            await page.get_by_role("button",name="+ Novo orçamento",exact=True).click()
            await expect(page).to_have_url(re.compile(r"/atendimentos/.*aba=diagnosticos.*cenario="))
            selected_url=page.url
            from urllib.parse import urlparse,parse_qs
            sid=parse_qs(urlparse(selected_url).query)["cenario"][0]
            response=await context.request.get(ORIGIN+"/api/atendimentos/"+item["atendimentoId"]+"/cenarios?scenarioId="+sid)
            assert response.ok
            workspace=await response.json()
            scenario=next(s for s in workspace["scenarios"] if s["id"]==sid)
            assert not any(scenario["serviceFlags"].values()) and not any(scenario["componentFlags"].values())
            await page.reload()
            await expect(page).to_have_url(selected_url)
            await expect(page.get_by_role("navigation",name="Ações do Atendimento")).to_be_visible()
            await page.get_by_role("button",name="Voltar à visão anterior").click()
            await expect(page).to_have_url(ORIGIN+"/vendas/experiencias/"+item["experienceId"]+"?aba=orcamentos")
            await expect(page.get_by_text("Cenários sem emissão (1)",exact=True)).to_be_visible()
            await sales_tabs.get_by_role("button",name="Dados",exact=True).click()
            await expect(page.locator(".commercial-experience-tracker li")).to_have_count(6)
            await expect(page.get_by_role("region",name="Calendário operacional")).to_have_count(0)
            assert await page.locator(".experience-data > section").first.get_attribute("aria-label")=="Identificação e situação"
            await expect(page.get_by_role("region",name="Recepção e entrega")).to_be_visible()
            await expect(page.get_by_role("button",name="Marcar serviço concluído")).to_have_count(0)
            await expect(page.get_by_role("region",name="Copiloto de acompanhamento")).to_have_count(0)
            launcher=page.get_by_role("button",name="Abrir Copiloto FUNIX",exact=True)
            await launcher.click()
            copilot=page.get_by_role("region",name="Copiloto de acompanhamento")
            await copilot.get_by_role("button",name="Quais componentes ainda estão pendentes?").click()
            await expect(copilot.get_by_label("Pergunta")).to_have_value("Quais componentes ainda estão pendentes?")
            await copilot.get_by_role("button",name="Fechar Copiloto",exact=True).click()
            await sales_tabs.get_by_role("button",name="WhatsApp",exact=True).click()
            await expect(page).to_have_url(re.compile(r"/vendas/experiencias/.*aba=chat"))
            await expect(page.locator(".experience-chat-surface")).to_be_visible()
            await expect(launcher).to_be_visible()
            for width in (320,390,1366):
                await page.set_viewport_size({"width":width,"height":844})
                fab=await launcher.bounding_box()
                footer=await sales_tabs.bounding_box()
                assert fab and footer and fab["y"]+fab["height"]<=footer["y"]+1,(fab,footer)
            await page.set_viewport_size({"width":390,"height":844})
            await sales_tabs.get_by_role("button",name="Componentes",exact=True).click()
            await expect(row).to_contain_text("Recebido")
            await page.get_by_role("button",name="Orçar novo componente",exact=True).click()
            await expect(page).to_have_url(re.compile(r"/atendimentos/.*aba=diagnosticos.*cenario="))
            assert parse_qs(urlparse(page.url).query)["cenario"][0]!=sid
            await page.get_by_role("button",name="Voltar à visão anterior").click()
            await expect(page).to_have_url(ORIGIN+"/vendas/experiencias/"+item["experienceId"]+"?aba=componentes")
            await page.goto(ORIGIN+"/atendimentos/"+item["atendimentoId"]+"?aba=confirmacao&tela=experiencia")
            await expect(page.locator(".acquisition-list>li").filter(has_text="Farol sintético QA")).to_contain_text("Recebido")
            await page.goto(ORIGIN+"/oficina/patio")
            await page.get_by_role("button",name="Aguardando entrada",exact=False).first.click()
            await expect(page.locator(".workshop-phase-list")).to_be_visible()
            await page.locator(".workshop-phase-list").get_by_role("button",name="QAP9Z87",exact=False).click()
            experience_url=ORIGIN+"/oficina/experiencias/"+item["experienceId"]
            await expect(page).to_have_url(experience_url+"?aba=dados")
            # Opening from the patio must preserve its phase filter on return.
            await page.get_by_role("button",name="Voltar ao Pátio").click()
            await expect(page).to_have_url(ORIGIN+"/oficina/patio?fase=scheduled")
            await page.locator(".workshop-phase-list").get_by_role("button",name="QAP9Z87",exact=False).click()
            await expect(page).to_have_url(experience_url+"?aba=dados")
            tabs=page.get_by_role("navigation",name="Abas da experiência")
            await expect(tabs.get_by_role("button",name="Dados",exact=True)).to_have_attribute("aria-current","page")
            await expect(page.locator(".workshop-map")).to_have_count(0)
            await expect(page.locator(".workspace-sidebar")).to_have_count(0)
            await expect(page.get_by_role("navigation",name="Ações do Atendimento")).to_have_count(0)
            await expect(page.get_by_role("heading",name="Dados do veículo")).to_be_visible()
            await expect(page.locator(".experience-tracker li[aria-current=step]")).to_contain_text("Agendado")
            await expect(page.locator(".experience-tracker li")).to_have_count(12)
            await expect(page.locator(".experience-tracker li[data-state=not-applicable]")).to_have_count(0)
            await expect(page.get_by_role("combobox",name="Ação",exact=True)).not_to_be_visible()
            await page.get_by_role("link",name="Registrar entrada em Vendas").click()
            reception=page.get_by_role("region",name="Recepção e entrega")
            await reception.get_by_role("button",name="Registrar entrada",exact=True).click()
            await reception.get_by_label("Responsável do Comercial").fill("QA sintético")
            forecast=await page.evaluate("new Date(Date.now()+5*86400000).toISOString().slice(0,10)")
            await reception.get_by_label("Data prevista de entrega (opcional)",exact=True).fill(forecast)
            await reception.get_by_role("button",name="Confirmar entrada",exact=True).click()
            await expect(reception.get_by_text("Entrega prevista para "+"/".join(reversed(forecast.split("-"))))).to_be_visible()
            await harness.switch_role(context,True)
            await page.go_back()
            await page.reload()
            await expect(page.locator(".experience-tracker li[aria-current=step]")).to_contain_text("Inspeção de entrada")
            await expect(page.locator(".experience-tracker li[data-state=done]")).to_have_count(1)
            await expect(page.get_by_role("button",name="Consultar ou emitir OS")).to_have_count(0)
            await expect(page.get_by_role("button",name="Atualizar",exact=True)).to_have_count(0)
            await expect(page.locator(".experience-header-id")).to_contain_text(re.compile(r"AT\d{6,}"))
            await page.get_by_label("Seu nome").fill("Supervisor QA")
            await page.get_by_label("Anotação",exact=True).fill("Oficina solicitou conferência QA")
            await page.get_by_role("button",name="Registrar anotação").click()
            await expect(page.locator(".experience-comments")).to_contain_text("Oficina solicitou conferência QA")
            diary=await (await context.request.get(ORIGIN+"/api/erp/experiences/diario?atendimentoId="+item["atendimentoId"])).json()
            entry=next(x for x in diary["items"] if x["body"]=="Oficina solicitou conferência QA")
            assert entry["source"]=="experiencia" and entry["author"]=="Supervisor QA"
            response=await context.request.post(ORIGIN+"/api/erp/sales/records/"+item["atendimentoId"]+"/comment",headers={"Origin":ORIGIN},data={"requestId":"qa-vendas-comment-001","comment":"Vendas respondeu QA"})
            assert response.ok
            # A shared note inserted via Vendas appears without a manual refresh.
            await expect(page.locator(".experience-comments")).to_contain_text("Vendas respondeu QA",timeout=20000)
            await tabs.get_by_role("button",name="Vistorias",exact=True).click()
            await expect(page.get_by_role("button",name="Atualizar",exact=True)).to_have_count(0)
            await expect(page).to_have_url(experience_url+"?aba=vistorias")
            await expect(page.get_by_role("region",name="Vistoria de entrada")).to_be_visible()
            # Persist an inspection and manual paint identification through the real UI/API.
            inspection=page.get_by_role("region",name="Registro da vistoria")
            paint=page.get_by_role("region",name="Identificação da pintura")
            await inspection.get_by_label("Responsável pela vistoria").fill("Supervisor QA")
            await inspection.get_by_role("button",name="Iniciar vistoria").click()
            await expect(inspection.get_by_text("Em andamento",exact=True)).to_be_visible()
            await paint.get_by_label("Código OEM").fill("QA-001")
            await paint.get_by_label("Nome da pintura").fill("Cor sintética QA")
            await paint.get_by_label("Acabamento técnico").fill("Metálica")
            await paint.get_by_label("Responsável pela pintura").fill("Supervisor QA")
            await paint.get_by_role("button",name="Registrar pintura").click()
            await expect(paint.get_by_text("QA-001 · Cor sintética QA",exact=True)).to_be_visible()
            await paint.get_by_label("Identificação",exact=True).select_option("library")
            await paint.get_by_label("Código OEM").select_option("QA/TEST-02")
            await expect(paint.get_by_text("Conferir divergências: Divergência sintética")).to_be_visible()
            await paint.get_by_label("Responsável pela pintura").fill("Supervisor QA")
            await paint.get_by_role("button",name="Registrar pintura").click()
            await expect(paint.get_by_text("QA/TEST-02 · Pintura de teste",exact=True)).to_be_visible()
            endpoint=ORIGIN+"/api/erp/workshop/vehicle-paint?experienceId="+item["experienceId"]
            response=await context.request.get(endpoint)
            assert response.ok, await response.text()
            saved=await response.json()
            assert saved["current"]["identification"]["source"]=="library"
            assert saved["current"]["identification"]["candidate"]==fixture["rows"][0]
            assert saved["current"]["identification"]["datasetVersion"]=="V18"
            assert saved["history"][1]["identification"]["source"]=="manual"
            await page.reload()
            await expect(paint.get_by_text("QA/TEST-02 · Pintura de teste",exact=True)).to_be_visible()
            await expect(paint.get_by_text("Biblioteca V18 · Cadastro do veículo")).to_be_visible()
            await expect(inspection.get_by_role("button",name="Concluir vistoria")).to_be_disabled()
            # The supervisor uses the same editor without leaving the workshop context.
            base=ORIGIN+"/api/atendimentos/"+item["atendimentoId"]
            before=await (await context.request.get(base+"/experiencia")).json()
            await page.get_by_role("button",name="+ Orçamento adicional",exact=True).click()
            await expect(page).to_have_url(re.compile(r"/atendimentos/.*aba=diagnosticos.*cenario="))
            workshop_sid=parse_qs(urlparse(page.url).query)["cenario"][0]
            workspace=await (await context.request.get(base+"/cenarios?scenarioId="+workshop_sid)).json()
            scenario=next(s for s in workspace["scenarios"] if s["id"]==workshop_sid)
            assert not any(scenario["serviceFlags"].values()) and not any(scenario["componentFlags"].values())
            nav=page.get_by_role("navigation",name="Diagnóstico e orçamento da Oficina")
            await expect(nav).to_be_visible()
            await expect(nav.get_by_role("button",name="Dados",exact=True)).to_have_count(0)
            await expect(nav.get_by_role("button",name="WhatsApp",exact=True)).to_have_count(0)
            await nav.get_by_role("button",name="Orçamentos",exact=True).click()
            await expect(page).to_have_url(re.compile(r"/atendimentos/.*aba=confirmacao.*cenario="))
            await nav.get_by_role("button",name="Diagnóstico",exact=True).click()
            await expect(page).to_have_url(re.compile(r"/atendimentos/.*aba=diagnosticos.*cenario="))
            assert parse_qs(urlparse(page.url).query)["cenario"][0]==workshop_sid
            await page.reload()
            await expect(nav).to_be_visible()
            await page.get_by_role("button",name="Voltar à experiência da Oficina",exact=True).click()
            await expect(page).to_have_url(experience_url+"?aba=vistorias")
            after=await (await context.request.get(base+"/experiencia")).json()
            assert after["budgets"]==before["budgets"], "A criação de cenário não pode alterar os ORs emitidos"
            await page.get_by_role("button",name="Aprovar com ressalvas",exact=True).click()
            await page.get_by_label("Supervisor",exact=True).fill("Supervisor QA")
            await page.get_by_label("Ressalvas / serviços adicionais").fill("Conferir suporte adicional")
            await page.get_by_role("button",name="Confirmar decisão").click()
            await expect(page.get_by_role("status").filter(has_text="emitida.")).to_be_visible()
            await inspection.get_by_label("Responsável pela vistoria").fill("Supervisor QA")
            await inspection.get_by_role("button",name="Concluir vistoria").click()
            await expect(inspection.get_by_text("Concluída",exact=True)).to_be_visible()
            await tabs.get_by_role("button",name="OSs",exact=True).click()
            await expect(page.get_by_role("link",name="Consultar PDF da OS")).to_be_visible()
            await expect(page.locator(".experience-order h3")).to_have_text(re.compile(r'^OS-\d+'))
            await expect(page.get_by_text("Vigente",exact=True)).to_be_visible()
            await expect(page.locator(".experience-header-owner")).to_contain_text("Supervisor QA")
            await tabs.get_by_role("button",name="Dados",exact=True).click()
            today=datetime.now(ZoneInfo("America/Sao_Paulo")).date()
            future_day=today+timedelta(days=(2-today.weekday())%7+7)
            future=future_day.isoformat()
            holiday=(future_day-timedelta(days=2)).isoformat()
            response=await context.request.post(ORIGIN+"/api/erp/workshop/planning/setup",headers={"Origin":ORIGIN},data={"action":"holiday","day":holiday,"name":"Feriado sintético QA"})
            assert response.ok, await response.text()
            await page.get_by_label("Data prevista de entrega",exact=True).fill(future)
            await page.get_by_role("button",name="Salvar previsão").click()
            await expect(page.locator('.experience-fields div:has(> dt:text-is("Entrega prevista")) > dd')).to_have_text(future_day.strftime("%d/%m/%Y"))
            await page.locator("summary").filter(has_text="Programar etapas").click()
            async with page.expect_response(lambda r: r.url.endswith("/stage-plan") and r.request.method=="POST") as saved_plan:
                await page.get_by_role("button",name="Reprogramar por pontos").click()
            assert (await saved_plan.value).ok
            await expect(page.locator(".experience-plan")).to_contain_text("15 pts")
            details=await (await context.request.get(ORIGIN+"/api/erp/workshop/vehicle?experienceId="+item["experienceId"])).json()
            planned={stage["phase"] for stage in details["plan"]["phases"]}
            assert planned and details["holidays"]==[{"day":holiday,"name":"Feriado sintético QA"}]
            # The commercial six-column tracker must respect saved technical-to-commercial mappings
            # for both the current projected phase and recorded events, without altering the technical plan.
            mapping_url=ORIGIN+"/api/erp/workshop/phase-mapping"
            original_mapping=await (await context.request.get(mapping_url)).json()
            projected=details["plan"]["phases"][0]["phase"]
            assert not details["vehicle"].get("phaseProjected") and details["vehicle"]["phase"]=="entry-inspection"
            original_rows=[{"phase":p["id"],"commercial":p["commercial"]} for p in original_mapping["phases"] if p["id"] not in ("scheduled","departed")]
            changed_rows=[{**p,"commercial":"Acabamento" if p["phase"]=="entry-inspection" else "Inspeção" if p["phase"]==projected else p["commercial"]} for p in original_rows]
            response=await context.request.post(mapping_url,headers={"Origin":ORIGIN},data={"revision":original_mapping["revision"],"correspondences":changed_rows})
            assert response.ok, await response.text()
            changed_mapping=await response.json()
            commercial_page=await context.new_page()
            try:
                commercial_url=ORIGIN+"/vendas/experiencias/"+item["experienceId"]+"?aba=dados"
                await commercial_page.goto(commercial_url)
                tracker=commercial_page.locator(".commercial-experience-tracker")
                await expect(tracker.locator("li")).to_have_count(6)
                await expect(tracker.locator('li[data-phase="Inspeção"]')).to_have_attribute("data-state","pending")
                await expect(tracker.locator('li[data-phase="Acabamento"]')).to_have_attribute("aria-current","step")
                await expect(tracker.locator('li[data-phase="Produção"]')).to_have_attribute("data-state","pending")
                remapped=await (await context.request.get(ORIGIN+"/api/erp/workshop/vehicle?experienceId="+item["experienceId"])).json()
                assert remapped["plan"]==details["plan"] and remapped["planning"]==details["planning"]
                assert remapped["vehicle"]["phase"]=="entry-inspection"
            finally:
                response=await context.request.post(mapping_url,headers={"Origin":ORIGIN},data={"revision":changed_mapping["revision"],"correspondences":original_rows})
                assert response.ok, await response.text()
                await commercial_page.close()

            steps=page.locator(".experience-tracker li")
            await expect(steps).to_have_count(12)
            for step in await steps.all():
                phase=await step.get_attribute("data-phase")
                if phase not in planned and phase not in ("scheduled","entry-inspection","finished","departed"):
                    await expect(step).to_have_attribute("data-state","not-applicable")
            calendar=page.locator(".experience-calendar-grid")
            await expect(calendar.locator(f'td[data-date="{future}"]')).to_have_attribute("data-delivery","true")
            await expect(calendar.locator(f'td[data-date="{holiday}"]')).to_have_attribute("data-non-working","true")
            await expect(calendar.locator("tbody tr:last-child td.experience-calendar-blank")).to_have_count(4)
            dates=await calendar.locator("tbody td[data-date]").evaluate_all("cells=>cells.map(c=>c.dataset.date)")
            assert dates[-1]==future and date.fromisoformat(dates[0]).weekday()==0
            assert dates==[(date.fromisoformat(dates[0])+timedelta(days=i)).isoformat() for i in range(len(dates))]
            assert all(await calendar.locator("tbody tr").evaluate_all("rows=>rows.map(row=>row.cells.length===7)"))
            for stage in details["plan"]["phases"]:
                await expect(calendar.locator(f'td[data-date="{stage["due"]}"] [data-phase="{stage["phase"]}"]')).to_have_count(1)
            for width in (320,390,1366):
                await page.set_viewport_size({"width":width,"height":844})
                await page.locator(".experience-content").evaluate("el=>el.scrollTop=0")
                geometry=await page.locator(".experience-tracker li").evaluate_all("els=>els.map(el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom}})")
                assert len(geometry)==12 and max(g['y'] for g in geometry)-min(g['y'] for g in geometry)<=1,geometry
                assert geometry[0]['x']>=0 and geometry[-1]['right']<=width+1 and geometry[-1]['bottom']<=844,geometry
                assert not await page.locator(".experience-content").evaluate("el=>el.scrollWidth>el.clientWidth+1")
                if os.environ.get("FUNIX_ERP_ACQUISITION_EVIDENCE"):
                    await page.screenshot(path=str(folder/f"planejamento-{width}.png"))
            await page.set_viewport_size({"width":390,"height":844})
            await tabs.get_by_role("button",name="OSs",exact=True).click()
            pdf=await page.get_by_role("link",name="Consultar PDF da OS").get_attribute("href")
            assert (await context.request.get(ORIGIN+pdf)).ok
            await tabs.get_by_role("button",name="Componentes",exact=True).click()
            await expect(page.locator(".acquisition-list>li").filter(has_text="Farol sintético QA")).to_contain_text("Recebido")
            await expect(row.get_by_role("button",name="Registrar recebimento")).to_have_count(0)
            await row.get_by_role("button",name="Atualizar aquisição").click()
            await row.locator('select[name="status"]').select_option("resolved")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Resolvido")
            await row.get_by_role("button",name="Atualizar aquisição").click()
            await row.locator('select[name="status"]').select_option("ordered")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Aguardando entrega")
            await row.get_by_role("button",name="Anotar na peça").click()
            await row.get_by_label("Anotação da peça").fill("Farol divergente QA")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Aguardando entrega")
            await row.locator("summary").filter(has_text="Anotações da peça").click()
            await expect(row).to_contain_text("Farol divergente QA")
            await page.goto(ORIGIN+"/vendas/acompanhamento?visao=componentes")
            await expect(row).to_contain_text("Aguardando entrega")
            await row.get_by_role("button",name="Abrir componente Farol sintético QA").click()
            await expect(row).to_have_class(re.compile("acquisition-focused"))
            await expect(row.get_by_text("Farol divergente QA",exact=False)).to_be_visible()
            await page.get_by_role("button",name="Voltar ao Acompanhamento").click()
            await expect(page).to_have_url(re.compile(r"/vendas/acompanhamento.*visao=componentes"))
            await row.get_by_role("button",name="Registrar recebimento").click()
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Recebido")
            await page.goto(experience_url+"?aba=componentes")
            await row.get_by_role("button",name="Atualizar aquisição").click()
            await row.locator('select[name="status"]').select_option("resolved")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Resolvido")
            await row.locator("summary").filter(has_text="Histórico").click()
            await expect(row).to_contain_text("Recepção QA")
            await expect(row).to_contain_text("Supervisor QA")
            await page.goto(ORIGIN+"/estoque/componentes")
            await row.get_by_role("button",name="Registrar saída").click()
            await row.get_by_label("Registrado por").fill("Supervisor QA")
            await row.get_by_role("button",name="Confirmar",exact=True).click()
            await expect(row).to_contain_text("Saiu")
            await expect(row).to_contain_text("Resolvido")
            filters=page.locator(".acquisition-filter-panel")
            await expect(filters).not_to_have_attribute("open","")
            await filters.locator("summary").click()
            await expect(page.get_by_label("Situação física")).to_be_visible()
            await page.get_by_label("Situação física").select_option("stored")
            await expect(row).to_have_count(0)
            await page.get_by_label("Situação física").select_option("out")
            await expect(row).to_contain_text("Saiu")
            await page.goto(experience_url+"?aba=componentes")
            await expect(row).to_contain_text("Resolvido")
            await expect(page.get_by_role("button",name="Atualizar",exact=True)).to_have_count(0)
            await tabs.get_by_role("button",name="Solicitações",exact=True).click()
            await expect(page.locator(".experience-tasks")).to_contain_text("Conferir suporte adicional")
            await expect(page.locator(".experience-tasks")).to_contain_text("Vendedor QA")
            await page.get_by_role("button",name="Solicitar atualização de orçamento").click()
            await page.get_by_label("Supervisor",exact=True).fill("Supervisor QA")
            await page.get_by_label("Serviços e componentes necessários").fill("Revisar fixação do suporte")
            await page.get_by_role("button",name="Enviar a Vendas").click()
            await expect(page.locator(".experience-tasks")).to_contain_text("Revisar fixação do suporte")
            await page.get_by_role("button",name="Nova pendência").click()
            editor=page.get_by_role("dialog",name="Cadastrar tarefa")
            await editor.get_by_label("Tarefa",exact=True).fill("Conferir presilhas QA")
            await editor.get_by_label("Dono / responsável").fill("Equipe QA")
            await editor.get_by_label("Setor",exact=True).fill("Oficina")
            await editor.get_by_role("button",name="Salvar tarefa").click()
            await expect(page.locator(".experience-tasks")).to_contain_text("Conferir presilhas QA")
            tasks=await (await context.request.get(ORIGIN+"/api/erp/tasks/items")).json()
            task=next(t for t in tasks["items"] if t["title"]=="Conferir presilhas QA")
            assert task["atendimentoId"]==item["atendimentoId"] and task["sector"]=="Oficina"
            await page.get_by_role("button",name="Concluir Conferir presilhas QA").click()
            await expect(page.get_by_text("Conferir presilhas QA",exact=True)).not_to_be_visible()
            for width in (320,390,1366):
                await page.set_viewport_size({"width":width,"height":844})
                for tab in ("Dados","Vistorias","OSs","Componentes","Solicitações"):
                    await tabs.get_by_role("button",name=tab,exact=True).click()
                    await expect(tabs.get_by_role("button",name=tab,exact=True)).to_have_attribute("aria-current","page")
                    await expect(page.locator(".experience-content .experience-section").first).to_be_visible()
                    assert not await page.locator(".experience-content").evaluate("el => el.scrollWidth > el.clientWidth + 1"), (width,tab)
                    box=await tabs.bounding_box()
                    assert box and box["x"]>=0 and box["x"]+box["width"]<=width+1 and box["y"]+box["height"]<=845,box
                    if os.environ.get("FUNIX_ERP_ACQUISITION_EVIDENCE"):
                        await page.screenshot(path=str(folder/f"experiencia-{width}-{tab}.png"))
            await page.reload()
            await expect(tabs.get_by_role("button",name="Solicitações",exact=True)).to_have_attribute("aria-current","page")
            await expect(page.get_by_text("Conferir presilhas QA",exact=True)).not_to_be_visible()
            # The last experience was opened by a direct URL, not from a patio phase.
            await page.get_by_role("button",name="Voltar ao Pátio").click()
            await expect(page).to_have_url(ORIGIN+"/oficina/patio")
            await expect(page.locator(".workshop-map")).to_be_visible()
            # Gestão à Vista: real API contract first, then 20 synthetic display rows
            # for deterministic HD/FHD geometry. Never persist these fixture rows.
            board_endpoint=ORIGIN+"/api/erp/workshop/visual-management"
            response=await context.request.get(board_endpoint)
            assert response.ok, await response.text()
            board=await response.json()
            assert len(board["days"])==7 and board["days"][1]["day"]==board["today"]
            tv=await context.new_page()
            try:
                await tv.goto(ORIGIN+"/gestao/gestao-a-vista")
                await expect(tv.get_by_role("link",name=re.compile("Planejamento da produção"))).to_have_attribute("href","/tv01.html")
                board["vehicles"]=[
                    {"id":f"qa-tv-{i}","model":["Fiat Toro","Honda Civic","Toyota Corolla Cross","Volkswagen T-Cross","Hyundai HB20"][i%5],
                     "plate":f"QAZ1A{i:02d}","due":board["days"][i%7]["day"],"deadline":["on","risk","overdue","unknown"][i%4],
                     "paused":i%5==0,"released":False,"departed":False,
                     "cells":[{"day":d["day"],"activities":[] if d["closed"] else [{"phase":["bodywork","preparation","paint","exit-inspection"][(i+j)%4],"observed":j==1 and i%2==0}]} for j,d in enumerate(board["days"])]}
                    for i in range(20)
                ]
                async def display_fixture(route):
                    await route.fulfill(json=board)
                await tv.route(board_endpoint,display_fixture)
                for width,height in ((1280,720),(1920,1080)):
                    await tv.set_viewport_size({"width":width,"height":height})
                    await tv.goto(ORIGIN+"/gestao/gestao-a-vista?tv=1")
                    await expect(tv.locator(".vb-rows>.vb-row")).to_have_count(20)
                    await expect(tv.locator(".workspace-sidebar")).to_have_count(0)
                    widths=await tv.locator(".vb-date").evaluate_all("els=>els.map(e=>e.getBoundingClientRect().width)")
                    assert len(widths)==7 and max(widths[0],*widths[2:])-min(widths[0],*widths[2:])<=1,widths
                    assert widths[1]>1.7*widths[0],widths
                    assert not await tv.locator(".vb-rows").evaluate("el=>el.scrollHeight>el.clientHeight+1")
                    assert not await tv.locator(".vb-legend").evaluate("el=>el.scrollWidth>el.clientWidth+1")
                    assert await tv.locator(".vb-plate").evaluate_all("els=>els.every(e=>e.getBoundingClientRect().right<=e.parentElement.getBoundingClientRect().right+1)")
                    assert await tv.locator(".vb-times").evaluate_all("els=>els.every(e=>Math.abs(e.children[0].getBoundingClientRect().x+e.children[0].getBoundingClientRect().width/2-e.getBoundingClientRect().x-e.getBoundingClientRect().width*.2)<1)")
                    if os.environ.get("FUNIX_ERP_ACQUISITION_EVIDENCE"):
                        await tv.screenshot(path=str(folder/f"gestao-a-vista-{width}x{height}.png"))
                # Built-in HML demo, separate from the API projection and never persisted.
                await tv.unroute(board_endpoint,display_fixture)
                await tv.goto(ORIGIN+"/gestao/gestao-a-vista?tv=1&demo=1")
                await expect(tv.locator(".vb-demo-label")).to_contain_text("FICTÍCIO")
                await expect(tv.locator(".vb-rows>.vb-row")).to_have_count(20)
                assert await tv.locator(".vb-plate").evaluate_all("els=>els.every(e=>e.textContent.includes('QTV1A'))")
                assert await tv.locator(".vb-swatch").evaluate_all("els=>els.map(e=>getComputedStyle(e).backgroundColor)")==["rgb(37, 99, 235)","rgb(250, 204, 21)","rgb(249, 115, 22)","rgb(22, 163, 74)","rgb(147, 51, 234)","rgb(115, 115, 115)"]
                if os.environ.get("FUNIX_ERP_ACQUISITION_EVIDENCE"):
                    await tv.screenshot(path=str(folder/"gestao-a-vista-demo-1920x1080.png"))
                unchanged=await (await context.request.get(board_endpoint)).json()
                assert not any(v["id"].startswith("demo-tv-") for v in unchanged["vehicles"])
                await tv.goto(ORIGIN+"/gestao/gestao-a-vista?tv=1")
                await expect(tv.locator(".vb-demo-label")).to_have_count(0)
            finally:
                await tv.close()
            assert not harness.external and not harness.page_errors,(harness.external,harness.page_errors)
            await browser.close()
            harness.mark("Componentes, experiência da Oficina, emissão de OS, tarefas e navegação a 320/390/1366px")
    except Exception:
        for log in harness.logs:
            log.seek(0)
            print(log.read()[-3000:])
        raise
    finally:
        harness.cleanup()
        for key,value in paint_env.items():
            if value is None:
                os.environ.pop(key,None)
            else:
                os.environ[key]=value


if __name__=="__main__":
    asyncio.run(run())
