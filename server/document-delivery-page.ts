import {createHash} from 'node:crypto'

const script=String.raw`
const button=document.querySelector('button');
const status=document.querySelector('[role="status"]');
function validateLink(){
  const valid=/^[A-Za-z0-9_-]{43}$/.test(location.hash.slice(1));
  status.textContent=valid?'':'Link inválido. Solicite outro ao Operador IA.';
  button.disabled=!valid;
}
validateLink();
addEventListener('hashchange',validateLink);
button.addEventListener('click',async()=>{
  const ticket=location.hash.slice(1);
  button.disabled=true;
  status.textContent='Preparando o download…';
  try{
    const response=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})});
    if(response.status===401){status.textContent='Entre no FunixApp pelo link abaixo e tente novamente nesta página.';return}
    if(!response.ok){status.textContent='Arquivo indisponível ou link expirado. Solicite um novo link ao Operador IA.';return}
    const filename=/filename\*=UTF-8''([^;]+)/i.exec(response.headers.get('Content-Disposition')||'');
    const objectUrl=URL.createObjectURL(await response.blob());
    const download=document.createElement('a');
    download.href=objectUrl;
    download.download=filename?decodeURIComponent(filename[1]):'documento';
    download.click();
    setTimeout(()=>URL.revokeObjectURL(objectUrl),60000);
    status.textContent='Arquivo pronto. Confira os downloads do navegador.';
  }catch{
    status.textContent='Falha no download. Tente novamente.';
  }finally{button.disabled=false}
});
`
const digest=createHash('sha256').update(script).digest('base64')
export const documentPagePolicy=`default-src 'none'; script-src 'sha256-${digest}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
export const documentPage=`<!doctype html>
<html lang="pt-BR">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FUNIX · Baixar documentos</title>
<main>
<h1>Baixar documentos do FunixApp</h1>
<p>Use sua sessão do FunixApp para baixar o arquivo original.</p>
<button type="button">Baixar arquivo</button>
<p role="status" aria-live="polite"></p>
<p><a href="/" target="_blank" rel="noopener">Abrir o FunixApp</a></p>
</main>
<script>${script}</script>
</html>`
