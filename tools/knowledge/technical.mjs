import {publishGuide} from './publish-guide.ts'
import {readFileSync} from 'node:fs'
import {compileGuide} from '../../server/guide-effort.ts'

// YAML 1.2 restricted to its JSON subset. Deployment only from a reviewed commit.
const [, , action, file, path, expected, approval]=process.argv
const {payload,digest}=compileGuide(JSON.parse(readFileSync(file,'utf8')))
if(action==='graph'){
  const nodes=new Map(),edges=[]
  const node=(id,label)=>nodes.set(id,{data:{id,label}})
  for(const rule of payload.rules){
    const id=rule.code+':'+rule.serviceId
    node(rule.code,rule.code)
    node(id,rule.serviceId)
    edges.push({data:{source:rule.code,target:id,label:'base '+rule.base+' · teto '+rule.cap}})
    for(const item of rule.scale){
      node(item.dimensionId,item.dimensionId)
      edges.push({data:{source:id,target:item.dimensionId,label:item.points+' pts'}})
    }
  }
  console.log(JSON.stringify({version:payload.version,digest,elements:{nodes:[...nodes.values()],edges}},null,2))
}else console.log(JSON.stringify({version:payload.version,digest,operations:payload.rules.length}))
if(action==='publish'){
  process.umask(0o077)
  publishGuide(payload,path,expected,approval)
}else if(action!=='check'&&action!=='graph')throw Error('Use check ou publish.')
