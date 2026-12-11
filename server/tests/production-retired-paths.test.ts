import assert from 'node:assert/strict'
import {readdirSync,readFileSync} from 'node:fs'
import {join,relative,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'

const root=fileURLToPath(new URL('../../',import.meta.url))
const roots=['server','src','shared','scripts','deploy','.github','public']
const excluded=new Set(['tests','fixtures','node_modules','__pycache__','evidencias'])
const source=/\.(?:ts|tsx|js|mjs|cjs|jsx|py|sh|html|css|json|ya?ml|sql|ps1)$/i
const retired=/commercial_work_orders?\b|commercial_work_order_\w+|commercialWorkOrderNumber|commercial[-_]provisional|os[-_ ]provis[oó]ria|\bOS-P(?:-|\b)|setInOperation|issueCommercialProvisional|provisionalOrder|budget-action-provisional|experiencia(?:\\?\/)operacao|addCommercialWorkOrders/gi
// Migration history is retained intentionally. No runtime consumer may use
// the retired table, route, document kind or command after the V54 cutover.
const allowed:Record<string,RegExp>={
 'server/production-schema.ts':/^(commercial_work_orders?|commercial_work_order_\w+|addCommercialWorkOrders|OS provisórias?)$/i,
 'server/migrations.ts':/^addCommercialWorkOrders$/i,
 'server/rehearse-production-v54.ts':/^commercial_work_orders?$/i,
}
function walk(dir:string):string[]{
 return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
  if(excluded.has(entry.name)||entry.isSymbolicLink())return []
  const file=join(dir,entry.name)
  if(entry.isDirectory())return walk(file)
  if(entry.isFile()&&source.test(entry.name)&&! /\.(?:test|spec)\.[^.]+$/i.test(entry.name))return [file]
  return []
 })
}
test('Retired provisional OS and alternative entry references cannot return to application or integration source',()=>{
 const files=roots.flatMap(dir=>walk(join(root,dir)))
 for(const name of ['Dockerfile','compose.yaml','.env.example','package.json','index.html','vite.config.ts'])files.push(join(root,name))
 const violations:string[]=[]
 for(const file of files){
  const path=relative(root,file).split(sep).join('/')
  for(const [index,line] of readFileSync(file,'utf8').split('\n').entries()){
   for(const match of line.matchAll(retired)){
    if(!allowed[path]?.test(match[0]))violations.push(path+':'+(index+1)+' ['+match[0]+']')
   }
  }
 }
 assert.ok(files.length>300,'Source audit unexpectedly incomplete')
 assert.deepEqual(violations,[],'Retired production paths found outside explicit migration/retirement allowlist')
 console.log('CANONICAL_PRODUCTION_REFERENCE_AUDIT '+JSON.stringify({files:files.length,violations:violations.length}))
})
