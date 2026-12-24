import {ProductionRepository} from '../production.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {openDatabase} from '../database.ts'
import {referenceFor,readReference} from '../negotiation-reference.ts'
import {cents,condition,healthyOptions} from '../../shared/negotiation-map.ts'

test('saldo, frações e ausência de referência preservam a liberdade de escolha',()=>{
  assert.equal(cents('123.0049'),12300n)
  assert.equal(cents('123.005'),12301n)
  const p=condition(11000n,{deposit:'10.00',installments:3})!
  assert.equal(p.extraCentCount,1)
  assert.equal(p.unit,'33.33')
  assert.equal(p.contribution,null)
  assert.equal(p.health,'Sem referência')
  assert.equal(condition(10n,{deposit:'0.00',installments:11}),null)
})
test('mapa preserva condição, origem e custo neutro na emissão e rejeita substituição obsoleta',async()=>{
  const db=openDatabase(':memory:'),dir=mkdtempSync(join(tmpdir(),'economic-')),path=join(dir,'private.json')
  const previous=process.env.FUNIX_NEGOTIATION_FILE
  try{
    const f=commercialFixture(db),repo=new BudgetRepository(db)
    const source={source:'synthetic',version:'test',fees:[0,...Array(12).fill(100)],components:[900,800,700],
      groups:[{name:'Teste',services:[f.service.id],margins:[2900,1800,1200]}]}
    writeFileSync(path,JSON.stringify(source))
    process.env.FUNIX_NEGOTIATION_FILE=path
    const payment={deposit:'10.00',installments:3},draft={mode:'adjust',value:'100.00',payment}
    const update=(value:unknown)=>f.scenarios.update(f.at.id,f.scenario.id,{revision:f.scenario.revision,negotiationDraft:value})
    assert.throws(()=>update({...draft,payment:{...payment,installments:13}}))
    const saved=update(draft)
    assert.deepEqual(saved.negotiationDraft,draft)
    const input={scenarioId:saved.id,negotiation:{mode:'adjust',value:draft.value,valueIncludesComponents:true,acknowledgeResidual:false}}
    assert.throws(()=>repo.preview(f.at.id,{...input,negotiation:{mode:'none'}}))
    db.prepare("INSERT INTO erp_sales_context VALUES(?,'Equipe QA',NULL,'','',1)").run(f.at.id)
    const preview=repo.preview(f.at.id,input),offer=preview.snapshot.offer!
    assert.equal(offer.salesOwner,'Equipe QA')
    assert.equal(offer.payment.fee,'0.90')
    const ref={...offer.reference!,cost:'85.00',minimum:'90.00',healthy:'99.50'}
    const options=healthyOptions(offer.payment,ref)
    assert.deepEqual(options.map(o=>o.installments),[3,0,3])
    assert.equal(options[0].deposit,'49.51')
    assert.equal(options[2].total,'100.40')
    assert.ok(options.every(o=>o.health==='Saudável'))
    assert.equal(condition(10039n,offer.payment,ref)?.health==='Saudável',false)
    assert.equal(offer.payment.health,'Negativa')
    assert.equal(offer.reference!.cost,'213.02')
    assert.equal(offer.payment.contribution,'-113.92')
    const issue=()=>repo.emit(f.at.id,{...input,idempotencyKey:randomUUID(),previewToken:preview.token})
    writeFileSync(path,JSON.stringify({...source,version:'test2'}))
    await assert.rejects(issue)
    writeFileSync(path,JSON.stringify(source))
    const issued=await issue()
    const document=issued.snapshot.document!.data
    assert.deepEqual(document.diagnosticos.at(-1)?.clusters,[{tipo:'pagamento',nome:'R$ 10,00 no PIX + 3 × R$ 30,00',valor:'R$ 100,00'}])
    assert.equal(document.financeiro.totalVista,'R$ 100,00')
    assert.equal(JSON.stringify(document).includes('213.02'),false)
    f.scenarios.update(f.at.id,saved.id,{revision:saved.revision,negotiationDraft:{mode:'none',value:''}})
    writeFileSync(path,JSON.stringify({...source,groups:[...source.groups,...source.groups]}))
    assert.throws(()=>readReference(path))
    assert.equal(referenceFor(preview.snapshot.calculation,[f.item]),undefined)
    const accepted=new ProductionRepository(db).confirmCommercialConsent(f.at.id,issued.id,{confirmed:true})
    assert.equal(accepted.budgets.find(b=>b.id===issued.id)?.state,'consented')
    assert.equal(accepted.experience,null)
    assert.equal(db.prepare('SELECT count(*) n FROM financial_titles').get()!.n,0)
    assert.deepEqual(repo.get(f.at.id,issued.id).snapshot.offer,offer)
  }finally{
    if(previous===undefined)delete process.env.FUNIX_NEGOTIATION_FILE
    else process.env.FUNIX_NEGOTIATION_FILE=previous
    db.close();rmSync(dir,{recursive:true,force:true})
  }
})
