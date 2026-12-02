import {cameraMatrix, clamp, homeOrbit, orbitCamera, projectPoint, visible} from "./bridge-geometry.js";
import {fullImage, minImageSize} from "./bridge-review.js";

export function frameSize(stage) {
  const density = Math.min(window.devicePixelRatio || 1, 1.5);
  return [Math.max(1, Math.round(stage.clientWidth*density)), Math.max(1, Math.round(stage.clientHeight*density))];
}

export function normalizedClick(stage, event) {
  const rect = stage.getBoundingClientRect();
  return [(event.clientX - rect.left)/rect.width, (event.clientY - rect.top)/rect.height];
}

export function imageControls(slot, {changeCrop, isDrawing, click, drawKey}) {
  const {stage, zoomIn, zoomOut}=slot, center=[.5,.5], step=1.5;
  const pointers=new Map();
  let gesture=null, skipClick=false;
  function focus() {stage.focus({preventScroll:true});}
  // Keep the original image pixel under the pointer (or pinch midpoint).
  function transform(crop, factor, from, to=from) {
    const size=clamp(crop.size*factor,minImageSize,1);
    const x=clamp(crop.x+from[0]*crop.size-to[0]*size,0,1-size);
    const y=clamp(crop.y+from[1]*crop.size-to[1]*size,0,1-size);
    changeCrop({x,y,size});
  }
  for (const [button,factor] of [[zoomIn,1/step],[zoomOut,step]]) {
    button.addEventListener("click",() => {focus();transform(slot.crop,factor,center);});
  }
  stage.addEventListener("wheel",e => {
    if (!slot.loaded || !e.deltaY) return;
    e.preventDefault();focus();
    const unit=e.deltaMode===1 ? 16 : e.deltaMode===2 ? stage.clientHeight : 1;
    const delta=clamp(e.deltaY*unit*(e.ctrlKey ? .01 : .002),-1,1);
    transform(slot.crop,Math.exp(delta),normalizedClick(stage,e));
  },{passive:false});

  function measure() {
    const [a,b=a]=pointers.values();
    const clientX=(a.clientX+b.clientX)/2, clientY=(a.clientY+b.clientY)/2;
    return {uv:normalizedClick(stage,{clientX,clientY}),clientX,clientY,
      distance:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)};
  }
  function startGesture() {
    gesture=pointers.size ? {...measure(),crop:slot.crop,version:slot.version} : null;
  }
  stage.addEventListener("pointerdown",e => {
    if (!slot.loaded || e.button!==0 || e.target.closest("button") || pointers.size>=2) return;
    focus();
    skipClick=pointers.size>0;
    pointers.set(e.pointerId,e);
    stage.setPointerCapture(e.pointerId);
    startGesture();
  });
  stage.addEventListener("pointermove",e => {
    if (!pointers.has(e.pointerId) || !gesture || gesture.version!==slot.version) return;
    pointers.set(e.pointerId,e);
    const current=measure(), pinch=pointers.size===2;
    if (!skipClick && Math.hypot(current.clientX-gesture.clientX,current.clientY-gesture.clientY)<4) return;
    skipClick=true;
    if (pinch && current.distance && gesture.distance) {
      transform(gesture.crop,gesture.distance/current.distance,gesture.uv,current.uv);
    } else if (!pinch && (!isDrawing() || e.shiftKey) && !e.ctrlKey && !e.metaKey) {
      transform(gesture.crop,1,gesture.uv,current.uv);
    }
  });
  function release(e) {
    if (!pointers.delete(e.pointerId)) return;
    if (e.type!=="pointerup" || gesture?.version!==slot.version) skipClick=true;
    startGesture();
  }
  for (const type of ["pointerup","pointercancel","lostpointercapture"]) stage.addEventListener(type,release);
  stage.addEventListener("click",e => {
    if (!slot.loaded || skipClick || e.target.closest("button")) return;
    const [u,v]=normalizedClick(stage,e), {x,y,size}=slot.crop;
    click(x+u*size,y+v*size,e);
  });
  stage.addEventListener("dblclick",e => {
    if (slot.loaded && !skipClick && !isDrawing() && !e.ctrlKey && !e.metaKey) changeCrop(fullImage);
  });
  stage.addEventListener("keydown",e => {
    if (!slot.loaded || e.target!==stage || e.ctrlKey || e.metaKey || e.altKey || drawKey(e)) return;
    if (!["Home","+","=","-"].includes(e.key)) return;
    e.preventDefault();
    if (e.key==="Home") changeCrop(fullImage);
    else transform(slot.crop,e.key==="-" ? step : 1/step,center);
  });
}

