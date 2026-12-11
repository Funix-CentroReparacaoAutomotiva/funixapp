import {execFile} from 'node:child_process'
import {ServiceError} from './errors.ts'
import {ciliaPdfHasRevisionColor,ciliaVisualCandidatePages,readCiliaColoredAmounts,readCiliaPositionedAmounts,resolveCiliaVisualRevisions} from './cilia-pdf-visual.ts'

// No user-specified paths, arguments, shell, network or temporary files.
// Only fixed Poppler programs, in the unprivileged API process/container.
// Limit concurrency, pages, input (upload validator), output and wall time.
// Neither child stdout/stderr nor exceptions containing source text are logged.
const MAX_PAGES=30
const TIMEOUT_MS=5_000
const MAX_OUTPUT=2_000_000
let busy=false
const invalid=()=>new ServiceError(422,'CILIA_PDF_INVALID','PDF inválido, protegido, muito complexo ou fora do limite de páginas. Use um PDF nativo do Cilia.')
function run(executable:'/usr/bin/pdfinfo'|'/usr/bin/pdftotext'|'/usr/bin/pdftohtml'|'/usr/bin/pdftocairo',args:string[],bytes:Uint8Array,maxBuffer:number,timeout=TIMEOUT_MS):Promise<string>{
 return new Promise((resolve,reject)=>{
  const child=execFile(executable,args,{encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer,shell:false,env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',LC_ALL:'C.UTF-8'}},(error,stdout)=>{
   if(error){reject(error.code==='ENOENT'?new ServiceError(503,'CILIA_PDF_UNAVAILABLE','Leitura de PDF indisponível neste ambiente.'):invalid());return}
   resolve(stdout)
  })
  child.stdin?.on('error',()=>{/* Child exit is handled by the callback. */})
  child.stdin?.end(bytes)
 })
}
export async function extractCiliaPdfLayout(bytes:Uint8Array){
 if(!Buffer.from(bytes.subarray(0,5)).equals(Buffer.from('%PDF-')))throw invalid()
 if(busy)throw new ServiceError(429,'CILIA_PDF_BUSY','Outra consulta de PDF está em andamento. Tente novamente.')
 busy=true
 try{
  const info=await run('/usr/bin/pdfinfo',['-'],bytes,64*1024)
  const pages=/^Pages:\s+(\d+)\s*$/m.exec(info)
  if(!pages||Number(pages[1])<1||Number(pages[1])>MAX_PAGES||!/^Encrypted:\s+no\b/m.test(info))throw invalid()
  const text=await run('/usr/bin/pdftotext',['-layout','-enc','UTF-8','-f','1','-l',String(MAX_PAGES),'-','-'],bytes,MAX_OUTPUT)
  if(!text.trim())throw new ServiceError(422,'CILIA_PDF_NO_TEXT','O PDF não contém texto selecionável. PDF digitalizado/OCR ainda não é suportado.')
  const original=text,unchanged={layout:text,original,revisions:[],issues:[]}
  const revisionSignal=/\b(?:COMPLEMENT(?:O|AR)|REVIS[ÃA]O|EDITADA|NOVA|TOTAL (?:ATUALIZADO|VIGENTE)|VALOR ANTERIOR)\b/i.test(text)||
   /,\d{2}[ \t]{1,10}[+-]?\s*R\$/.test(text)
  if(!revisionSignal)return unchanged
  try{
   const deadline=Date.now()+TIMEOUT_MS
   // With stdin, pdftohtml requires a placeholder output name even in
   // XML stdout mode. Image extraction is disabled and no file is written.
   const xml=await run('/usr/bin/pdftohtml',['-xml','-i','-stdout','-noroundcoord','-zoom','1','-','unused'],bytes,MAX_OUTPUT)
   const runs=readCiliaColoredAmounts(xml)
   if(!ciliaPdfHasRevisionColor(runs))return unchanged
   const remaining=deadline-Date.now()
   if(remaining<=0)return {...unchanged,issues:['REVISION_VISUAL_LIMIT']}
   const bbox=await run('/usr/bin/pdftotext',['-bbox-layout','-enc','UTF-8','-','-'],bytes,MAX_OUTPUT,remaining)
   const amounts=readCiliaPositionedAmounts(runs,bbox),candidatePages=ciliaVisualCandidatePages(amounts)
   if(candidatePages.length>8)return {...unchanged,issues:['REVISION_VISUAL_LIMIT']}
   const drawings=new Map<number,string>()
   for(const page of candidatePages){
    const remaining=deadline-Date.now()
    if(remaining<=0)return {...unchanged,issues:['REVISION_VISUAL_LIMIT']}
    drawings.set(page,await run('/usr/bin/pdftocairo',['-f',String(page),'-l',String(page),'-svg','-','-'],bytes,MAX_OUTPUT,remaining))
   }
   return {...resolveCiliaVisualRevisions(text,amounts,drawings),original}
  }catch{
   return {...unchanged,issues:['REVISION_VISUAL_UNAVAILABLE']}
  }
 }finally{busy=false}
}
