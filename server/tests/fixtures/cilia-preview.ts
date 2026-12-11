// Fully synthetic fixtures. A minimal native PDF is generated in memory,
// avoiding any dependency on real insurer files or proprietary artwork.
const tag=(name:string,value:string)=>'<'+name+'>'+value+'</'+name+'>'
const fields=(v:Record<string,string>)=>Object.entries(v).map(([k,x])=>tag(k,x)).join('')
const group=(k:string,v:string,t:string)=>tag(k,fields({valor:v,tempo:t}))
const section=(name:string,on:boolean)=>tag(name,[
 group('troca_e_remocao_instalacao',on?'80':'0',on?'2':'0'),group('pintura','0','0'),group('reparacao','0','0'),group('funilaria',on?'80':'0',on?'2':'0'),
 ...['vidracaria','tapecaria','eletrica','mecanica'].map(k=>group(k,'0','0')),
 fields({valor_servico_manual:'0',valor_fornecimento_oficina:'0',valor_fornecimento_seguradora:on?'200':'0',valor_total:on?'280':'0'})
].join(''))
export const xml=()=>Buffer.from(tag('orcamento',[
 fields({numero_orcamento:'QA-CILIA',versao_orcamento:'1',numero_sinistro:'QA-EVENT',status:'Revisao',nome_da_versao:'Inicial',data_criacao_orcamento:'QA',data_alteracao_status_orcamento:'QA',tipo_do_processo:'Terceiro'}),
 tag('seguradora',fields({nome:'ASSOCIACAO TESTE',cnpj:'00000000000000'})),tag('veiculo',fields({placa:'ZZZ0Z00',chassi:'TESTE',nome_veiculo:'QA',cor:'BRANCA',tipo_pintura:'Comum'})),
 tag('padrao_mao_de_obra',fields({valor_hora_mao_de_obra:'40',valor_hora_reparacao:'30',valor_hora_pintura_tricoat:'60',valor_hora_pintura:'50',majoracao:'0',desconto:'0'})),
 tag('itens_orcamento',tag('item',fields({tipo_item:'Peça',tipo:'Impacto',codigo:'QA-1',nome:'CAPÔ',troca:'true',remocao_instalacao:'true',pintura:'false',reparacao:'false',inclusao_manual:'true',preco:'200',preco_liquido:'200',percentual_desconto:'0',quantidade:'1',tipo_remocao_instalacao:'Funilaria',hora_remocao_instalacao:'2',hora_reparacao:'',hora_pintura:'',fornecimento:'Associação'}))),
 tag('resumo_geral',section('totais_em_impacto',true)+section('totais_sem_cobertura',false)+section('totais_sob_analise',false)),tag('total_do_orcamento',fields({valor_bruto_pecas:'0',valor_desconto:'0',valor_desconto_pecas_manuais:'0',valor_liquido_mao_de_obra:'80',valor_total_geral:'280',valor_pecas_pela_oficina:'0',valor_franquia:'0',valor_deducao:'0',valor_total_liquido_geral:'80'}))
].join('')))
export const fieldsAt=(cells:readonly [number,string][])=>cells.reduce((line,[pos,v])=>line.padEnd(pos)+v,'')
export const pdfLines=()=>[
 'ITENS DO TIPO IMPACTO - AREA DE IMPACTO 1','',
 fieldsAt([[0,'OPERACOES'],[30,'QTD.'],[40,'CODIGO'],[64,'TITULO'],[110,'FORNECIMENTO'],[130,'PRECO'],[150,'DESCONTO'],[170,'PRECO LIQUIDO']]),'',
 fieldsAt([[0,'P 0,80'],[30,'1'],[40,'QA-2'],[64,'CAPÔ'],[110,'Oficina'],[130,'-'],[150,'-'],[170,'-']]),'',
 'Troca / R&I     Pintura     Reparacao'
]
export function pdf(lines=pdfLines(),pages=1):Buffer{
 return pdfPages(Array.from({length:pages},()=>lines))
}
type PdfLine=string|{commands:string}|{text:string;revisions:readonly {column:number;previous:string;current:string;strike?:boolean;orange?:boolean;offset?:number}[]}
export function pdfPages(pages:readonly (readonly PdfLine[])[],height=750,width=1300):Buffer{
 const draw=(text:string,x:number,y:number)=>'BT /F1 10 Tf 1 0 0 1 '+x+' '+y+' Tm ('+text.replace(/[\\()]/g,'\\$&')+') Tj ET'
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids ['+pages.map((_,i)=>(5+i*2)+' 0 R').join(' ')+'] /Count '+pages.length+' >>','<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>']
 for(const [pageIndex,lines] of pages.entries()){
  const content=lines.map((line,i)=>{
   const y=height-50-i*18
   if(typeof line==='string')return draw(line,20,y)
   if('commands' in line)return line.commands
   return [draw(line.text,20,y),...line.revisions.map(({column,previous,current,strike=true,orange=true,offset})=>{
    const x=20+column*6,next=x+(offset??(previous.length+2)*6)
    return '0 0 0 rg '+draw(previous,x,y)+(strike?' 0 0 0 RG 0.65 w '+x+' '+(y+3)+' m '+(x+previous.length*6)+' '+(y+3)+' l S':'')+
     (orange?' 0.93 0.38 0.05 rg ':' 0 0 0 rg ')+draw(current,next,y)+' 0 0 0 rg'
   })].join('\n')
  }).join('\n')
  objects.push('<< /Length '+Buffer.byteLength(content,'latin1')+' >>\nstream\n'+content+'\nendstream',
   '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+width+' '+height+'] /Resources << /Font << /F1 3 0 R /F2 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> /F3 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> >> >> /Contents '+(4+pageIndex*2)+' 0 R >>')
 }
 let out='%PDF-1.4\n',offsets=[0]
 for(const [i,o] of objects.entries()){offsets.push(Buffer.byteLength(out,'latin1'));out+=(i+1)+' 0 obj\n'+o+'\nendobj\n'}
 const xref=Buffer.byteLength(out,'latin1')
 out+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n'
 return Buffer.from(out,'latin1')
}
export const upload=(format:'xml'|'pdf',bytes:Buffer,steering:'left'|'right'|'unknown'='left')=>({format,fileBase64:bytes.toString('base64'),steering})

