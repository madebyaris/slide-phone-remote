/* Same-origin relay for slide-phone-remote (Vercel Edge Function).
   It forwards ONLY topic URLs made by remote-core.js ("sr-" + 48 hex characters) to ntfy.sh:
     POST /api/relay/<topic>            send one message
     GET  /api/relay/<topic>/sse        stream messages
     GET  /api/relay/<topic>/json?poll=1&since=...   short poll
   Why: some networks block or rate-limit ntfy.sh per client IP. Your own domain usually works,
   and ntfy.sh then sees the Vercel egress IP instead of a shared mobile-carrier IP. */
export const config={runtime:'edge'};
const UPSTREAM='https://ntfy.sh';
const TOPIC=/^sr-[0-9a-f]{48}$/;
const H={'cache-control':'no-store, no-transform','x-content-type-options':'nosniff'};
export default async function handler(req){
  const url=new URL(req.url);
  const p=(url.searchParams.get('p')||'').replace(/^\/+|\/+$/g,'').split('/');
  const topic=p[0],kind=p[1]||'';
  if(!TOPIC.test(topic)||p.length>2||(kind&&kind!=='sse'&&kind!=='json'))return new Response('not found',{status:404,headers:H});
  const q=new URLSearchParams();
  const since=url.searchParams.get('since');if(since&&/^[A-Za-z0-9_-]{1,40}$/.test(since))q.set('since',since);
  if(url.searchParams.get('poll')==='1')q.set('poll','1');
  if(req.method==='POST'){
    if(kind)return new Response('method not allowed',{status:405,headers:H});
    const body=await req.text();
    if(body.length>3000)return new Response('too large',{status:413,headers:H});
    const up=await fetch(UPSTREAM+'/'+topic,{method:'POST',body});
    return new Response(await up.text(),{status:up.status,headers:{...H,'content-type':'application/json'}});
  }
  if(req.method==='GET'&&kind){
    const up=await fetch(UPSTREAM+'/'+topic+'/'+kind+(q.toString()?'?'+q:''),{signal:req.signal});
    return new Response(up.body,{status:up.status,headers:{...H,'content-type':up.headers.get('content-type')||'text/plain'}});
  }
  return new Response('method not allowed',{status:405,headers:H});
}
