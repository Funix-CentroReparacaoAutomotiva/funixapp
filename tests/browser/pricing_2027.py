"""2027 catalog real local API with synthetic catalogs/rules only; no private import or external service."""
import asyncio,hashlib,json,subprocess,traceback
from playwright.async_api import async_playwright,expect
from m1_atendimentos import Harness,ROOT,ORIGIN
ARTIFACTS=ROOT/'docs/evidencias/pricing-2027'
async def device_case(browser,device,viewport):
 h=Harness();ctx=None;page=None
 try:
  h.check_ports()
  setup="""
   import {writeFileSync} from 'node:fs'
   import {openDatabase} from './server/database.ts'
   import {fase4Fixture} from './server/tests/fixtures/fase4.ts'
   import {BudgetRepository} from './server/tests/fixtures/budget-renderer.ts'
   const db=openDatabase(process.argv[1]), f=fase4Fixture(db,false)
   const b=new BudgetRepository(db), one=f.scenarios.list(f.at.id)[0]
   const req={scenarioId:one.id,negotiation:{mode:'none'}}
   const preview=b.preview(f.at.id,req)
   const v=await b.emit(f.at.id,{...req,previewToken:preview.token,idempotencyKey:'pricing-2027-frozen-history'})
   f.commercial.updateDiagnosis(f.at.id,f.item.id,{revision:f.item.revision,services:[]})
   writeFileSync(process.argv[2],JSON.stringify({
    at:f.at.id,capo:f.item.id,one:one.id,diagnosis:f.diagnosis.id,budget:v.id,snapshot:v.snapshot
   }))
   for (const [index,names] of [[0,['PP']],[1,['3G','4G','5G']],[2,['Degradê']],[5,['HH']]]) {
    for(const name of names) f.commercial.saveCatalog({kind:'dimensao',name,serviceId:f.entries[index].serviceId,status:'validado'})
   }
   db.prepare("INSERT INTO catalog_items(id,kind,name,status,source,created_at,updated_at) VALUES(?,'servico','Ducha QA','validado','operador','QA','QA')").run('coda:2zsjI-nqWr:grid-lhdFxol6x-:i-NzZMurcx8O')
   db.close()
  """
  subprocess.run(['node','--input-type=module','-e',setup,str(h.folder/'atendimentos.sqlite'),str(h.folder/'ids.json')],cwd=ROOT,check=True)
  ids=json.loads((h.folder/'ids.json').read_text());base='/api/atendimentos/'+ids['at'];await h.start_api();vite=h.start(['node','node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','5173','--strictPort'],'preview');await h.ready(ORIGIN,vite)
  ctx=await browser.new_context(viewport=viewport,is_mobile=device!='desktop',has_touch=device!='desktop');await h.watch(ctx);page=await ctx.new_page();await h.attach(page)
  async def get(path):
   r=await ctx.request.get(ORIGIN+path);assert r.ok,await r.text();return await r.json()
  async def ws():return await get(base+'/cenarios?scenarioId='+ids['one'])
  def stored(w,piece):return next(p for p in w['items']if p['id']==piece)
  editor=page.get_by_role('region',name='Editor de diagnóstico');intensity=editor.get_by_label('Intensidade do diagnóstico',exact=True)
  async def saved():await expect(editor).to_have_attribute('data-save-state','confirmed')
  async def open_piece(piece):
   await page.goto(ORIGIN+'/atendimentos/'+ids['at']+'?aba=diagnosticos&tela=peca&peca='+piece);await expect(editor).to_be_visible();await saved()
  async def set_combo():await editor.get_by_label('Diagnóstico da peça').select_option(ids['diagnosis']);await saved();await intensity.select_option('leve');await saved()
  await page.goto(ORIGIN);await h.login(page);await open_piece(ids['capo']);pdf=await ctx.request.get(ORIGIN+base+'/orcamentos/'+ids['budget']+'/pdf');pdf_hash=hashlib.sha256(await pdf.body()).hexdigest()
  await set_combo()
  await expect(editor.locator('.service')).to_have_count(0)
  await editor.get_by_role('button',name='Ver serviços sugeridos').click()
  suggestions=editor.get_by_role('group',name='Serviços sugeridos')
  await expect(suggestions.get_by_role('checkbox')).to_have_count(6)
  await expect(suggestions).to_contain_text('4 sugestão(ões) indisponível(is)')
  for box in await suggestions.get_by_role('checkbox').all():
   await box.check()
  await suggestions.get_by_role('button',name='Adicionar selecionados').click()
  await expect(editor.locator('.service')).to_have_count(6)
  await saved()
  for index,names in [(0,['PP']),(1,['3G','4G','5G']),(2,['Degradê']),(5,['HH'])]:
   row=editor.locator('.service').nth(index)
   options=await row.get_by_label('Dimensão',exact=True).locator('option').all_text_contents()
   assert all(name in options for name in names), options
  choices=await editor.get_by_label('Serviço',exact=True).first.locator('option').all_text_contents()
  assert 'Ducha QA' not in choices and 'Degradê legado SINTÉTICO' not in choices
  external=editor.locator('.service').nth(5)
  await external.get_by_label('Dimensão',exact=True).select_option(label='HH')
  await saved()
  await expect(external.locator('.qty')).to_have_text('HH')
  h.mark(device+': manual 3G/4G/5G, PP, Degradê and HH available, HH unit displayed, Ducha and standalone Degradê excluded')
  body=editor.locator('.service').nth(1).get_by_label('Dimensão',exact=True)
  for name in ['3G','4G','5G']:
   await body.select_option(label=name)
   await saved()
   assert stored(await ws(),ids['capo'])['services'][1]['dimensionId']==await body.input_value()
  await page.reload()
  await saved()
  await expect(body.locator('option:checked')).to_have_text('5G')
  await expect(external.locator('.qty')).to_have_text('HH')
  assert (await get(base+'/orcamentos/'+ids['budget']))['snapshot']==ids['snapshot']
  pdf=await ctx.request.get(ORIGIN+base+'/orcamentos/'+ids['budget']+'/pdf')
  assert pdf.ok and hashlib.sha256(await pdf.body()).hexdigest()==pdf_hash
  await page.goto(ORIGIN+'/configuracoes')
  await page.get_by_role('navigation',name='Seções de Configurações').get_by_role('button',name='Precificação',exact=True).click()
  fr=page.get_by_label('Aplicar FR neste serviço',exact=True)
  await expect(fr.nth(1)).to_be_disabled()
  await expect(fr.nth(1)).to_have_value('true')
  await page.get_by_label('Adicionar serviço à configuração',exact=True).select_option(label='Ducha QA')
  await expect(fr.last).to_be_disabled()
  await expect(fr.last).to_have_value('false')
  assert not h.external and not h.page_errors
  h.mark(device+': manual dimensions persisted, issued snapshot and PDF unchanged')
 except Exception as e:
  h.results.append({'name':device+': failure','pass':False,'error':str(e),'traceback':traceback.format_exc()})
  if page:await page.screenshot(path=str(ARTIFACTS/(device+'-failure.png')))
  raise
 finally:
  (ARTIFACTS/(device+'-resultados.json')).write_text(json.dumps({'synthetic':True,'results':h.results,'external':h.external,'pageErrors':h.page_errors},ensure_ascii=False,indent=2)+'\n')
  if ctx:await ctx.close()
  h.cleanup()
async def run():
 ARTIFACTS.mkdir(parents=True,exist_ok=True)
 async with async_playwright()as p:
  browser=await p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
  try:
   for device,viewport in [('desktop',{'width':1440,'height':1000}),('mobile390',{'width':390,'height':844}),('mobile320',{'width':320,'height':740})]:await device_case(browser,device,viewport)
  finally:await browser.close()
if __name__=='__main__':asyncio.run(run())
