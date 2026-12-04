import test from 'node:test'
import assert from 'node:assert/strict'
import {ciliaV4Aliases,ciliaV4Gaps} from '../cilia-curation-v4.ts'
import {CILIA_PIECE_RULE_COUNT,normalizeCiliaPieceTitle,suggestCiliaPiece} from '../cilia-piece-rules.ts'
const entry=(code:string,active=true,id=code)=>({id,code,kind:'peca',name:code,active})
const catalog=['capo','para_lama_dianteiro__motorista','para_lama_dianteiro__passageiro','para_barro_dianteiro__passageiro','para_choque_dianteiro','spoiler_dianteiro','moldura_farol_milha__passageiro','farol__passageiro','longarina_dianteira__motorista','veiculo_completo'].map(c=>entry(c))

test('Cilia piece rules: versioned seed and exact controlled normalization',()=>{
 assert.equal(CILIA_PIECE_RULE_COUNT,228)
 assert.equal(normalizeCiliaPieceTitle('  Para-lama DIANT. DIR '),'PARALAMA DIANTEIRO. DIREITO')
 const p=suggestCiliaPiece('para-lama dianteiro direita',catalog,'left')
 assert.equal(p.state,'candidate')
 assert.deepEqual(p.candidates,[{code:'para_lama_dianteiro__passageiro',pieceId:'para_lama_dianteiro__passageiro'}])
 assert.equal(p.canWrite,false)
 assert.equal(p.requiresOperatorReview,true)
 assert.equal(suggestCiliaPiece('capo',catalog).state,'candidate')
 assert.equal(suggestCiliaPiece('parabarro diant dir',catalog,'left').candidates[0]!.code,'para_barro_dianteiro__passageiro')
})
test('homologation additions distinguish direct, group and ambiguous scope without fuzzy matching',()=>{
 const extended=[...catalog,...['porta_traseira__motorista','para_barro_traseiro__motorista','caixa_roda_traseira__motorista','farol_milha__passageiro'].map(c=>entry(c))]
 assert.equal(suggestCiliaPiece('Para-choque dianteiro',extended).candidates[0]?.code,'para_choque_dianteiro')
 assert.equal(suggestCiliaPiece('GUIA ESQ DO PARACHOQUE DIANT',extended).classification,'G')
 assert.equal(suggestCiliaPiece('GUIA ESQ DO PARACHOQUE DIANT',extended).state,'review')
 assert.equal(suggestCiliaPiece('REM/INST COMPONENTES DA PORTA TRAS ESQ',extended,'left').classification,'G')
 assert.equal(suggestCiliaPiece('REVESTIMENTO DA CAIXA DE RODA TRAS ESQ',extended,'left').candidates.length,2)
 assert.equal(suggestCiliaPiece('REVESTIMENTO DA CAIXA DE RODA TRAS ESQ',extended,'unknown').candidates.length,0)
 assert.equal(suggestCiliaPiece('FAROL DE MILHA DIR (LED)',extended,'left').candidates[0]?.code,'farol_milha__passageiro')
 assert.equal(suggestCiliaPiece('FAROL DE MILHA DIR (MODELO DIFERENTE)',extended,'left').state,'unmapped')
})
test('Cilia piece rules: do not infer side or erase qualifiers',()=>{
 for(const steering of ['unknown','right'] as const){
  const p=suggestCiliaPiece('FAROL DIREITO',catalog,steering)
  assert.equal(p.state,'review');assert.equal(p.candidates.length,0);assert.ok(p.issues.includes('STEERING_REVIEW'))
 }
 assert.equal(suggestCiliaPiece('MOLDURA DO FAROL DE MILHA DIR',catalog,'left').candidates[0]!.code,'moldura_farol_milha__passageiro')
 assert.equal(suggestCiliaPiece('FAROL DIREITO INTERNO',catalog,'left').state,'unmapped')
 assert.equal(suggestCiliaPiece('PARALAMA DIANT',catalog,'left').state,'unmapped')
 assert.equal(suggestCiliaPiece('ANTES CAPÔ',catalog,'left').state,'unmapped')
})
test('Cilia piece rules: group and ambiguous identities never become direct mappings',()=>{
 const p=suggestCiliaPiece('DOBRADIÇA DIR DO CAPÔ',catalog,'left')
 assert.equal(p.classification,'G');assert.equal(p.state,'review');assert.ok(p.issues.includes('GROUP_SCOPE_REVIEW'))
 const a=suggestCiliaPiece('PARACHOQUE DIANT INFERIOR',catalog,'left')
 assert.equal(a.classification,'R');assert.equal(a.candidates.length,2);assert.equal(a.state,'review')
 assert.equal(suggestCiliaPiece('RADIADOR',catalog,'left').state,'review')
 assert.equal(suggestCiliaPiece('REM E INST CONJUNTO MOTRIZ',catalog,'left').state,'review')
 assert.equal(suggestCiliaPiece('LONGARINA DIANTEIRA ESQ',catalog,'left').requiresOperatorReview,true)
})
test('Cilia piece rules: only unique usable native piece codes, never name matching or new records',()=>{
 assert.deepEqual(suggestCiliaPiece('CAPÔ',[]).issues,['CATALOG_CODE_MISSING:capo'])
 assert.deepEqual(suggestCiliaPiece('CAPÔ',[entry('capo',false)]).issues,['CATALOG_CODE_UNUSABLE:capo'])
 assert.deepEqual(suggestCiliaPiece('CAPÔ',[entry('capo'),entry('capo',false,'other')]).issues,['CATALOG_CODE_AMBIGUOUS:capo'])
 assert.equal(suggestCiliaPiece('CAPÔ',[{...entry('capo'),kind:'servico'}]).candidates.length,0)
 assert.equal(suggestCiliaPiece('CAPÔ',[{...entry('not-capo'),name:'Capô'}]).candidates.length,0)
 const before=JSON.stringify(catalog);suggestCiliaPiece('CAPÔ',Object.freeze(catalog));assert.equal(JSON.stringify(catalog),before)
})


