import {useId,useState} from 'react'
import type {CustomerReference} from '../shared/customer'
import {fabricationYearInput, montadoraSuggestions, vehicleSuggestions} from './vehicle-registration'

function VehicleIdentityFields({row, onChange, disabled, onFocus, onBlur}: {
 row: CustomerReference
 onChange: (row: CustomerReference) => void
 disabled?: boolean
 onFocus?: () => void
 onBlur?: () => void
}) {
 const list = useId()
 const legacyBrand = montadoraSuggestions.find(brand =>
   row.text.toLocaleLowerCase('pt-BR').startsWith(brand.toLocaleLowerCase('pt-BR') + ' '))
 const brand = row.brand ?? legacyBrand ?? ''
 const model = row.model ?? (legacyBrand ? row.text.slice(legacyBrand.length + 1) : row.text)
 const models=vehicleSuggestions(brand)
 const outsideList=(name:string,options:readonly string[])=>name.trim()&&!options.some(item=>
   item.localeCompare(name.trim(),'pt-BR',{sensitivity:'base'})===0)
 const update = (nextBrand: string, nextModel: string) => onChange({
   ...row, brand: nextBrand, model: nextModel, text: [nextBrand.trim(), nextModel.trim()].filter(Boolean).join(' '),
 })
 return <>
   <label>Montadora<input list={list+'-brands'} value={brand} maxLength={120} disabled={disabled}
     onFocus={onFocus} onBlur={onBlur} onChange={event=>update(event.target.value, model)}/>
     {outsideList(brand,montadoraSuggestions)&&<small className="vehicle-new-reference">Fora das sugestões</small>}</label>
   <datalist id={list+'-brands'}>{montadoraSuggestions.map(name=><option key={name} value={name}/>)}</datalist>
   <label>Modelo<input list={list+'-models'} value={model} maxLength={120} disabled={disabled}
     onFocus={onFocus} onBlur={onBlur} onChange={event=>update(brand, event.target.value)}/>
     {outsideList(model,models)&&<small className="vehicle-new-reference">Fora das sugestões</small>}</label>
   <datalist id={list+'-models'}>{models.map(name=><option key={name} value={name}/>)}</datalist>
 </>
}
function VehicleYear({label,year,onChange,disabled}:{label:string;year?:string|null;onChange:(year:string)=>void;disabled?:boolean}) {
 const prefix=year?.startsWith('19')?'19':'20'
 const suffix=year?.startsWith(prefix)?year.slice(2):''
 return <label className="vehicle-year-label">{label}<span className="vehicle-year-control"><span aria-hidden="true">{prefix}</span><input aria-label={label} aria-description={`Prefixo ${prefix}. Informe os dois últimos dígitos.`} inputMode="numeric" pattern="[0-9]{2}" placeholder="__" maxLength={2} value={suffix} disabled={disabled}
  onChange={e=>{const digits=e.target.value.replace(/[^0-9]/g,'').slice(0,2);onChange(fabricationYearInput(digits))}}
  onPaste={e=>{const full=e.clipboardData.getData('text').trim();if(/^(19|20)\d{2}$/.test(full)){e.preventDefault();onChange(full)}}}/></span></label>
}
function validModelYear(fabrication?:string|null,model?:string|null){return !!fabrication&&/^\d{4}$/.test(fabrication)&&(model===fabrication||model===String(Number(fabrication)+1))}
function ModelYearChoice({fabrication,year,onChange,disabled}:{fabrication?:string|null;year?:string|null;onChange:(v:string)=>void;disabled?:boolean}){
 const group=useId()
 const known=!!fabrication&&/^(19|20)\d{2}$/.test(fabrication)
 const options=[
  {slot:'empty',value:'',label:'Não informado',enabled:true},
  {slot:'same',value:fabrication??'',label:known?fabrication!:'Mesmo ano',enabled:known},
  {slot:'next',value:known?String(Number(fabrication)+1):'',label:known?String(Number(fabrication)+1):'Ano seguinte',enabled:known&&Number(fabrication)<2099},
 ]
 if(year&&!validModelYear(fabrication,year))options.push({slot:'legacy',value:year,label:year,enabled:true})
 return <fieldset className="visible-model-year" disabled={disabled}>
   <legend>Ano do modelo</legend>
   <div className="model-year-options">{options.map(({slot,value,label,enabled})=><label key={slot}>
     <input type="radio" name={group} value={value} disabled={!enabled} checked={enabled&&(year??'')===value}
       onChange={()=>onChange(value)}/><span>{label}</span>
   </label>)}</div>
 </fieldset>
}

export function VehicleFields({row,onChange,disabled,onFocus,onBlur}:{
 row:CustomerReference
 onChange:(row:CustomerReference)=>void
 disabled:boolean
 onFocus?:()=>void
 onBlur?:()=>void
}){
 const [plateHelp,setPlateHelp]=useState(false)
 const plateValid=/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/i.test(row.plate??'')
 const plateMessage=plateValid?'Formato de placa válido. Não confirma a existência do veículo.':'Formato de placa inválido ou incompleto. Confira os caracteres.'
 const helpId=useId()
 return <div className="smart-free vehicle-fields">
   <div className="vehicle-plate-field"><label>Placa<span className="vehicle-plate-input"><input aria-label="Placa" placeholder="ABC1D23" value={row.plate??''} disabled={disabled}
     maxLength={12} autoCapitalize="characters" onFocus={onFocus} onBlur={onBlur} onChange={e=>onChange({...row,plate:e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,7)})}/></span></label>{row.plate&&<button type="button" className={'plate-format-indicator '+(plateValid?'valid':'invalid')} aria-label={plateMessage} aria-expanded={plateHelp} aria-controls={helpId} onClick={()=>setPlateHelp(v=>!v)} onMouseEnter={()=>setPlateHelp(true)} onMouseLeave={()=>setPlateHelp(false)} onBlur={()=>setPlateHelp(false)}>{plateValid?'✓':'ⓘ'}</button>}{row.plate&&plateHelp&&<span id={helpId} role="status" className="plate-format-help">{plateMessage}</span>}</div>
   <div className="vehicle-model-fields"><VehicleIdentityFields row={row} onChange={onChange} disabled={disabled} onFocus={onFocus} onBlur={onBlur}/></div>
   <div className="smart-years"><VehicleYear label="Ano de fabricação" year={row.fabricationYear} disabled={disabled} onChange={year=>onChange({...row,fabricationYear:year,modelYear:validModelYear(year,row.modelYear)?row.modelYear:null})}/><ModelYearChoice fabrication={row.fabricationYear} year={row.modelYear} disabled={disabled} onChange={year=>onChange({...row,modelYear:year})}/></div>
 </div>
}
