/* AlloConnect: prepare image parts once; calls only composite cached canvases. */
(() => {
  'use strict';
  const SIZE = 192, COUNT = 6, KEY = 'AlloMouth', LIMIT = 2 * 1024 * 1024;
  const cache = new Map(), bindings = new WeakMap();
  const animated = new Map(), FACE_KEY = 'AlloFace', MASK_SIZE = 32;
  const emotions = Object.freeze([
    {name:'wink',label:'Подмигнуть',icon:'😉'}, {name:'surprise',label:'Удивление',icon:'❗'},
    {name:'thinking',label:'Задумчивость',icon:'💭'}, {name:'sleepy',label:'Сонные глаза',icon:'💤'},
    {name:'neutral',label:'Обычное состояние',icon:''}
  ]);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let animationTimer = null;
  let queue = Promise.resolve();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const breathingLevel = value => Number.isFinite(value) ? clamp(Math.round(value),10,100) : 10;
  function valid(r) {
    return r && r.v === 1 && ['x','y','w','h','angle','strength'].every(k => Number.isFinite(r[k])) &&
      r.x >= 0 && r.x <= 1 && r.y >= 0 && r.y <= 1 && r.w >= .04 && r.w <= .8 &&
      r.h >= 0 && r.h <= .4 && Math.abs(r.angle) <= Math.PI && r.strength >= .01 && r.strength <= .25;
  }
  function crc(bytes) {
    let c = -1;
    for (const b of bytes) { c ^= b; for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return (c ^ -1) >>> 0;
  }
  function readRig(bytes) {
    if (bytes.length < 20 || bytes.length > LIMIT || ![137,80,78,71,13,10,26,10].every((b,i) => bytes[i] === b)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let p = 8; p + 12 <= bytes.length;) {
      const n = view.getUint32(p); if (n > bytes.length - p - 12) return null;
      if (n < 1024 && String.fromCharCode(...bytes.subarray(p+4,p+8)) === 'tEXt') {
        const data = bytes.subarray(p+8,p+8+n), zero = data.indexOf(0);
        if (zero === KEY.length && new TextDecoder().decode(data.subarray(0,zero)) === KEY && crc(bytes.subarray(p+4,p+8+n)) === view.getUint32(p+8+n)) {
          try { const r = JSON.parse(new TextDecoder().decode(data.subarray(zero+1))); return valid(r) ? r : null; } catch { return null; }
        }
      }
      p += n + 12;
    }
    return null;
  }
  function embed(bytes, rig) {
    if (!valid(rig)) throw Error('Некорректное положение рта');
    // Canvas PNG always ends with the 12-byte IEND chunk.
    const data = new TextEncoder().encode(KEY + '\0' + JSON.stringify(rig));
    const chunk = new Uint8Array(data.length + 12), v = new DataView(chunk.buffer);
    v.setUint32(0,data.length); chunk.set([116,69,88,116],4); chunk.set(data,8);
    v.setUint32(data.length+8,crc(chunk.subarray(4,data.length+8)));
    const out = new Uint8Array(bytes.length+chunk.length);
    out.set(bytes.subarray(0,bytes.length-12)); out.set(chunk,bytes.length-12); out.set(bytes.subarray(bytes.length-12),bytes.length-12+chunk.length);
    return out;
  }
  function validEye(e) {
    return e && ['x','y','w','h','angle'].every(k=>Number.isFinite(e[k])) &&
      e.x>=0 && e.x<=1 && e.y>=0 && e.y<=1 && e.w>=.025 && e.w<=.5 &&
      e.h>=.005 && e.h<=.2 && Math.abs(e.angle)<=Math.PI;
  }
  function validFace(f) {
    if (!f || f.v!==1 || !Array.isArray(f.eyes) || f.eyes.length!==2 || !f.eyes.every(e=>e===null || validEye(e))) return false;
    if (f.mask!==null && (typeof f.mask!=='string' || !/^[A-Za-z0-9+/]{1366}==$/.test(f.mask))) return false;
    if(f.breathingStrength!==undefined && (!Number.isInteger(f.breathingStrength) || f.breathingStrength<10 || f.breathingStrength>100))return false;
    return typeof f.breathing==='boolean' && (!f.breathing || f.mask!==null) && typeof f.blinking==='boolean' && typeof f.sleepy==='boolean';
  }
  function readFace(bytes) {
    if (!bytes || bytes.length<20 || bytes.length>LIMIT || ![137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b)) return null;
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    for (let p=8;p+12<=bytes.length;) {
      const n=view.getUint32(p); if(n>bytes.length-p-12)return null;
      if(n<8192 && String.fromCharCode(...bytes.subarray(p+4,p+8))==='tEXt') {
        const data=bytes.subarray(p+8,p+8+n),zero=data.indexOf(0);
        if(zero===FACE_KEY.length && new TextDecoder().decode(data.subarray(0,zero))===FACE_KEY && crc(bytes.subarray(p+4,p+8+n))===view.getUint32(p+8+n)) {
          try {const f=JSON.parse(new TextDecoder().decode(data.subarray(zero+1)));return validFace(f)?f:null;}catch{return null;}
        }
      }
      p+=n+12;
    }
    return null;
  }
  function embedFace(bytes,face) {
    if(!validFace(face))throw Error('Некорректная разметка лица');
    const data=new TextEncoder().encode(FACE_KEY+'\0'+JSON.stringify(face)),chunk=new Uint8Array(data.length+12),view=new DataView(chunk.buffer);
    view.setUint32(0,data.length);chunk.set([116,69,88,116],4);chunk.set(data,8);view.setUint32(data.length+8,crc(chunk.subarray(4,data.length+8)));
    const parts=[bytes.subarray(0,8)],input=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let length=8;
    for(let p=8;p+12<=bytes.length;){
      const size=input.getUint32(p),end=p+size+12;if(end>bytes.length)break;
      const type=String.fromCharCode(...bytes.subarray(p+4,p+8));
      if(type==='IEND'){
        if(size!==0 || end!==bytes.length)break;
        parts.push(chunk,bytes.subarray(p,end));length+=chunk.length+end-p;
        if(length>LIMIT)throw Error('Аватарка слишком большая');
        const out=new Uint8Array(length);let at=0;for(const part of parts){out.set(part,at);at+=part.length;}return out;
      }
      const own=type==='tEXt' && size>FACE_KEY.length && bytes[p+8+FACE_KEY.length]===0 && new TextDecoder().decode(bytes.subarray(p+8,p+8+FACE_KEY.length))===FACE_KEY;
      if(!own){parts.push(bytes.subarray(p,end));length+=end-p;}
      p=end;
    }
    throw Error('Некорректная PNG-аватарка');
  }
  function breathingSettings(bytes) {
    const face=readFace(bytes);
    return {strength:breathingLevel(face?.breathingStrength),enabled:!!(face?.mask && face.breathing)};
  }
  function withBreathingStrength(bytes,value) {
    const face=readFace(bytes);if(!face?.mask)throw Error('Сначала подготовьте силуэт аватарки');
    if(!Number.isFinite(value))throw Error('Некорректная сила дыхания');
    return embedFace(bytes,{...face,breathingStrength:breathingLevel(value)});
  }
  function previewBreathing(card,value) {
    const el=card?.querySelector('.avatar'),state=el && bindings.get(el);
    if(!state?.face?.silhouette || !Number.isFinite(value))return false;
    state.breathingStrength=breathingLevel(value);paint(el,state,performance.now());schedule();return true;
  }
  // Compress the original eye pixels towards the lid, stretching surrounding skin.
  // The overlay is transparent outside the edited eye; mouth frames stay unchanged.
  function eyeFrame(source,eye,closure) {
    const n=source.width,c=canvas(n),ctx=c.getContext('2d'),input=source.getContext('2d').getImageData(0,0,n,n),out=ctx.createImageData(n,n);
    const co=Math.cos(eye.angle),si=Math.sin(eye.angle),cx=eye.x*n,cy=eye.y*n,rx=eye.w*n*.7,ry=Math.max(2,eye.h*n*.65),extent=ry*2.8;
    for(let y=0;y<n;y++)for(let x=0;x<n;x++) {
      const dx=x-cx,dy=y-cy,u=dx*co+dy*si,v=-dx*si+dy*co,ux=Math.abs(u)/rx;
      if(ux>=1 || Math.abs(v)>=extent)continue;
      const scale=1-closure*.96*Math.pow(1-ux*ux,2),inner=ry*scale,av=Math.abs(v);
      const sv=Math.sign(v)*(av<inner?av/scale:ry+(av-inner)*(extent-ry)/(extent-inner));
      const sx=clamp(Math.round(cx+u*co-sv*si),0,n-1),sy=clamp(Math.round(cy+u*si+sv*co),0,n-1),i=(y*n+x)*4,j=(sy*n+sx)*4;
      out.data.set(input.data.subarray(j,j+4),i);
    }
    ctx.putImageData(out,0,0);return c;
  }
  function maskCanvas(mask,size) {
    const c=canvas(MASK_SIZE),ctx=c.getContext('2d'),d=ctx.createImageData(MASK_SIZE,MASK_SIZE),raw=atob(mask);
    for(let i=0;i<MASK_SIZE*MASK_SIZE;i++){d.data[i*4]=d.data[i*4+1]=d.data[i*4+2]=255;d.data[i*4+3]=raw.charCodeAt(i);}
    ctx.putImageData(d,0,0);const result=canvas(size);result.getContext('2d').drawImage(c,0,0,size,size);return result;
  }
  function silhouetteLayers(source,mask) {
    const n=source.width,matte=maskCanvas(mask,n),alpha=matte.getContext('2d').getImageData(0,0,n,n).data;
    const background=canvas(n),ctx=background.getContext('2d'),pixels=source.getContext('2d').getImageData(0,0,n,n),original=new Uint8ClampedArray(pixels.data);
    const nearest=new Int32Array(n*n).fill(-1),queue=new Int32Array(n*n);let head=0,tail=0;
    for(let i=0;i<n*n;i++)if(alpha[i*4+3]<16){nearest[i]=i;queue[tail++]=i;}
    // A full-frame mask has no separable background and cannot animate a silhouette.
    if(!tail || tail>n*n*.98)return null;
    while(head<tail){const i=queue[head++],x=i%n,y=Math.floor(i/n);for(const j of [x?i-1:-1,x<n-1?i+1:-1,y?i-n:-1,y<n-1?i+n:-1])if(j>=0 && nearest[j]<0){nearest[j]=nearest[i];queue[tail++]=j;}}
    for(let i=0;i<n*n;i++)if(alpha[i*4+3]){const j=nearest[i]*4,a=alpha[i*4+3]/255;for(let k=0;k<4;k++)pixels.data[i*4+k]=original[i*4+k]*(1-a)+original[j+k]*a;}
    ctx.putImageData(pixels,0,0);return {matte,background};
  }
  function prepareFace(source,face) {
    if(!face)return null;
    const eyes=face.eyes.map(eye=>eye?new Map([0,.35,.65,1,-.25].map(amount=>[amount,eyeFrame(source,eye,amount)])):null);
    const silhouette=face.breathing && face.mask?silhouetteLayers(source,face.mask):null;
    return eyes.some(Boolean) || silhouette?{settings:face,eyes,silhouette}:null;
  }
  function canvas(size = SIZE) { const c = document.createElement('canvas'); c.width = c.height = size; return c; }
  async function decode(blob, size = SIZE) {
    const bmp = await createImageBitmap(blob);
    try {
      if (!bmp.width || !bmp.height) throw Error('Пустая картинка');
      const c = canvas(size), s = Math.min(bmp.width,bmp.height);
      c.getContext('2d').drawImage(bmp,(bmp.width-s)/2,(bmp.height-s)/2,s,s,0,0,size,size);
      return c;
    } finally { bmp.close(); }
  }
  // Inverse warp in mouth coordinates. Original pixels form both lips and chin.
  // The dark cavity is exposed between them; no separate mouth image is drawn.
  function frame(source, rig, amount) {
    const n = source.width, c = canvas(n), ctx = c.getContext('2d');
    ctx.drawImage(source,0,0); if (!amount) return c;
    const input = source.getContext('2d').getImageData(0,0,n,n), output = ctx.getImageData(0,0,n,n);
    const src = input.data, dst = output.data, co = Math.cos(rig.angle), si = Math.sin(rig.angle);
    const cx = rig.x*n, cy = rig.y*n, radius = rig.w*n*.62, height = Math.max(rig.w*n*.65,rig.h*n*1.5);
    const opening = rig.w*n*rig.strength*amount;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const dx=x-cx,dy=y-cy,u=dx*co+dy*si,v=-dx*si+dy*co;
      const ux=Math.abs(u)/radius,vy=Math.abs(v)/height; if (ux>=1 || vy>=1) continue;
      const horizontal=Math.pow(1-ux*ux,2), falloff=Math.pow(1-vy,2);
      const shift=opening*horizontal, top=-shift*.25, bottom=shift;
      const i=(y*n+x)*4;
      if (v>top && v<bottom) {
        const edge=clamp(Math.min(v-top,bottom-v)*1.5,0,1);
        // Blend at the lip boundary, preserve transparent regions of the avatar.
        for(let k=0;k<3;k++) dst[i+k]=src[i+k]*(1-edge)+[30,16,20][k]*edge;
        continue;
      }
      const sv=v-(v>=0 ? shift : -shift*.25)*falloff;
      const sx=clamp(cx+u*co-sv*si,0,n-1),sy=clamp(cy+u*si+sv*co,0,n-1);
      const x0=Math.floor(sx),y0=Math.floor(sy),x1=Math.min(n-1,x0+1),y1=Math.min(n-1,y0+1),fx=sx-x0,fy=sy-y0;
      for(let k=0;k<4;k++) dst[i+k]=(src[(y0*n+x0)*4+k]*(1-fx)+src[(y0*n+x1)*4+k]*fx)*(1-fy)+(src[(y1*n+x0)*4+k]*(1-fx)+src[(y1*n+x1)*4+k]*fx)*fy;
    }
    ctx.putImageData(output,0,0); return c;
  }
  async function frames(source, rig) {
    const result = [source];
    for (let i=1;i<COUNT;i++) { await new Promise(r=>setTimeout(r,0)); result.push(frame(source,rig,i/(COUNT-1))); }
    return result;
  }
  async function prepare(url) {
    const blob = await (await fetch(url)).blob(); if (blob.size>LIMIT) return null;
    const bytes=new Uint8Array(await blob.arrayBuffer()),rig=readRig(bytes),face=readFace(bytes);
    if (!rig && !face) return null;
    const source=await decode(blob);
    return {frames:rig?await frames(source,rig):[source],face:prepareFace(source,face)};
  }
  function cached(url) {
    if (cache.has(url)) { const p=cache.get(url); cache.delete(url); cache.set(url,p); return p; }
    const p=queue.then(()=>prepare(url)).catch(()=>null); queue=p.then(()=>{});
    cache.set(url,p); while(cache.size>12) cache.delete(cache.keys().next().value);
    return p;
  }
  function bind(el,url) {
    if (!el || !el.closest('#meCard,#friendCard,.gtile')) return;
    const old=bindings.get(el); if(old && old.url===url) { if(old.face)schedule();return; }
    old?.canvas?.remove();old?.badge?.remove();animated.delete(el);
    const now=performance.now(),state={url,level:0,index:0,lastVoice:now,nextBlink:now+2500+Math.random()*4000}; bindings.set(el,state);
    if (!url) return;
    cached(url).then(prepared=>{
      if(!prepared || bindings.get(el)!==state || !el.isConnected) return;
      state.frames=prepared.frames;state.face=prepared.face; state.canvas=canvas(); state.canvas.className='talking-avatar-canvas'; state.canvas.hidden=true;
      state.canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;border-radius:inherit;pointer-events:none';
      if(getComputedStyle(el).position==='static') el.style.position='relative';
      el.append(state.canvas);
      if(state.face){state.composite=canvas();state.foreground=canvas();animated.set(el,state);schedule();}
      level(el.closest('#meCard,#friendCard,.gtile'),state.voice||0);
    });
  }
  function level(card,value) {
    const el=card?.querySelector('.avatar'), state=el && bindings.get(el);
    if (!state) return;
    state.voice=Number.isFinite(value)?value:0;
    if(state.voice>.02)state.lastVoice=performance.now();
    if (!state.frames) return;
    const active=Number.isFinite(value) && value>.012 && card.classList.contains('speaking') && !document.hidden && el.getClientRects().length;
    const target=active ? clamp((value-.012)/.12,0,1) : 0;
    state.level=active ? state.level+(target-state.level)*(target>state.level ? .75 : .5) : 0;
    const index=clamp(Math.round(state.level*(COUNT-1)),0,COUNT-1);
    if(state.face){state.index=Math.min(index,state.frames.length-1);paint(el,state,performance.now());return;}
    if(!index) { state.canvas.hidden=true; state.index=0; return; }
    if(index!==state.index || state.canvas.hidden) state.canvas.getContext('2d').drawImage(state.frames[index],0,0);
    state.canvas.hidden=false; state.index=index;
  }
  function paint(el,state,now) {
    if(!state.canvas || !state.face)return;
    if(document.hidden || !el.getClientRects().length){state.canvas.hidden=true;return;}
    const face=state.face,settings=face.settings,name=state.emotion || '',moving=!reduced.matches;
    let closures=[0,0];
    if(name==='sleepy' || (!name && settings.sleepy && now-state.lastVoice>120000))closures=[.65,.65];
    if(name==='surprise')closures=[-.25,-.25];
    if(name==='thinking')closures=[.35,0];
    if(name==='wink'){const age=now-(state.since??now);closures=[age<65?.35:age<180?1:age<260?.35:0,0];}
    if(moving && settings.blinking && !name && now>=state.nextBlink){
      if(!state.blinkStart)state.blinkStart=now;
      const elapsed=now-state.blinkStart;
      if(elapsed<200)closures=elapsed<65?[.35,.35]:elapsed<140?[1,1]:[.35,.35];
      else{state.blinkStart=0;state.nextBlink=now+3000+Math.random()*4500;}
    }
    const ctx=state.composite.getContext('2d');ctx.clearRect(0,0,SIZE,SIZE);ctx.drawImage(state.frames[state.index]||state.frames[0],0,0);
    closures.forEach((amount,i)=>{if(amount && face.eyes[i])ctx.drawImage(face.eyes[i].get(amount),0,0);});
    const output=state.canvas.getContext('2d');output.clearRect(0,0,SIZE,SIZE);
    if(face.silhouette && moving){
      const fg=state.foreground.getContext('2d');fg.clearRect(0,0,SIZE,SIZE);fg.drawImage(state.composite,0,0);fg.globalCompositeOperation='destination-in';fg.drawImage(face.silhouette.matte,0,0);fg.globalCompositeOperation='source-over';
      const strength=breathingLevel(state.breathingStrength ?? settings.breathingStrength);
      const scale=1+(.5-.5*Math.cos(now/5400*Math.PI*2))*.012*(strength/10);
      output.drawImage(face.silhouette.background,0,0);output.drawImage(state.foreground,(SIZE-SIZE*scale)/2,SIZE-SIZE*scale,SIZE*scale,SIZE*scale);
    }else output.drawImage(state.composite,0,0);
    state.canvas.hidden=!(state.index || closures.some((a,i)=>a && face.eyes[i]) || (face.silhouette && moving));
  }
  function schedule() {
    if(animationTimer!==null || document.hidden)return;
    animationTimer=setTimeout(()=>{
      animationTimer=null;const now=performance.now();let visible=false;
      for(const [el,state] of animated){
        if(!el.isConnected || bindings.get(el)!==state){animated.delete(el);continue;}
        if(state.until && now>=state.until){state.emotion='';state.until=0;state.badge?.remove();state.badge=null;}
        paint(el,state,now);
        if(!state.face && !state.until)animated.delete(el);
        if(el.getClientRects().length && (state.face || state.until))visible=true;
      }
      if(visible)schedule();
    },80);
  }
  function emotion(card,name) {
    if(!emotions.some(e=>e.name===name) || !card?.isConnected)return false;
    const el=card.querySelector('.avatar');if(!el)return false;
    let state=bindings.get(el);if(!state){bind(el,null);state=bindings.get(el);}if(!state)return false;
    const now=performance.now();if(name!=='neutral' && state.lastEmotion && now-state.lastEmotion<700)return false;
    state.lastEmotion=name==='neutral'?0:now;state.badge?.remove();state.badge=null;
    if(name==='neutral')state.lastVoice=now;
    state.emotion=name==='neutral'?'':name;state.since=now;state.until=name==='neutral'?0:now+(name==='sleepy'?6000:2400);
    const required=name==='wink'?[0]:name==='thinking'?[0]:[0,1];
    const facial=name!=='neutral' && required.every(i=>state.face?.eyes[i]);
    if(name!=='neutral' && (!facial || reduced.matches)){
      const badge=document.createElement('span');badge.className='avatar-emotion-badge';badge.textContent=emotions.find(e=>e.name===name).icon;badge.setAttribute('role','img');badge.setAttribute('aria-label',emotions.find(e=>e.name===name).label);
      el.append(badge);state.badge=badge;
    }
    animated.set(el,state);if(state.face)paint(el,state,now);schedule();return true;
  }
  function reset(card) {
    const el=card?.querySelector('.avatar'),state=el && bindings.get(el);if(!state)return;
    state.emotion='';state.until=0;state.level=0;state.index=0;state.voice=0;state.lastVoice=performance.now();state.lastEmotion=0;state.blinkStart=0;state.nextBlink=state.lastVoice+3000+Math.random()*4000;state.badge?.remove();state.badge=null;
    if(state.canvas)state.canvas.hidden=true;
  }
  document.addEventListener('visibilitychange',()=>{
    clearTimeout(animationTimer);animationTimer=null;
    if(document.hidden){for(const [el,state] of animated){if(state.canvas)state.canvas.hidden=true;}}
    else schedule();
  });
  async function detect(source) {
    // Destroy the inference realm afterwards, releasing its Wasm heap as well as the model.
    const bitmap=await createImageBitmap(source);
    return new Promise((resolve,reject)=>{
      const host=document.createElement('iframe'),token=crypto.randomUUID();host.hidden=true;
      const finish=(error,value)=>{clearTimeout(timeout);window.removeEventListener('message',receive);host.remove();bitmap.close();error?reject(error):resolve(value);};
      const receive=e=>{if(e.source!==host.contentWindow || e.data?.token!==token)return;finish(e.data.error?Error(e.data.error):null,{rig:valid(e.data.rig)?e.data.rig:null,eyes:[0,1].map(i=>validEye(e.data.eyes?.[i])?e.data.eyes[i]:null)});};
      const timeout=setTimeout(()=>finish(Error('Превышено время поиска лица')),30000);
      window.addEventListener('message',receive);
      host.onload=()=>host.contentWindow.postMessage({token,bitmap},'*',[bitmap]);
      host.onerror=()=>finish(Error('Не удалось загрузить поиск лица'));
      host.src=new URL('mouth-detector.html',document.baseURI).href;document.body.append(host);
    });
  }
  let editorOpen=false,closeCurrent=null;
  function closeEditor() { if(!closeCurrent)return false;closeCurrent();return true; }
  document.addEventListener('keydown',e=>{if(e.key==='Escape' && editorOpen){e.preventDefault();e.stopImmediatePropagation();closeEditor();}},true);
  async function edit(url,save) {
    if(editorOpen) return; if(!url) { alert('Сначала выберите аватарку'); return; }
    editorOpen=true;
    let timer,closed=false;
    const dialog=document.createElement('dialog');
    dialog.className='avatar-motion-editor';
    dialog.setAttribute('aria-labelledby','avatarMotionTitle');
    dialog.innerHTML=`<h2 id="avatarMotionTitle">Говорящая аватарка</h2><p>Двигаются части исходной картинки. Выберите рот или глаз и поправьте отметку на изображении.</p><canvas width="256" height="256" aria-label="Разметка лица и предпросмотр движений"></canvas><p role="status" class="mouth-status">Подготовка…</p><label>Часть лица <select name="part"><option value="mouth">Рот</option><option value="left">Глаз слева на картинке</option><option value="right">Глаз справа на картинке</option></select></label><div class="mouth-controls"></div><button type="button" data-action="omit">Убрать разметку выбранного глаза</button><div class="avatar-motion-options"><label><input type="checkbox" name="blinking"> Моргание</label><label><input type="checkbox" name="sleepy"> Сонные глаза после двух минут молчания</label><label><input type="checkbox" name="breathing"> Дыхание выделенного силуэта</label><label><input type="checkbox" name="maskPreview"> Показать найденный силуэт</label></div><div class="avatar-motion-buttons"><button type="button" data-action="detect">Найти лицо и силуэт</button><button type="button" data-action="test">Проверить движение</button></div><label>Эмоция для проверки <select name="previewEmotion"><option value="">Обычное состояние</option><option value="wink">Подмигивание</option><option value="surprise">Удивление</option><option value="thinking">Задумчивость</option><option value="sleepy">Сонные глаза</option></select></label><div class="avatar-motion-buttons"><button type="button" data-action="save">Сохранить</button><button type="button" data-action="disable">Отключить движения</button><button type="button" data-action="cancel">Отмена</button></div><p class="avatar-motion-note">Поиск выполняется на устройстве. Без разметки глаз эмоции показываются значком. Без найденного силуэта дыхание отключено. При сохранении GIF станет неподвижной картинкой с движениями.</p>`;
    const breathingControl=document.createElement('label');breathingControl.className='avatar-breathing-control';
    breathingControl.innerHTML='<span>Сила дыхания <output for="avatarBreathingStrength">10%</output></span><input id="avatarBreathingStrength" type="range" name="breathingStrength" min="10" max="100" step="1" value="10" aria-label="Сила дыхания в процентах">';
    dialog.querySelector('[name=breathing]').parentElement.after(breathingControl);
    const footer=dialog.querySelector('[data-action=save]').parentElement;footer.classList.add('avatar-motion-footer');
    footer.append(dialog.querySelector('[data-action=test]'));
    const content=document.createElement('div');content.className='avatar-motion-body';
    for(const child of [...dialog.children].slice(1))if(child!==footer)content.append(child);
    dialog.insertBefore(content,footer);
    document.body.append(dialog); dialog.showModal();
    const display=dialog.querySelector('canvas'),ctx=display.getContext('2d'),status=dialog.querySelector('[role=status]');
    let source,rig,face={v:1,eyes:[null,null],mask:null,breathing:false,blinking:true,sleepy:true},list=null,testing=false,epoch=0,dragging=false;
    const finish=()=>{closed=true;epoch++;clearInterval(timer);dialog.remove();editorOpen=false;closeCurrent=null;};
    closeCurrent=finish;
    dialog.addEventListener('cancel',e=>{e.preventDefault();finish();});
    dialog.querySelector('[data-action=cancel]').onclick=finish;
    const say=s=>{status.textContent=s;};
    const part=dialog.querySelector('[name=part]');
    const selected=()=>part.value==='mouth'?rig:face.eyes[part.value==='left'?0:1];
    const draw=(image=source,marker=true)=>{
      if(!source || closed) return; ctx.clearRect(0,0,256,256);ctx.drawImage(image,0,0,256,256);
      if(marker && dialog.querySelector('[name=maskPreview]').checked && face.mask){ctx.save();ctx.globalAlpha=.38;ctx.drawImage(maskCanvas(face.mask,256),0,0);ctx.restore();}
      const item=selected();
      if(marker && item) { ctx.save();ctx.translate(item.x*256,item.y*256);ctx.rotate(item.angle);ctx.strokeStyle='#4ade80';ctx.lineWidth=2;ctx.strokeRect(-item.w*128,-Math.max(3,item.h*128),item.w*256,Math.max(6,item.h*256));ctx.beginPath();ctx.moveTo(-5,0);ctx.lineTo(5,0);ctx.moveTo(0,-5);ctx.lineTo(0,5);ctx.stroke();ctx.restore(); }
    };
    const stop=()=>{testing=false;epoch++;clearInterval(timer);timer=null;dialog.querySelector('[data-action=test]').textContent='Проверить движение';};
    const fields=[['w','Ширина рта',.04,.8,.005],['h','Высота губ',0,.3,.005],['angle','Наклон',-90,90,1],['strength','Сила движения',.01,.25,.01]];
    const sync=()=>{
      const item=selected();
      for(const [key,title] of fields){
        const input=dialog.querySelector(`[name=${key}]`);input.disabled=!item;
        if(key==='w'){input.min=part.value==='mouth'?.04:.025;input.max=part.value==='mouth'?.8:.5;}
        if(key==='h'){input.min=part.value==='mouth'?0:.005;input.max=part.value==='mouth'?.3:.2;}
        input.value=item?(key==='angle'?item[key]*180/Math.PI:item[key]??.13):0;
        input.parentElement.hidden=key==='strength' && part.value!=='mouth';input.parentElement.firstChild.textContent=part.value==='mouth'?title:({w:'Ширина глаза',h:'Высота глаза',angle:'Наклон',strength:''}[key]);
      }
      for(const key of ['breathing','blinking','sleepy'])dialog.querySelector(`[name=${key}]`).checked=face[key];
      dialog.querySelector('[name=breathing]').disabled=!face.mask;
      const strength=dialog.querySelector('[name=breathingStrength]');strength.value=breathingLevel(face.breathingStrength);strength.disabled=!face.mask || !face.breathing;strength.setAttribute('aria-valuetext',strength.value+'%');breathingControl.querySelector('output').textContent=strength.value+'%';
      dialog.querySelector('[data-action=omit]').disabled=part.value==='mouth' || !item;
    };
    for(const [key,title,min,max,step] of fields) {
      const label=document.createElement('label');label.style.cssText='display:block;margin:10px 0';label.textContent=title;
      const input=document.createElement('input');input.type='range';input.name=key;input.min=min;input.max=max;input.step=step;input.style.cssText='display:block;width:100%';
      input.oninput=()=>{const item=selected();if(!item)return;stop();item[key]=Number(input.value)*(key==='angle'?Math.PI/180:1);list=null;draw();};label.append(input);dialog.querySelector('.mouth-controls').append(label);
    }
    function move(e) {if(!rig)return;stop();if(part.value!=='mouth' && !selected())face.eyes[part.value==='left'?0:1]={x:.5,y:.4,w:.15,h:.045,angle:0};const item=selected(),rect=display.getBoundingClientRect();item.x=clamp((e.clientX-rect.left)/rect.width,0,1);item.y=clamp((e.clientY-rect.top)/rect.height,0,1);list=null;sync();draw();}
    display.onpointerdown=e=>{dragging=true;display.setPointerCapture(e.pointerId);move(e);};
    display.onpointermove=e=>{if(dragging)move(e);};display.onpointerup=display.onpointercancel=()=>{dragging=false;};
    const controls=[...dialog.querySelectorAll('button,input,select')].filter(b=>b.dataset.action!=='cancel');
    let working=false;
    const busy=value=>{working=value;controls.forEach(b=>b.disabled=value);if(!value)sync();};
    part.onchange=()=>{stop();sync();draw();};
    dialog.querySelector('[data-action=omit]').onclick=()=>{if(part.value==='mouth')return;stop();face.eyes[part.value==='left'?0:1]=null;sync();draw();};
    for(const key of ['breathing','blinking','sleepy'])dialog.querySelector(`[name=${key}]`).onchange=e=>{stop();face[key]=e.target.checked;sync();draw();};
    dialog.querySelector('[name=breathingStrength]').oninput=e=>{
      face.breathingStrength=breathingLevel(Number(e.target.value));e.target.setAttribute('aria-valuetext',face.breathingStrength+'%');breathingControl.querySelector('output').textContent=face.breathingStrength+'%';
    };
    dialog.querySelector('[name=maskPreview]').onchange=()=>{stop();draw();};
    display.addEventListener('pointerdown',e=>{if(working){dragging=false;e.stopImmediatePropagation();}},true);
    const findSilhouette=async allowDownload=>{
      const small=canvas(MASK_SIZE),g=small.getContext('2d');g.drawImage(source,0,0,MASK_SIZE,MASK_SIZE);
      let pixels=g.getImageData(0,0,MASK_SIZE,MASK_SIZE).data,mask=Uint8Array.from({length:MASK_SIZE*MASK_SIZE},(_,i)=>pixels[i*4+3]);
      if(mask.filter(a=>a<16).length<mask.length*.02){
        if(!window.duo?.aiMask || !window.duo?.aiPrepare)return false;
        const available=await window.duo.aiStatus();if(closed)return false;
        if((!available.runtime || !available.object) && !allowDownload)return false;
        if(!available.runtime || !available.object){const bytes=(available.runtime?0:available.sizes.runtime)+(available.object?0:available.sizes.object);if(!confirm(`Для автопоиска силуэта нужно скачать компоненты нейросети (около ${Math.ceil(bytes/1024/1024)} МБ). Скачать?`))return false;}
        say('Ищу силуэт на устройстве…');const ready=await window.duo.aiPrepare('object');if(closed)return false;if(!ready?.ok)throw Error(ready?.error||'Поиск силуэта недоступен');
        const d=source.getContext('2d').getImageData(0,0,256,256),raw=await window.duo.aiMask('object',new Uint8Array(d.data.buffer),256,256);if(closed)return false;
        if(raw.length!==256*256)throw Error('Некорректная маска силуэта');
        const c=canvas(256),cg=c.getContext('2d'),image=cg.createImageData(256,256);for(let i=0;i<raw.length;i++){image.data[i*4]=image.data[i*4+1]=image.data[i*4+2]=255;image.data[i*4+3]=Math.min(raw[i],d.data[i*4+3]);}cg.putImageData(image,0,0);g.clearRect(0,0,MASK_SIZE,MASK_SIZE);g.drawImage(c,0,0,MASK_SIZE,MASK_SIZE);pixels=g.getImageData(0,0,MASK_SIZE,MASK_SIZE).data;mask=Uint8Array.from({length:MASK_SIZE*MASK_SIZE},(_,i)=>pixels[i*4+3]);
      }
      const on=mask.filter(a=>a>127).length/mask.length,off=mask.filter(a=>a<16).length/mask.length;
      if(on<.03 || off<.02)return false;
      face.mask=btoa(String.fromCharCode(...mask));face.breathing=true;return true;
    };
    const autodetect=async(allowDownload=false,preserveMouth=false)=>{
      if(!source)return;stop();busy(true);say('Ищу лицо на устройстве…');
      await new Promise(r=>setTimeout(r,30));
      const notes=[];
      try {try{const found=await detect(source);if(closed)return;if(found.rig && !preserveMouth)rig=found.rig;face.eyes=found.eyes;notes.push(found.rig?'Лицо найдено.':'Лицо не найдено — разметьте части вручную.');}catch{notes.push('Автопоиск лица недоступен — разметьте части вручную.');}
        if(closed)return;
        try{const found=await findSilhouette(allowDownload);if(closed)return;if(!found){face.mask=null;face.breathing=false;}notes.push(found?'Силуэт найден.':'Силуэт не найден. Дыхание отключено; повторите поиск для подготовки модели.');}catch{if(closed)return;face.mask=null;face.breathing=false;notes.push('Не удалось выделить силуэт. Дыхание отключено.');}
        list=null;sync();draw();say(notes.join(' ')+' Проверьте предпросмотр.');
      }
      finally{if(!closed)busy(false);}
    };
    dialog.querySelector('[data-action=detect]').onclick=()=>autodetect(true);
    dialog.querySelector('[data-action=test]').onclick=async()=>{
      if(!source)return;if(testing){stop();draw();return;}
      const token=++epoch;busy(true);say('Подготавливаю кадры…');
      try {const preparedSource=await decode(await new Promise(r=>source.toBlob(r,'image/png')));list=await frames(preparedSource,{...rig});const preparedFace=prepareFace(preparedSource,face);if(closed||token!==epoch)return;testing=true;let t=0;
        const pc=canvas();const sample={frames:list,face:preparedFace,canvas:pc,composite:canvas(),foreground:canvas(),index:0,lastVoice:performance.now(),nextBlink:performance.now()+800};
        // The editor uses the same compositor as calls, through a visible proxy.
        const proxy={getClientRects:()=>display.getClientRects()};
        timer=setInterval(()=>{const now=performance.now();sample.index=[0,1,3,5,3,1,0,0,2,4,2,0][t++%12];sample.emotion=dialog.querySelector('[name=previewEmotion]').value;sample.since=now-(now%1800);if(sample.face){paint(proxy,sample,now);draw(pc,false);}else draw(list[sample.index],false);const needed=sample.emotion==='wink' || sample.emotion==='thinking'?[0]:[0,1];if(sample.emotion && !needed.every(i=>face.eyes[i])){ctx.font='30px system-ui';ctx.fillText(emotions.find(e=>e.name===sample.emotion).icon,210,36);}},80);say('Предпросмотр речи, глаз и дыхания. Звук микрофона не используется.');}
      catch(e){if(!closed)say('Не удалось подготовить предпросмотр: '+e.message);}
      finally{if(!closed){busy(false);dialog.querySelector('[data-action=test]').textContent=testing?'Остановить':'Проверить движение';}}
    };
    const persist=async enabled=>{
      if(!source)return;stop();busy(true);say('Сохраняю…');
      try {
        const blob=await new Promise(r=>source.toBlob(r,'image/png'));
        if(!blob)throw Error('Не удалось подготовить изображение');
        const raw=new Uint8Array(await blob.arrayBuffer()), bytes=enabled?embedFace(embed(raw,rig),face):raw;
        await save(bytes,'image/png'); finish();
      } catch(e){if(!closed){say('Не удалось сохранить: '+e.message);busy(false);}}
    };
    dialog.querySelector('[data-action=save]').onclick=()=>persist(true);
    dialog.querySelector('[data-action=disable]').onclick=()=>persist(false);
    try {
      busy(true);const blob=await(await fetch(url)).blob();if(blob.size>LIMIT)throw Error('Аватарка слишком большая');
      const bytes=new Uint8Array(await blob.arrayBuffer());source=await decode(blob,256);if(closed)return;
      const savedRig=readRig(bytes),savedFace=readFace(bytes);rig=savedRig||{v:1,x:.5,y:.66,w:.25,h:.025,angle:0,strength:.13};face=savedFace||face;sync();draw();busy(false);
      if(savedFace)say('Разметка сохранена в аватарке. Можно проверить и поправить.');else await autodetect(false,!!savedRig);
    } catch(e){if(!closed){say('Не удалось открыть аватарку: '+e.message);busy(true);}}
  }
  window.talkingAvatar={bind,level,edit,closeEditor,emotions,emotion,reset,breathingSettings,withBreathingStrength,previewBreathing};
  // Stop immediately on mute/deafen, even if an audio meter has already stopped.
  new MutationObserver(records=>{for(const r of records){if(r.target.matches('#meCard,#friendCard,.gtile') && !r.target.classList.contains('speaking'))level(r.target,0);if(r.target.matches('.screen'))schedule();}})
    .observe(document.body,{subtree:true,attributes:true,attributeFilter:['class']});
})();

