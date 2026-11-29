import {useEffect,useState} from 'react'

// Refresh only while the document is visible. Do not poll during edits or writes;
// a focus/visibility change makes information current when returning to the ERP.
export function useAutoRefresh(enabled=true,interval=15000) {
  const [version,setVersion]=useState(0)
  useEffect(()=>{
    if(!enabled)return
    const refresh=()=>{if(document.visibilityState==='visible')setVersion(v=>v+1)}
    const timer=window.setInterval(refresh,interval)
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refresh)
    return()=>{window.clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh)}
  },[enabled,interval])
  return version
}
