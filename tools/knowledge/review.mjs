// Offline, private projection. Send stdout only to a restricted review location.
import {readFileSync} from 'node:fs'
import {compileGuide,sizeGuide} from '../../server/guide-effort.ts'
import {guideRegions} from '../../shared/guide-regions.ts'
import {DIAGNOSIS_INTENSITIES} from '../../shared/commercial.ts'
import {readReference} from '../../server/negotiation-reference.ts'

const json=file=>JSON.parse(readFileSync(file,'utf8'))
const {matrix}=json(new URL('../../docs/evidencias/issue20/matriz.json',import.meta.url))
const {pieces}=json(new URL('../../src/data/map-navigation.json',import.meta.url))
const compiled=compileGuide(json(process.argv[2]))
const {payload,digest}=compiled
const economic=readReference(process.argv[3])
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const percent=n=>(n/100).toLocaleString('pt-BR')+'%'
const tags=array=>array.map(escape).join(' → ')
function branch(rule){
  const service=matrix.find(item=>item.serviceId===rule.serviceId)
  if(!service)throw Error('Serviço fora da matriz de referência.')
  const group=economic.data.groups.find(g=>g.services.includes(rule.serviceId))
  const steps=rule.scale.map(({dimensionId,points})=>{
    const entry=service.cases.find(c=>c.dimensionId===dimensionId)
    if(!entry)throw Error('Dimensão incompatível com o serviço.')
    return '<span title="'+escape(dimensionId)+'">'+escape(entry.dimension)+' · até '+points+' pts</span>'
  })
  return '<article><strong title="'+escape(rule.serviceId)+'">'+escape(service.service)+'</strong><div>Base '+rule.base+' · região adicional +'+rule.extraRegion+' · acesso restrito +'+rule.restricted+' · teto '+rule.cap+
    '</div><div class="steps">'+steps.join('')+'</div><small>'+(group?escape(group.name)+' · '+tags(group.margins.map(percent)):'Sem grupo econômico')+'</small></article>'
}
const sections=[...new Set(payload.rules.map(r=>r.code))].map(code=>{
  const item=pieces.find(p=>p.code===code)
  const rules=payload.rules.filter(rule=>rule.code===code)
  const zones=guideRegions.get(code)
  const cases=DIAGNOSIS_INTENSITIES.flatMap(intensity=>[false,true].map(restricted=>{
    const result=sizeGuide(compiled,code,intensity,restricted?zones:zones.slice(0,1),restricted)
    return '<tr><th>'+escape(intensity)+(restricted?' · todas, restrito':' · uma, livre')+'</th>'+result.results.map(r=>'<td>'+tags([r.raw,r.limited,r.standard])+'</td>').join('')+'</tr>'
  }))
  return '<details><summary>'+tags(item.path)+' · '+rules.length+' operações</summary><code>'+escape(code)+'</code><p>'+zones.map(escape).join(' · ')+'</p>'+rules.map(branch).join('')+
    '<p>Exemplos calculados em pontos · bruto → limitado → classe</p><div class="scroll"><table><thead><tr><th>Intensidade · regiões, acesso</th>'+
    rules.map(r=>'<th>'+escape(matrix.find(s=>s.serviceId===r.serviceId).service)+'</th>').join('')+'</tr></thead><tbody>'+cases.join('')+'</tbody></table></div></details>'
})
console.log(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>FUNIX · Revisão técnica e econômica</title>
<style>
body{background:#eef2f7;color:#142c4a;font:16px/1.5 system-ui;margin:0 auto;max-width:960px;padding:4%}
header{border-left:6px solid #ef8419;padding:0 1em}h1{line-height:1.15;font-size:1.6em}
details{background:white;padding:1em;margin:.6em 0;border-radius:.5em}
summary{cursor:pointer;font-weight:700}article{border-left:3px solid #4577b1;padding-left:1em;margin:1em}
.steps{display:flex;gap:.4em;flex-wrap:wrap;margin:.6em 0}.steps span{background:#e4edf6;border-radius:.4em;padding:.3em}
.scroll{overflow:auto}th,td{text-align:left;padding:.45em;border-bottom:1px solid #ddd;white-space:nowrap}
code,small{overflow-wrap:anywhere}small{color:#435c74}
</style><header>FUNIX · Uso interno · Hipóteses sem calibração<h1>Revisão técnica e econômica</h1>
${sections.length} componentes · ${payload.rules.length} operações · ${escape(payload.version)}</header>
<p>${escape(payload.reference)}</p>
<p>O diagnóstico orienta a escolha do serviço. Confira a escala de cada operação. Os exemplos mostram esforço, sem conversão direta em horas ou reais.</p>
<p>Pesos por intensidade · ${DIAGNOSIS_INTENSITIES.map((i,n)=>escape(i)+' × '+payload.weights[n]).join(' · ')}. Margens de referência em ordem original → saudável → mínima.</p>
${sections.join('')}
<details><summary>Hipóteses comerciais · ${escape(economic.data.version)}</summary>
<p>${escape(economic.data.source)}</p><p>Componentes · ${tags(economic.data.components.map(percent))}</p>
${economic.data.groups.map(g=>'<p>'+escape(g.name)+' · '+tags(g.margins.map(percent))+'<br>'+g.services.map(id=>escape(matrix.find(s=>s.serviceId===id)?.service??id)).join(' · ')+'</p>').join('')}
<p>${economic.data.fees.map((fee,n)=>(n?n+'×':'PIX')+' '+percent(fee)).join(' · ')}</p></details>
<small>SHA-256 técnico · ${digest}<br>SHA-256 econômico · ${economic.digest}</small></html>`)
