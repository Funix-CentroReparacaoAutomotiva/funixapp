import {useEffect,useState} from 'react'
import type {CustomerRecord} from '../shared/customer'
import {api} from './api'

type CustomerSuggestion = CustomerRecord & {ownerName?:string}

export function useCustomerSuggestions(kind:CustomerRecord['kind'], query:string, enabled:boolean) {
 const [result,setResult]=useState<{kind:typeof kind;query:string;items:CustomerSuggestion[]}>()
 useEffect(()=>{
   if(!enabled||query.trim().length<2)return
   const controller=new AbortController()
   const timer=setTimeout(()=>{
     void api<{items:CustomerSuggestion[]}>('/api/customer-records?kind='+kind+'&q='+encodeURIComponent(query),{signal:controller.signal})
       .then(({items})=>{if(!controller.signal.aborted)setResult({kind,query,items})})
       .catch(()=>{})
   },250)
   return ()=>{clearTimeout(timer);controller.abort()}
 },[kind,query,enabled])
 return enabled&&result?.kind===kind&&result.query===query?result.items:[]
}
