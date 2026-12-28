// Disposable inference context. The caller destroys this frame after one image.
import {FaceLandmarker,FilesetResolver} from './vendor/mouth/vision_bundle.mjs';
window.addEventListener('message',async e=>{
  if(e.source!==parent || typeof e.data?.token!=='string' || !(e.data.bitmap instanceof ImageBitmap))return;
  const {token,bitmap}=e.data;let detector;
  try {
    const wasm=await FilesetResolver.forVisionTasks('./vendor/mouth/wasm');
    detector=await FaceLandmarker.createFromOptions(wasm,{baseOptions:{modelAssetPath:'./vendor/mouth/face_landmarker.task',delegate:'CPU'},runningMode:'IMAGE',numFaces:1,outputFaceBlendshapes:false,outputFacialTransformationMatrixes:false});
    let p=detector.detect(bitmap).faceLandmarks?.[0];
    // Tight portrait crops can hide the face detector's expected surroundings.
    // Retry with padding, then map landmarks back into the original picture.
    if(!p){
      const padded=document.createElement('canvas');padded.width=padded.height=256;const ctx=padded.getContext('2d');
      for(const scale of [.85,.65]){
        const offset=(1-scale)/2;ctx.fillStyle='#808080';ctx.fillRect(0,0,256,256);ctx.drawImage(bitmap,offset*256,offset*256,scale*256,scale*256);
        const found=detector.detect(padded).faceLandmarks?.[0];
        if(found){p=found.map(point=>({...point,x:(point.x-offset)/scale,y:(point.y-offset)/scale}));break;}
      }
    }
    let rig=null;
    if(p){const a=p[61],b=p[291],upper=p[13],lower=p[14];rig={v:1,x:(upper.x+lower.x)/2,y:(upper.y+lower.y)/2,w:Math.hypot(b.x-a.x,b.y-a.y),h:Math.hypot(lower.x-upper.x,lower.y-upper.y),angle:Math.atan2(b.y-a.y,b.x-a.x),strength:.13};}
    const eye=(left,right,top,bottom)=>({x:(p[left].x+p[right].x)/2,y:(p[top].y+p[bottom].y)/2,w:Math.hypot(p[right].x-p[left].x,p[right].y-p[left].y),h:Math.max(.008,Math.hypot(p[bottom].x-p[top].x,p[bottom].y-p[top].y)),angle:Math.atan2(p[right].y-p[left].y,p[right].x-p[left].x)});
    parent.postMessage({token,rig,eyes:p?[eye(33,133,159,145),eye(362,263,386,374)]:[null,null]},'*');
  } catch(e) {parent.postMessage({token,error:e.message||'Не удалось найти лицо'},'*');}
  finally {detector?.close();bitmap.close();}
},{once:true});