test('v3 exact aliases retain material/variant uncertainty and do not assign missing FUNIX catalog pieces',()=>{
 const extended=[...catalog,...['luz_placa','caixa_de_ar__passageiro','para_choque_traseiro','spoiler_traseiro','porta_carga_traseira','tampa_porta_malas','coluna_generica__motorista'].map(c=>entry(c))]
 assert.equal(suggestCiliaPiece('PARALAMA DIREITO',extended,'left').state,'review')
 assert.equal(suggestCiliaPiece('PARALAMA DIREITO',extended,'unknown').candidates.length,0)
 assert.equal(suggestCiliaPiece('LANTERNA DA PLACA TRAS',extended,'left').candidates[0]?.code,'luz_placa')
 assert.equal(suggestCiliaPiece('CAIXA DE AR DIR',extended,'left').candidates[0]?.code,'caixa_de_ar__passageiro')
 const variant=suggestCiliaPiece('PARACHOQUE TRASEIRO (PRIMER | INFERIOR PRETO)',extended,'left')
 assert.equal(variant.state,'review');assert.equal(variant.candidates.length,2)
 assert.equal(suggestCiliaPiece('PARACHOQUE TRASEIRO (PRIMER | INFERIOR AZUL)',extended,'left').state,'unmapped')
 assert.equal(suggestCiliaPiece('TAMPA TRAS FIBRA',extended,'left').candidates.length,2)
 assert.equal(suggestCiliaPiece('COLUNA DO MOTORISTA ESQ',extended,'left').classification,'R')
 for(const title of ['RADIADOR','CAPOTA FUNERAL EM FIBRA','AMORTECEDOR DIANTEIRO LD','EMBLEMA VEÍCULO'])assert.equal(suggestCiliaPiece(title,extended,'left').candidates.length,0)
})

test('v4 aliases are exact, preserve review and only select existing codes for the verified side',()=>{
 const codes=[...new Set(ciliaV4Aliases.flatMap(([, ,list])=>list.split(',')))]
 const native=codes.map(c=>entry(c))
 for(const [title,classification,list] of ciliaV4Aliases){
  const p=suggestCiliaPiece(title,native,'left')
  assert.equal(p.classification,classification,title)
  assert.deepEqual(p.candidates.map(c=>c.code),list.split(','),title)
  assert.equal(p.canWrite,false);assert.equal(p.requiresOperatorReview,true)
  if(classification!=='D')assert.equal(p.state,'review',title)
  for(const steering of ['unknown','right'] as const){
   const unsure=suggestCiliaPiece(title,native,steering)
   assert.ok(unsure.candidates.every(c=>!/__motorista$|__passageiro$/.test(c.code)),title)
  }
 }
 assert.equal(suggestCiliaPiece('FAROL DIREITO (XENON)',native,'left').state,'unmapped')
 for(const title of ['NOVA PAINEL TRASEIRO','EDITADA GUIA ESQ DO PARACHOQUE DIANT']){
  const p=suggestCiliaPiece(title,native,'left')
  assert.ok(p.issues.includes('REVISION_MARKER_REVIEW'));assert.equal(p.state,'review')
 }
})
test('v4 known gaps remain explicit without inventing catalog identities',()=>{
 for(const [title,issue] of ciliaV4Gaps){
  const p=suggestCiliaPiece(title,[],'left')
  assert.ok(p.issues.includes(issue),title);assert.equal(p.candidates.length,0)
  assert.equal(p.canWrite,false);assert.equal(p.requiresOperatorReview,true)
 }
 const extended=[...catalog,entry('farol__passageiro')]
 assert.deepEqual(suggestCiliaPiece('FAROL DIREITO (PEÇA CANCELADA, SEM SUBSTITUIÇÃO, BPROAUTO)',extended,'left').candidates,[])
 assert.deepEqual(suggestCiliaPiece('ALINHAMENTO (JOBCAR)',catalog,'left').candidates,[])
 assert.deepEqual(suggestCiliaPiece('KIT SENSOR DE ESTACIONAMENTO',catalog,'left').issues,['SOURCE_MULTI_PIECE_REVIEW'])
 assert.deepEqual(suggestCiliaPiece('ITEM INÉDITO',catalog,'left').issues,['UNKNOWN_TITLE'])
})
