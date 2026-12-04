if(!['manual','test'].includes($execution.mode)||$input.first().json.formMode!=='mcp')throw Error('Modo de execução não autorizado: '+String($execution.mode)+'; não publicar.');
const validateProd=function validateProd(items,reads,writes,fields){
 if(!Array.isArray(items)||items.length!==1)throw Error("Uma operação por vez");
 const x=items[0].json;
 const op=x.operation,raw=x.arguments_json;
 const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
 const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 const write=has(writes,op);
 if(typeof op!=="string"||(!write&&!has(reads,op)))throw Error("Operação fora do catálogo");
 if(typeof raw!=="string"||raw.length>4000)throw Error("Argumentos inválidos");
 let args;try{args=JSON.parse(raw)}catch{throw Error("JSON inválido")}
 if(!obj(args)||Object.keys(args).some(k=>!(write?writes:reads)[op].includes(k)))throw Error("Campos não permitidos");
 const walk=(v,depth=0)=>{
  if(depth>4)throw Error("Profundidade inválida");
  if(v===null||typeof v==="boolean")return;
  if(typeof v==="string"){if(v.length>3000)throw Error("Texto muito longo");return;}
  if(typeof v==="number"){if(!Number.isSafeInteger(v))throw Error("Número inválido");return;}
  if(Array.isArray(v)){if(v.length>20)throw Error("Lista muito longa");v.forEach(z=>walk(z,depth+1));return;}
  if(obj(v)){for(const [k,z] of Object.entries(v)){if(["__proto__","constructor","prototype","url","method","headers","token","operator","author","approved","closed","released"].includes(k))throw Error("Campo proibido");walk(z,depth+1);}return;}
  throw Error("Tipo inválido");
 };
 walk(args);
 for(const [k,v] of Object.entries(args))if(/revision/i.test(k)||["offset","limit","days","amountCents"].includes(k)){if(!Number.isSafeInteger(v)||v<0)throw Error("Inteiro inválido");}
 if(op==="funil.listar"){args.limit=args.limit??10;if(args.limit<1||args.limit>20)throw Error("Limite 1–20");}
 if(args.days!==undefined&&(args.days<7||args.days>35))throw Error("Janela inválida");
 if(op==="orcamento.previa"&&args.negotiation!==undefined){if(!obj(args.negotiation)||Object.keys(args.negotiation).some(k=>k!=="mode")||args.negotiation.mode!=="none")throw Error("Somente prévia sem negociação");}
 if(!write){if(x.idempotency_key||x.authorization)throw Error("Leitura não recebe autorização ou chave");return [{json:{operation:op,arguments:args}}];}
 if(x.authorization!=="user-confirmed"||typeof x.idempotency_key!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x.idempotency_key))throw Error("Escrita exige confirmação específica do usuário e UUID");
 if(has(fields,op)&&(!obj(args.fields)||Object.keys(args.fields).some(k=>!fields[op].includes(k))))throw Error("Campos de escrita proibidos");
 if(["approved","done"].includes(args.fields?.status))throw Error("Aprovação ou conclusão de tarefa não disponível");
 return [{json:{operation:op,arguments:args,idempotencyKey:x.idempotency_key,confirmation:"user-confirmed"}}];
};
const reads={"operacoes.listar":[],"funil.listar":["q","stage","offset","limit"],"atendimento.buscar":["q"],"atendimento.consultar":["id"],"composicao.consultar":["atendimentoId","scenarioId"],"orcamento.listar":["atendimentoId"],"orcamento.consultar":["atendimentoId","id"],"orcamento.previa":["atendimentoId","scenarioId","negotiation"],"recomendacoes.consultar":["diagnosisId","intensity"],"experiencia.consultar":["atendimentoId"],"experiencia.listar":["q","from","to","origin","status","offset"],"experiencia.detalhar":["id"],"diario.consultar":["atendimentoId","source","relatedId","offset"],"oficina.patio":[],"oficina.veiculo":["experienceId"],"oficina.historico":["experienceId"],"oficina.planejamento":["start","days"],"oficina.planejamento.historico":["sourceId"],"financeiro.consultar":[],"titulo.consultar":["id"],"financeiro.titulos.listar":["kind","status","experienceId","q","offset"],"financeiro.caixa.consultar":["month"],"financeiro.experiencia.consultar":["atendimentoId"],"compras.listar":["experienceId","budgetVersionId","status","offset"],"compras.historico":["experienceId","budgetVersionId","lineId","offset"],"estoque.materiais.listar":["q","kind","reorder","offset"],"estoque.movimentacoes.listar":["materialId","type","from","to","offset"],"tarefas.listar":["q","status","owner","atendimentoId","sort","offset"],"tarefas.consultar":["id"],"catalogo.consultar":[]},writes={"atendimento.editar":["id","revision","fields","appendNote"],"peca.adicionar":["atendimentoId","scenarioId","scenarioRevision","pieceCodes"],"diagnostico.editar":["atendimentoId","scenarioId","scenarioRevision","id","revision","fields"],"servico.adicionar":["atendimentoId","scenarioId","scenarioRevision","id","revision","fields"],"componente.adicionar":["atendimentoId","scenarioId","scenarioRevision","fields"],"diario.adicionar":["atendimentoId","source","relatedId","kind","body"],"experiencia.reagendar":["atendimentoId","scheduledEntry","expectedAtendimentoRevision","expectedExperienceRevision"],"oficina.impedir":["experienceId","revision","note"],"oficina.qualidade.registrar":["experienceId","revision","note"],"oficina.solicitar_comercial":["experienceId","revision","description"],"oficina.previsao.alterar":["experienceId","revision","deliveryDate","expectedDate"],"oficina.planejamento.programar":["sourceId","resourceId","start","end","priority","revision","predecessor"],"financeiro.titulo.criar":["kind","counterparty","description","amountCents","dueDate","competenceDate","category","expectedPaymentMethod","experienceId"],"compras.solicitar":["experienceId","budgetVersionId","lineId","revision","origin"],"compras.previsao.alterar":["experienceId","budgetVersionId","lineId","revision","arrivalDate"],"compras.anotar":["experienceId","budgetVersionId","lineId","revision","note"],"estoque.material.criar":["fields"],"estoque.material.editar":["id","revision","fields"],"tarefas.criar":["fields","atendimentoId"],"tarefas.editar":["id","revision","fields","atendimentoId"]},fields={"atendimento.editar":["stage","purpose","reason","channel"],"diagnostico.editar":["diagnosisId","intensity","notes","enabled"],"servico.adicionar":["serviceId","dimensionId","quantity","enabled","notes","diagnosisId"],"componente.adicionar":["pieceId","name","quantity","manualPrice","notes"],"estoque.material.criar":["kind","code","name","manufacturer","unit","minimum","unitCost"],"estoque.material.editar":["name","manufacturer","minimum"],"tarefas.criar":["title","owner","sector","status","priority","dueDate","description"],"tarefas.editar":["title","owner","sector","status","priority","dueDate","description"]};
const batchWrites={"patio.atendimento.criar":["plate","name","vehicle","brand","model","fabricationYear","modelYear","reason","references"],"orcamento.emitir":["atendimentoId","scenarioId","negotiation","previewToken","expectedAtendimentoRevision"],"orcamento.registrar_consentimento":["atendimentoId","budgetVersionId","expectedAtendimentoRevision","expectedTotal","commercialConfirmed","approvalSource"],"experiencia.criar":["atendimentoId","expectedAtendimentoRevision","budgetIds","parties","scheduledEntry","deliveryDate"],"experiencia.registrar_entrada":["experienceId","revision","plate","presenceConfirmed","originalArrivalAt","presenceConfirmedAt","note"],"os.autorizar_tecnicamente":["atendimentoId","budgetVersionId","expectedAtendimentoRevision","expectedTotal","operator","reason","technicalConfirmed"]};
const input=$input.first().json,op=input.operation;
const base=FUNIX_OPERATOR_CONFIG.base;
const has=(x,k)=>Object.hasOwn(x,k);
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,keys)=>obj(x)&&Object.keys(x).every(k=>keys.includes(k));
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const shortId=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(x);
function checkValue(value,depth=0){
 if(depth>10)throw Error('Profundidade inválida.');
 if(value===null||typeof value==='boolean'||Number.isSafeInteger(value))return;
 if(typeof value==='string'&&value.length<=4000)return;
 if(Array.isArray(value)&&value.length<=100){value.forEach(v=>checkValue(v,depth+1));return;}
 if(obj(value)){for(const [key,v] of Object.entries(value)){
  if(['__proto__','constructor','prototype','url','method','headers','token','author','approved','closed','released'].includes(key))throw Error('Campo proibido.');
  checkValue(v,depth+1);
 }return;}
 throw Error('Valor inválido.');
}
const byteLength=s=>encodeURIComponent(s).replace(/%[0-9A-F]{2}/g,'_').length;
const commercial=FUNIX_OPERATOR_CONFIG.commercial;
function checkNegotiation(n){
 if(!exact(n,['mode','value','acknowledgeResidual','valueIncludesComponents']))throw Error('Negociação inválida.');
 if(n.mode==='none'&&Object.keys(n).length===1)return;
 if(!['discount','discount_percent','adjust'].includes(n.mode)||typeof n.value!=='string'||!/^[0-9]{1,12}(?:\.[0-9]{1,6})?$/.test(n.value)||
    n.acknowledgeResidual!==undefined&&typeof n.acknowledgeResidual!=='boolean'||
    n.valueIncludesComponents!==undefined&&(n.mode!=='adjust'||n.valueIncludesComponents!==true))throw Error('Negociação inválida.');
}
if(input.response_encryption_json||typeof op==='string'&&op.startsWith('cadastro.')&&Object.hasOwn(commercial.reads,op)){
 if(!FUNIX_OPERATOR_CONFIG.protectedResults||!Object.hasOwn(commercial.reads,op)||input.idempotency_key||input.authorization||
    FUNIX_OPERATOR_CONFIG.environment==='PROD'&&!commercial.productionProtectedReads.includes(op)&&
      !FUNIX_OPERATOR_CONFIG.productionCommercialEnabled&&!(FUNIX_OPERATOR_CONFIG.productionReceiptsEnabled&&commercial.productionReceiptProtectedReads.includes(op))||
    typeof input.arguments_json!=='string'||input.arguments_json.length>4000||typeof input.response_encryption_json!=='string'||input.response_encryption_json.length>800)
   throw Error('Consulta protegida exige envelope público e argumentos permitidos.');
 let args,responseEncryption;
 try{args=JSON.parse(input.arguments_json);responseEncryption=JSON.parse(input.response_encryption_json)}catch{throw Error('JSON inválido.');}
 if(!exact(args,commercial.reads[op]))throw Error('Campos não permitidos.');
 checkValue(args);
 if(op==='orcamento.previa'&&args.negotiation!==undefined)checkNegotiation(args.negotiation);
 const k=responseEncryption?.publicKey;
 if(!exact(responseEncryption,['version','nonce','publicKey'])||responseEncryption.version!=='funix-ai-response-v1'||
    typeof responseEncryption.nonce!=='string'||!/^[A-Za-z0-9_-]{21}[AQgw]$/.test(responseEncryption.nonce)||
    !exact(k,['kty','n','e'])||k.kty!=='RSA'||k.e!=='AQAB'||typeof k.n!=='string'||!/^[g-z0-9_-][A-Za-z0-9_-]{340}[AQgw]$/.test(k.n))
   throw Error('Envelope público inválido.');
 return [{json:{endpoint:base,payload:{operation:op,arguments:args,responseEncryption}}}];
}
if(op==='documentos.entrega'){
 if(input.idempotency_key||input.authorization||typeof input.arguments_json!=='string'||input.arguments_json.length>1500)
  throw Error('Entrega documental requer somente os filtros e o formato.');
 let args;try{args=JSON.parse(input.arguments_json)}catch{throw Error('JSON inválido.');}
 if(!exact(args,['format','filters'])||!['arquivo','zip'].includes(args.format)||
    !exact(args.filters,['q','plate','atendimentoId','experienceId','kind','state','from','to'])||
    !Object.keys(args.filters).length||Object.values(args.filters).some(v=>typeof v!=='string'||!v.trim()||v.length>100))
  throw Error('Informe filtros documentais válidos.');
 return [{json:{endpoint:base+'/documentos',payload:{operation:op,arguments:args}}}];
}
const allowed=['oficina.conciliar_patio','lote.preparar','lote.confirmar','lote.consultar'];
if(!allowed.includes(op)){
 const [{json:payload}]=validateProd($input.all(),reads,writes,fields);
 if(FUNIX_OPERATOR_CONFIG.environment==='HML')delete payload.confirmation;
 return [{json:{endpoint:base,payload}}];
}
if(input.idempotency_key)throw Error('Use o UUID do plano, sem chave de escrita avulsa.');
if(typeof input.arguments_json!=='string'||byteLength(input.arguments_json)>2*1024*1024)throw Error('Limite de 2 MiB.');
let args;try{args=JSON.parse(input.arguments_json)}catch{throw Error('JSON inválido.');}
const keys=op==='oficina.conciliar_patio'?['plates']:op==='lote.preparar'?['id','actions']:op==='lote.confirmar'?['id','digest']:['id','offset'];
if(!exact(args,keys))throw Error('Argumentos fora do contrato.');
if(op==='lote.confirmar'){
 if(input.authorization!=='user-confirmed'||!uuid(args.id)||typeof args.digest!=='string'||!/^[a-f0-9]{64}$/.test(args.digest))throw Error('Confirmação exige aprovação do plano, UUID e digest.');
}else if(input.authorization)throw Error('Confirmação só em lote.confirmar.');
if(op==='oficina.conciliar_patio'){
 if(!Array.isArray(args.plates)||!args.plates.length||args.plates.length>500||args.plates.some(p=>typeof p!=='string'||!/^[A-Z0-9 -]{7,12}$/i.test(p)))throw Error('Placas inválidas.');
}else if(!uuid(args.id))throw Error('UUID de lote inválido.');
if(op==='lote.consultar'&&args.offset!==undefined&&(!Number.isSafeInteger(args.offset)||args.offset<0||args.offset>1000))throw Error('Página inválida.');
if(op==='lote.preparar'){
 if(!Array.isArray(args.actions)||!args.actions.length||args.actions.length>1000)throw Error('Informe de 1 a 1.000 ações.');
 const seen=new Map;
 for(const a of args.actions){
  if(!exact(a,['id','group','operation','arguments','recordFrom'])||!shortId(a.id)||!shortId(a.group)||seen.has(a.id)||typeof a.operation!=='string')throw Error('Ação inválida.');
  const old=has(writes,a.operation);
  const extended=has(commercial.batch,a.operation)&&(FUNIX_OPERATOR_CONFIG.environment==='HML'||
    FUNIX_OPERATOR_CONFIG.protectedResults&&(commercial.registryWrites.includes(a.operation)||
      FUNIX_OPERATOR_CONFIG.productionCommercialEnabled&&commercial.productionCommercialBatchWrites.includes(a.operation)||
      FUNIX_OPERATOR_CONFIG.productionReceiptsEnabled&&commercial.productionReceiptBatchWrites.includes(a.operation)));
  if(!old&&!has(batchWrites,a.operation)&&!extended)throw Error('Escrita fora do catálogo supervisionado.');
  if(!exact(a.arguments,old?writes[a.operation]:extended?commercial.batch[a.operation]:batchWrites[a.operation])||byteLength(JSON.stringify(a.arguments))>16384)throw Error('Argumentos de ação inválidos.');
  checkValue(a.arguments);
  if(old)validateProd([{json:{operation:a.operation,arguments_json:JSON.stringify(a.arguments),authorization:'user-confirmed',idempotency_key:args.id}}],reads,writes,fields);
  if(a.operation==='orcamento.emitir'&&a.arguments.negotiation!==undefined)checkNegotiation(a.arguments.negotiation);
  if(a.recordFrom!==undefined){
   if(!exact(a.recordFrom,['id','atendimentoId','experienceId','budgetVersionId','budgetIds']))throw Error('Referência inválida.');
   for(const [k,v] of Object.entries(a.recordFrom))
    if(!shortId(v)||seen.get(v)!==a.group||has(a.arguments,k))throw Error('Referência deve apontar para uma ação anterior do mesmo grupo.');
  }
  seen.set(a.id,a.group);
 }
}
const payload={operation:op,arguments:args,...(op==='lote.confirmar'?{confirmation:'user-confirmed'}:{})};
return [{json:{endpoint:op==='oficina.conciliar_patio'?base:base+'/lotes',payload}}];
