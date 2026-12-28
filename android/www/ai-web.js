'use strict';
const AI_WEB={session:null,kind:null,busy:Promise.resolve(),runtime:null,worker:null,rpc:new Map(),next:0};
const AI_MODELS={person:{size:25888640,sha:'07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9',mean:.5,std:.5,side:512},object:{size:178648008,sha:'60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a',mean:.5,std:1,side:1024}};
AI_MODELS.birefnet={size:191877254,sha:'1cb0fb360dadd15af77c639085d77a9df67db0c64315560c3de005f676345ac2',side:512,url:'https://huggingface.co/studioludens/birefnet-lite-512/resolve/962e67969ec6acec9c19fab76acee4f5e22e990c/onnx/model.onnx'};
let aiCacheOpening=null;
function aiModelCache(mode,value){
 const opening=aiCacheOpening||=new Promise((resolve,reject)=>{const r=indexedDB.open('allo-ai-models-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('models');r.onsuccess=()=>resolve(r.result);r.onerror=()=>{aiCacheOpening=null;reject(r.error)}});
 return opening.then(db=>new Promise((resolve,reject)=>{const tx=db.transaction('models',mode==='put'?'readwrite':'readonly'),store=tx.objectStore('models'),request=mode==='put'?store.put(value,AI_MODELS.birefnet.sha):store.get(AI_MODELS.birefnet.sha);tx.oncomplete=()=>resolve(request.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Не удалось сохранить модель'));}));
}
async function aiDownloadModel(cfg,signal,progress){
 const response=await fetch(cfg.url,{signal});if(!response.ok||!response.body)throw Error('Не удалось скачать модель');
 const total=Number(response.headers.get('content-length'));if(total&&total!==cfg.size)throw Error('Неверный размер модели');
 const bytes=new Uint8Array(cfg.size),reader=response.body.getReader();let got=0;
 try{while(true){signal?.throwIfAborted();const part=await reader.read();if(part.done)break;if(got+part.value.byteLength>cfg.size)throw Error('Модель больше ожидаемого размера');bytes.set(part.value,got);got+=part.value.byteLength;progress(got);}if(got!==cfg.size)throw Error('Модель скачана не полностью');return bytes.buffer;}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function aiStopWorker(reason=new DOMException('Обработка отменена','AbortError')){
 AI_WEB.worker?.terminate();AI_WEB.worker=null;AI_WEB.session=null;AI_WEB.kind=null;for(const request of AI_WEB.rpc.values())request.reject(reason);AI_WEB.rpc.clear();
}
function aiWorkerRequest(type,data,transfer=[]){return new Promise((resolve,reject)=>{const id=++AI_WEB.next;AI_WEB.rpc.set(id,{resolve,reject});AI_WEB.worker.postMessage({id,type,...data},transfer);});}
function aiStartWorker(){
 if(AI_WEB.worker)AI_WEB.worker.terminate();
 for(const request of AI_WEB.rpc.values())request.reject(Error('Модель заменена'));AI_WEB.rpc.clear();
 const worker=AI_WEB.worker=new Worker('ai-worker.js');
 worker.onmessage=e=>{const request=AI_WEB.rpc.get(e.data.id);if(!request)return;AI_WEB.rpc.delete(e.data.id);if(e.data.error)request.reject(Error(e.data.error));else request.resolve(e.data.result);};
 worker.onerror=e=>{if(AI_WEB.worker===worker)aiStopWorker(Error(e.message||'Ошибка движка нейросети'));};
}
async function aiInstallBytes(kind,bytes){
 const cfg=AI_MODELS[kind];if(!cfg||bytes.byteLength!==cfg.size)throw Error('Неверный размер модели');
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');if(hash!==cfg.sha)throw Error('Контрольная сумма модели не совпадает');
 aiStartWorker();AI_WEB.session=null;AI_WEB.kind=kind;await aiWorkerRequest('prepare',{bytes},[bytes]);AI_WEB.session=true;AI_WEB.kind=kind;
}
let aiProgressUi=null;
alo.on('aiProgress',p=>aiProgressUi?.progress(p.got));
async function aiPrepare(kind,options={}){
 options.signal?.throwIfAborted();
 if(AI_WEB.kind===kind&&AI_WEB.session)return;
 if(!AI_MODELS[kind])throw Error('Неизвестная модель');
 if(kind==='birefnet'){
  const cfg=AI_MODELS[kind];let bytes;try{bytes=await aiModelCache('get')}catch{}
  if(bytes)try{await aiInstallBytes(kind,bytes);options.signal?.throwIfAborted();return;}catch(error){if(options.signal?.aborted)throw error;bytes=null;}
  if(options.confirmDownload!==false&&!confirm('Для высокого качества нужно скачать BiRefNet Lite (183 МБ) с Hugging Face. Обработка выполняется на телефоне и может занять несколько минут. Скачать?'))throw new DOMException('Отменено','AbortError');
  const ui=trackTransfer({name:'BiRefNet Lite',size:cfg.size},'in',NOUI);
  try{
   bytes=await aiDownloadModel(cfg,options.signal,got=>ui.progress(got));options.signal?.throwIfAborted();
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');if(hash!==cfg.sha)throw Error('Контрольная сумма модели не совпадает');
   try{await aiModelCache('put',bytes)}catch{toast('Не удалось сохранить модель для повторного использования');}
   options.signal?.throwIfAborted();await aiInstallBytes(kind,bytes);options.signal?.throwIfAborted();ui.done();return;
  }catch(error){ui.fail(error.name==='AbortError'?'Отменено':error.message);throw error;}
 }
 if(options.confirmDownload!==false&&!confirm('Для нейросети может потребоваться скачать модель: '+Math.ceil(AI_MODELS[kind].size/1048576)+' МБ. Изображение обрабатывается на телефоне. Продолжить?'))throw Error('Отменено');
 const progress=aiProgressUi=trackTransfer({name:'Модель нейросети: '+(kind==='person'?'человек':'предмет'),size:AI_MODELS[kind].size},'in',NOUI);
 let result;try{result=await alo.aiModelGet({kind});if(!result.ok)throw Error(result.error||'Не удалось получить модель');progress.done();}catch(e){progress.fail(e.message);throw e;}finally{if(aiProgressUi===progress)aiProgressUi=null;}
 options.signal?.throwIfAborted();const response=await fetch('/_alo/shared/'+encodeURIComponent(result.key),{cache:'no-store',signal:options.signal});if(!response.ok)throw Error('Файл модели недоступен');await aiInstallBytes(kind,await response.arrayBuffer());options.signal?.throwIfAborted();
}
async function aiWebMask(kind,rgba,w,h){
 const job=AI_WEB.busy.then(async()=>{
  if(AI_WEB.kind!==kind||!AI_WEB.session)throw Error('Нейросеть не подготовлена');
  if(w<1||h<1||rgba.length!==w*h*4||w*h>2560000)throw Error('Некорректный размер изображения');
  const copy=rgba.slice();return new Uint8Array(await aiWorkerRequest('mask',{kind,rgba:copy.buffer,w,h},[copy.buffer]));
 });AI_WEB.busy=job.catch(()=>{});return job;
}
window.duo=window.duo||{};window.duo.aiMask=aiWebMask;
window.duo.aiStatus=async()=>({runtime:true,object:AI_WEB.kind==='object'&&!!AI_WEB.session,sizes:{runtime:0,object:AI_MODELS.object.size}});
window.duo.aiPrepare=async kind=>{try{await aiPrepare(kind,{confirmDownload:false});return {ok:true}}catch(error){return {ok:false,error:error.message||'Не удалось подготовить нейросеть'}}};
window.duo.aiRelease=async kind=>{if(AI_WEB.kind===kind)aiStopWorker(Error('Обработка завершена'));};
// Mobile transparent video
'use strict';
// WebM alpha mapping: https://wiki.webmproject.org/alpha-channel
// Each VP8 colour frame has an independently encoded alpha plane in BlockAdditional.
(()=>{
 const MAX_BYTES=64*1024*1024,MAX_SECONDS=120,FPS=12;
 const bytes=id=>{let hex=id.toString(16);if(hex.length%2)hex='0'+hex;return Uint8Array.from(hex.match(/../g),v=>parseInt(v,16));};
 function uint(value){let width=1;while(value>=2**(width*8)&&width<8)width++;const out=new Uint8Array(width);for(let i=width-1;i>=0;i--){out[i]=value%256;value=Math.floor(value/256);}return out;}
 function vint(value){let width=1;while(value>=2**(width*7)-1&&width<8)width++;const out=new Uint8Array(width);let v=BigInt(value);for(let i=width-1;i>=0;i--){out[i]=Number(v&255n);v>>=8n;}out[0]|=1<<(8-width);return out;}
 const size=v=>v.byteLength??v.size;
 function node(id,...parts){const length=parts.reduce((n,p)=>n+size(p),0),head=bytes(id),n=vint(length);return {size:head.length+n.length+length,parts:[head,n,...parts]};}
 const integer=(id,v)=>node(id,uint(v)),text=(id,v)=>node(id,new TextEncoder().encode(v));
 function float(id,v){const b=new Uint8Array(8);new DataView(b.buffer).setFloat64(0,v);return node(id,b);}
 function flatten(value,out=[]){if(value.parts)for(const part of value.parts)flatten(part,out);else out.push(value);return out;}
 function mux(width,height,frames,audio,duration){
  const video=node(0xAE,integer(0xD7,1),integer(0x73C5,1),integer(0x83,1),integer(0x9C,0),text(0x86,'V_VP8'),integer(0x23E383,Math.round(1e9/FPS)),node(0xE0,integer(0xB0,width),integer(0xBA,height),integer(0x53C0,1)));
  const tracks=[video];if(audio){const skip=audio.header.byteLength>=12?new DataView(audio.header.buffer,audio.header.byteOffset,audio.header.byteLength).getUint16(10,true):0;tracks.push(node(0xAE,integer(0xD7,2),integer(0x73C5,2),integer(0x83,2),integer(0x9C,0),text(0x86,'A_OPUS'),node(0x63A2,audio.header),integer(0x56AA,Math.round(skip/48000*1e9)),integer(0x56BB,80000000),node(0xE1,float(0xB5,48000),integer(0x9F,audio.channels))));}
  const packets=frames.map(f=>({...f,track:1}));if(audio)packets.push(...audio.packets.map(p=>({...p,track:2})));packets.sort((a,b)=>a.timestamp-b.timestamp||a.track-b.track);
  const clusters=[];let current=[],base=-1;
  const finish=()=>{if(current.length)clusters.push(node(0x1F43B675,integer(0xE7,base),...current));current=[];};
  for(const packet of packets){const ms=Math.round(packet.timestamp/1000),time=Math.floor(Math.max(0,ms)/1000)*1000;if(time!==base){finish();base=time;}
   const head=new Uint8Array(4);head[0]=0x80|packet.track;new DataView(head.buffer).setInt16(1,ms-base);head[3]=0;
   current.push(packet.track===1?node(0xA0,node(0xA1,head,packet.data),node(0x75A1,node(0xA6,integer(0xEE,1),node(0xA5,packet.alpha)))):node(0xA0,node(0xA1,head,packet.data)));
  }finish();
  const header=node(0x1A45DFA3,integer(0x4286,1),integer(0x42F7,1),integer(0x42F2,4),integer(0x42F3,8),text(0x4282,'webm'),integer(0x4287,4),integer(0x4285,2));
  const segment=node(0x18538067,node(0x1549A966,integer(0x2AD7B1,1000000),float(0x4489,duration*1000),text(0x4D80,'alloconnect'),text(0x5741,'alloconnect')),node(0x1654AE6B,...tracks),...clusters);
  if(segment.size>MAX_BYTES)throw Error('Результат больше 64 МБ');return new Blob([...flatten(header),...flatten(segment)],{type:'video/webm'});
 }
 function waitFor(video,event,signal,timeout=15000){return new Promise((resolve,reject)=>{
  const done=error=>{clearTimeout(timer);video.removeEventListener(event,ok);video.removeEventListener('error',bad);signal?.removeEventListener('abort',cancel);error?reject(error):resolve();},ok=()=>done(),bad=()=>done(Error('Не удалось прочитать видео')),cancel=()=>done(new DOMException('Обработка отменена','AbortError'));
  const timer=setTimeout(()=>done(Error('Видео не ответило вовремя')),timeout);video.addEventListener(event,ok,{once:true});video.addEventListener('error',bad,{once:true});signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
 });}
 async function supported(){try{return typeof VideoEncoder==='function'&&typeof AudioEncoder==='function'&&(await VideoEncoder.isConfigSupported({codec:'vp8',width:320,height:240,bitrate:1000000,framerate:FPS,hardwareAcceleration:'prefer-software'})).supported&&(await AudioEncoder.isConfigSupported({codec:'opus',sampleRate:48000,numberOfChannels:2,bitrate:96000})).supported;}catch{return false;}}
 async function process(file,{signal,onProgress=()=>{},mask=async(data,w,h)=>aiWebMask('object',data,w,h)}={}){
  const check=()=>signal?.throwIfAborted();check();if(!await supported())throw Error('Устройство не поддерживает подготовку прозрачного видео');
  if(file.size>100*1024*1024)throw Error('Для обработки нужно видео до 100 МБ');
  const video=document.createElement('video');video.muted=true;video.playsInline=true;video.preload='auto';const url=URL.createObjectURL(file),encoders=[];let context=null,failed=null,total=0;
  const frames=[],audioPackets=[],colour=new Map(),alpha=new Map();let audioHeader=null;
  const copy=chunk=>{total+=chunk.byteLength;if(total>MAX_BYTES){failed=Error('Результат больше 64 МБ');return null;}const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);return data;};
  const fail=error=>{failed=error;};
  try{
   const loaded=waitFor(video,'loadeddata',signal);video.src=url;await loaded;check();const duration=video.duration;
   if(!Number.isFinite(duration)||duration<=0||duration>MAX_SECONDS)throw Error('Для обработки нужно видео длительностью до 120 секунд');
   const scale=Math.min(1,512/Math.max(video.videoWidth,video.videoHeight)),w=Math.max(2,Math.round(video.videoWidth*scale/2)*2),h=Math.max(2,Math.round(video.videoHeight*scale/2)*2);
   const canvas=new OffscreenCanvas(w,h),g=canvas.getContext('2d',{willReadFrequently:true});
   let hasAudio=null;
   if(typeof video.captureStream==='function'){const stream=video.captureStream();await video.play();await new Promise(r=>setTimeout(r,30));video.pause();hasAudio=stream.getAudioTracks().length>0;for(const track of stream.getTracks())track.stop();}
   let sound=null;
   if(hasAudio!==false){
    context=new AudioContext({sampleRate:48000});try{sound=await context.decodeAudioData(await file.arrayBuffer());}catch{throw Error('Не удалось сохранить звук этого видео. Отправьте исходный файл');}
    if(sound.numberOfChannels>2)throw Error('Для обработки поддерживается моно или стереозвук');
   }
   const make=(map)=>{const encoder=new VideoEncoder({output:chunk=>{const data=copy(chunk);if(data)map.set(chunk.timestamp,data);},error:fail});encoders.push(encoder);encoder.configure({codec:'vp8',width:w,height:h,bitrate:1500000,framerate:FPS,latencyMode:'realtime',hardwareAcceleration:'prefer-software'});return encoder;};
   const rgbEncoder=make(colour),alphaEncoder=make(alpha),count=Math.max(1,Math.ceil(duration*FPS));
   for(let i=0;i<count;i++){
    check();if(failed)throw failed;const t=Math.max(0,Math.min(duration-0.001,i/FPS));if(Math.abs(video.currentTime-t)>.0001){const sought=waitFor(video,'seeked',signal);video.currentTime=t;await sought;}check();g.clearRect(0,0,w,h);g.drawImage(video,0,0,w,h);
    const image=g.getImageData(0,0,w,h),matte=await mask(new Uint8Array(image.data.buffer),w,h);check();if(matte.length!==w*h)throw Error('Некорректная маска видео');
    const planes=new Uint8Array(w*h*1.5);planes.fill(128,w*h);for(let j=0;j<w*h;j++)planes[j]=Math.min(matte[j],image.data[j*4+3]);
    const timestamp=Math.round(i/FPS*1e6),frameDuration=Math.round(Math.min(1/FPS,duration-i/FPS)*1e6),rgb=new VideoFrame(canvas,{timestamp,duration:frameDuration}),a=new VideoFrame(planes,{format:'I420',codedWidth:w,codedHeight:h,timestamp,duration:frameDuration,layout:[{offset:0,stride:w},{offset:w*h,stride:w/2},{offset:w*h*1.25,stride:w/2}],colorSpace:{fullRange:true,matrix:'bt709',primaries:'bt709',transfer:'bt709'}});
    try{rgbEncoder.encode(rgb,{keyFrame:true});alphaEncoder.encode(a,{keyFrame:true});}finally{rgb.close();a.close();}
    await Promise.all([rgbEncoder.flush(),alphaEncoder.flush()]);check();if(failed)throw failed;
    const data=colour.get(timestamp),alphaData=alpha.get(timestamp);if(!data||!alphaData)throw Error('Кодировщик пропустил кадр');frames.push({timestamp,data,alpha:alphaData});colour.delete(timestamp);alpha.delete(timestamp);onProgress({stage:'frames',current:i+1,total:count});
   }
   if(sound){
    const channels=sound.numberOfChannels,encoder=new AudioEncoder({output:(chunk,meta)=>{const data=copy(chunk);if(data)audioPackets.push({timestamp:chunk.timestamp,data});if(meta.decoderConfig?.description)audioHeader=new Uint8Array(meta.decoderConfig.description).slice();},error:fail});encoders.push(encoder);encoder.configure({codec:'opus',sampleRate:48000,numberOfChannels:channels,bitrate:96000});
    const length=Math.min(sound.length,Math.round(duration*48000));for(let offset=0;offset<length;offset+=960){check();if(failed)throw failed;const n=Math.min(960,length-offset),data=new Float32Array(n*channels);for(let c=0;c<channels;c++)data.set(sound.getChannelData(c).subarray(offset,offset+n),c*n);const frame=new AudioData({format:'f32-planar',sampleRate:48000,numberOfChannels:channels,numberOfFrames:n,timestamp:Math.round(offset/48000*1e6),data});try{encoder.encode(frame);}finally{frame.close();}if(encoder.encodeQueueSize>8)await encoder.flush();}await encoder.flush();if(failed)throw failed;
    if(!audioHeader||!audioPackets.length)throw Error('Не удалось сохранить звук');
   }
   check();return mux(w,h,frames,sound?{header:audioHeader,channels:sound.numberOfChannels,packets:audioPackets}:null,duration);
  }finally{
   for(const encoder of encoders)try{if(encoder.state!=='closed')encoder.close();}catch{}if(context)await context.close().catch(()=>{});video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url);colour.clear();alpha.clear();frames.length=0;audioPackets.length=0;
  }
 }
 window.mobileVideoBackground={process,supported};
})();

'use strict';
function bindMobileVideoBackground(p){
 const checkbox=p.el.querySelector('.placer-video-bg');if(!checkbox)return;
 const status=p.el.querySelector('.placer-video-bg-status'),button=p.el.querySelector('.placer-send'),original=p.file,video=p.el.querySelector('video');let generation=0,controller=null;
 const current=token=>placer===p&&generation===token;
 if(original.size>100*1024*1024||p.vid.dur>120){status.textContent='Обработка доступна для видео до 100 МБ и 120 секунд.';return;}
 status.textContent='Прозрачное WebM: до 512 px и 12 кадров/с.';
 void mobileVideoBackground.supported().then(ready=>{if(placer!==p)return;checkbox.disabled=!ready;if(!ready)status.textContent='Кодирование прозрачного видео недоступно на этом устройстве.';});
 checkbox.onchange=async()=>{
  const token=++generation;controller?.abort();
  if(!checkbox.checked){
   if(p.file!==original){URL.revokeObjectURL(p.url);p.file=original;p.url=URL.createObjectURL(original);video.src=p.url;applyPreviewVol();video.play().catch(()=>{});}
   p.bgBusy=false;button.disabled=false;status.textContent='Исходное видео';return;
  }
  controller=new AbortController();const abort=controller;p.bgAbort=abort;p.bgBusy=true;button.disabled=true;
  const stop=()=>{if(AI_WEB.kind==='object')aiStopWorker();};abort.signal.addEventListener('abort',stop,{once:true});
  try{
   status.textContent='Подготавливаю нейросеть…';await aiPrepare('object',{signal:abort.signal});abort.signal.throwIfAborted();
   const blob=await mobileVideoBackground.process(original,{signal:abort.signal,onProgress:progress=>{if(current(token))status.textContent='Обработка: '+progress.current+' из '+progress.total+' кадров';}});
   if(!current(token)||abort.signal.aborted)return;
   URL.revokeObjectURL(p.url);p.file=new File([blob],(original.name||'video').replace(/\.[^.]+$/,'')+'-transparent.webm',{type:'video/webm'});p.url=URL.createObjectURL(p.file);video.src=p.url;applyPreviewVol();video.play().catch(()=>{});status.textContent='Фон удалён. Звук сохранён, если он есть в исходнике.';
  }catch(error){if(current(token)){checkbox.checked=false;status.textContent=error.name==='AbortError'?'Обработка отменена':error.message||'Не удалось убрать фон';}}
  finally{abort.signal.removeEventListener('abort',stop);if(current(token)){p.bgBusy=false;p.bgAbort=null;button.disabled=false;await duo.aiRelease('object');}}
 };
}

/* BiRefNet model notice
MIT License

Copyright (c) 2024 ZhengPeng
Copyright (c) 2026 Studio Ludens V.O.F.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/
