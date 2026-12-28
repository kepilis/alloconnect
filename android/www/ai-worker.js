'use strict';
importScripts('vendor/ort/ort.wasm.min.js');
ort.env.wasm.numThreads=1;ort.env.wasm.wasmPaths=new URL('vendor/ort/',self.location.href).href;
let session=null,chain=Promise.resolve();
self.onmessage=event=>{const data=event.data;const job=chain.then(async()=>{
 if(data.type==='prepare'){if(session)await session.release();session=await ort.InferenceSession.create(new Uint8Array(data.bytes),{executionProviders:['wasm'],graphOptimizationLevel:'all'});return true;}
 if(data.type==='release'){await session?.release();session=null;return true;}
 if(data.type!=='mask'||!session)throw Error('Нейросеть не готова');
 const {kind,w,h}=data,rgba=new Uint8Array(data.rgba);let W=kind==='birefnet'?512:1024,H=W;if(kind==='person'){const k=Math.min(512/Math.min(w,h),1024/Math.max(w,h));W=Math.max(32,Math.round(w*k/32)*32);H=Math.max(32,Math.round(h*k/32)*32);}
 const mean=kind==='birefnet'?[.485,.456,.406]:.5,std=kind==='birefnet'?[.229,.224,.225]:kind==='person'?.5:1;
 const input=new ort.Tensor('float32',aiInput(rgba,w,h,W,H,mean,std),[1,3,H,W]);let outputs;
 try{outputs=await session.run({[session.inputNames[0]]:input});const tensor=outputs[session.outputNames[0]],dims=tensor.dims;return aiMaskBack(tensor.data,dims.at(-1),dims.at(-2),w,h,kind==='object',kind==='birefnet').buffer;}
 finally{input.dispose();for(const tensor of Object.values(outputs||{}))tensor.dispose();}
 });chain=job.catch(()=>{});job.then(result=>self.postMessage({id:data.id,result},result instanceof ArrayBuffer?[result]:[]),error=>self.postMessage({id:data.id,error:String(error.message||error)}));};
function aiInput(rgba, w, h, W, H, mean, std) {
  const out = new Float32Array(3 * W * H);
  const sx = w / W, sy = h / H;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) * sy - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), dy = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), dx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const a = rgba[(y0 * w + x0) * 4 + c], b = rgba[(y0 * w + x1) * 4 + c], cc = rgba[(y1 * w + x0) * 4 + c], d = rgba[(y1 * w + x1) * 4 + c];
        const v = (a * (1 - dx) + b * dx) * (1 - dy) + (cc * (1 - dx) + d * dx) * dy;
        out[c * W * H + y * W + x] = (v / 255 - (Array.isArray(mean)?mean[c]:mean)) / (Array.isArray(std)?std[c]:std);
      }
    }
  }
  return out;
}
// sharp — IS-Net даёт мягкую маску (всё полупрозрачное): поднимаем контраст, уверенное — плотное, сомнительное — прочь
function aiMaskBack(m, W, H, w, h, sharp, logits=false) {
  if(logits)m=Float32Array.from(m,v=>1/(1+Math.exp(-v)));
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < m.length; i++) { if (m[i] < lo) lo = m[i]; if (m[i] > hi) hi = m[i]; }
  if(logits){lo=0;hi=1;}
  const k = hi - lo > 1e-6 ? 1 / (hi - lo) : 1;
  const out = new Uint8Array(w * h);
  const sx = W / w, sy = H / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(H - 1, Math.max(0, (y + 0.5) * sy - 0.5)), y0 = Math.floor(fy), y1 = Math.min(H - 1, y0 + 1), dy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(W - 1, Math.max(0, (x + 0.5) * sx - 0.5)), x0 = Math.floor(fx), x1 = Math.min(W - 1, x0 + 1), dx = fx - x0;
      const v = (m[y0 * W + x0] * (1 - dx) + m[y0 * W + x1] * dx) * (1 - dy) + (m[y1 * W + x0] * (1 - dx) + m[y1 * W + x1] * dx) * dy;
      let t = (v - lo) * k;
      if (sharp) { t = Math.max(0, Math.min(1, (t - 0.25) / 0.4)); t = t * t * (3 - 2 * t); }
      out[y * w + x] = Math.max(0, Math.min(255, Math.round(t * 255)));
    }
  }
  return out;
}