'use strict';
(()=>{
 let dialog=null,origin=null,current=null,refreshTimer=null;
 const sizes=[75,100,150,200];
 function target(avatar){
  const tile=avatar.closest('.gtile');
  if(tile){const id=tile.dataset.id,peer=grpViewPeer(id);return {group:true,session:G.gid,id,own:id===grpMe(),nick:grpNick(id),active:G.active&&G.members.has(id),verified:!!peer?.connected&&!peer.closed,peer,addedMe:G.friendAddedBy.has(id)};}
  const own=!!avatar.closest('#meCard');return {group:false,session:S.pc,id:own?myIdent?.id:S.peerIdent?.id,own,nick:own?S.nick:S.friendNick,active:S.inCall,verified:S.connected&&!!S.peerIdent&&S.dc?.readyState==='open',addedMe:!!S.peerIdent?.addedMe};
 }
 function valid(t){if(!origin?.isConnected)return false;const latest=target(origin);return latest.active&&latest.id===t.id&&latest.session===t.session;}
 function close(){if(!dialog?.open)return false;clearInterval(refreshTimer);refreshTimer=null;current=null;dialog.close();return true;}
 function actions(t){
  if(t.own)return [{label:'Изменить аватарку',run:()=>settings(false)},{label:'Настроить движения лица',run:()=>settings(true)},...(window.talkingAvatar?.emotions||[]).map(e=>({label:e.label,run:()=>emotion(t,e.name)}))];
  if(t.id&&isFriend(t.id))return [{label:'Личная переписка',run:()=>openDm(t.id)}];
  const busy=t.group?grpFriendAdding.has(t.id):mobileFriendAdding.has(t.id);
  return [{label:busy?'Добавление…':t.addedMe?'Добавить в ответ':'Добавить в друзья',disabled:busy||!t.verified||!t.active||(t.group&&!t.peer?.friendContact),run:()=>t.group?grpAddFriend(t.id):addPeerFriend()}];
 }
 async function settings(edit){await openSettings();const block=$('myAvPrev'),section=block.closest('details');if(section)section.open=true;block.scrollIntoView({block:'start'});if(edit)$('myAvTalk').click();else $('myAvPick').focus();}
 function emotion(t,name){
  if(!valid(t)||!t.own)return;const card=t.group?G.tiles.get(grpMe()):$('meCard');
  if(!window.talkingAvatar.emotion(card,name))return;
  const message={t:'state',muted:S.muted,deaf:S.deafened,avatarEmotion:name};if(t.group)grpSendAll(message);else send(message);
 }
 function range(parent,title,min,max,value,change){
  const label=document.createElement('label'),row=document.createElement('span'),output=document.createElement('output'),input=document.createElement('input');
  row.textContent=title;output.textContent=value+'%';row.append(output);input.type='range';input.min=min;input.max=max;input.step=1;input.value=value;input.setAttribute('aria-label',title);input.setAttribute('aria-valuetext',value+'%');
  input.oninput=()=>{output.textContent=input.value+'%';input.setAttribute('aria-valuetext',input.value+'%');change(Number(input.value),false);};input.onchange=()=>change(Number(input.value),true);
  label.append(row,input);parent.append(label);return {input,output};
 }
 function open(avatar){
  const t=target(avatar);if(!t.active)return;close();origin=avatar;current=t;
  dialog.replaceChildren();const head=document.createElement('header'),title=document.createElement('h2'),done=document.createElement('button');title.textContent=t.own?'Моя аватарка':t.nick||'Участник';done.type='button';done.className='icon-btn';done.textContent='✕';done.setAttribute('aria-label','Закрыть');done.onclick=close;head.append(title,done);dialog.append(head);
  const buttons=document.createElement('div');buttons.className='participant-actions';dialog.append(buttons);
  let actionKey='';const render=()=>{if(!valid(t)){close();return;}const items=actions(target(avatar)),key=JSON.stringify(items.map(i=>[i.label,i.disabled]));if(key===actionKey)return;actionKey=key;buttons.replaceChildren();
   for(const action of items){const button=document.createElement('button');button.type='button';button.className='btn';button.textContent=action.label;button.disabled=!!action.disabled;
    if(t.own&&items.indexOf(action)>=2)button.classList.add('participant-emotion');
    button.onclick=async()=>{if(!valid(t)){close();return;}close();try{await action.run()}catch(error){toast(error.message||'Не удалось выполнить действие')}};buttons.append(button);}
  };render();
  if(t.own){
   const bytes=()=>myAvatar?b64ToBytes(myAvatar.b64):null,api=window.talkingAvatar,setting=api.breathingSettings(bytes());let expected=myAvatar,pending=null,saving=false;
   const control=range(dialog,'Сила дыхания',10,100,setting.strength,(value,persist)=>{
    if(!valid(t)||control.input.disabled)return;const card=t.group?G.tiles.get(grpMe()):$('meCard');api.previewBreathing(card,value);if(!persist)return;pending=value;if(saving)return;
    void(async()=>{saving=true;try{while(pending!==null){const next=pending;pending=null;if(myAvatar!==expected)break;await saveAvatarMotion(api.withBreathingStrength(bytes(),next),'image/png');expected=myAvatar;}}
     catch{toast('Не удалось сохранить силу дыхания');}
     finally{saving=false;const actual=api.breathingSettings(bytes());control.input.value=actual.strength;control.output.textContent=actual.strength+'%';control.input.setAttribute('aria-valuetext',actual.strength+'%');if(valid(t))api.previewBreathing(card,actual.strength);}
    })();
   });control.input.disabled=!setting.enabled;
   if(!setting.enabled){const hint=document.createElement('small');hint.textContent='Подготовьте силуэт и включите дыхание в редакторе.';dialog.append(hint);}
  }
  const initial=avatarScale();range(dialog,'Размер аватарок',50,500,initial,(value,persist)=>{document.documentElement.style.setProperty('--call-avatar-scale',value/100);if(persist)try{store.set('callAvatarSize',value)}catch{toast('Не удалось сохранить размер')}});
  const presets=document.createElement('div');presets.className='participant-sizes';for(const value of sizes){const b=document.createElement('button');b.type='button';b.className='btn small';b.textContent=value+'%';b.onclick=()=>{const input=dialog.querySelector('[aria-label="Размер аватарок"]');input.value=value;input.dispatchEvent(new Event('input'));input.dispatchEvent(new Event('change'));};presets.append(b);}dialog.append(presets);
  dialog.showModal();done.focus();refreshTimer=setInterval(render,500);
 }
 function avatarScale(){let value=store.get('callAvatarSize',100);if(typeof value==='string')value=({small:75,normal:100,large:150,huge:200})[value]||100;return Number.isFinite(value)?Math.max(50,Math.min(500,Math.round(value))):100;}
 function init(){
  if(dialog)return;document.documentElement.style.setProperty('--call-avatar-scale',avatarScale()/100);
  dialog=document.createElement('dialog');dialog.id='participantActions';dialog.className='participant-sheet';dialog.setAttribute('aria-label','Участник звонка');document.body.append(dialog);
  dialog.addEventListener('close',()=>{if(dialog.open)return;clearInterval(refreshTimer);refreshTimer=null;if(origin?.isConnected)origin.focus();current=null;});
  dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}});
  document.addEventListener('click',e=>{const avatar=e.target.closest?.('#people .avatar,#gGrid .avatar');if(avatar){e.stopPropagation();open(avatar);}},true);
  document.addEventListener('contextmenu',e=>{const avatar=e.target.closest?.('#people .avatar,#gGrid .avatar');if(avatar){e.preventDefault();open(avatar);}});
  document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches?.('#people .avatar,#gGrid .avatar')){e.preventDefault();open(e.target);}});
  const decorate=()=>{for(const avatar of document.querySelectorAll('#people .avatar,#gGrid .avatar')){avatar.tabIndex=0;avatar.setAttribute('role','button');avatar.setAttribute('aria-label','Действия с участником');}if(current&&!valid(current))close();};
  new MutationObserver(decorate).observe(document.body,{subtree:true,childList:true});decorate();
 }
 window.mobileAvatar={init,close,target,actions,emotion,open};
})();
