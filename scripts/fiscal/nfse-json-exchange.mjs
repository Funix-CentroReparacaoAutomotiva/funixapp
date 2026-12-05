// Shared bounded HTTP exchange. Internal module: public wrappers choose fixed endpoints.
// Never retries, follows redirects, or interprets an HTTP response as fiscal authorization.
import { request } from 'node:https';
const LIMIT = 2 * 1024 * 1024 + 65536;

export function jsonExchange(url,{method,secureContext,timeoutMs,body,successStatus,additionalJsonStatuses=[]}) {
  return new Promise(resolve=>{
    let timer,req,settled=false;
    const finish=result=>{
      if(settled)return;
      settled=true;clearTimeout(timer);resolve(result);
    };
    const stop=reason=>{finish({kind:'transport_failure',reason});req?.destroy()};
    try{
      const headers={accept:'application/json'};
      if(body!==undefined){
        headers['content-type']='application/json';
        headers['content-length']=Buffer.byteLength(body);
      }
      req=request(url,{method,secureContext,rejectUnauthorized:true,agent:false,headers},res=>{
        res.on('error',()=>stop('response_error'));
        res.on('aborted',()=>stop('response_aborted'));
        const status=res.statusCode;
        if(status!==successStatus&&!additionalJsonStatuses.includes(status)){finish({kind:'http',status,body:null});res.destroy();return}
        const contentType=String(res.headers['content-type']??'').split(';')[0].trim().toLowerCase();
        if(contentType!=='application/json'){stop('unexpected_content_type');return}
        let size=0;const chunks=[];
        res.on('data',chunk=>{
          if(settled)return;
          size+=chunk.length;
          if(size>LIMIT){stop('response_limit');return}
          chunks.push(chunk);
        });
        res.on('end',()=>{
          if(settled)return;
          try{
            const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
            finish({kind:'http',status,body:parsed});
          }catch{stop('invalid_json')}
        });
      });
      req.on('error',()=>stop('request_error'));
      timer=setTimeout(()=>stop('timeout'),timeoutMs);
      req.end(body);
    }catch{stop('request_error')}
  });
}
