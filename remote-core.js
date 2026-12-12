/* slide-phone-remote: shared pairing + transport (no secrets in this file).

   Password -> PBKDF2-SHA256 (150,000 rounds, Web Crypto) -> 512 bits.
     bits[0..32)  -> SHA-256 -> private topic name on the relays
     bits[32..64) -> HMAC-SHA256 key. Every message is signed and checked.
   The salt contains a namespace (prefix + page origin), so two decks that use the
   same password still get different topics and keys.

   Two relays run at the same time. Whichever delivers first wins; duplicates are dropped.
     1. ntfy over HTTPS (port 443): POST to send, SSE to receive, short polling if SSE stalls.
     2. MQTT over secure WebSocket on a public broker (ports 8084 / 8884).
   If one relay is blocked, rate limited or asleep (iOS Safari suspends SSE), the other one works.

   Optional config, set BEFORE this script loads:
     window.SLIDE_REMOTE_CONFIG = {
       relays: ['https://ntfy.sh'],        // ntfy-compatible bases, tried in parallel (e.g. add '/api/relay' for the same-origin proxy)
       relay:  'https://ntfy.sh',          // single-relay shorthand; false = disable ntfy
       mqtt:   ['wss://broker.emqx.io:8084/mqtt','wss://broker.hivemq.com:8884/mqtt'], // false = disable MQTT
       prefix: 'slide-remote',             // change it to make your namespace unique
       origin: location.origin,            // override only if Mac and phone see different origins
       remotePath: 'remote.html',          // phone page, used by the presenter QR code
       total: 30, targetMinutes: 30, theme: {accent:'#3b5bdb'}
     };
*/
(function(){
'use strict';
var CFG=window.SLIDE_REMOTE_CONFIG||{};
var RELAYS=(Array.isArray(CFG.relays)?CFG.relays:(CFG.relay===false?[]:[CFG.relay||'https://ntfy.sh'])).map(function(u){return String(u).replace(/\/+$/,'')});
var MQTT=CFG.mqtt===false?[]:(Array.isArray(CFG.mqtt)?CFG.mqtt:['wss://broker.emqx.io:8084/mqtt','wss://broker.hivemq.com:8884/mqtt']);
var PREFIX=String(CFG.prefix||'slide-remote');
var ORIGIN=String(CFG.origin||location.origin);
var NAMESPACE=PREFIX+'|'+ORIGIN;
var SALT='slide-phone-remote-v1|'+NAMESPACE;
var ITER=150000, MAXSKEW=60*60*1000;
var enc=new TextEncoder(), dec=new TextDecoder();

/* ---- tiny event log, shown in the debug panels ---- */
var LOG=[];
function log(m){var t=new Date().toTimeString().slice(0,8);LOG.push(t+' '+m);if(LOG.length>60)LOG.shift();if(api.onlog)try{api.onlog(m)}catch(e){}}

/* ---- helpers ---- */
function b64u(buf){var u=new Uint8Array(buf),s='';for(var i=0;i<u.length;i++)s+=String.fromCharCode(u[i]);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
function unb64u(s){s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';var b=atob(s),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u}
function hex(buf){return Array.prototype.map.call(new Uint8Array(buf),function(x){return x.toString(16).padStart(2,'0')}).join('')}
/* iOS adds trailing spaces, capital letters and odd Unicode. Trim and normalise before hashing. */
function normalizePassword(s){return String(s||'').normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').trim()}
async function fromBits(bits){
  var h=hex(await crypto.subtle.digest('SHA-256',bits.slice(0,32)));
  var code=hex(await crypto.subtle.digest('SHA-256',enc.encode('code|'+b64u(bits)))).slice(0,4).toUpperCase();
  var mac=await crypto.subtle.importKey('raw',bits.slice(32,64),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  return {topic:'sr-'+h.slice(0,48),mac:mac,raw:b64u(bits),code:code};
}
async function deriveFromPassword(pw){
  pw=normalizePassword(pw);
  var km=await crypto.subtle.importKey('raw',enc.encode(pw),'PBKDF2',false,['deriveBits']);
  var bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode(SALT),iterations:ITER},km,512);
  return fromBits(new Uint8Array(bits));
}
function deriveFromRaw(raw){var b=unb64u(String(raw).trim());if(b.length!==64)return Promise.reject(new Error('bad key'));return fromBits(b)}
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
    var o=JSON.parse(dec.decode(p));
    if(!o||o.v!==1||typeof o.id!=='string'||typeof o.t!=='number')return null;
    if(Math.abs(Date.now()-o.t)>MAXSKEW){log('dropped a signed message: clock differs by more than 1 hour');return null}
    return o;
  }catch(e){return null}
}
var sleep=function(ms){return new Promise(function(r){setTimeout(r,ms)})};

/* ---- transport 1: ntfy (SSE, with short-poll fallback) ---- */
function NtfyTransport(RELAY,keys,onText,onChange){
  var self=this,es=null,stopped=false,lastBeat=0,wd=null,retry=null,poll=null,lastId='',startSec=Math.floor(Date.now()/1000)-2,fails=0,backoff=2000,polling=false;
  self.name=/^\//.test(RELAY)||RELAY.indexOf(location.origin)===0?'proxy':'ntfy';self.live=false;self.note='connecting';
  function set(live,note){if(self.live!==live||self.note!==note){self.live=live;self.note=note;onChange()}}
  function handle(d){
    if(!d||d.event!=='message'||!d.message)return;
    if(d.id)lastId=d.id;
    onText(d.message,self.name);
  }
  function sseUrl(){return RELAY+'/'+keys.topic+'/sse'+(lastId?'?since='+encodeURIComponent(lastId):'')}
  function connect(){
    if(stopped)return;
    clearTimeout(retry);
    try{es&&es.close()}catch(e){}
    try{es=new EventSource(sseUrl())}catch(e){set(false,'EventSource unsupported');startPoll();return}
    var mine=es;lastBeat=Date.now();
    var up=function(){if(es!==mine)return;lastBeat=Date.now();fails=0;backoff=2000;stopPoll();set(true,'live (SSE)')};
    mine.onopen=up;
    mine.addEventListener('open',up);
    mine.addEventListener('keepalive',function(){if(es===mine)lastBeat=Date.now()});
    mine.onerror=function(){
      if(es!==mine)return;
      fails++;set(false,'SSE reconnecting ('+fails+')');log(self.name+' SSE error #'+fails);
      try{mine.close()}catch(e){}
      if(fails>=2)startPoll();
      clearTimeout(retry);retry=setTimeout(connect,backoff);backoff=Math.min(backoff*2,30000);
    };
    mine.onmessage=function(ev){if(es!==mine)return;lastBeat=Date.now();var d;try{d=JSON.parse(ev.data)}catch(e){return}handle(d)};
  }
  /* Short polling: works when SSE is blocked or stalled. One request every 5 s (ntfy refills 1 request per 5 s). */
  function startPoll(){
    if(polling||stopped)return;polling=true;log(self.name+' polling fallback on');
    var run=async function(){
      if(stopped||!polling)return;
      try{
        var r=await fetch(RELAY+'/'+keys.topic+'/json?poll=1&since='+encodeURIComponent(lastId||startSec));
        if(r.status===429){set(false,self.name+' 429 rate limited');}
        else if(r.ok){
          var t=await r.text();t.split('\n').forEach(function(l){if(!l.trim())return;try{handle(JSON.parse(l))}catch(e){}});
          if(!es||es.readyState!==1)set(true,'live (polling)');
        }else set(false,self.name+' HTTP '+r.status);
      }catch(e){set(false,self.name+' unreachable')}
    };
    run();poll=setInterval(run,5000);
  }
  function stopPoll(){polling=false;clearInterval(poll);poll=null}
  self.start=function(){stopped=false;connect();clearInterval(wd);wd=setInterval(function(){
    if(es&&es.readyState===1&&Date.now()-lastBeat>100000){log(self.name+' SSE silent for 100 s, reconnecting');set(false,'SSE stalled');connect();startPoll()}
  },10000)};
  self.reconnect=function(){if(stopped)return;fails=0;backoff=2000;connect()};
  self.stop=function(){stopped=true;clearInterval(wd);clearTimeout(retry);stopPoll();try{es&&es.close()}catch(e){}set(false,'stopped')};
  self.send=async function(text){
    for(var k=0;k<2;k++){
      try{
        var r=await fetch(RELAY+'/'+keys.topic,{method:'POST',body:text});
        if(r.ok)return self.name+' ok';
        if(r.status===429){set(self.live,self.name+' 429 rate limited');return self.name+' 429 (rate limited)'}
        log(self.name+' POST HTTP '+r.status);
      }catch(e){log(self.name+' POST failed: '+(e&&e.message||e))}
      await sleep(300);
    }
    return null;
  };
}

/* ---- transport 2: MQTT 3.1.1 over secure WebSocket (hand-rolled, QoS 0) ---- */
function MqttTransport(keys,onText,onChange){
  var self=this,ws=null,stopped=false,idx=0,timer=null,ping=null,lastRx=0,fails=0,topic='sdr/'+keys.topic;
  self.name='mqtt';self.live=false;self.note=MQTT.length?'connecting':'off';
  function set(live,note){if(self.live!==live||self.note!==note){self.live=live;self.note=note;onChange()}}
  function str(s){var b=enc.encode(s);return concat([new Uint8Array([b.length>>8,b.length&255]),b])}
  function concat(a){var n=0;a.forEach(function(x){n+=x.length});var o=new Uint8Array(n),p=0;a.forEach(function(x){o.set(x,p);p+=x.length});return o}
  function remLen(n){var o=[];do{var d=n%128;n=Math.floor(n/128);if(n>0)d|=128;o.push(d)}while(n>0);return new Uint8Array(o)}
  function pkt(first,body){return concat([new Uint8Array([first]),remLen(body.length),body])}
  function connect(){
    if(stopped||!MQTT.length)return;
    clearTimeout(timer);
    var url=MQTT[idx%MQTT.length],mine;
    try{mine=ws=new WebSocket(url,'mqtt')}catch(e){set(false,'WebSocket unsupported');return}
    mine.binaryType='arraybuffer';var buf=new Uint8Array(0);
    set(false,'connecting '+url.replace(/^wss:\/\//,'').split('/')[0]);
    mine.onopen=function(){
      var cid='sr'+rid();
      mine.send(pkt(0x10,concat([str('MQTT'),new Uint8Array([4,2,0,30]),str(cid)])));
    };
    mine.onmessage=function(ev){
      if(ws!==mine)return;lastRx=Date.now();
      buf=concat([buf,new Uint8Array(ev.data)]);
      while(buf.length>=2){
        var mult=1,len=0,i=1,b;
        do{if(i>=buf.length||i>4)return;b=buf[i++];len+=(b&127)*mult;mult*=128}while(b&128);
        if(buf.length<i+len)return;
        var type=buf[0]>>4,body=buf.slice(i,i+len);buf=buf.slice(i+len);
        if(type===2){ // CONNACK
          if(body[1]!==0){set(false,'MQTT refused ('+body[1]+')');mine.close();return}
          mine.send(pkt(0x82,concat([new Uint8Array([0,1]),str(topic),new Uint8Array([0])])));
        }else if(type===9){ // SUBACK
          fails=0;set(true,'live ('+url.replace(/^wss:\/\//,'').split('/')[0]+')');
          clearInterval(ping);ping=setInterval(function(){
            if(ws!==mine)return;
            if(Date.now()-lastRx>45000){log('mqtt silent, reconnecting');try{mine.close()}catch(e){}return}
            try{mine.send(new Uint8Array([0xC0,0]))}catch(e){}
          },20000);
        }else if(type===3){ // PUBLISH (QoS 0)
          var tl=(body[0]<<8)|body[1],payload=body.slice(2+tl);
          onText(dec.decode(payload),'mqtt');
        }
      }
    };
    var down=function(why){
      if(ws!==mine)return;
      clearInterval(ping);fails++;set(false,why);
      if(fails>=2)idx++;
      if(!stopped){timer=setTimeout(connect,Math.min(2000*fails,15000))}
    };
    mine.onerror=function(){log('mqtt socket error');};
    mine.onclose=function(){down('reconnecting')};
  }
  self.start=function(){stopped=false;connect()};
  self.reconnect=function(){if(stopped)return;if(ws&&ws.readyState===1&&Date.now()-lastRx<30000)return;try{ws&&ws.close()}catch(e){}ws=null;fails=0;connect()};
  self.stop=function(){stopped=true;clearTimeout(timer);clearInterval(ping);var w=ws;ws=null;try{w&&w.close()}catch(e){}set(false,'stopped')};
  self.send=async function(text){
    if(!self.live||!ws||ws.readyState!==1)return null;
    try{var t=enc.encode(topic),p=enc.encode(text);ws.send(pkt(0x30,concat([new Uint8Array([t.length>>8,t.length&255]),t,p])));return 'mqtt ok'}catch(e){return null}
  };
}

/* ---- Channel: role is 'presenter' or 'remote'. Ignores its own role, replays and bad signatures. ---- */
function Channel(keys,role,cb){
  var self=this,seen=new Set(),ts=[];
  self.live=false;self.keys=keys;self.lastSend='';
  function recompute(){
    var l=ts.some(function(t){return t.live});
    var changed=self.live!==l;self.live=l;
    cb.onchange&&cb.onchange(self.status());
    if(changed)cb.onstatus&&cb.onstatus(l);
  }
  async function onText(text,via){
    var o=await open(keys,text);
    if(!o||o.r===role||seen.has(o.id))return;
    seen.add(o.id);if(seen.size>500)seen.delete(seen.values().next().value);
    o._via=via;
    cb.onmessage&&cb.onmessage(o);
  }
  RELAYS.forEach(function(u){ts.push(new NtfyTransport(u,keys,onText,recompute))});
  if(MQTT.length)ts.push(new MqttTransport(keys,onText,recompute));
  self.status=function(){return ts.map(function(t){return {name:t.name,live:t.live,note:t.note}})};
  self.start=function(){ts.forEach(function(t){t.start()})};
  self.reconnect=function(){ts.forEach(function(t){t.reconnect()})};
  self.stop=function(){ts.forEach(function(t){t.stop()})};
  /* send() tries every transport at once. It resolves true if at least one accepted the message. */
  self.send=async function(obj){
    var text=await seal(keys,Object.assign({v:1,r:role,id:rid(),t:Date.now()},obj));
    var res=await Promise.all(ts.map(function(t){return t.send(text)}));
    var okv=res.filter(function(x){return x&&/ ok$/.test(x)});
    self.lastSend=res.map(function(x,i){return x||(ts[i].name+' failed')}).join(', ');
    if(!okv.length){log('send failed: '+self.lastSend);cb.onerror&&cb.onerror(/429/.test(self.lastSend)?'rate-limit':'send-failed',self.lastSend)}
    return okv.length>0;
  };
}
var api={deriveFromPassword:deriveFromPassword,deriveFromRaw:deriveFromRaw,normalizePassword:normalizePassword,Channel:Channel,
  KEY:'slide-remote-key',RELAYS:RELAYS,NAMESPACE:NAMESPACE,CONFIG:CFG,log:log,getLog:function(){return LOG.slice()},onlog:null};
window.SlideRemote=api;
})();
