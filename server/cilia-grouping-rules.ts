// A grouping destination is NOT an OEM-part identity. Preserve the original
// V4 candidates and gaps; suggest an existing FUNIX piece for reviewing the
// scope of the three native services. Exact normalized names only.
import type {CiliaPreviewRow,CiliaSteering,CiliaGroupingSuggestion} from '../shared/cilia-preview.ts'
import {normalizeCiliaPieceTitle} from './cilia-piece-rules.ts'
export const CILIA_GROUPING_RULE_VERSION='cilia-scope-grouping-v2'
type CatalogPiece={id:string;kind:string;code:string|null;name:string;active:boolean}
type Rule=readonly [title:string,code:string,reason:string]
const bumper='O conjunto do para-choque é a peça de avaliação; confira a divisão e os acessórios no documento.'
const door='O elemento pertence à porta indicada; confira o escopo no dimensionamento da porta.'
const fender='O elemento está ligado ao para-lama indicado; confira a identidade e a intervenção.'
const liner='Revestimento da caixa de roda: avaliar no para-barro, sem presumir reparo da chapa estrutural.'
const deflector='Defletor inferior dianteiro existente, sem criar variante para a posição lateral.'
const rear='Elemento explicitamente ligado ao para-choque traseiro; conferir integração física antes de dimensionar.'
export const ciliaGroupingAliases:readonly Rule[]=[
 ['PARACHOQUE TRASEIRO (PRIMER | INFERIOR PRETO)','para_choque_traseiro',bumper],
 ['PARACHOQUE DIANT INFERIOR','para_choque_dianteiro',bumper],
 ['PARACHOQUE TRAS DIR','para_choque_traseiro',bumper],
 ['PARACHOQUE TRAS ESQ','para_choque_traseiro',bumper],
 ['ABSORVEDOR DO PARACHOQUE DIANT','para_choque_dianteiro',bumper],
 ['MOLDURA CENTRAL DO PARACHOQUE DIANT INFERIOR (PRETO)','para_choque_dianteiro',bumper],
 ['GRADE DIR DO PARACHOQUE DIANT (PRETO SATIN, SEM FAROL DE MILHA)','para_choque_dianteiro',bumper],
 ['GRADE DO PARACHOQUE DIANT (PRETO SATIN)','para_choque_dianteiro',bumper],
 ['GRADE DIR DO PARACHOQUE DIANT','para_choque_dianteiro',bumper],
 ['GRADE ESQ DO PARACHOQUE DIANT','para_choque_dianteiro',bumper],
 ['GRADE INF DO PARACHOQUE DIANTEIRO','para_choque_dianteiro',bumper],
 ['FRISO DIR DO PARACHOQUE DIANT','para_choque_dianteiro',bumper],
 ['FRISO ESQ DO PARACHOQUE DIANT','para_choque_dianteiro',bumper],
 ['LANTERNA ESQ DO PARACHOQUE TRAS','para_choque_traseiro',rear],
 ['LENTE DA LANTERNA DIR DO PARACHOQUE TRAS','para_choque_traseiro',rear],
 ['DEFLETOR INF DO PARACHOQUE DIANT','defletor_inferior_dianteiro',deflector],
 ['DEFLETOR INF DIR DO PARACHOQUE DIANT','defletor_inferior_dianteiro',deflector],
 ['DEFLETOR INF ESQ DO PARACHOQUE DIANT','defletor_inferior_dianteiro',deflector],
 ['REVESTIMENTO DA CAIXA DE RODA TRAS DIR','para_barro_traseiro__passageiro',liner],
 ['REVESTIMENTO DA CAIXA DE RODA TRAS ESQ','para_barro_traseiro__motorista',liner],
 ['TRAVESSA SUP DO PAINEL DIANT','painel_dianteiro','Travessa superior do painel: avaliar sua relação com o painel dianteiro, sem presumir troca integral.'],
 ['TRAVESSA INF DO RADIADOR','travessa_do_radiador','Usar a travessa do radiador existente como referência; conferir posição e extensão.'],
 ['COBERTURA DO PAINEL TRAS','painel_traseiro','Cobertura do painel traseiro: agrupar na peça referenciada, sem inferir dano estrutural.'],
 ['LATERAL EXTERNA DIR CAÇAMBA (COM FURO PARA SANTO ANTÔNIO)','lateral_traseira__passageiro','Representação regional da lateral de caçamba no catálogo FUNIX, não equivalência física integral.'],
 // Explicit location in older documents; these are scope destinations,
 // not claims of identical material or part number.
 ['CALOTA DA RODA TRAS ESQ ARO 14','roda_traseira__motorista','Calota da roda traseira esquerda: revisar o serviço no conjunto da roda, sem presumir reparo da roda.'],
 ['FAIXA DA COLUNA DA PORTA TRAS ESQ','porta_traseira__motorista',door],
 ['FORRO DA PORTA TRASEIRA ESQ (COM VIDRO ELETRICO)','interno_porta_traseira__motorista','Forro explicitamente ligado à parte interna da porta traseira esquerda; conferir extensão.'],
 ['LATERAL EXTERNA ESQ - CORTE PARCIAL COLUNA C (COM FURO)','lateral_traseira__motorista','Lateral externa com corte parcial explicitado; conferir extensão e método, não presumir troca integral.'],
 ['VIDRO FIXO LATERAL TRAS DIR','lateral_traseira__passageiro','Vidro fixo da lateral traseira direita: destino regional de avaliação, não vidro de porta nem reparo de chapa presumido.'],
 // Lateral para-lama attachments and explicitly identified door elements.
 ['LANTERNA DO PARALAMA DIANT DIR','para_lama_dianteiro__passageiro',fender],
 ['LANTERNA DO PARALAMA DIANT ESQ','para_lama_dianteiro__motorista',fender],
 ['EMBLEMA RANGER DO PARALAMA DIANT DIR','para_lama_dianteiro__passageiro',fender],
 ['MOLDURA LD PARALAMA','para_lama_dianteiro__passageiro',fender],
 ['MOLDURA DA SOLEIRA ESQ (CROMO | PRETO)','soleira__motorista','Moldura da soleira indicada; avaliar no conjunto da soleira, sem presumir dano estrutural.'],
 ['FAIXA DA COLUNA ANT DA PORTA TRAS ESQ','porta_traseira__motorista',door],
 ['FAIXA DA COLUNA DA PORTA DIANT ESQ','porta_dianteira__motorista',door],
 ['FAIXA DA COLUNA POST DA PORTA TRAS ESQ','porta_traseira__motorista',door],
 ['FAIXA SUP DA PORTA DIANT ESQ','porta_dianteira__motorista',door],
 ['FAIXA SUP DA PORTA TRAS ESQ','porta_traseira__motorista',door],
]
type ContextRule={titles:readonly string[];parents:readonly string[];reason:string}
export const ciliaGroupingContextRules:readonly ContextRule[]=[
 {titles:['GUARNIÇÃO DA TAMPA TRAS','DOBRADIÇA DIR DA TAMPA TRAS','DOBRADIÇA ESQ DA TAMPA TRAS','EMBLEMA 1.8 DA TAMPA TRAS','EMBLEMA SAVEIRO DA TAMPA TRAS','MOTOR DO LIMPADOR TRAS','MOTOR DO LIMPADOR TRAS (OPÇÃO 93289872)'],parents:['tampa_porta_malas','porta_carga_traseira'],reason:'Há uma única identidade direta de tampa/porta traseira na mesma área de impacto. Conferir a ligação do componente à peça.'},
 {titles:['EMBLEMA MODELO DO PARALAMA DIANT'],parents:['para_lama_dianteiro__motorista','para_lama_dianteiro__passageiro'],reason:'O documento contém um único lado de para-lama diretamente identificado na mesma área. Confirme a localização do emblema.'}
]
const aliases=new Map<string,{code:string;reason:string}>()
for(const [title,code,reason] of ciliaGroupingAliases){
 const k=normalizeCiliaPieceTitle(title),old=aliases.get(k)
 if(old&&(old.code!==code||old.reason!==reason))throw new Error('CILIA_GROUPING_ALIAS_CONFLICT')
 aliases.set(k,{code,reason})
}
const contexts=new Map<string,ContextRule>()
for(const rule of ciliaGroupingContextRules)for(const title of rule.titles){
 const k=normalizeCiliaPieceTitle(title)
 if(aliases.has(k)||contexts.has(k))throw new Error('CILIA_GROUPING_ALIAS_CONFLICT')
 contexts.set(k,rule)
}
const impact=(scope:string|null)=>scope?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()==='IMPACTO'
const prohibited=(row:CiliaPreviewRow)=>!impact(row.scope)||[...row.piece.issues,...row.issues].some(i=>['SOURCE_CANCELLED_PART_REVIEW','SOURCE_MULTI_PIECE_REVIEW','SOURCE_SERVICE_NOT_PART_REVIEW','REVISION_MARKER_REVIEW'].includes(i))||!!row.revisionMarker||!row.operations.some(o=>o.kind!=='manual')
function resolve(code:string,catalog:readonly CatalogPiece[],steering:CiliaSteering){
 if(/__(motorista|passageiro)$/.test(code)&&steering!=='left')return null
 const matches=catalog.filter(c=>c.kind==='peca'&&c.code===code)
 if(matches.length!==1||!matches[0]!.active||!matches[0]!.name.trim()||!matches[0]!.id.trim())return null
 return matches[0]!
}
/** Context may suggest a parent only from a direct unique candidate in the
 * same impact area; never infer side globally, chain suggestions, or change
 * any identity/coverage/financial data. */
