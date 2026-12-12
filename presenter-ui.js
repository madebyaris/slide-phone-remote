/* slide-phone-remote: presenter side. Add to your deck after remote-core.js:
     <script src="remote-config.js"></script>
     <script src="remote-core.js"></script>
     <script src="presenter-ui.js"></script>
   It does nothing unless the URL has ?remote=1 (or ?control=1).

   Optional adapter for decks with their own API (define it BEFORE this script):
     window.SLIDE_REMOTE_ADAPTER = {
       next:     function(){},      // go to the next slide or fragment
       prev:     function(){},      // go to the previous one
       goto:     function(n){},     // go to slide n (1-based)
       getIndex: function(){},      // current slide, 1-based
       getTotal: function(){},      // number of slides
       onChange: function(cb){}     // optional: call cb() when the slide changes
     };
   Without an adapter it sends ArrowRight / ArrowLeft key events, reads the slide number
   from the URL hash (#3, #/3, #slide-3) or from a .slide element marked
   active / current / present, and counts slides with common selectors. */
(function(){
'use strict';
var q=new URLSearchParams(location.search);
if(q.get('remote')!=='1'&&q.get('control')!=='1')return;
var R=window.SlideRemote;
if(!R){console.error('slide-phone-remote: load remote-core.js before presenter-ui.js');return}
var KEY=R.KEY,AD=window.SLIDE_REMOTE_ADAPTER||{},CFG=R.CONFIG||{};
var SELF_SRC=(document.currentScript&&document.currentScript.src)||'';
var ch=null,keys=null,lastSent=0,lastTotal=0,lastPhone=0,timer=null,qrTimer=null;

/* ---- slide access: adapter first, generic fallbacks second ---- */
var SELECTORS=['.reveal .slides section:not(.stack)','.slide','[data-slide]','section[id]'];
function slideEls(){for(var i=0;i<SELECTORS.length;i++){var l=document.querySelectorAll(SELECTORS[i]);if(l.length)return l}return []}
function getTotal(){
  if(typeof AD.getTotal==='function'){var t=parseInt(AD.getTotal(),10);if(t>0)return t}
  var c=parseInt(CFG.total,10);if(c>0)return c;
  return slideEls().length||0;
}
function getIndex(){
  if(typeof AD.getIndex==='function'){var a=parseInt(AD.getIndex(),10);if(a>0)return a}
  var m=location.hash.match(/(\d+)\s*$/);if(m)return parseInt(m[1],10)||1;
  var els=slideEls();
  for(var i=0;i<els.length;i++){if(/\b(active|current|present|is-active)\b/.test(els[i].className))return i+1}
  return lastSent||1;
}
function key(k){
  var o={key:k,code:k,bubbles:true,cancelable:true};
  (document.body||document).dispatchEvent(new KeyboardEvent('keydown',o));
}
function next(){typeof AD.next==='function'?AD.next():key('ArrowRight')}
function prev(){typeof AD.prev==='function'?AD.prev():key('ArrowLeft')}
function go(n){
  var t=getTotal();if(!(n>=1)||(t&&n>t))return;
  if(typeof AD.goto==='function')AD.goto(n);else location.hash='#'+n;
}

/* ---- UI ---- */
var css=document.createElement('style');
css.textContent=
'#sr-ov{position:fixed;inset:0;z-index:99999;background:rgba(15,15,20,.97);display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#f5f5f7}'+
'#sr-ov form{width:min(420px,88vw);display:flex;flex-direction:column;gap:14px}'+
'#sr-ov h1{font-size:22px;margin:0;font-weight:700}#sr-ov p{margin:0;color:#a0a0ab;font-size:14px;line-height:1.5}'+
'#sr-ov input[type=password],#sr-ov input[type=text]{font:inherit;font-size:18px;padding:14px 16px;border-radius:10px;border:1px solid #3a3a46;background:#1b1b23;color:#f5f5f7;outline:none}'+
'#sr-ov input:focus{border-color:var(--sr-accent,#5b7cfa)}'+
'#sr-ov label{font-size:14px;color:#a0a0ab;display:flex;gap:8px;align-items:center;cursor:pointer}'+
'#sr-ov button{font:inherit;font-weight:700;font-size:16px;padding:14px;border:0;border-radius:10px;background:var(--sr-accent,#5b7cfa);color:#fff;cursor:pointer}'+
'#sr-err{color:#ff8f7a;font-size:13px;min-height:16px}'+
'#sr-dot{position:fixed;left:10px;bottom:10px;z-index:99998;width:12px;height:12px;border-radius:50%;border:0;padding:0;opacity:.55;cursor:pointer;background:#f5a623;transition:opacity .2s}'+
'#sr-dot:hover{opacity:1}#sr-dot.live{background:#2fbf71}'+
'#sr-pop{position:fixed;left:10px;bottom:30px;z-index:99998;background:#15151b;color:#f5f5f7;border:1px solid #3a3a46;border-radius:10px;padding:12px;font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;display:none;min-width:250px;max-width:340px}'+
'#sr-pop.open{display:block}#sr-pop button{font:inherit;margin:8px 8px 0 0;padding:6px 10px;border-radius:7px;border:1px solid #3a3a46;background:#1b1b23;color:#f5f5f7;cursor:pointer}'+
'#sr-pop .m{color:#a0a0ab}#sr-pop .g{color:#2fbf71}#sr-pop .a{color:#f5a623}#sr-pop pre{margin:8px 0 0;max-height:120px;overflow:auto;font:11px/1.4 ui-monospace,Menlo,monospace;color:#a0a0ab;white-space:pre-wrap}'+
'#sr-qr{margin-top:8px;background:#fff;padding:6px;border-radius:8px;display:inline-block}#sr-qr svg{display:block;width:200px;height:200px}'+
'#sr-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:99998;background:#15151b;color:#f5f5f7;border:1px solid #3a3a46;border-radius:999px;padding:10px 18px;font:14px system-ui,sans-serif;opacity:0;pointer-events:none;transition:opacity .25s}#sr-toast.on{opacity:.95}';
document.head.appendChild(css);
if(CFG.theme&&CFG.theme.accent)document.documentElement.style.setProperty('--sr-accent',CFG.theme.accent);
function stop(e){e.stopPropagation()}
var dot=document.createElement('button');dot.id='sr-dot';dot.tabIndex=-1;dot.setAttribute('aria-label','Remote status');
var pop=document.createElement('div');pop.id='sr-pop';
var toastEl=document.createElement('div');toastEl.id='sr-toast';
['keydown','keyup','click','touchstart','touchend'].forEach(function(t){dot.addEventListener(t,stop);pop.addEventListener(t,stop)});
dot.addEventListener('mousedown',function(e){e.preventDefault()});
dot.addEventListener('click',function(){renderPop();pop.classList.toggle('open');if(!pop.classList.contains('open'))hideQR()});
document.body.appendChild(dot);document.body.appendChild(pop);document.body.appendChild(toastEl);
function toast(t,ms){toastEl.textContent=t;toastEl.classList.add('on');setTimeout(function(){toastEl.classList.remove('on')},ms||5000)}
function esc(s){return String(s).replace(/[&<>]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c]})}
function renderPop(){
  if(!ch){pop.innerHTML='<b>Remote off</b>';return}
  var phone=lastPhone?Math.max(0,Math.round((Date.now()-lastPhone)/1000))+' s ago':'not seen yet';
  var st=ch.status().map(function(t){return '<div><span class="'+(t.live?'g':'a')+'">'+(t.live?'●':'○')+'</span> '+t.name+': <span class="m">'+esc(t.note)+'</span></div>'}).join('');
  var qrOpen=!!document.getElementById('sr-qr');
  pop.innerHTML='<b>Remote '+(ch.live?'live':'reconnecting')+'</b> <span class="m">· pair code <b style="color:#f5f5f7">'+keys.code+'</b></span><br>'+st+'<div>Phone last seen: '+phone+'</div>'+
    (qrOpen?document.getElementById('sr-qr').outerHTML+'<div class="m">Scan with the phone camera. Do not show this on a projector.</div>':'')+'<pre>'+esc(R.getLog().slice(-8).join('\n'))+'</pre>';
  var a=document.createElement('button');a.textContent='Change password';a.onclick=function(){disconnect();askPassword()};
  var b=document.createElement('button');b.textContent='Disconnect';b.onclick=function(){disconnect();pop.classList.remove('open')};
  var s=document.createElement('button');s.textContent='Reconnect';s.onclick=function(){ch&&ch.reconnect();R.log('manual reconnect')};
  pop.appendChild(a);pop.appendChild(b);pop.appendChild(s);
  var qb=document.createElement('button');qb.textContent=qrOpen?'Hide QR':'QR for phone';qb.onclick=function(){qrOpen?hideQR():showQR()};pop.appendChild(qb);
}
function setDot(){dot.className=ch&&ch.live?'live':''}
function hideQR(){clearTimeout(qrTimer);var e=document.getElementById('sr-qr');if(e)e.remove();renderPop()}
function showQR(){
  /* The QR code holds the session key. Show it only while the screen is not shared. It hides itself after 45 s. */
  var go2=function(){
    try{
      var url=new URL(CFG.remotePath||'remote.html',location.href).href+'#k='+keys.raw;
      var qr=window.qrcode(0,'M');qr.addData(url);qr.make();
      var box=document.createElement('div');box.id='sr-qr';box.innerHTML=qr.createSvgTag({cellSize:4,margin:1,scalable:true});
      var old=document.getElementById('sr-qr');if(old)old.remove();
      pop.appendChild(box);clearTimeout(qrTimer);qrTimer=setTimeout(hideQR,45000);renderPop();
    }catch(e){toast('QR failed: '+e.message)}
  };
  if(window.qrcode)return go2();
  var s=document.createElement('script');s.src=SELF_SRC?SELF_SRC.replace(/[^\/]*$/,'')+'qr.js':'qr.js';s.onload=go2;s.onerror=function(){toast('Could not load qr.js')};document.head.appendChild(s);
}

