const projectProd=function projectProd(x,req,executionId,reads,writes){
 const b=x.body,d=b?.data,op=req.operation,write=Object.prototype.hasOwnProperty.call(writes,op);
 const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
 const status=Number.isInteger(x.statusCode)?x.statusCode:null;
 const receipt={operation:op,httpStatus:status,ok:status===200&&b?.ok===true&&b.operation===op&&uuid(b.requestId),requestId:uuid(b?.requestId)?b.requestId:uuid(b?.error?.requestId)?b.error.requestId:null};
 const ids=new Set("id atendimentoId experienceId recordId budgetVersionId lineId pieceId diagnosisId serviceId dimensionId scenarioId selectedId resourceId sourceId materialId".split(" "));
 const nums=new Set("revision scenarioRevision atendimentoRevision compositionRevision sequence experienceRevision movementRevision intensity quantity minimum unitCost balance reorder amountCents balanceCents priority dailyEnergy energy manualPrice plannedEnergy total returned nextOffset effectiveDays componentSubtotal serviceSubtotal totalCents opening realized projected receivable payable".split(" "));
 const flags=new Set("cancelled blocked present requiresClassification enabled active released canEmit awaitingStart replayed persisted requiresIdempotencyKey".split(" "));
 const dates=new Set("dueDate competenceDate scheduledEntry deliveryDate arrivalDate enteredAt departedAt start end actualStart actualEnd commercialClosedAt observedAt happenedAt originalArrivalAt presenceConfirmedAt entryRecordedAt from to month".split(" "));
 const enums=new Set("stage phase status kind type origin custody unit expectedPaymentMethod category action mode phaseProjected".split(" "));
 const safeEnums=new Set("read write pending paid overdue open closed scheduled waiting ready blocked in-progress not-started done approved cancelled canceled identified requested ordered received resolved payable receivable cash pix credit debit boleto transfer card material component service planned actual active inactive draft issued accepted rejected new lead warm hot".split(" "));
 const trees=new Set("items vehicles plans resources sources scenarios components services pricing settings calculation snapshot composition record experience budgets history payerHistory events movements forecast scheduled pendingCents executionDeadline contracts operations allowedByInterface vehicle candidates otherCandidates presentOnlyInSystem authorizedWithoutOrder".split(" "));
 let truncated=false;
 const safeScalar=(k,v)=>{
  if(k==='plate')return typeof v==='string'&&/^[A-Z0-9 -]{7,12}$/i.test(v)&&/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(v.toUpperCase().replace(/[ -]/g,''))?v.toUpperCase().replace(/[ -]/g,''):undefined;
  if(['model','brand','vehicle'].includes(k))return typeof v==='string'&&v.length<=120&&/^[\p{L}\p{N} .()/-]+$/u.test(v)?v:undefined;
  if(k==='displayNumber')return typeof v==='string'&&/^AT[0-9]{6,12}$/.test(v)?v:undefined;
  if(k==='workOrderNumber')return typeof v==='string'&&/^OS-(?:P-)?[0-9]{1,12}$/.test(v)?v:undefined;
  if(k==='stage')return ['novo-lead','aguardando-dados','em-negociacao','morno','frio','rejeitados'].includes(v)?v:undefined;
  if(k==='phase')return ['scheduled','entry-inspection','disassembly','bodywork','preparation','paint','technical-services','detailing','cleaning','exit-inspection','finished','departed'].includes(v)?v:undefined;
  if(k==='state')return ['negotiating','consented','authorized','rejected','executed','cancelled'].includes(v)?v:undefined;
  if(k==='status'&&op==='oficina.conciliar_patio')return ['duplicado','sem-atendimento','atendimento-encerrado','sem-experiencia','presente','saida-registrada','entrada-pendente'].includes(v)?v:undefined;
  if(k==='nextAction')return ['conferir-vinculos','cadastrar-atendimento','revisar-comercialmente','conferir-orcamento-e-experiencia','conferir-os','verificar-movimentacao','confirmar-presenca-e-entrada'].includes(v)?v:undefined;
  if(k==='workOrderStatus')return ['current','superseded','review-required'].includes(v)?v:undefined;
  if(v===null)return (ids.has(k)||nums.has(k)||flags.has(k)||dates.has(k)||enums.has(k))?null:undefined;
  if(ids.has(k)){if(uuid(v))return v;if(k==="sourceId"&&typeof v==="string"&&/^\["[a-f0-9-]{36}","[a-f0-9-]{36}",[0-9]{1,6}\]$/.test(v))return v;return undefined;}
  if(nums.has(k))return typeof v==="number"&&Number.isFinite(v)?v:typeof v==="string"&&/^-?\d{1,24}(?:\.\d{1,6})?$/.test(v)?v:undefined;
  if(flags.has(k))return typeof v==="boolean"?v:undefined;
  if(dates.has(k))return typeof v==="string"&&/^\d{4}-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?)?$/.test(v)?v:undefined;
  if(enums.has(k))return safeEnums.has(v)?v:undefined;
 };
 const project=(v,depth=0)=>{
  if(depth>8){truncated=true;return null;}
  if(Array.isArray(v)){const cap=op==="catalogo.consultar"?200:100;if(v.length>cap)truncated=true;return v.slice(0,cap).map(z=>typeof z==="string"?(uuid(z)?z:null):project(z,depth+1));}
  if(!v||typeof v!=="object")return null;
  const out={};
  for(const [k,z] of Object.entries(v)){
   if(trees.has(k)&&z&&typeof z==="object")out[k]=project(z,depth+1);
   else {const y=safeScalar(k,z);if(y!==undefined)out[k]=y;}
  }
  return out;
 };
 let data=null;
 if(receipt.ok){
  if(write){
   receipt.ok=b.persisted===true&&uuid(b.mutationRequestId)&&uuid(b.id)&&typeof b.replayed==="boolean";
   receipt.persisted=b.persisted===true;receipt.replayed=b.replayed===true;
   receipt.mutationRequestId=uuid(b.mutationRequestId)?b.mutationRequestId:null;
   receipt.recordId=uuid(b.id)?b.id:null;
  }else if(op==="operacoes.listar"&&Array.isArray(d?.contracts)){
   const contracts=d.contracts.filter(c=>Object.prototype.hasOwnProperty.call(reads,c.name)||Object.prototype.hasOwnProperty.call(writes,c.name)).map(c=>({name:c.name,mode:c.mode==="write"?"write":"read",requiresIdempotencyKey:c.requiresIdempotencyKey===true}));
   data={count:contracts.length,contracts};
  }else if(d&&typeof d==="object"){
   data=project(d);
   if(op==="oficina.patio"&&Array.isArray(d.vehicles))data.summary={total:d.vehicles.length,present:d.vehicles.filter(v=>!!v.enteredAt&&!v.departedAt).length,blocked:d.vehicles.filter(v=>!!v.enteredAt&&!v.departedAt&&v.blocked).length};
  }else receipt.ok=false;
 }else if(typeof b?.error?.code==="string"&&/^[A-Z][A-Z0-9_]{1,79}$/.test(b.error.code))receipt.errorCode=b.error.code;
 // Only aggregate/structured projected values are retained; never inputs, raw payload or free text.
 const packed=JSON.stringify({...receipt,data,truncated});
 if(packed.length>45000)throw Error("Projeção excede limite; concilie pelo ERP antes de repetir uma escrita.");
 return [{json:{execution_id:String(executionId),environment:FUNIX_OPERATOR_CONFIG.environment,evidence:packed}}];
};
const x=$input.first().json,req=$('Validar chamada interna').first().json.payload, op=req.operation;
if(req.responseEncryption){
 const b=x.body,e=b?.encrypted,status=x.statusCode;
 const shape=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
 const match=(v,re)=>typeof v==='string'&&re.test(v);
 const id=match(b?.requestId,/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)?b.requestId:null;
 const valid=Number.isInteger(status)&&status>=200&&status<=599&&shape(b,['ok','requestId','operation','encrypted'])&&
   b.ok===(status===200)&&b.operation===op&&id!==null&&shape(e,['version','algorithm','nonce','keyId','wrappedKey','iv','tag','ciphertext'])&&
   e.version==='funix-ai-response-v1'&&e.algorithm==='RSA-OAEP-256+A256GCM'&&e.nonce===req.responseEncryption.nonce&&
   match(e.keyId,/^[A-Za-z0-9_-]{43}$/)&&match(e.wrappedKey,/^[A-Za-z0-9_-]{342}$/)&&match(e.iv,/^[A-Za-z0-9_-]{16}$/)&&
   match(e.tag,/^[A-Za-z0-9_-]{22}$/)&&typeof e.ciphertext==='string'&&e.ciphertext.length<=158000&&match(e.ciphertext,/^[A-Za-z0-9_-]+$/);
 const technical={operation:op,httpStatus:status,requestId:id,ok:valid&&b.ok,encrypted:Boolean(valid)};
 if(!valid)technical.errorCode='ENCRYPTED_RESULT_UNAVAILABLE';
 return [{json:{execution_id:String($execution.id),environment:FUNIX_OPERATOR_CONFIG.environment,evidence:JSON.stringify(technical),
   ...(valid?{expiresAt:new Date(Date.now()+5*60*1000).toISOString(),payload:JSON.stringify({httpStatus:status,...b})}:{})}}];
}
const reads={"operacoes.listar":[],"funil.listar":["q","stage","offset","limit"],"atendimento.buscar":["q"],"atendimento.consultar":["id"],"composicao.consultar":["atendimentoId","scenarioId"],"orcamento.listar":["atendimentoId"],"orcamento.consultar":["atendimentoId","id"],"orcamento.previa":["atendimentoId","scenarioId","negotiation"],"recomendacoes.consultar":["diagnosisId","intensity"],"experiencia.consultar":["atendimentoId"],"experiencia.listar":["q","from","to","origin","status","offset"],"experiencia.detalhar":["id"],"diario.consultar":["atendimentoId","source","relatedId","offset"],"oficina.patio":[],"oficina.veiculo":["experienceId"],"oficina.historico":["experienceId"],"oficina.planejamento":["start","days"],"oficina.planejamento.historico":["sourceId"],"financeiro.consultar":[],"titulo.consultar":["id"],"financeiro.titulos.listar":["kind","status","experienceId","q","offset"],"financeiro.caixa.consultar":["month"],"financeiro.experiencia.consultar":["atendimentoId"],"compras.listar":["experienceId","budgetVersionId","status","offset"],"compras.historico":["experienceId","budgetVersionId","lineId","offset"],"estoque.materiais.listar":["q","kind","reorder","offset"],"estoque.movimentacoes.listar":["materialId","type","from","to","offset"],"tarefas.listar":["q","status","owner","atendimentoId","sort","offset"],"tarefas.consultar":["id"],"catalogo.consultar":[],"oficina.conciliar_patio":["plates"]},writes={"atendimento.editar":["id","revision","fields","appendNote"],"peca.adicionar":["atendimentoId","scenarioId","scenarioRevision","pieceCodes"],"diagnostico.editar":["atendimentoId","scenarioId","scenarioRevision","id","revision","fields"],"servico.adicionar":["atendimentoId","scenarioId","scenarioRevision","id","revision","fields"],"componente.adicionar":["atendimentoId","scenarioId","scenarioRevision","fields"],"diario.adicionar":["atendimentoId","source","relatedId","kind","body"],"experiencia.reagendar":["atendimentoId","scheduledEntry","expectedAtendimentoRevision","expectedExperienceRevision"],"oficina.impedir":["experienceId","revision","note"],"oficina.qualidade.registrar":["experienceId","revision","note"],"oficina.solicitar_comercial":["experienceId","revision","description"],"oficina.previsao.alterar":["experienceId","revision","deliveryDate","expectedDate"],"oficina.planejamento.programar":["sourceId","resourceId","start","end","priority","revision","predecessor"],"financeiro.titulo.criar":["kind","counterparty","description","amountCents","dueDate","competenceDate","category","expectedPaymentMethod","experienceId"],"compras.solicitar":["experienceId","budgetVersionId","lineId","revision","origin"],"compras.previsao.alterar":["experienceId","budgetVersionId","lineId","revision","arrivalDate"],"compras.anotar":["experienceId","budgetVersionId","lineId","revision","note"],"estoque.material.criar":["fields"],"estoque.material.editar":["id","revision","fields"],"tarefas.criar":["fields","atendimentoId"],"tarefas.editar":["id","revision","fields","atendimentoId"]},batchWrites=["atendimento.editar","peca.adicionar","diagnostico.editar","servico.adicionar","componente.adicionar","diario.adicionar","experiencia.reagendar","oficina.impedir","oficina.qualidade.registrar","oficina.solicitar_comercial","oficina.previsao.alterar","oficina.planejamento.programar","financeiro.titulo.criar","compras.solicitar","compras.previsao.alterar","compras.anotar","estoque.material.criar","estoque.material.editar","tarefas.criar","tarefas.editar","patio.atendimento.criar","orcamento.emitir","orcamento.registrar_consentimento","experiencia.criar","experiencia.registrar_entrada","os.autorizar_tecnicamente"];
const out=projectProd(x,req,$execution.id,reads,writes);
if(FUNIX_OPERATOR_CONFIG.environment==='HML')batchWrites.push(...Object.keys(FUNIX_OPERATOR_CONFIG.commercial.batch));
else if(FUNIX_OPERATOR_CONFIG.protectedResults){
 batchWrites.push(...FUNIX_OPERATOR_CONFIG.commercial.registryWrites);
 if(FUNIX_OPERATOR_CONFIG.productionCommercialEnabled)batchWrites.push(...FUNIX_OPERATOR_CONFIG.commercial.productionCommercialBatchWrites);
 if(FUNIX_OPERATOR_CONFIG.productionReceiptsEnabled)batchWrites.push(...FUNIX_OPERATOR_CONFIG.commercial.productionReceiptBatchWrites);
}
const receipt=JSON.parse(out[0].json.evidence),data=x.body?.data;
if(op==='operacoes.listar'&&receipt.ok&&FUNIX_OPERATOR_CONFIG.protectedResults&&Array.isArray(receipt.data?.contracts)){
 const allowed=FUNIX_OPERATOR_CONFIG.commercial.reads;
 const extra=data.contracts.filter(c=>Object.hasOwn(allowed,c.name)&&!receipt.data.contracts.some(known=>known.name===c.name));
 for(const c of extra)receipt.data.contracts.push({name:c.name,mode:'read',requiresIdempotencyKey:false});
 receipt.data.count=receipt.data.contracts.length;
}
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const state=(v,allowed)=>allowed.includes(v)?v:null;
const actionId=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(v)?v:null;
const errorCode=v=>typeof v==='string'&&/^[A-Z][A-Z0-9_]{1,79}$/.test(v)?v:null;
if(op.startsWith('lote.')){
 receipt.ok=x.statusCode===200&&x.body?.ok===true&&uuid(x.body.requestId)&&uuid(data?.id)&&data.id===req.arguments.id&&hash(data.digest);
 receipt.data=receipt.ok?{id:data.id,digest:data.digest,state:state(data.state,['draft','queued','complete','blocked']),
  total:count(data.total),nextOffset:count(data.nextOffset),
  counts:Object.fromEntries(['pending','applied','failed','skipped'].map(k=>[k,count(data.counts?.[k])])),
  actions:Array.isArray(data.actions)?data.actions.slice(0,25).map(a=>({id:actionId(a.id),group:actionId(a.group),
   operation:batchWrites.includes(a.operation)?a.operation:null,state:state(a.state,['pending','applied','failed','skipped']),
   recordId:uuid(a.recordId)?a.recordId:null,mutationRequestId:uuid(a.mutationRequestId)?a.mutationRequestId:null,errorCode:errorCode(a.errorCode)})):[]}:null;
} else if(op==='operacoes.listar'&&receipt.ok&&data?.batch?.path==='/api/integrations/ai-tools/v1/lotes'){
 receipt.data.batch={path:data.batch.path,operations:['lote.preparar','lote.confirmar','lote.consultar'].filter(op=>data.batch.operations?.includes(op)),
 writes:batchWrites.filter(op=>data.batch.writes?.includes(op)),
 contracts:batchWrites.filter(op=>data.batch.writes?.includes(op)&&Object.hasOwn(FUNIX_OPERATOR_CONFIG.commercial.batch,op))
  .map(name=>({name,arguments:FUNIX_OPERATOR_CONFIG.commercial.batch[name]}))};
}
// Keep the result in memory for an authenticated consumer. Only the operational receipt is mapped to the table.
if(op==='operacoes.listar'&&receipt.ok&&data?.documents?.path==='/api/integrations/ai-tools/v1/documentos')
 receipt.data.documents={path:data.documents.path,operations:['documentos.entrega'].filter(op=>data.documents.operations?.includes(op))};
const details=receipt.data;
if(JSON.stringify(details)?.length>45000)throw Error('Resultado grande. Consulte uma página menor.');
const technical={...receipt};
delete technical.data;
if(op.startsWith('lote.'))technical.batch=details;
if(op==='documentos.entrega'){
 technical.ok=x.statusCode===200&&x.body?.ok===true&&uuid(x.body.requestId)&&
  typeof data?.path==='string'&&/^\/api\/documentos\/entrega#[A-Za-z0-9_-]{43}$/.test(data.path)&&
  Number.isSafeInteger(data.count)&&data.count>=1&&data.count<=20&&data.expiresInSeconds===900;
 if(technical.ok){
  delete technical.errorCode;
  technical.delivery={url:FUNIX_OPERATOR_CONFIG.base.split('/api/')[0]+data.path,count:data.count,expiresInSeconds:data.expiresInSeconds};
 }
}
return [{json:{execution_id:String($execution.id),environment:FUNIX_OPERATOR_CONFIG.environment,
 evidence:JSON.stringify(technical),result:details}}];