export function suggestCiliaGrouping(rows:readonly CiliaPreviewRow[],catalog:readonly CatalogPiece[],steering:CiliaSteering):CiliaPreviewRow[]{
 return rows.map(row=>{
  if(prohibited(row)||row.piece.state==='candidate'&&row.piece.candidates.length===1)return row
  const title=normalizeCiliaPieceTitle(row.name),alias=aliases.get(title),context=contexts.get(title)
  let code:string|undefined,reason:string|undefined,anchor:CiliaPreviewRow|undefined
  if(alias){code=alias.code;reason=alias.reason}
  else if(context){
   if(row.area===null)return row // unknown area, including XML without areas
   const matches=rows.filter(other=>other.id!==row.id&&!prohibited(other)&&other.area===row.area&&other.piece.state==='candidate'&&other.piece.candidates.length===1&&context.parents.includes(other.piece.candidates[0]!.code))
   if(new Set(matches.map(other=>other.piece.candidates[0]!.code)).size!==1)return row
   anchor=matches[0];code=anchor!.piece.candidates[0]!.code;reason=context.reason
  }
  if(!code||!reason)return row
  const piece=resolve(code,catalog,steering)
  if(!piece)return row
  const grouping:CiliaGroupingSuggestion={pieceId:piece.id,code,name:piece.name,reason,version:CILIA_GROUPING_RULE_VERSION,kind:anchor?'context':'alias',...(anchor?{anchorRowId:anchor.id}:{})}
  return {...row,grouping}
 })
}