// Independent accounting example; entirely synthetic, unrelated to the input
// operations and fixture XML. Deliberately reports a total including partner
// parts, then deducts those parts in the footer.
export const pdfSummaryLines=()=>[
 'RESUMO GERAL',
 fieldsAt([[0,'MÃO DE OBRA (IMPACTO)'],[82,'PEÇAS (IMPACTO)'],[150,'TOTAL DO ORÇAMENTO']]),
 fieldsAt([[82,'Bruto de Peças (Oficina)'],[114,'R$ 125,00'],[150,'Peças pela Oficina'],[185,'R$ 100,00']]),
 fieldsAt([[82,'Descontos (Oficina)'],[114,'- R$ 25,00'],[150,'Peças pela Associação'],[185,'+ R$ 200,00']]),
 fieldsAt([[82,'Líquido de Peças (Oficina)'],[114,'R$ 100,00'],[150,'Líquido de Mão de Obra'],[185,'+ R$ 700,00']]),
 fieldsAt([[82,'Bruto de Peças (Associação)'],[114,'R$ 250,00'],[150,'Total Geral'],[185,'R$ 1.000,00']]),
 fieldsAt([[82,'Descontos (Associação)'],[114,'- R$ 50,00']]),
 fieldsAt([[82,'Líquido de Peças (Associação)'],[114,'R$ 200,00']]),
 '',
 fieldsAt([[25,'R$ 1.000,00'],[84,'R$ 200,00'],[164,'R$ 800,00']]),
 fieldsAt([[25,'Total Geral'],[84,'Peças pela Associação'],[164,'Líquido Geral']])
]

export function pdfBatchLines(){
 const lines=pdfLines()
 lines.splice(5,0,'',fieldsAt([[0,'P 1,60'],[30,'1'],[40,'QA-3'],[64,'TAMPA TRASEIRA'],[110,'Oficina'],[130,'-'],[150,'-'],[170,'-']]))
 return lines
}

// Observed layout with entirely synthetic hourly rates.
export const pdfHourlyRateLines=()=>[
 fieldsAt([[0,'Tabela QA'],[65,'Mão de obra'],[96,'Reparação'],[130,'Pintura (Comum)']]),
 fieldsAt([[0,'Contrato sintético'],[65,'R$ 40,00/h'],[96,'R$ 35,00/h'],[130,'R$ 50,00/h']])
]

// Synthetic aligned vehicle columns; no real identifiers beyond existing QA
// fixtures. Values can be directly below or after right-hand metadata.
export const pdfVehicleLines=(plate='ZZZ-0Z00')=>[
 fieldsAt([[0,'Placa'],[20,'Cor'],[40,'Chassi'],[70,'Quilometragem'],[100,'Combustível']]),
 '',fieldsAt([[120,'QA']]),
 fieldsAt([[0,plate],[20,'BRANCA'],[40,'CHASSI QA'],[70,'0'],[100,'25%']])
]
export function pdfReconciledLaborLines(plate='ZZZ-0Z00',operation='P 0,80',labor='40'){
 const money=(n:number)=>n.toFixed(2).replace('.',',')
 const summary=pdfSummaryLines().map(line=>line.replace('700,00',money(Number(labor))).replaceAll('1.000,00',money(Number(labor)+300)).replace('800,00',money(Number(labor)+100)))
 const rows=pdfLines().map(line=>line.startsWith('P 0,80')?operation.padEnd(30)+line.slice(30):line)
 return [...pdfVehicleLines(plate),...pdfHourlyRateLines(),...rows,...summary]
}

/** Independently composed, aligned summary; do not rewrite labor tariff strings. */
export function pdfLaborOnlyLines(){
 const summary=[
  'RESUMO GERAL',
  fieldsAt([[0,'MÃO DE OBRA (IMPACTO)'],[82,'PEÇAS (IMPACTO)'],[150,'TOTAL DO ORÇAMENTO']]),
  fieldsAt([[82,'Bruto de Peças (Oficina)'],[114,'R$ 0,00'],[150,'Peças pela Oficina'],[185,'R$ 0,00']]),
  fieldsAt([[82,'Descontos (Oficina)'],[114,'- R$ 0,00'],[150,'Peças pela Associação'],[185,'+ R$ 200,00']]),
  fieldsAt([[82,'Líquido de Peças (Oficina)'],[114,'R$ 0,00'],[150,'Líquido de Mão de Obra'],[185,'+ R$ 40,00']]),
  fieldsAt([[82,'Bruto de Peças (Associação)'],[114,'R$ 250,00'],[150,'Total Geral'],[185,'R$ 240,00']]),
  fieldsAt([[82,'Descontos (Associação)'],[114,'- R$ 50,00']]),
  fieldsAt([[82,'Líquido de Peças (Associação)'],[114,'R$ 200,00']]),
  '',fieldsAt([[25,'R$ 240,00'],[84,'R$ 200,00'],[164,'R$ 40,00']]),
  fieldsAt([[25,'Total Geral'],[84,'Peças pela Associação'],[164,'Líquido Geral']])
 ]
 return [...pdfVehicleLines(),...pdfHourlyRateLines(),...pdfLines(),...summary]
}
