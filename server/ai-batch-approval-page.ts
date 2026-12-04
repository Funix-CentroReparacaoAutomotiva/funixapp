import {createHash} from 'node:crypto'

const script=String.raw`
const status=document.querySelector('[role="status"]'), summary=document.querySelector('#summary'), actions=document.querySelector('#actions');
const load=document.querySelector('#load'), approve=document.querySelector('#approve'), check=document.querySelector('#check');
let current=null;
function reset(){current=null;approve.disabled=true;check.disabled=true;check.checked=false;summary.textContent='';actions.replaceChildren();}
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
    let offset=0,first=null,seen=0;
    do{
      const p=await post({action:'consultar',id,offset});
      if(!first)first=p;
      if(p.id!==id||p.digest!==first.digest||p.state!==first.state||p.total!==first.total||!Array.isArray(p.actions))throw Error('O lote mudou. Atualize a revisão.');
      for(const a of p.actions){
        const li=document.createElement('li'),pre=document.createElement('pre');
        pre.textContent=JSON.stringify(a,null,2);li.append(pre);actions.append(li);seen++;
      }
      if(p.nextOffset!==null&&(!Number.isInteger(p.nextOffset)||p.nextOffset<=offset||p.nextOffset>1000))throw Error('Paginação inválida.');
      offset=p.nextOffset;
    }while(offset!==null);
    if(!first||seen!==first.total||location.hash.slice(1)!==id)throw Error('Plano incompleto. Atualize.');
    summary.textContent='Lote '+id+' — '+first.actor+' — '+first.total+' ações — '+first.state+' — digest '+first.digest;
    status.textContent=first.state==='draft'?'Confira todas as ações antes de aprovar.':'Lote já processado, enfileirado ou bloqueado.';
    if(first.state==='draft'){current={id,digest:first.digest};check.disabled=false;}
  }catch(e){reset();status.textContent=e.message;}finally{load.disabled=false;}
}
check.addEventListener('change',()=>{approve.disabled=!current||!check.checked;});
load.addEventListener('click',review);
addEventListener('hashchange',()=>{reset();status.textContent='Carregue o plano para revisar.';});
approve.addEventListener('click',async()=>{
  if(!current||!check.checked||location.hash.slice(1)!==current.id)return;
  approve.disabled=true;check.disabled=true;load.disabled=true;
  try{
    const p=await post({action:'aprovar',...current});
    status.textContent='Aprovação registrada. Estado: '+p.state+'. Consulte os recibos antes de repetir.';
    current=null;
  }catch(e){status.textContent=e.message+' Atualize o plano.';current=null;}
  finally{check.checked=false;load.disabled=false;}
});
`
const digest=createHash('sha256').update(script).digest('base64')
export const batchApprovalPolicy=`default-src 'none'; script-src 'sha256-${digest}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
export const batchApprovalPage=`<!doctype html>
<html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>FUNIX · Aprovar lote</title><main>
<h1>Revisar operações propostas pela IA</h1>
<p>Somente o responsável autorizado deve aprovar. A aprovação permite executar exatamente o plano exibido, sujeito às regras do ERP.</p>
<p><a href="/" target="_blank" rel="noopener">Abrir o FunixERP e entrar</a></p>
<button type="button" id="load">Carregar / atualizar plano</button>
<p role="status" aria-live="polite">Carregue o plano para revisar.</p><p id="summary"></p><ol id="actions"></ol>
<label><input type="checkbox" id="check" disabled> Conferi todas as ações e autorizo este plano.</label>
<button type="button" id="approve" disabled>Aprovar lote</button></main><script>${script}</script></html>`
