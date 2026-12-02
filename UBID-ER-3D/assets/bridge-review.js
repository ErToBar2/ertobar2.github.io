import {clamp, faceTangents, nativePixel, surfaceMetric} from "./bridge-geometry.js";
import {pointOnSurface, shareSurface} from "./bridge-surfaces.js";
import {assess} from "./bridge-quality.js";

export const green=[41,255,186];
export const fullImage=Object.freeze({x:0,y:0,size:1});
export const minImageSize=1/12;

export function instance(members) {
  const sorted=[...members].sort((a,b) => a.number-b.number);
  return {id:sorted[0].number,members:sorted,color:green};
}

// Existing groups are already connected components. A new observation can
// join any number of them, including two that previously had no common link.
export function insertObservation(groups,label,mesh) {
  const others=[],members=[label];
  for (const group of groups) {
    if (group.members.some(m => m.classId===label.classId && shareSurface(mesh,m,label))) members.push(...group.members);
    else others.push(group);
  }
  const selected=instance(members);
  return {selected,groups:[...others,selected].sort((a,b) => a.id-b.id)};
}

// projectRegion's rectangle encloses whole candidate faces. Frame the actual
// painted pixels within it, especially for a tiny label on a large face.
export function inkBounds(region) {
  if (region.bounds) return region.bounds;
  let l=region.width,r=0,t=region.height,b=0;
  for (let y=0,i=0;y<region.height;y++) for (let x=0;x<region.width;x++,i++) {
    if (region.data[i]<128) continue;
    l=Math.min(l,x); r=Math.max(r,x); t=Math.min(t,y); b=Math.max(b,y);
  }
  region.bounds={left:region.left+l,top:region.top+t,width:r-l+1,height:b-t+1};
  return region.bounds;
}

export function fitImage(region,width,height) {
  if (!region) return fullImage;
  const b=inkBounds(region);
  const size=clamp(1.35*Math.max(8/width,8/height,b.width/width,b.height/height),minImageSize,1);
  return {size,x:clamp((b.left+b.width/2)/width-size/2,0,1-size),
    y:clamp((b.top+b.height/2)/height-size/2,0,1-size)};
}

function surfaceSamples(label,mesh) {
  if (label.focusSamples) return label.focusSamples;
  const {left,top,width,height,data}=label.interior,samples=[];
  const step=Math.max(1,Math.floor(Math.sqrt(width*height/2200))), areaByFace=new Map();
  function collect(stride) {
    for (let y=0;y<height;y+=stride) for (let x=0;x<width;x+=stride) {
      if (data[y*width+x]<128) continue;
      const u=(left+x+.5)/label.canvas.width,v=(top+y+.5)/label.canvas.height;
      const i=Math.floor(v*label.pick.height)*label.pick.width+Math.floor(u*label.pick.width);
      const face=label.pick.faces[i];
      if (!label.faces.has(face)) continue;
      if (!areaByFace.has(face)) {
        const t=faceTangents(mesh,face);
        const gsd=surfaceMetric(label.camera,t.center,t).gsd;
        const ratio=(label.camera.sampleScale || 1)*label.camera.width/label.canvas.width;
        areaByFace.set(face,Number.isFinite(gsd) ? (gsd*stride*ratio)**2 : 0);
      }
      samples.push({point:pointOnSurface(label.camera,label.pick,u,v),face,weight:areaByFace.get(face)});
    }
  }
  collect(step);
  if (!samples.length && step>1) collect(1);
  label.focusSamples=samples;
  return samples;
}

export function instanceFocus(group,mesh) {
  if (group.focus) return group.focus;
  const samples=group.members.flatMap(label => surfaceSamples(label,mesh));
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity],centre=[0,0,0];
  let weight=0;
  for (const s of samples) {
    for (let i=0;i<3;i++) {
      lo[i]=Math.min(lo[i],s.point[i]); hi[i]=Math.max(hi[i],s.point[i]); centre[i]+=s.weight*s.point[i];
    }
    weight+=s.weight;
  }
  if (!samples.length) return null;
  const average=centre.map((v,i) => weight ? v/weight : (lo[i]+hi[i])/2);
  const distance=s => s.point.reduce((sum,v,i) => sum+(v-average[i])**2,0);
  const closest=samples.reduce((a,b) => distance(a)<=distance(b) ? a : b);
  group.focus={point:closest.point,face:closest.face,span:Math.hypot(...hi.map((v,i) => v-lo[i]))};
  return group.focus;
}

export function viewRecord(group,camera,surface,mesh,focus) {
  const decision=assess(group,camera,surface);
  if (!decision.region) return null;
  const b=inkBounds(decision.region), c=camera;
  const corners=[b.left,b.left+b.width].flatMap(x => [b.top,b.top+b.height].map(y => nativePixel(c,x/surface.width,y/surface.height)));
  const extent=axis => Math.max(...corners.map(p => p[axis]))-Math.min(...corners.map(p => p[axis]));
  const gsd=focus ? surfaceMetric(camera,focus.point,faceTangents(mesh,focus.face)).gsd : Infinity;
  return {id:c.id,source:!!decision.manual,accepted:decision.status==="accepted",gsd,area:extent(0)*extent(1)};
}

export function rankRecords(records,published) {
  return records.filter(Boolean).sort((a,b) => Number(b.source)-Number(a.source) ||
    Number(b.accepted)-Number(a.accepted) || (!published && a.gsd-b.gsd) || b.area-a.area || a.id.localeCompare(b.id));
}

export function imagePages(visible,all) {
  const chunk=items => Array.from({length:Math.ceil(items.length/4)},(_,i) => items.slice(i*4,i*4+4));
  const pages=chunk(visible), seen=new Set(visible);
  if (!pages.length) pages.push([]);
  return [...pages,...chunk(all.filter(c => !seen.has(c)))];
}
