import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {existsSync,mkdirSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {chromium,devices} from 'playwright'
import {openDatabase} from '../server/database.ts'
import {migrate} from '../server/migrations.ts'
import {createApp} from '../server/app.ts'
import {AtendimentoRepository} from '../server/atendimentos.ts'
import {CustomerRepository} from '../server/customers.ts'

const v51=process.argv.includes('--v51')
const origin='http://127.0.0.1:5173',password='synthetic-funnel-primary'
const db=openDatabase(':memory:',49),repo=new AtendimentoRepository(db),customers=new CustomerRepository(db)
const longName='Ágata '+('Sobrenome sintético muito longo ').repeat(5).trim()
const person=(text,n)=>{
  const {id}=customers.save({kind:'entity',text,contacts:n?[{text:'+553199900'+n}]:[]})
  const c=customers.contacts(id)[0]
  return {person:{id,text},contact:c?{id:c.id,text:c.text,entityId:id}:null}
}
const lead=(people,options={})=>repo.create({purpose:'commercial',...options, references:{
  person:people.map(p=>p.person),contact:people.flatMap(p=>p.contact?[p.contact]:[]),
  vehicle:options.plate?[{id:null,text:'Fiat Uno',plate:options.plate}]:[],payer:[],
}})
const long=person(longName,v51?null:'0001')
if(v51){
  const {id,text}=customers.save({kind:'contact',text:'+553188888888',entityId:long.person.id})
  long.contact={id,text,entityId:long.person.id}
}
const zoe=person('Zoé Sintética','0002'),other=person('Outra Pessoa','0003')
const alpha=lead([long]),missing=lead([person('Sem telefone')])
lead([zoe],{plate:'ABC1D23'})
const ambiguous=lead([person('Duas entidades'),other,person('Titular adicional','0004')])
db.prepare("INSERT INTO erp_sales_context VALUES(?,'Equipe sintética',NULL,'','',1)").run(alpha.id)
for(let i=0;i<120;i++)lead([person('Pessoa sintética '+i,i%3?String(i+100).padStart(4,'0'):null)],{
  stage:['aguardando-dados','em-negociacao','morno','frio'][i%4],
})
const baseline=process.env.FUNIX_BASELINE_DIR
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH??(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':'/usr/bin/google-chrome'),args:['--no-sandbox']})
function median(values){return values.sort((a,b)=>a-b)[Math.floor(values.length/2)]}
async function serve(directory,appFactory,repository,run){
  const build=spawn(process.execPath,['node_modules/vite/bin/vite.js','build'],{cwd:directory,stdio:'inherit'})
  const buildCode=await new Promise((ok,fail)=>{build.once('exit',ok);build.once('error',fail)})
  assert.equal(buildCode,0)
  const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','5173','--strictPort'],{cwd:directory,stdio:'inherit'})
  const app=appFactory({atendimentos:repository,origin,password,voiceProvider:null})
  try {
    await new Promise((ok,fail)=>app.listen(8787,'127.0.0.1',ok).once('error',fail))
    for(let i=0;;i++){
      try{if((await fetch(origin)).ok)break}catch{}
      if(i===100||vite.exitCode!==null)throw new Error('Vite indisponível')
      await delay(100)
    }
    await run()
  } finally {
    const exited=new Promise(ok=>vite.once('exit',ok))
    vite.kill()
    await new Promise(ok=>app.close(ok))
    if(vite.exitCode===null)await exited
  }
}
async function verify(version,features){
  const reports=[]
  for(const tested of [{label:'mobile-390',options:{...devices['Pixel 7'],viewport:{width:390,height:844}}},{label:'mobile-320',options:{...devices['Pixel 7'],viewport:{width:320,height:720}}},{label:'desktop-1440',options:{viewport:{width:1440,height:960}}}]){
    const context=await browser.newContext(tested.options)
    try {
      context.setDefaultTimeout(10000)
      const login=await context.request.post(origin+'/api/session',{headers:{Origin:origin},data:{password}})
      assert.equal(login.status(),200)
      const page=await context.newPage(),errors=[],requests=[]
      page.on('pageerror',error=>errors.push(error.message))
      page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/'))requests.push([request.method(),url.pathname])})
      const latencies=[]
      let openingRequests=[]
      for(let i=0;i<6;i++){
        requests.length=0
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/erp/sales/funnel')
        await page.goto(origin+'/vendas/funil')
        const received=await response
        assert.equal(received.status(),200)
        assert.equal((await received.json()).cards.length,124)
        const timing=received.request().timing()
        if(i)latencies.push(timing.responseEnd-timing.requestStart)
        await page.locator('.erp-funnel-chip').first().waitFor()
        openingRequests=[...requests]
      }
      assert.equal(openingRequests.filter(([,p])=>p==='/api/erp/sales/funnel').length,1)
      assert.ok(!openingRequests.some(([,p])=>/evolution|\/atendimentos\/|customer-records/.test(p)),JSON.stringify(openingRequests))
      if(features){
        const evidence='artifacts/customer-experience/funnel-primary-'+(v51?'v51':'v50')
        mkdirSync(evidence,{recursive:true})
        await page.screenshot({path:evidence+'/'+tested.label+'-chips.png'})
        const chip=(label)=>page.locator('.erp-funnel-chip').filter({hasText:label})
        const alphaChip=chip(longName),betaChip=chip('Zoé Sintética')
        assert.match(await alphaChip.innerText(),v51?/\(31\) 8888-8888/:/\(31\) 99900-0001/)
        assert.equal(await alphaChip.locator('strong.erp-funnel-name').textContent(),longName)
        assert.equal(await alphaChip.locator('.erp-funnel-vehicle').count(),0)
        assert.equal(await betaChip.locator('strong.erp-funnel-name').textContent(),'Zoé Sintética')
        assert.match(await betaChip.innerText(),/^Zoé Sintética[\s\S]*99900-0002[\s\S]*Fiat Uno · ABC1D23$/)
        assert.equal(await chip('Sem telefone').locator('.erp-funnel-phone').count(),0)
        assert.equal(await chip('Sem telefone').locator('.erp-funnel-vehicle').count(),0)
        assert.equal(await chip('Sem telefone').locator('.erp-funnel-name').innerText(),'Sem telefone')
        assert.match(await chip('Sem telefone').innerText(),/^Sem telefone\s+(Retorno|Vencido) · \d{2}\//)
        assert.equal(await chip(v51?'Definir entidade principal':'Definir contato').count(),1)
        const visibleCards=await page.locator('.erp-funnel-chip').allTextContents()
        assert.ok(visibleCards.every(value=>!/AT\d{6}/.test(value)))
        assert.ok((await page.locator('.erp-funnel-chip').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')))).every(value=>! /AT\d{6}/.test(value??'')))
        const geometry=await alphaChip.locator('.erp-funnel-name').evaluate(el=>({
          scroll:el.scrollWidth,width:el.clientWidth,document:document.documentElement.scrollWidth,viewport:innerWidth,
        }))
        assert.ok(geometry.scroll>geometry.width,JSON.stringify(geometry))
        assert.ok(geometry.document<=geometry.viewport,JSON.stringify(geometry))
        const sort=page.getByLabel('Ordenar',{exact:true})
        const lane=page.getByRole('region',{name:'Novo contato',exact:true})
        const order=async(selector)=>lane.locator(selector).allTextContents()
        const initial=await order('.erp-funnel-chip')
        requests.length=0
        for(const key of ['age','contact','followup','value','name','vehicle','plate','number','activity']){
          await sort.selectOption(key)
          await page.getByRole('button',{name:/Inverter ordem/}).click()
        }
        await sort.selectOption('name')
        assert.match((await order('.erp-funnel-chip'))[0],/Ágata/)
        await page.getByRole('button',{name:/Inverter ordem/}).click()
        assert.match((await order('.erp-funnel-chip'))[0],/Zoé/)
        assert.deepEqual(requests,[])
        await sort.selectOption('')
        assert.deepEqual(await order('.erp-funnel-chip'),initial)
        await sort.selectOption('name')
        await page.getByRole('button',{name:/Inverter ordem/}).click()
        await page.getByRole('button',{name:'Novo contato',exact:true}).click()
        const details=lane.locator('.erp-sales-card')
        await details.first().waitFor()
        assert.match(await details.first().innerText(),/^Zoé Sintética[\s\S]*99900-0002[\s\S]*Fiat Uno · ABC1D23/)
        assert.ok((await details.allTextContents()).every(value=>!/AT\d{6}/.test(value)))
        await page.getByRole('button',{name:/Inverter ordem/}).click()
        assert.match(await details.first().innerText(),/Ágata/)
        await page.screenshot({path:evidence+'/'+tested.label+'-cards.png'})
        await page.getByRole('button',{name:'Filtros',exact:true}).click()
        await page.getByLabel('Vendedor',{exact:true}).selectOption('Equipe sintética')
        await page.getByRole('button',{name:'Aplicar filtros'}).click()
        await details.first().waitFor()
        assert.equal(await details.count(),1)
        assert.equal(await sort.inputValue(),'name')
        await page.getByRole('button',{name:'Filtros (1)',exact:true}).click()
        await page.getByRole('button',{name:'Limpar filtros'}).click()
        await details.first().waitFor()
        assert.equal(await sort.inputValue(),'name')
        await page.reload()
        await details.first().waitFor()
        assert.equal(await sort.inputValue(),'name')
        await details.first().click()
        await page.waitForURL(url=>url.pathname==='/atendimentos/'+alpha.id)
        const data=page.getByRole('button',{name:'Dados',exact:true})
        if(await data.count())await data.click()
        const editor=page.getByRole('form',{name:'Editar Atendimento',exact:true})
        await editor.getByRole('img',{name:'Contato principal',exact:true}).waitFor()
        assert.equal(await editor.getByRole('img',{name:'Contato principal',exact:true}).count(),1)
        assert.equal(await editor.getByText('Principal',{exact:true}).count(),0)
        if(v51)assert.equal(await editor.getByLabel('Identidade principal').innerText(),longName+' · (31) 8888-8888')
        if(tested.label==='desktop-1440'){
          const prompt=editor.getByRole('group',{name:'Tornar este o contato principal?'})
          async function addPhone(phone){
            await editor.getByRole('button',{name:'Editar cadastro selecionado'}).click()
            await page.getByRole('button',{name:'Editar esta entidade'}).click()
            const dialog=page.getByRole('dialog',{name:'Editar cadastro selecionado'})
            await dialog.getByRole('button',{name:'Adicionar telefone'}).click()
            await dialog.getByRole('textbox',{name:/Telefone da Entidade/}).last().fill(phone)
            await dialog.getByRole('button',{name:'Salvar pessoa e telefones'}).click()
            if(v51&&phone==='123456'){
              const warning=page.getByRole('dialog',{name:'Conferência de telefone'})
              await warning.getByRole('button',{name:'Revisar número'}).click()
              assert.equal(await dialog.getByRole('textbox',{name:/Telefone da Entidade/}).last().inputValue(),'123456')
              assert.equal(repo.get(alpha.id,true).references.contact.length,1)
              await dialog.getByRole('button',{name:'Salvar pessoa e telefones'}).click()
              await warning.getByRole('button',{name:'Salvar assim mesmo'}).click()
            }
            await prompt.waitFor()
          }
          await addPhone(v51?'123456':'+5531999000010')
          const initialId=await editor.getByRole('combobox',{name:'Contato principal',exact:true}).inputValue()
          await prompt.getByRole('button',{name:'Manter atual'}).click()
          await prompt.waitFor({state:'hidden'})
          assert.equal(await editor.getByRole('combobox',{name:'Contato principal',exact:true}).inputValue(),initialId)
          const newContact=repo.get(alpha.id,true).references.contact.find(c=>c.id!==initialId)
          await editor.getByRole('combobox',{name:'Contato principal',exact:true}).selectOption(newContact.id)
          await page.waitForFunction(()=>document.querySelector('form[aria-label="Editar Atendimento"]')?.getAttribute('data-save-state')==='saved')
          assert.equal(repo.get(alpha.id,true).references.contact.find(c=>c.primaryContact).id,newContact.id)
          await page.reload()
          await editor.getByRole('combobox',{name:'Contato principal',exact:true}).waitFor()
          assert.equal(await editor.getByRole('combobox',{name:'Contato principal',exact:true}).inputValue(),newContact.id)
          await addPhone('+5531999000011')
          await prompt.getByRole('button',{name:'Tornar principal',exact:true}).click()
          await page.waitForFunction(()=>document.querySelector('form[aria-label="Editar Atendimento"]')?.getAttribute('data-save-state')==='saved')
          assert.equal(repo.get(alpha.id,true).references.contact.find(c=>c.primaryContact).text,'+5531999000011')
        }
        await page.goBack()
        await page.waitForURL(url=>url.pathname==='/vendas/funil'&&url.searchParams.get('stage')==='novo-lead')
        assert.equal(await sort.inputValue(),'name')
        if(v51){
          await details.filter({hasText:'Definir entidade principal'}).click()
          await page.waitForURL(url=>url.pathname==='/atendimentos/'+ambiguous.id)
          const selection=editor.getByRole('combobox',{name:'Entidade principal'})
          await selection.selectOption(other.person.id)
          await page.waitForFunction(()=>document.querySelector('form[aria-label="Editar Atendimento"]')?.getAttribute('data-save-state')==='saved')
          assert.match(await editor.getByLabel('Identidade principal').innerText(),/Outra Pessoa · \(31\) 99900-0003/)
          await page.goBack()
          await page.waitForURL(url=>url.pathname==='/vendas/funil')
          assert.match(await details.filter({hasText:'Outra Pessoa'}).innerText(),/99900-0003/)
          await page.getByRole('button',{name:'Todas',exact:true}).click()
          assert.match(await chip('Outra Pessoa').innerText(),/^Outra Pessoa[\s\S]*99900-0003/)
          // Restore a separate, pre-seeded ambiguous case for the next viewport.
          db.prepare('UPDATE atendimentos SET primary_entity_id=NULL WHERE id=?').run(ambiguous.id)
          if(tested.label==='desktop-1440'){
            await page.getByRole('button',{name:'+ Novo Atendimento',exact:true}).click()
            const draft=page.getByRole('form',{name:'Novo Atendimento',exact:true})
            await draft.getByRole('textbox',{name:'Pessoa de referência',exact:true}).fill('Criação sintética')
            await draft.getByRole('textbox',{name:'Telefone',exact:true}).fill('12345')
            await draft.getByRole('button',{name:'Criar Atendimento',exact:true}).click()
            const warning=page.getByRole('dialog',{name:'Conferência de telefone'})
            await warning.getByRole('button',{name:'Salvar assim mesmo'}).click()
            await page.waitForURL(/\/atendimentos\/[0-9a-f-]+/)
            const id=new URL(page.url()).pathname.split('/').at(-1)
            assert.equal(repo.get(id,true).principalIdentity?.phone,'12345')
          }
        }
      }
      assert.deepEqual(errors,[])
      reports.push({viewport:tested.label,medianFunnelMs:Number(median(latencies).toFixed(1)),funnelRequests:1,
        totalApiRequests:openingRequests.length,records:124})
    } finally {await context.close()}
  }
  console.log(JSON.stringify({version,reports}))
}
try {
  if(baseline){
    const previous=await import(pathToFileURL(resolve(baseline,'server/app.ts')).href)
    const {AtendimentoRepository:PreviousRepository}=await import(pathToFileURL(resolve(baseline,'server/atendimentos.ts')).href)
    await serve(baseline,previous.createApp,new PreviousRepository(db),()=>verify('V49',false))
  }
  migrate(db,v51?51:50)
  await serve(process.cwd(),createApp,repo,()=>verify(v51?'V51':'V50',true))
} finally {
  await browser.close()
  db.close()
}
