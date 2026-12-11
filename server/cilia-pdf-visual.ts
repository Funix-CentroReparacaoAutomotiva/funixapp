import type {CiliaPdfRevisionEvidence,CiliaPdfVisualAmount} from '../shared/cilia-pdf-source.ts'

const MONEY_SOURCE=String.raw`[+-]?\s*R\$\s*(?:\d{1,3}(?:\.\d{3})+|\d{1,12}),\d{2}`
export const ciliaPdfMoneyPattern=new RegExp('^'+MONEY_SOURCE+'$')
export const ciliaPdfMoney=(raw:string):string|null=>{
 const s=raw.trim()
 return ciliaPdfMoneyPattern.test(s)?s.replace(/[^\d,-]/g,'').replace(',','.'):null
}
const attrs=(s:string)=>Object.fromEntries([...s.matchAll(/([\w:-]+)="([^"]*)"/g)].map(m=>[m[1]!,m[2]!]))
type TextAmount={raw:string;color:string;x:number;y:number;width:number;height:number}
type Stroke={left:number;right:number;y:number;width:number}
const orange=(color:string)=>{
 const [r,g,b]=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16))
 return r!>=145&&g!>=45&&r!-g!>=28&&g!-b!>=20
}
export function readCiliaColoredAmounts(xml:string){
 const fonts=new Map<string,string>()
 const pages=new Map<number,TextAmount[]>()
 let page=0
 for(const tag of xml.matchAll(/<page\b([^>]*)>|<fontspec\b([^>]*)\/>|<text\b([^>]*)>([^<]*)<\/text>/g)){
  if(tag[1]!==undefined){page=Number(attrs(tag[1]).number);continue}
  if(tag[2]!==undefined){
   const font=attrs(tag[2])
   if(font.id&&/^#[0-9a-f]{6}$/i.test(font.color??''))fonts.set(font.id,font.color!.toLowerCase())
   continue
  }
  const a=attrs(tag[3]!),raw=tag[4]!.trim(),color=fonts.get(a.font??'')
  if(!page||!color)continue
  const [x,y,width,height]=[a.left,a.top,a.width,a.height].map(Number)
  if(![x,y,width,height].every(Number.isFinite)||width!<=0||height!<=0)continue
  const list=pages.get(page)??[]
  if(list.length>=1800)throw new Error('Visual text limit')
  list.push({raw,color,x:x!,y:y!,width:width!,height:height!})
  pages.set(page,list)
 }
 return pages
}
// Poppler can merge a black monetary cell into the article text run.
 // Bbox output retains word positions. Match those cells back to their
 // color run instead of estimating character widths from proportional fonts.
export function readCiliaPositionedAmounts(xml:ReturnType<typeof readCiliaColoredAmounts>,bbox:string){
 const pages=new Map<number,TextAmount[]>()
 for(const [i,page] of [...bbox.matchAll(/<page\b[^>]*>([\s\S]*?)<\/page>/g)].entries()){
  const runs=xml.get(i+1)??[]
  const direct=runs.filter(run=>ciliaPdfMoneyPattern.test(run.raw))
  if(!direct.some(run=>orange(run.color)))continue
  const amounts=[...direct]
  for(const line of page[1]!.matchAll(/<line\b[^>]*>([\s\S]*?)<\/line>/g)){
   const words=[...line[1]!.matchAll(/<word\b([^>]*)>([^<]*)<\/word>/g)]
   for(const [j,word] of words.entries()){
    if(!/^[+-]?R\$$/.test(word[2]!)||!words[j+1])continue
    const left=attrs(word[1]!),right=attrs(words[j+1]![1]!)
    const raw=word[2]+' '+words[j+1]![2]
    const [x,y,end,bottom,next]=[left.xMin,left.yMin,right.xMax,left.yMax,right.xMin].map(Number)
    if(!ciliaPdfMoneyPattern.test(raw)||![x,y,end,bottom,next].every(Number.isFinite)||next!<x!||end!<=next!||bottom!<=y!||
      next!-Number(left.xMax)>(bottom!-y!)*1.5)continue
    if(direct.some(run=>run.raw===raw&&Math.abs(run.x-x!)<=1&&Math.abs(run.y-y!)<=1))continue
    const compatible=runs.filter(run=>Math.abs(run.y-y!)<=1&&run.x<=x!+1&&run.x+run.width>=end!-1)
    const colors=new Set(compatible.map(run=>run.color))
    if(colors.size!==1)continue
    amounts.push({raw,x:x!,y:y!,width:end!-x!,height:bottom!-y!,color:[...colors][0]!})
   }
  }
  if(amounts.length>300)throw new Error('Visual amount limit')
  pages.set(i+1,amounts)
 }
 return pages
}
export const ciliaPdfHasRevisionColor=(pages:ReturnType<typeof readCiliaColoredAmounts>)=>
 [...pages.values()].some(runs=>runs.some(run=>orange(run.color)&&ciliaPdfMoneyPattern.test(run.raw)))

const neighbors=(a:TextAmount,b:TextAmount)=>a!==b&&Math.abs(a.y-b.y)<=Math.min(a.height,b.height)*0.6&&
 Math.max(a.x,b.x)-Math.min(a.x+a.width,b.x+b.width)<=Math.min(a.height,b.height)*2
export function ciliaVisualCandidatePages(pages:ReturnType<typeof readCiliaColoredAmounts>){
 return [...pages].filter(([,amounts])=>amounts.some(a=>orange(a.color)&&amounts.some(b=>!orange(b.color)&&neighbors(a,b)))).map(([page])=>page)
}
function readHorizontalStrokes(svg:string):Stroke[]{
 const out:Stroke[]=[]
 for(const path of svg.matchAll(/<path\b([^>]*)\/>/g)){
  const a=attrs(path[1]!),width=Number(a['stroke-width'])
  if(a.fill!=='none'||!a.stroke||!Number.isFinite(width)||width<=0)continue
  const d=/^M\s+(-?[\d.]+)\s+(-?[\d.]+)\s+L\s+(-?[\d.]+)\s+(-?[\d.]+)\s*$/.exec(a.d??'')
  const m=/^matrix\(1, 0, 0, (-?1), (-?[\d.]+), (-?[\d.]+)\)$/.exec(a.transform??'')
  if(!d||a.transform&&!m)continue
  const [x1,y1,x2,y2]=d.slice(1).map(Number) as [number,number,number,number]
  if(![x1,y1,x2,y2].every(Number.isFinite)||Math.abs(y1-y2)>0.35)continue
  const dx=m?Number(m[2]):0,dy=m?Number(m[3]):0
  out.push({left:Math.min(x1,x2)+dx,right:Math.max(x1,x2)+dx,y:y1*(m?Number(m[1]):1)+dy,width})
 }
 return out
}
const struck=(a:TextAmount,lines:Stroke[])=>lines.some(s=>
 s.width<=a.height/3&&s.y>=a.y+a.height*0.25&&s.y<=a.y+a.height*0.72&&
 Math.min(a.x+a.width,s.right)-Math.max(a.x,s.left)>=a.width*0.8)
const escape=(v:string)=>v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')

export function resolveCiliaVisualRevisions(layout:string,pages:ReturnType<typeof readCiliaColoredAmounts>,svgByPage:Map<number,string>){
 const revisions:CiliaPdfRevisionEvidence[]=[],issues:string[]=[]
 const normalized=layout.split('\f').map((page,index)=>{
  const svg=svgByPage.get(index+1)
  if(!svg)return page
  const marks=readHorizontalStrokes(svg),amounts=pages.get(index+1)??[]
  const lines=page.split('\n')
  for(const current of amounts.filter(a=>orange(a.color))){
   const adjacent=amounts.filter(a=>!orange(a.color)&&neighbors(current,a))
   if(!adjacent.length)continue
   const candidate=adjacent[0]!
   if(adjacent.length!==1||!struck(candidate,marks)||struck(current,marks)||
     amounts.some(a=>a!==current&&orange(a.color)&&neighbors(a,candidate))){
    issues.push('REVISION_VISUAL_AMBIGUOUS');continue
   }
   const overlap=Math.min(candidate.x+candidate.width,current.x+current.width)>Math.max(candidate.x,current.x)
   const old=escape(candidate.raw),now=escape(current.raw)
   const pair=new RegExp('(?<!\\S)(?:'+old+'[ \\t]+'+now+'|'+now+'[ \\t]+'+old+')(?![\\d.,/])','g')
   const hits=lines.flatMap((line,i)=>[...line.matchAll(pair)].map(m=>({i,start:m.index!,length:m[0].length,continuations:0})))
   // Poppler may place a horizontally overlapping amount on a second
   // layout line. Accept an isolated continuation only where the runs overlap.
   if(!hits.length&&overlap){
    for(const [i,line] of lines.entries()){
     for(const [a,b] of [[old,now],[now,old]]){
      const match=new RegExp('(?<!\\S)'+a+'\\s*$').exec(line)
      if(match&&line.slice(0,match.index).trim()&&new RegExp('^\\s*'+b+'\\s*$').test(lines[i+1]??''))
       hits.push({i,start:match.index,length:match[0].length,continuations:1})
     }
    }
   }
   // Newer Poppler releases can keep both currency symbols on the label
   // line and emit the numeric parts on their own lines. The contiguous
   // fragment must contain exactly the symbols and numbers from this pair.
   if(!hits.length&&overlap){
    const parts=[candidate.raw,current.raw].map(raw=>/^([+-]?\s*R\$)\s*(\d[\d.]*,\d{2})$/.exec(raw))
    if(parts.every(m=>m!==null)){
     const symbols=parts.map(m=>m![1]!.replace(/\s/g,'')).sort().join('|')
     const values=parts.map(m=>m![2]!).sort().join('|')
     for(const [i,line] of lines.entries()){
      const match=/(?<!\S)((?:[+-]\s*)?R\$)\s+((?:[+-]\s*)?R\$)\s*$/.exec(line)
      if(!match||!line.slice(0,match.index).trim())continue
      const actualSymbols=match.slice(1).map(symbol=>symbol.replace(/\s/g,'')).sort().join('|')
      const numericLines=lines.slice(i+1,i+3).map(value=>value.trim())
      if(actualSymbols===symbols&&numericLines.sort().join('|')===values)
       hits.push({i,start:match.index,length:match[0].length,continuations:2})
     }
    }
   }
   if(hits.length!==1){issues.push('REVISION_LAYOUT_AMBIGUOUS');continue}
   const {i,start,length,continuations}=hits[0]!,rawLines=lines.slice(i,i+1+continuations)
   if(revisions.some(r=>r.page===index+1&&r.line===i+1&&r.previous.x===candidate.x&&r.previous.y===candidate.y)){
    issues.push('REVISION_LAYOUT_AMBIGUOUS');continue
   }
   const line=lines[i]!
   lines[i]=line.slice(0,start)+current.raw.padEnd(length)+line.slice(start+length)
   for(let n=1;n<=continuations;n++)lines[i+n]=''
   const evidence=(a:TextAmount,isStruck:boolean):CiliaPdfVisualAmount=>({raw:a.raw,value:ciliaPdfMoney(a.raw)!,color:a.color,x:a.x,y:a.y,struck:isStruck})
   revisions.push({page:index+1,line:i+1,rawLines,previous:evidence(candidate,true),current:evidence(current,false)})
  }
  return lines.join('\n')
 }).join('\f')
 return {layout:normalized,revisions,issues:[...new Set(issues)]}
}
