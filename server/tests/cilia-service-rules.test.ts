import test from 'node:test'
import assert from 'node:assert/strict'
import {suggestCiliaServices} from '../cilia-service-rules.ts'
import type {CiliaServiceSource} from '../cilia-service-rules.ts'
import {CILIA_REMOVAL_SPECIALTY_RULE_COUNT,suggestCiliaRemovalSpecialty} from '../cilia-removal-specialty.ts'
import {CILIA_SPECIALTY_TITLE_REVIEW} from '../../shared/cilia-preview.ts'
const prefix='coda:2zsjI-nqWr:grid-lhdFxol6x-:'
const catalog=[...['capo','para_choque_traseiro','porta_traseira__motorista','farol__passageiro','longarina_dianteira__motorista','veiculo_completo'].map(code=>({id:code,kind:'peca',code,name:code,active:true})),...['i-vmJ3Org23i','i-q8IL0mnuIJ','i-XDTMBmueos','i-SW0n7TLbtf','i-5zkNjBv-Zg','i-6FW6UIOr8H','i-RoaRcVLUCo','i-6v-u7Wk73b','i-kNfje5jSDQ'].map(id=>({id:prefix+id,kind:'servico',code:null,name:id,active:true}))]
const op=(kind:'T'|'RI'|'R'|'P',hours:string|null='1',amount:string|null='50')=>({kind,hours,rate:'50',amount})
const row=(patch:Partial<CiliaServiceSource>={}):CiliaServiceSource=>({id:'qa',name:'CAPÔ',typeKind:'part',scope:'Impacto',removalKind:'Funilaria',netPrice:'300',supplyKind:'partner',rawFlags:{troca:true},operations:[op('T'),op('P','2','100')],...patch})
const suggest=(patch:Partial<CiliaServiceSource>={})=>suggestCiliaServices(row(patch),catalog,'left')
test('Cilia services preserve operation identity, exact values and partner part evidence',()=>{
 const p=suggest()
 assert.equal(p.canWrite,false);assert.equal(p.componentReview,true);assert.equal(p.source.supplyKind,'partner')
 assert.deepEqual(p.operations.map(o=>[o.sourceId,o.kind,o.amount,o.candidates[0]?.serviceId]),[['qa:op-1','T','50',prefix+'i-vmJ3Org23i'],['qa:op-2','P','100',prefix+'i-XDTMBmueos']])
 assert.ok(p.operations.every(o=>o.requiresOperatorReview&&o.state==='candidate'))
 assert.equal('quantity' in p.operations[0]!,false);assert.equal('dimensionId' in p.operations[0]!,false)
 const ri=suggest({operations:[op('RI')],rawFlags:{troca:false}})
 assert.equal(ri.componentReview,false);assert.equal(ri.operations[0]!.kind,'RI')
})
test('Cilia services distinguish blend, plastic repairs and structural work',()=>{
 const blend=suggest({name:'ABERTURA DE TINTA NA PORTA TRASEIRA ESQUERDA',operations:[op('P')]}).operations[0]!
 assert.equal(blend.candidates[0]!.serviceId,prefix+'i-XDTMBmueos')
 assert.ok(blend.issues.includes('PAINT_SCOPE_REVIEW'))
 const p=suggest({name:'PARACHOQUE TRASEIRO',operations:[op('R')]})
 assert.equal(p.operations[0]!.state,'review');assert.equal(p.operations[0]!.candidates.length,2)
 assert.ok(suggest({name:'LONGARINA DIANTEIRA ESQ',operations:[op('R')]}).operations[0]!.issues.includes('STRUCTURAL_METHOD_REVIEW'))
 assert.ok(suggest({name:'DOBRADIÇA DIR DO CAPÔ'}).operations[0]!.issues.includes('GROUP_SCOPE_REVIEW'))
})
test('Cilia services keep specialties and manual lines pending, including zero and missing hours',()=>{
 const electric=suggest({name:'FAROL DIREITO',removalKind:'Elétrica',operations:[op('T','0','0')]})
 assert.ok(electric.operations[0]!.issues.includes('SPECIALTY_METHOD_REVIEW'));assert.ok(electric.operations[0]!.issues.includes('ZERO_TIME_SCOPE_REVIEW'))
 const manual=suggest({name:'REM E INST CONJUNTO MOTRIZ',typeKind:'service',netPrice:'900',operations:[],rawFlags:{troca:false}})
 assert.equal(manual.operations[0]!.kind,'manual');assert.equal(manual.operations[0]!.amount,'900');assert.equal(manual.operations[0]!.candidates[0]!.serviceId,prefix+'i-RoaRcVLUCo');assert.equal(manual.operations[0]!.state,'review')
 assert.ok(suggest({operations:[op('T',null,null)]}).operations[0]!.issues.includes('AMOUNT_UNKNOWN'))
 assert.ok(suggest({scope:'Sob análise'}).operations[0]!.issues.includes('SCOPE_REVIEW'))
})
test('Cilia services never infer absent catalog identity or merge repeated operations',()=>{
 const p=suggestCiliaServices(row(),catalog.filter(c=>c.id!==prefix+'i-vmJ3Org23i'),'left')
 assert.ok(p.operations[0]!.issues.includes('SERVICE_CATALOG_UNAVAILABLE:montagem'));assert.equal(p.operations[0]!.candidates.length,0)
 const repeated=suggest({operations:[op('T'),op('T')]})
 assert.equal(repeated.operations.length,2);assert.notEqual(repeated.operations[0]!.sourceId,repeated.operations[1]!.sourceId)
 assert.equal(suggest({name:'PEÇA DESCONHECIDA'}).operations[0]!.state,'review')
})
test('PDF T/R&I suggests only exact generic titles, with explicit review and no inferred source specialty',()=>{
 assert.equal(CILIA_REMOVAL_SPECIALTY_RULE_COUNT,225)
 const pdf=(name:string,kind:'T'|'RI'='T')=>suggestCiliaServices(row({name,removalKind:null,typeKind:'unknown',operations:[op(kind,'0.8',null)]}),catalog,'unknown','pdf')
 const expected=[['CAPÔ',['i-vmJ3Org23i']],['FAROL DIREITO',['i-vmJ3Org23i','i-6FW6UIOr8H']],['VIDRO DA PORTA DIANT ESQ',['i-6v-u7Wk73b']],['FORRO DA TAMPA TRASEIRA',['i-vmJ3Org23i','i-kNfje5jSDQ']],['LONGARINA DIANT ESQ',['i-vmJ3Org23i','i-q8IL0mnuIJ']],['RADIADOR',['i-RoaRcVLUCo']]] as const
 for(const [title,ids] of expected)for(const kind of ['T','RI'] as const){
  const p=pdf(title,kind),operation=p.operations[0]!
  assert.equal(p.source.removalKind,null);assert.equal(p.canWrite,false);assert.equal(p.componentReview,false)
  assert.deepEqual(operation.candidates.map(c=>c.serviceId),ids.map(id=>prefix+id))
  assert.equal(operation.state,'review');assert.equal(operation.requiresOperatorReview,true);assert.equal(operation.amount,null)
  assert.ok(operation.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW));assert.ok(operation.issues.includes('REMOVAL_METHOD_REVIEW'))
 }
 assert.deepEqual(suggestCiliaRemovalSpecialty('FAROL DIREITO INTERNO'),[])
 assert.deepEqual(suggestCiliaRemovalSpecialty('PARACHOQUE (MODELO DESCONHECIDO)'),[])
 assert.deepEqual(pdf('ITEM SEM IDENTIDADE').operations[0]!.candidates,[])
 assert.ok(pdf('FAROL DIREITO').operations[0]!.issues.includes('STEERING_REVIEW'))
})
test('PDF hints do not override explicit specialty, XML or other operation kinds',()=>{
 const source=row({name:'FAROL DIREITO',removalKind:'Funilaria',operations:[op('T')]})
 const explicit=suggestCiliaServices(source,catalog,'left','pdf').operations[0]!
 assert.deepEqual(explicit.candidates,[{serviceId:prefix+'i-vmJ3Org23i'}]);assert.ok(!explicit.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW))
 for(const [format,removalKind] of [['xml',null],['pdf','Especialidade desconhecida']] as const){
  const o=suggestCiliaServices({...source,removalKind},catalog,'left',format).operations[0]!
  assert.deepEqual(o.candidates,[]);assert.ok(!o.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW))
 }
 const others=suggestCiliaServices({...source,removalKind:null,operations:[op('R'),op('P')]},catalog,'left','pdf')
 assert.ok(others.operations.every(o=>!o.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW)))
})
test('inferred specialties do not promote unavailable/duplicate services or manufacture a substitute',()=>{
 const source=row({name:'CAPÔ',removalKind:null,typeKind:'unknown',operations:[op('T')]})
 const id=prefix+'i-vmJ3Org23i',entry=catalog.find(c=>c.id===id)!
 for(const target of [catalog.filter(c=>c.id!==id),[...catalog,entry],catalog.map(c=>c.id===id?{...c,active:false}:c)]){
  const p=suggestCiliaServices(source,target,'left','pdf').operations[0]!
  assert.deepEqual(p.candidates,[]);assert.ok(p.issues.includes('SERVICE_CATALOG_UNAVAILABLE:montagem'))
  assert.ok(p.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW))
 }
})

