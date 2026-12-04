import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {openDatabase} from '../database.ts'
import {executeAiTool,initAiTools,aiToolsHmlOrigin,type Credential} from '../ai-tools.ts'
import {ProductionRepository} from '../production.ts'
import {FinanceRepository} from '../finance.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import type {BudgetPreview} from '../../shared/pricing.ts'
import type {Scenario} from '../../shared/commercial.ts'

for (const environment of ['hml','production'] as const) test('422: revisão delegada de três peças e lavagem com ajuste global de 4500 — '+environment,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-422-')),file=join(dir,'synthetic.sqlite')
  const db=openDatabase(file)
  try {
    const f=commercialFixture(db),at=f.at.id,source=f.scenario.id
    const {commercial,scenarios,pricing}=f
    const budgets=new BudgetRepository(db)
    // Synthetic fixture prices only: new base = 3*(100+200+400)+150.
    const createService=(name:string,base:string,dimensions:{name:string,fd:string}[],discountable=true)=>{
      const service=commercial.saveCatalog({kind:'servico',name,status:'validado'})
      const ids=dimensions.map(d=>commercial.saveCatalog({kind:'dimensao',name:d.name,serviceId:service.id,status:'validado'}))
      return {service,ids,config:{serviceId:service.id,base,colorFactorEnabled:true,billable:true,discountable,
        dimensions:ids.map((d,i)=>({dimensionId:d.id,fd:dimensions[i]!.fd,stages:[{
          id:randomUUID(),name:'Etapa QA',dimension:d.name,baseEnergy:'2',dimensionEnergy:'1',
          presentation:{stageId:null,stageDimensionId:null,clusterId:null,cluster:'Preparação técnica' as const,order:null},
        }]}))}}
    }
    const montage=createService('Montagem QA','100',[{name:'M',fd:'1'}])
    const body=createService('Funilaria QA','200',[{name:'M',fd:'1'}])
    const pdr=createService('PDR QA','300',[{name:'M',fd:'1'}])
    const paint=createService('Pintura QA','400',[{name:'Parcial',fd:'0.5'},{name:'Completa',fd:'1'}])
    const wash=createService('Lavagem QA','150',[{name:'M',fd:'1'}],false)
    const config=pricing.get()
    pricing.save({revision:config.revision,config:{...config.config,services:[montage.config,body.config,pdr.config,paint.config,wash.config]}})
    const makePiece=(code:string,name:string)=>{
      commercial.saveCatalog({kind:'peca',code,name,status:'validado'})
      commercial.add(at,{pieceCodes:[code],scenarioId:source})
      const catalog=commercial.catalogs().items.find(x=>x.code===code)!
      return commercial.list(at,source).find(x=>x.pieceId===catalog.id)!
    }
    const pieces=[f.item,makePiece('qa422-lateral','Lateral QA'),makePiece('qa422-parachoque','Para-choque QA')]
    const whole=makePiece('qa422-veiculo','Veículo completo QA')
    const line=(s:typeof montage,dimension=0)=>({serviceId:s.service.id,dimensionId:s.ids[dimension]!.id,quantity:'1',enabled:true})
    for(const p of pieces)commercial.updateDiagnosis(at,p.id,{scenarioId:source,revision:p.revision,services:[line(montage),line(pdr),line(paint)]})
    commercial.updateDiagnosis(at,whole.id,{scenarioId:source,revision:whole.revision,services:[line(wash)]})
    const originalPreview=budgets.preview(at,{scenarioId:source,negotiation:{mode:'none'}})
    assert.equal(originalPreview.snapshot.calculation.total,'1950')
    assert.equal(originalPreview.canEmit,true,JSON.stringify(originalPreview.snapshot.calculation.errors))
    const issued=await budgets.emit(at,{scenarioId:source,negotiation:{mode:'none'},previewToken:originalPreview.token,idempotencyKey:randomUUID()})
    const originalPdf=budgets.pdf(at,issued.id)
    const originalIncluded=originalPreview.snapshot.calculation.lines.filter(l=>l.included).map(l=>[l.id,l.name,l.dimension,l.total])
    const credential:Credential={actor:'qa422',sha256:'0'.repeat(64),environment,scopes:['read','operate-read','operate-write','delegate'],
      delegation:{id:'qa422-composition',operations:['cenario.criar','cenario.editar','servico.adicionar','servico.editar','orcamento.previa']}}
    const production=environment==='production',origin=production?'https://app.funix.com.br':aiToolsHmlOrigin
    writeFileSync(join(dir,production?'ai-tools.production.credentials.json':'ai-tools.credentials.json'),JSON.stringify([credential]),{mode:0o600})
    assert.ok(initAiTools(db,origin,file,production?{mode:'production-supervised',productionOrigin:origin}:{mode:'hml'}))
    const services={atendimentos:f.atendimentos,production:new ProductionRepository(db),finance:new FinanceRepository(db)}
    const run=<T>(operation:string,args:object,key?:string)=>executeAiTool(services,credential,{
      operation,arguments:args,...(key?{idempotencyKey:key}:{})
    },randomUUID(),Date.now) as unknown as {data:T;replayed?:boolean}
    const write=<T>(op:string,args:object)=>run<T>(op,args,randomUUID()).data
    const getScene=(id:string)=>scenarios.list(at).find(s=>s.id===id)!
    const createArgs={atendimentoId:at,compositionRevision:pricing.settings(at).revision,name:'Revisão QA',duplicateFrom:source,sourceRevision:getScene(source).revision}
    const key=randomUUID(),revision=run<Scenario>('cenario.criar',createArgs,key).data
    assert.equal(run('cenario.criar',createArgs,key).replayed,true)
    assert.equal(scenarios.list(at).length,2)
    const oldFlags:Record<string,boolean>={}
    for(const p of pieces){
      const current=()=>commercial.list(at,revision.id).find(x=>x.id===p.id)!
      for(const s of current().services)if(s.serviceId===pdr.service.id||s.serviceId===paint.service.id)oldFlags[s.id]=false
      for(const fields of [line(body),line(paint,1)])write('servico.adicionar',{
        atendimentoId:at,scenarioId:revision.id,scenarioRevision:getScene(revision.id).revision,id:p.id,revision:current().revision,fields
      })
    }
    write('cenario.editar',{atendimentoId:at,id:revision.id,revision:getScene(revision.id).revision,fields:{serviceFlags:oldFlags}})
    const deal={mode:'adjust',value:'4500',valueIncludesComponents:true}
    const final=run<BudgetPreview>('orcamento.previa',{atendimentoId:at,scenarioId:revision.id,negotiation:deal}).data
    assert.equal(final.canEmit,true,JSON.stringify(final.snapshot.calculation.errors))
    const calc=final.snapshot.calculation,lines=calc.lines.filter(l=>l.included)
    assert.equal(calc.originalServiceSubtotal,'2250')
    assert.equal(calc.adjustment,'2250')
    assert.equal(calc.total,'4500')
    assert.equal(calc.residual,'0')
    assert.equal(lines.length,10)
    assert.equal(lines.filter(l=>l.name==='Montagem QA'&&l.dimension==='M'&&l.total==='200').length,3)
    assert.equal(lines.filter(l=>l.name==='Funilaria QA'&&l.dimension==='M'&&l.total==='400').length,3)
    assert.equal(lines.filter(l=>l.name==='Pintura QA'&&l.dimension==='Completa'&&l.total==='800').length,3)
    assert.equal(lines.filter(l=>l.name==='Lavagem QA'&&l.dimension==='M'&&l.total==='300').length,1)
    assert.equal(lines.filter(l=>l.name==='PDR QA').length,0)
    assert.ok(final.snapshot.executionDeadline?.effectiveDays)
    assert.equal(new Set(lines.map(l=>l.id)).size,10)
    assert.deepEqual(budgets.preview(at,{scenarioId:source,negotiation:{mode:'none'}}).snapshot.calculation.lines.filter(l=>l.included).map(l=>[l.id,l.name,l.dimension,l.total]),originalIncluded)
    assert.deepEqual(budgets.get(at,issued.id),issued)
    assert.deepEqual(budgets.pdf(at,issued.id),originalPdf)
    assert.equal(budgets.list(at).length,1)
    assert.throws(()=>run('orcamento.emitir',{},randomUUID()),{status:404})
    const receiptCount=db.prepare('SELECT count(*) n FROM ai_tool_mutations WHERE actor=?').get(credential.actor)
    assert.equal(Number(receiptCount?.n),8) // scenario + six new lines + local flags
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
