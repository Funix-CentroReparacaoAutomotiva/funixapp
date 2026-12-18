import {createHash} from 'node:crypto'

const script=String.raw`
const status=document.querySelector('[role="status"]'), summary=document.querySelector('#summary'), actions=document.querySelector('#actions');
const load=document.querySelector('#load'), approve=document.querySelector('#approve'), check=document.querySelector('#check'), refuse=document.querySelector('#refuse');
const states={draft:'Aguardando decisão',queued:'Aprovado — execução em andamento',complete:'Processado',blocked:'Bloqueado'};
function appendText(parent,tag,value){const node=document.createElement(tag);node.textContent=value;parent.append(node);return node;}
function renderAction(a){
  const li=document.createElement('li'),r=a.review;
  appendText(li,'h2',r?.title||a.operation);
  if(r?.target)appendText(li,'p',r.target);
  if(r?.facts?.length){const list=document.createElement('ul');for(const fact of r.facts)appendText(list,'li',fact);li.append(list);}
  if(r?.warning){const warning=appendText(li,'p',r.warning);warning.className='warning';}
  if(a.state!=='pending')appendText(li,'p',({applied:'Aplicada',failed:'Falhou',skipped:'Não executada'})[a.state]||a.state);
  const details=document.createElement('details');
  appendText(details,'summary','Detalhes do plano e dados técnicos');appendText(details,'pre',JSON.stringify(a,null,2));li.append(details);actions.append(li);
}
let current=null,decision=null;
function reset(){current=null;decision=null;approve.disabled=true;refuse.disabled=true;check.disabled=true;check.checked=false;summary.textContent='';actions.replaceChildren();}
async function post(body){
  const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(r.status===401)throw Error('Entre no FunixERP e volte a esta página.');
  if(!r.ok)throw Error('Lote indisponível, alterado ou não autorizado. Confira antes de continuar.');
  const x=await r.json();if(!x.ok)throw Error('Não foi possível consultar o lote.');return x.data;
}
async function review(){
  reset();load.disabled=true;
  const id=location.hash.slice(1);
  try{
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))throw Error('Link de aprovação inválido.');
    let offset=0,first=null,seen=0,unreviewable=false;
    do{
      const p=await post({action:'consultar',id,offset});
      if(!first)first=p;
      if(p.id!==id||p.digest!==first.digest||p.state!==first.state||p.total!==first.total||!Array.isArray(p.actions))throw Error('O lote mudou. Atualize a revisão.');
      for(const a of p.actions){
        renderAction(a);seen++;
        if((['experiencia.registrar_saida','experiencia.registrar_saida_patio'].includes(a.operation)||['cadastro.desativar','cadastro.reativar','cadastro.unificar'].includes(a.operation)||p.total===1&&a.operation==='orcamento.emitir')&&!a.review?.complete)unreviewable=true;
      }
      if(p.nextOffset!==null&&(!Number.isInteger(p.nextOffset)||p.nextOffset<=offset||p.nextOffset>1000))throw Error('Paginação inválida.');
      offset=p.nextOffset;
    }while(offset!==null);
    if(!first||seen!==first.total||location.hash.slice(1)!==id)throw Error('Plano incompleto. Atualize.');
    appendText(summary,'strong',first.total+' ação(ões) · '+(first.refused?'Recusado':states[first.state]||first.state));
    const meta=document.createElement('details');appendText(meta,'summary','Identificação e integridade do lote');appendText(meta,'p','Lote '+id+' · '+first.actor+' · digest '+first.digest);summary.append(meta);
    status.textContent=first.state==='draft'?'Confira os efeitos propostos, valores e avisos. Não aprove se houver divergência.':'Confira o resultado das ações antes de repetir.';
    if(first.state==='draft'){
      decision={id,digest:first.digest};refuse.disabled=false;
      if(unreviewable){status.textContent='Há impedimentos na proposta. Confira os avisos antes de decidir.';}
      else {current=decision;check.disabled=false;}
    }
  }catch(e){reset();status.textContent=e.message;}finally{load.disabled=false;}
}
check.addEventListener('change',()=>{approve.disabled=!current||!check.checked;});
load.addEventListener('click',review);
addEventListener('hashchange',()=>{reset();status.textContent='Carregue o plano para revisar.';});
approve.addEventListener('click',async()=>{
  if(!current||!check.checked||location.hash.slice(1)!==current.id)return;
  approve.disabled=true;refuse.disabled=true;check.disabled=true;load.disabled=true;
  try{
    const p=await post({action:'aprovar',...current});
    status.textContent='Aprovação registrada. Estado: '+p.state+'. Consulte os recibos antes de repetir.';
    current=null;
  }catch(e){status.textContent=e.message+' Atualize o plano.';current=null;}
  finally{check.checked=false;load.disabled=false;}
});
refuse.addEventListener('click',async()=>{
  if(!decision||location.hash.slice(1)!==decision.id)return;
  const refused=decision;reset();load.disabled=true;
  try{
    await post({action:'recusar',...refused});
    status.textContent='Plano recusado. Nenhuma ação deste plano foi executada.';
  }catch(e){status.textContent=e.message+' Atualize o plano.';}
  finally{load.disabled=false;}
});
if(location.hash)void review();
`
const digest=createHash('sha256').update(script).digest('base64')
const style=`:root{font:16px system-ui,sans-serif;color-scheme:light dark}body{margin:0}main{max-width:760px;margin:auto;padding:20px}h1{font-size:1.5rem}h2{font-size:1.1rem;margin:0 0 8px}button{font:inherit;padding:10px 16px;margin:8px 0;border-radius:6px}button:disabled{opacity:.55}#actions{padding-left:1.4rem}#actions>li{border:1px solid #8886;border-radius:8px;padding:16px;margin:12px 0}#actions ul{padding-left:1.2rem}li{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.8rem}details{margin:8px 0}summary{cursor:pointer}.warning{border-left:3px solid #b7791f;padding-left:10px}label{display:block;margin:14px 0}#approve{width:100%}`
const styleDigest=createHash('sha256').update(style).digest('base64')
export const batchApprovalPolicy=`default-src 'none'; script-src 'sha256-${digest}'; style-src 'sha256-${styleDigest}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
export const batchApprovalPage=`<!doctype html>
<html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>FUNIX · Aprovar lote</title><style>${style}</style><main>
<h1>Revisar operações propostas pela IA</h1>
<p>Somente o responsável autorizado deve aprovar. A aprovação permite executar exatamente o plano exibido, sujeito às regras do ERP.</p>
<p><a href="/" target="_blank" rel="noopener">Abrir o FunixERP e entrar</a></p>
<button type="button" id="load">Carregar / atualizar plano</button>
<p role="status" aria-live="polite">Carregue o plano para revisar.</p><div id="summary"></div><ol id="actions"></ol>
<label><input type="checkbox" id="check" disabled> Conferi a decisão, os efeitos e as pendências e autorizo este plano.</label>
<button type="button" id="approve" disabled>Aprovar lote</button>
<button type="button" id="refuse" disabled>Recusar plano</button></main><script>${script}</script></html>`