test('v4 exact nomenclature expands PDF specialty hypotheses, never approval or XML fallback',()=>{
 for(const [name,keys] of [
  ['FAROL DIREITO (LED)',['montagem','eletrica']],
  ['NOVA PAINEL TRASEIRO',['montagem','funilaria']],
  ['FORRO DA PORTA TRASEIRA DIR',['montagem','tapecaria']],
  ['VIDRO DA TAMPA TRASEIRA (VIDRO DA TAMPA TRASEIRA)',['vidracaria']]
 ] as const){
  assert.deepEqual(suggestCiliaRemovalSpecialty(name),keys)
  const source=row({name,typeKind:'unknown',removalKind:null,operations:[op('RI','1',null)]})
  const pdf=suggestCiliaServices(source,catalog,'left','pdf').operations[0]!
  assert.ok(pdf.candidates.length>0);assert.equal(pdf.state,'review')
  assert.ok(pdf.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW));assert.ok(pdf.requiresOperatorReview)
  assert.equal(pdf.amount,null)
  const xml=suggestCiliaServices(source,catalog,'left','xml').operations[0]!
  assert.deepEqual(xml.candidates,[])
 }
 for(const title of ['FAROL DIREITO (PEÇA CANCELADA, SEM SUBSTITUIÇÃO, BPROAUTO)','ALINHAMENTO (JOBCAR)','FAROL DIREITO (XENON)'])
  assert.deepEqual(suggestCiliaRemovalSpecialty(title),[])
 // Existing kit specialty remains a hypothesis; the piece rule still blocks assignment.
 assert.deepEqual(suggestCiliaRemovalSpecialty('KIT SENSOR DE ESTACIONAMENTO'),['montagem','eletrica'])
})
