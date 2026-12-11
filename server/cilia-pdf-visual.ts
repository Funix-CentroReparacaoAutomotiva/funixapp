import type {CiliaPdfRevisionEvidence,CiliaPdfRevisionReview,CiliaPdfVisualAmount} from '../shared/cilia-pdf-source.ts'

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
 for(const tag of xml.matchAll(/<page\b([^>]*)>|<fontspec\b([^>]*)\/>|<text\b([^>]*)>([\s\S]*?)<\/text>/g)){
  if(tag[1]!==undefined){page=Number(attrs(tag[1]).number);continue}
  if(tag[2]!==undefined){
   const font=attrs(tag[2])
   if(font.id&&/^#[0-9a-f]{6}$/i.test(font.color??''))fonts.set(font.id,font.color!.toLowerCase())
   continue
  }
  const a=attrs(tag[3]!),raw=tag[4]!.replace(/<\/?(?:b|i)>/g,'').replace(/&(?:nbsp|#160|#x[aA]0);/g,' ').trim(),color=fonts.get(a.font??'')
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
// Poppler can merge a black monetary cell into the item text run.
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

const vertical=(current:TextAmount,old:TextAmount)=>{
 const height=Math.min(current.height,old.height),dy=current.y-old.y
 return dy>height*0.65&&dy<=height*1.65&&(Math.abs(current.x+current.width-old.x-old.width)<=height*0.65||Math.abs(current.x-old.x)<=height*0.65)
}
const neighbors=(current:TextAmount,old:TextAmount)=>current!==old&&(vertical(current,old)||
 Math.abs(current.y-old.y)<=Math.min(current.height,old.height)*0.6&&
 Math.max(current.x,old.x)-Math.min(current.x+current.width,old.x+old.width)<=Math.min(current.height,old.height)*2)
function readHorizontalStrokes(svg:string):Stroke[]{
 const out:Stroke[]=[]
 for(const path of svg.matchAll(/<path\b([^>]*)\/>/g)){
  const a=attrs(path[1]!),width=Number(a['stroke-width'])
  if(/^rgb\(0%,\s*0%,\s*0%\)$/.test(a.fill??'')&&Number(a['fill-opacity']??1)>0.9&&!a.transform){
   // Cairo emits a filled PDF rectangle as four orthogonal corners.
   const rect=/^M ([\d.]+) ([\d.]+) L ([\d.]+) ([\d.]+) L ([\d.]+) ([\d.]+) L ([\d.]+) ([\d.]+) Z(?: M [\d.]+ [\d.]+)?\s*$/.exec(a.d??'')
   if(rect){
    const xs=new Set([rect[1],rect[3],rect[5],rect[7]].map(Number)),ys=new Set([rect[2],rect[4],rect[6],rect[8]].map(Number))
    if(xs.size===2&&ys.size===2&&Number(rect[2])===Number(rect[4])&&Number(rect[3])===Number(rect[5])&&Number(rect[6])===Number(rect[8])&&Number(rect[7])===Number(rect[1])){
     const top=Math.min(...ys),bottom=Math.max(...ys)
     out.push({left:Math.min(...xs),right:Math.max(...xs),y:(top+bottom)/2,width:bottom-top})
    }
   }
  }
  if(a.fill!=='none'||!(/^(?:#000000|rgb\(0%,\s*0%,\s*0%\))$/.test(a.stroke??''))||a['stroke-dasharray']||Number(a['stroke-opacity']??1)<=0.9||!Number.isFinite(width)||width<=0)continue
  const d=/^M\s+(-?[\d.]+)\s+(-?[\d.]+)\s+L\s+(-?[\d.]+)\s+(-?[\d.]+)\s*$/.exec(a.d??'')
  const m=/^matrix\((-?[\d.]+), 0, 0, (-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\)$/.exec(a.transform??'')
  if(!d||a.transform&&!m)continue
  const [x1,y1,x2,y2]=d.slice(1).map(Number) as [number,number,number,number]
  const [sx,sy,dx,dy]=m?m.slice(1).map(Number):[1,1,0,0]
  if(![x1,y1,x2,y2,sx,sy,dx,dy].every(Number.isFinite)||sx!<=0||sy===0||Math.abs(sx!-Math.abs(sy!))>0.000001||Math.abs((y1-y2)*sy!)>0.35)continue
  out.push({left:Math.min(x1,x2)*sx!+dx!,right:Math.max(x1,x2)*sx!+dx!,y:y1*sy!+dy!,width:width*Math.abs(sy!)})
 }
 return out
}
const struck=(a:TextAmount,lines:Stroke[])=>lines.some(s=>
 s.width>0&&s.width<=a.height/3&&s.y>=a.y+a.height*0.25&&s.y<=a.y+a.height*0.72&&
 Math.min(a.x+a.width,s.right)-Math.max(a.x,s.left)>=a.width*0.8&&s.right-s.left<=a.width*1.5)
const escape=(v:string)=>v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')

export function resolveCiliaVisualRevisions(layout:string,pages:ReturnType<typeof readCiliaColoredAmounts>,svgByPage:Map<number,string>){
 const revisions:CiliaPdfRevisionEvidence[]=[],issues:string[]=[],review:CiliaPdfRevisionReview[]=[]
 const normalized=layout.split('\f').map((page,index)=>{
  const svg=svgByPage.get(index+1)
  if(!svg)return page
  const marks=readHorizontalStrokes(svg),amounts=pages.get(index+1)??[]
  const lines=page.split('\n'),original=[...lines]
  const evidence=(a:TextAmount,isStruck:boolean):CiliaPdfVisualAmount=>({raw:a.raw,value:ciliaPdfMoney(a.raw)!,color:a.color,x:a.x,y:a.y,struck:isStruck})
  const unresolved=(reason:CiliaPdfRevisionReview['reason'],amounts:TextAmount[])=>{
   issues.push(reason)
   review.push({page:index+1,reason,amounts:amounts.map(amount=>evidence(amount,struck(amount,marks)))})
  }
  const candidates:{current:TextAmount;previous:TextAmount}[]=[]
  for(const current of amounts.filter(a=>orange(a.color))){

   const adjacent=amounts.filter(a=>!orange(a.color)&&neighbors(current,a))
   if(!adjacent.length){unresolved('REVISION_VISUAL_UNPAIRED',[current]);continue}
   const struckNeighbors=adjacent.filter(amount=>struck(amount,marks))
   const verticalNeighbors=struckNeighbors.filter(amount=>vertical(current,amount))
   const eligible=verticalNeighbors.length?verticalNeighbors:struckNeighbors
   const candidate=eligible[0]
   if(eligible.length!==1||!candidate||struck(current,marks)||
     amounts.some(a=>a!==current&&orange(a.color)&&(vertical(current,candidate)?vertical(a,candidate):neighbors(a,candidate)))){
    unresolved('REVISION_VISUAL_AMBIGUOUS',[current,...adjacent]);continue
   }
   candidates.push({current,previous:candidate})
  }
  type Edit={line:number;start:number;length:number;text:string}
  const edits:Edit[]=[]
  const seen=new Set<string>()
  for(const {current,previous:candidate} of candidates){
   const stacked=vertical(current,candidate)
   const key=JSON.stringify([stacked,candidate.raw,current.raw])
   if(seen.has(key))continue
   seen.add(key)
   const same=candidates.filter(p=>vertical(p.current,p.previous)===stacked&&p.previous.raw===candidate.raw&&p.current.raw===current.raw)
    .sort((a,b)=>Math.abs(a.current.y-b.current.y)<2?a.current.x-b.current.x:a.current.y-b.current.y)
   const overlap=Math.min(candidate.x+candidate.width,current.x+current.width)>Math.max(candidate.x,current.x)
   const pattern=(raw:string)=>escape(raw).replace(/ +/g,'[ \t]*')
   const old=pattern(candidate.raw),now=pattern(current.raw)
   const pair=new RegExp('(?<!\\S)(?:'+old+'[ \t]*'+now+'|'+now+'[ \t]*'+old+')(?![\\d.,/])','g')
   const hits:{i:number;start:number;length:number;continuations:number;oldLine?:number;oldStart?:number;oldLength?:number}[]=
    stacked?[]:original.flatMap((line,i)=>[...line.matchAll(pair)].map(m=>({i,start:m.index!,length:m[0].length,continuations:0})))
   if(stacked){
    const cells=(line:string,number:string)=>[...line.matchAll(new RegExp('(?<!\\S)'+number+'(?![\\d.,/])','g'))]
    for(const [oldLine,value] of original.entries()){
     const older=cells(value,old)
     for(const prior of older){
      const aligned=[] as {i:number;latest:RegExpMatchArray}[]
      for(let i=oldLine+1;i<=oldLine+3&&i<original.length;i++){
       for(const latest of cells(original[i]!,now))if((Math.abs(prior.index!+prior[0].length-latest.index!-latest[0].length)<=3||Math.abs(prior.index!-latest.index!)<=3||
        i>oldLine+1&&Math.abs(prior.index!-latest.index!)<=8&&
        original.slice(oldLine+1,i).some(line=>/(?:TOTAL GERAL|LIQUIDO|L[IÍ]QUIDO|PE[ÇC]AS PELA)/i.test(line)&&!line.includes('R$')))&&
        !original.slice(oldLine+1,i).some(line=>[...line.matchAll(new RegExp(MONEY_SOURCE,'g'))].some(m=>
         m.index!<prior.index!+prior[0].length&&m.index!+m[0].length>prior.index!)))aligned.push({i,latest})
      }
      if(aligned.length!==1)continue
      const {i,latest}=aligned[0]!
      hits.push({i,start:latest.index!,length:latest[0].length,continuations:0,oldLine,oldStart:prior.index!,oldLength:prior[0].length})
     }
    }
   }
   // Poppler may place a horizontally overlapping amount on a second
   // layout line. Accept an isolated continuation only where the runs overlap.
   if(!stacked&&!hits.length&&overlap){
    for(const [i,line] of original.entries()){
     for(const [a,b] of [[old,now],[now,old]]){
      const match=new RegExp('(?<!\\S)'+a+'\\s*$').exec(line)
      if(match&&line.slice(0,match.index).trim()&&new RegExp('^\\s*'+b+'\\s*$').test(original[i+1]??''))
       hits.push({i,start:match.index,length:match[0].length,continuations:1})
     }
    }
   }
   // Newer Poppler releases can keep both currency symbols on the label
   // line and emit the numeric parts on their own lines. The contiguous
   // fragment must contain exactly the symbols and numbers from this pair.
   if(!stacked&&!hits.length&&overlap){
    const parts=[candidate.raw,current.raw].map(raw=>/^([+-]?\s*R\$)\s*(\d[\d.]*,\d{2})$/.exec(raw))
    if(parts.every(m=>m!==null)){
     const symbols=parts.map(m=>m![1]!.replace(/\s/g,'')).sort().join('|')
     const values=parts.map(m=>m![2]!).sort().join('|')
     for(const [i,line] of original.entries()){
      const match=/(?<!\S)((?:[+-]\s*)?R\$)\s+((?:[+-]\s*)?R\$)\s*$/.exec(line)
      if(!match||!line.slice(0,match.index).trim())continue
      const actualSymbols=match.slice(1).map(symbol=>symbol.replace(/\s/g,'')).sort().join('|')
      const numericLines=original.slice(i+1,i+3).map(value=>value.trim())
      if(actualSymbols===symbols&&numericLines.sort().join('|')===values)
       hits.push({i,start:match.index,length:match[0].length,continuations:2})
     }
    }
   }
   // Identical amounts are linked by their order within the page and
   // column, with a complete one-to-one layout mapping and no span reuse.
   if(hits.length!==same.length||same.some((p,j)=>j>0&&
      (Math.abs(p.current.y-same[j-1]!.current.y)<2)!==(hits[j]!.i===hits[j-1]!.i))){
    unresolved('REVISION_LAYOUT_AMBIGUOUS',[candidate,current]);continue
   }
   for(const [j,hit] of hits.entries()){
    const {i,start,length,continuations,oldLine,oldStart,oldLength}=hit,pair=same[j]!
    const next=[{line:i,start,length,text:pair.current.raw}]
    if(oldLine!==undefined)next.push({line:oldLine,start:oldStart!,length:oldLength!,text:''})
    for(let n=1;n<=continuations;n++)next.push({line:i+n,start:0,length:original[i+n]!.length,text:''})
    if(next.some(e=>edits.some(prior=>prior.line===e.line&&prior.start<e.start+e.length&&e.start<prior.start+prior.length))){
     unresolved('REVISION_LAYOUT_AMBIGUOUS',[candidate,current]);continue
    }
    edits.push(...next)
    revisions.push({page:index+1,line:i+1,column:start,rawLines:original.slice(oldLine??i,i+1+continuations),
     ...(oldLine!==undefined?{previousLine:oldLine+1}:{}),previous:evidence(pair.previous,true),current:evidence(pair.current,false)})
   }
  }
  for(const e of edits.sort((a,b)=>b.line-a.line||b.start-a.start)){
   const line=lines[e.line]!
   lines[e.line]=line.slice(0,e.start)+e.text.padEnd(e.length)+line.slice(e.start+e.length)
  }
  return lines.join('\n')
 }).join('\f')
 return {layout:normalized,revisions,review,issues:[...new Set(issues)]}
}
