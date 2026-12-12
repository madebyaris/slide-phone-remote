/* slide-phone-remote: shared pairing + transport (no secrets in this file).
   Password -> PBKDF2-SHA256 (150,000 rounds, Web Crypto) -> 512 bits.
   bits[0..32)  -> SHA-256 -> private topic name on the relay (ntfy, HTTPS + SSE)
   bits[32..64) -> HMAC-SHA256 key. Every message is signed and checked.
   The salt contains a namespace (prefix + page origin), so two decks that use the
   same password still get different topics and keys.

   Optional config, set BEFORE this script loads:
     window.SLIDE_REMOTE_CONFIG = {
       relay:  'https://ntfy.sh',   // any ntfy server, for example your own
       prefix: 'slide-remote',      // change it to make your namespace unique
       origin: location.origin      // override only if the Mac and phone see different origins
     };
*/
(function(){
'use strict';
var CFG=window.SLIDE_REMOTE_CONFIG||{};
var RELAY=String(CFG.relay||'https://ntfy.sh').replace(/\/+$/,'');
var PREFIX=String(CFG.prefix||'slide-remote');
var ORIGIN=String(CFG.origin||location.origin);
var NAMESPACE=PREFIX+'|'+ORIGIN;
var SALT='slide-phone-remote-v1|'+NAMESPACE;
var ITER=150000, MAXSKEW=10*60*1000;
var enc=new TextEncoder();
function b64u(buf){var u=new Uint8Array(buf),s='';for(var i=0;i<u.length;i++)s+=String.fromCharCode(u[i]);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
function unb64u(s){s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';var b=atob(s),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u}
function hex(buf){return Array.prototype.map.call(new Uint8Array(buf),function(x){return x.toString(16).padStart(2,'0')}).join('')}
async function fromBits(bits){
  var topic='sr-'+hex(await crypto.subtle.digest('SHA-256',bits.slice(0,32))).slice(0,48);
  var mac=await crypto.subtle.importKey('raw',bits.slice(32,64),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  return {topic:topic,mac:mac,raw:b64u(bits)};
}
async function deriveFromPassword(pw){
  var km=await crypto.subtle.importKey('raw',enc.encode(pw),'PBKDF2',false,['deriveBits']);
  var bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode(SALT),iterations:ITER},km,512);
  return fromBits(new Uint8Array(bits));
}
function deriveFromRaw(raw){return fromBits(unb64u(raw))}
function rid(){var a=new Uint8Array(9);crypto.getRandomValues(a);return b64u(a)}
async function seal(keys,obj){
  var p=enc.encode(JSON.stringify(obj));
  var sig=await crypto.subtle.sign('HMAC',keys.mac,p);
  return b64u(p)+'.'+b64u(sig);
}
async function open(keys,text){
  try{
    var parts=String(text).trim().split('.');if(parts.length!==2)return null;
    var p=unb64u(parts[0]),sig=unb64u(parts[1]);
    if(!(await crypto.subtle.verify('HMAC',keys.mac,sig,p)))return null;
    var o=JSON.parse(new TextDecoder().decode(p));
    if(!o||o.v!==1||typeof o.id!=='string'||typeof o.t!=='number')return null;
    if(Math.abs(Date.now()-o.t)>MAXSKEW)return null;
    return o;
  }catch(e){return null}
}
/* Channel: role is 'presenter' or 'remote'. Ignores its own role, replays and any bad signature. */
function Channel(keys,role,cb){
  var self=this,es=null,stopped=false,seen=new Set(),lastBeat=0,wd=null,retry=null;
  self.live=false;
  function setLive(v){if(self.live!==v){self.live=v;cb.onstatus&&cb.onstatus(v)}}
  function connect(){
    if(stopped)return;
    try{es&&es.close()}catch(e){}
    es=new EventSource(RELAY+'/'+keys.topic+'/sse');
    lastBeat=Date.now();
    es.onopen=function(){lastBeat=Date.now();setLive(true);cb.onopen&&cb.onopen()};
    es.addEventListener('open',function(){lastBeat=Date.now();setLive(true)});
    es.addEventListener('keepalive',function(){lastBeat=Date.now();setLive(true)});
    es.onerror=function(){setLive(false);if(es.readyState===2){clearTimeout(retry);retry=setTimeout(connect,2000)}};
    es.onmessage=async function(ev){
      lastBeat=Date.now();
      var d;try{d=JSON.parse(ev.data)}catch(e){return}
      if(d.event!=='message'||!d.message)return;
      var o=await open(keys,d.message);
      if(!o||o.r===role||seen.has(o.id))return;
      seen.add(o.id);if(seen.size>500)seen.delete(seen.values().next().value);
      cb.onmessage&&cb.onmessage(o);
    };
  }
  self.start=function(){stopped=false;connect();clearInterval(wd);wd=setInterval(function(){if(Date.now()-lastBeat>100000){setLive(false);connect()}},10000)};
  self.reconnect=function(){connect()};
  self.stop=function(){stopped=true;clearInterval(wd);clearTimeout(retry);try{es&&es.close()}catch(e){}setLive(false)};
  self.send=async function(obj){
    var m=await seal(keys,Object.assign({v:1,r:role,id:rid(),t:Date.now()},obj));
    for(var k=0;k<3;k++){
      try{
        var r=await fetch(RELAY+'/'+keys.topic+'?cache=no',{method:'POST',body:m,keepalive:true});
        if(r.ok)return true;
        if(r.status===429){cb.onerror&&cb.onerror('rate-limit');return false}
      }catch(e){}
      await new Promise(function(res){setTimeout(res,300*(k+1))});
    }
    cb.onerror&&cb.onerror('send-failed');return false;
  };
}
window.SlideRemote={deriveFromPassword:deriveFromPassword,deriveFromRaw:deriveFromRaw,Channel:Channel,
  KEY:'slide-remote-key',RELAY:RELAY,NAMESPACE:NAMESPACE};
})();
