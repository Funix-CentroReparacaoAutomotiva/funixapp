import {readFileSync} from 'node:fs'
import {randomBytes,scryptSync,timingSafeEqual} from 'node:crypto'

// A regular Central session alone cannot read the private review.
export function knowledgeReview(origin:string, password:string|undefined, now:()=>number){
  const file=process.env.FUNIX_REVIEW_HTML
  const secret=process.env.FUNIX_REVIEW_PASSWORD
  if(!file||!secret||secret===password||secret.length<16||secret.length>256||
    !(origin==='https://hml.funix.com.br'||(process.env.NODE_ENV!=='production'&&origin==='http://127.0.0.1:5173')))return
  const salt=randomBytes(16), expected=scryptSync(secret,salt,32)
  const grants=new Map<string,number>()
  let failures=0, until=0
  return {
    unlock(cookie:string,value:unknown){
      const t=now()
      if(t>=until){failures=0;until=t+900000}
      if(failures>=8)return 429
      failures++
      if(typeof value!=='string'||value.length>256||!timingSafeEqual(scryptSync(value,salt,32),expected))return 403
      failures--
      for(const [key,end] of grants)if(end<=t)grants.delete(key)
      grants.set(cookie,t+900000)
      return 200
    },
    revoke(cookie:string){grants.delete(cookie)},
    read(cookie:string){
      if((grants.get(cookie)??0)<=now())return
      return readFileSync(file)
    }
  }
}