export function orbitControls(stage, initialView, redraw, activate, click, drawKey) {
  const initial = homeOrbit(initialView);
  let orbit = homeOrbit(initialView), cached = null, gestureMoved = false;
  const pointers = new Map();
  function camera() {
    const [w,h] = frameSize(stage);
    if (!cached || cached.width!==w || cached.height!==h) {
      cached = orbitCamera(orbit,w,h,initialView.verticalFovDegrees || 40);
    }
    return cached;
  }
  function change() { cached=null; redraw(); }
  function rotate(dx,dy) {
    orbit.azimuth-=dx*.009;
    orbit.elevation=clamp(orbit.elevation+dy*.009,-1.47,1.47);
  }
  function pan(dx,dy) {
    const view=camera(), ratio=orbit.distance/view.fy * view.height/stage.clientHeight;
    orbit.target=orbit.target.map((x,i) => x-ratio*(dx*view.rotation[i]+dy*view.rotation[3+i]));
  }
  function zoom(factor) {
    orbit.distance=clamp(orbit.distance*factor,.04,initial.distance*2.7);
  }
  for (const [id,factor] of [["mesh-out",1.22],["mesh-in",1/1.22]]) {
    stage.querySelector("#"+id).addEventListener("click",() => {activate(); zoom(factor); change();});
  }
  function reset() {orbit=homeOrbit(initialView);change();}
  function fit(focus,eye) {
    if (!focus) return;
    const offset=eye.map((x,i) => x-focus.point[i]);
    orbit.target=[...focus.point];
    orbit.distance=clamp(focus.span*2.2,.055,initial.distance*2.7);
    orbit.azimuth=Math.atan2(offset[1],offset[0]);
    orbit.elevation=clamp(Math.atan2(offset[2],Math.hypot(offset[0],offset[1])),-1.55,1.55);
    change();
  }
  stage.addEventListener("wheel",event => {
    event.preventDefault(); activate();
    zoom(Math.exp(clamp(event.deltaY*(event.deltaMode===1 ? 16 : 1),-240,240)*.0016)); change();
  },{passive:false});
  stage.addEventListener("contextmenu",event => event.preventDefault());
  stage.addEventListener("pointerdown",event => {
    if (event.target.closest("button") || pointers.size===2) return;
    activate(); event.preventDefault(); stage.focus({preventScroll:true}); stage.setPointerCapture(event.pointerId);
    if (!pointers.size) gestureMoved=false;
    if (pointers.size) gestureMoved=true;
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,
      pan:event.shiftKey || event.button===1 || event.button===2});
  });
  stage.addEventListener("pointermove",event => {
    const p=pointers.get(event.pointerId);
    if (!p) return;
    if (Math.hypot(event.clientX-p.startX,event.clientY-p.startY)>4) gestureMoved=true;
    if (!gestureMoved) return;
    const dx=event.clientX-p.x, dy=event.clientY-p.y;
    if (pointers.size===2) {
      const other=[...pointers.values()].find(point => point!==p);
      const before=Math.hypot(p.x-other.x,p.y-other.y), after=Math.hypot(event.clientX-other.x,event.clientY-other.y);
      if (before && after) zoom(before/after);
      pan(dx/2,dy/2);
    } else if (p.pan) pan(dx,dy);
    else rotate(dx,dy);
    p.x=event.clientX; p.y=event.clientY; change();
  });
  stage.addEventListener("pointerup",event => {
    if (!pointers.has(event.pointerId)) return;
    if (!gestureMoved && event.button===0) click(...normalizedClick(stage,event),event);
    pointers.delete(event.pointerId);
  });
  stage.addEventListener("lostpointercapture",event => pointers.delete(event.pointerId));
  stage.addEventListener("keydown",event => {
    if (event.target!==stage || drawKey(event)) return;
    const key=event.key;
    if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","+","=","-","Home"].includes(key)) return;
    event.preventDefault();
    if (key==="Home") orbit=homeOrbit(initialView);
    else if (["+","=","-"].includes(key)) zoom(key==="-" ? 1.22 : 1/1.22);
    else rotate(key==="ArrowLeft" ? -12 : key==="ArrowRight" ? 12 : 0,key==="ArrowUp" ? -10 : key==="ArrowDown" ? 10 : 0);
    change();
  });
  return {camera,reset,fit};
}

// Show unfinished vertices before a polygon has a fill. A guide on another
// camera may break at an occluder or image edge.
export function drawGuides(canvas, stage, camera, depth, drafts, current, cursor, crop={x:0,y:0,size:1}) {
  const [width,height]=frameSize(stage);
  if (canvas.width!==width || canvas.height!==height) {canvas.width=width; canvas.height=height;}
  const ctx=canvas.getContext("2d");
  ctx.clearRect(0,0,width,height);
  if (!drafts.length || !camera) return;
  const matrix=cameraMatrix(camera), scale=width/Math.max(1,stage.clientWidth);
  ctx.lineWidth=1.65*scale;
  for (const draft of drafts) {
    const points=draft.anchors.map(xyz => {
      const [u,v,z]=projectPoint(matrix,xyz);
      return visible(depth,u,v,z) ? [(u-crop.x)*width/crop.size,(v-crop.y)*height/crop.size] : null;
    });
    const source=draft.camera===camera, active=draft===current;
    ctx.strokeStyle=active ? "#59ffc0" : "#9bcbb7";
    // Closed regions already draw in their camera-specific quality color.
    // Display connecting guides on the source, or while only one edge exists.
    if (source || points.length<3) {
      ctx.setLineDash(source ? [] : [4*scale,3*scale]);
      ctx.beginPath();
      points.forEach((point,i) => {
        if (point) ctx[i && points[i-1] ? "lineTo" : "moveTo"](...point);
      });
      ctx.stroke(); ctx.setLineDash([]);
    }
    for (const point of points) {
      if (!point) continue;
      ctx.beginPath(); ctx.arc(...point,(active ? 3.4 : 2.4)*scale,0,Math.PI*2);
      ctx.fillStyle="#19353d"; ctx.fill(); ctx.stroke();
    }
  }
  if (cursor?.stage===stage) {
    const [x,y]=[(cursor.uv[0]-crop.x)*width/crop.size,(cursor.uv[1]-crop.y)*height/crop.size];
    ctx.strokeStyle="#59ffc0"; ctx.beginPath();
    ctx.moveTo(x-7*scale,y); ctx.lineTo(x+7*scale,y);
    ctx.moveTo(x,y-7*scale); ctx.lineTo(x,y+7*scale); ctx.stroke();
  }
}