/* ---- sync ---- */
function state(){return {a:'state',n:getIndex(),total:getTotal()||null}}
function broadcast(){var s=state();lastSent=s.n;lastTotal=s.total||0;if(ch)ch.send(s)}
function check(){
  var n=getIndex(),t=getTotal();
  if(n===lastSent&&t===lastTotal)return;
  lastSent=n;lastTotal=t;
  clearTimeout(timer);timer=setTimeout(broadcast,60);
}
function onCmd(m){
  lastPhone=Date.now();
  if(m.a==='next')next();
  else if(m.a==='prev')prev();
  else if(m.a==='goto'){var n=parseInt(m.n,10);if(n>=1)go(n)}
  else if(m.a==='ping'||m.a==='hello'){R.log('phone '+m.a+' via '+m._via);broadcast()}
}
function connect(k){
  keys=k;
  ch=new R.Channel(keys,'presenter',{
    onstatus:function(live){setDot();if(live)broadcast()},
    onchange:function(){setDot();if(pop.classList.contains('open'))renderPop()},
    onmessage:onCmd,
    onerror:function(w,d){R.log('send problem: '+d)}
  });
  ch.start();setDot();
  toast('Remote ready · pair code '+keys.code+' · the phone should show the same code',7000);
}
function disconnect(){sessionStorage.removeItem(KEY);if(ch){ch.stop();ch=null}keys=null;setDot();hideQR()}
var lastWake=0;
function wake(){if(!ch||Date.now()-lastWake<3000)return;lastWake=Date.now();R.log('wake: reconnecting');ch.reconnect()}
document.addEventListener('visibilitychange',function(){if(!document.hidden)wake()});
window.addEventListener('online',wake);window.addEventListener('pageshow',wake);window.addEventListener('focus',wake);
function askPassword(msg){
  var ov=document.createElement('div');ov.id='sr-ov';
  ov.innerHTML='<form autocomplete="off"><h1>Remote control</h1><p>Enter a session password. Type the same one on your phone. Only a derived key is kept, for this tab only.</p>'+
    '<input id="sr-pw" type="password" name="session-secret" placeholder="Session password" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false">'+
    '<label><input id="sr-show" type="checkbox"> Show password</label><div id="sr-err"></div><button type="submit">Pair</button></form>';
  ['keydown','keyup','keypress','click','touchstart','touchend'].forEach(function(t){ov.addEventListener(t,stop)});
  document.body.appendChild(ov);
  var inp=ov.querySelector('#sr-pw'),err=ov.querySelector('#sr-err');
  ov.querySelector('#sr-show').addEventListener('change',function(e){inp.type=e.target.checked?'text':'password'});
  if(msg)err.textContent=msg;
  setTimeout(function(){inp.focus()},50);
  ov.querySelector('form').addEventListener('submit',async function(e){
    e.preventDefault();var pw=R.normalizePassword(inp.value);
    if(pw.length<6){err.textContent='Use at least 6 characters.';return}
    var k=await R.deriveFromPassword(pw);
    sessionStorage.setItem(KEY,k.raw);ov.remove();connect(k);
  });
}
window.addEventListener('hashchange',check);
window.addEventListener('keyup',function(){setTimeout(check,50)});
window.addEventListener('click',function(){setTimeout(check,50)});
if(typeof AD.onChange==='function')AD.onChange(check);
setInterval(check,400);
setInterval(function(){if(pop.classList.contains('open'))renderPop()},2000);
var saved=sessionStorage.getItem(KEY);
if(saved){R.deriveFromRaw(saved).then(connect).catch(function(){sessionStorage.removeItem(KEY);askPassword()})}
else askPassword();
})();
