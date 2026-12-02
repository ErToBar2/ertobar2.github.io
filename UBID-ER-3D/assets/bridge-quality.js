// BR-01 project thresholds. New labels use native-image samples reduced to the
// web crop. The published example uses its recorded Labell3D group decision.
import {projectRegion, unionRegions} from "./bridge-surfaces.js";

const reasons = {
  overexposed_damage_support: "Overexposed surface",
  underexposed_damage_support: "Underexposed surface",
  excessive_projection_clipping: "Projection clipped in the original frame",
  too_small_relative_to_source: "Too small relative to the source view",
  below_minimum_logical_region_pixels: "Fewer than 500 visible native pixels",
  insufficient_p3_feature_cells: "Too few occupied feature cells",
  below_p3_hard_transverse_width: "Insufficient projected width",
  damage_detail_not_retained: "Insufficient visible detail",
  insufficient_unclipped_damage_features: "Too few usable high-contrast cells",
  group_overexposed: "Overexposed surface",
  group_underexposed: "Underexposed surface",
  group_below_main_width: "Projected width below 16 native pixels",
  group_below_minimum_pixels: "Fewer than 500 visible native pixels",
  group_insufficient_visible_detail: "Too few usable high-contrast cells",
  group_low_absolute_contrast: "Low local contrast",
  group_blurred: "Insufficient sharpness",
  verified_spatial_correspondence_required: "Original correspondence check failed",
  source_target_appearance_mismatch: "Appearance differs from the source",
  no_verified_foreground_observation: "No member has an accepted observation in this view",
  group_member_evidence_unresolved: "A member has unresolved image correspondence or clipping",
  insufficient_luminance_range: "Insufficient luminance range",
  physical_group_evidence_passed: "Physical group evidence passed"
};
export const describeReason = code => reasons[code] || code.replaceAll("_", " ");

// Approximate the released area-weighted 20th percentile of medial diameters
// using a chamfer distance transform on the projected footprint.
function medialWidth(region) {
  const {width: w, height: h, data} = region, stride = w+2;
  const dist = new Float32Array(stride*(h+2));
  for (let y=1; y<=h; y++) {
    for (let x=1; x<=w; x++) {
      if (data[(y-1)*w+x-1] < 128) continue;
      const i=y*stride+x;
      dist[i]=Math.min(dist[i-1]+1,dist[i-stride]+1,dist[i-stride-1]+Math.SQRT2,dist[i-stride+1]+Math.SQRT2);
    }
  }
  for (let y=h; y>=1; y--) {
    for (let x=w; x>=1; x--) {
      const i=y*stride+x;
      if (dist[i]) dist[i]=Math.min(dist[i],dist[i+1]+1,dist[i+stride]+1,dist[i+stride-1]+Math.SQRT2,dist[i+stride+1]+Math.SQRT2);
    }
  }
  const widths=[];
  let total=0;
  for (let y=1; y<=h; y++) {
    for (let x=1; x<=w; x++) {
      const i=y*stride+x, d=dist[i];
      if (!d || d<Math.max(dist[i-1],dist[i+1],dist[i-stride],dist[i+stride],
        dist[i-stride-1],dist[i-stride+1],dist[i+stride-1],dist[i+stride+1])) continue;
      widths.push(2*d); total+=4*d*d;
    }
  }
  widths.sort((a,b) => a-b);
  let cumulative=0;
  for (const width of widths) {
    cumulative+=width*width;
    if (cumulative>=.2*total) return width;
  }
  return 0;
}

function median(values) {
  values.sort((a,b) => a-b);
  const mid=values.length>>1;
  return values.length%2 ? values[mid] : (values[mid-1]+values[mid])/2;
}

function measure(camera, surface, region) {
  const e=camera.evidence, scale=(camera.sampleScale || 1)*camera.width/surface.width;
  const m={pixels:region.count*scale*scale, width:medialWidth(region)*scale};
  if (!e?.data) return m;
  const cellW=surface.width/e.width, cellH=surface.height/e.height, area=cellW*cellH;
  const count=new Uint32Array(e.width*e.height), occupied=[], ring=[];
  const bins=new Float32Array(256);
  for (let y=0;y<region.height;y++) {
    const row=Math.min(e.height-1,Math.floor((region.top+y+.5)/cellH))*e.width;
    for (let x=0;x<region.width;x++) {
      if (region.data[y*region.width+x]>=128) count[row+Math.min(e.width-1,Math.floor((region.left+x+.5)/cellW))]++;
    }
  }
  const exterior=new Set();
  function outsideNeighbours(cell) {
    const x=cell%e.width, y=Math.floor(cell/e.width), values=[];
    for (let j=Math.max(0,y-1);j<=Math.min(e.height-1,y+1);j++) {
      for (let i=Math.max(0,x-1);i<=Math.min(e.width-1,x+1);i++) {
        const k=j*e.width+i;
        if (!count[k]) {values.push(e.data[6*k]/255); exterior.add(k);}
      }
    }
    return values;
  }
  let pixels=0, bright=0, dark=0, sobel=0, features=0, salient=0, usable=0, contrastSum=0;
  for (let cell=0;cell<count.length;cell++) {
    if (!count[cell]) continue;
    const i=6*cell, corrected=count[cell]*scale*scale*e.data[i+5]/128;
    pixels+=corrected;
    bright+=corrected*e.data[i+1]/255; dark+=corrected*e.data[i+2]/255;
    sobel+=corrected*(e.data[i+3]+256*e.data[i+4])/4096;
    bins[e.data[i]]+=corrected;
    if (count[cell]>=.25*area) occupied.push({cell,weight:Math.max(1,corrected/64),near:outsideNeighbours(cell)});
  }
  for (const cell of exterior) ring.push(e.data[6*cell]/255);
  const surrounding=ring.length ? median(ring) : null;
  for (const {cell,weight,near} of occupied) {
    const i=6*cell;
    const background=near.length ? median(near) : surrounding;
    const difference=background===null ? 0 : Math.abs(e.data[i]/255-background);
    features+=weight;
    if (difference>=.02) {
      salient+=weight;
      contrastSum+=weight*difference;
      if (e.data[i+1]/255<=.35 && e.data[i+2]/255<=.35) usable+=weight;
    }
  }
  let sum=0, lower=-1, upper=255;
  for (let i=0;i<bins.length;i++) {
    sum+=bins[i];
    if (lower<0 && sum>=.05*pixels) lower=i;
    if (sum>=.95*pixels) {upper=i; break;}
  }
  const correction=Math.sqrt(pixels/(m.pixels || 1));
  return {...m,pixels,width:m.width*correction,bright:bright/pixels,dark:dark/pixels,
    sharpness:sobel/pixels,range:(upper-lower)/255,features,usable,contrast:salient?contrastSum/salient:0};
}

function evaluateLive(m, sourceWidths) {
  const failures=[];
  if (m.pixels<500) failures.push("group_below_minimum_pixels");
  if (m.width<16) failures.push("group_below_main_width");
  if (sourceWidths.length && m.width<.5*Math.min(...sourceWidths)) failures.push("too_small_relative_to_source");
  if (m.bright>.35) failures.push("group_overexposed");
  if (m.dark>.35) failures.push("group_underexposed");
  if (m.features<8) failures.push("insufficient_p3_feature_cells");
  if (m.usable<3) failures.push("group_insufficient_visible_detail");
  if (m.contrast<.02) failures.push("group_low_absolute_contrast");
  if (m.range<.05) failures.push("insufficient_luminance_range");
  if (m.sharpness<.01) failures.push("group_blurred");
  return failures;
}

export function sourceWidth(label) {
  if (!label.camera.id) return 0; // A synthetic orbit has no native photo resolution.
  if (label.sourceWidth===undefined) {
    const region=projectRegion(label,label.camera,label.pick);
    label.sourceWidth=region ? measure(label.camera,label.pick,region).width : 0;
  }
  return label.sourceWidth;
}

export function assess(group, camera, surface) {
  group.assessments ||= new WeakMap();
  if (group.assessments.has(surface)) return group.assessments.get(surface);
  const parts=group.members.map(label => projectRegion(label,camera,surface));
  const region=unionRegions(parts);
  let decision={region,status:"invisible",basis:"geometry",reasons:[]};
  if (region) {
    const q=camera.quality, seed=group.members.length===1 && group.members[0].published;
    const manual=group.members.some((label,i) => parts[i] && label.camera===camera);
    if (seed && ["accepted","ignored"].includes(q.referenceDecision)) {
      decision={region,status:q.referenceDecision,manual,basis:"published",reasons:q.referenceReasons || [],
        pixels:q.referenceVisiblePixels,width:q.referenceWidthP20};
    } else {
      const m=measure(camera,surface,region);
      const widths=group.members.filter((_,i) => parts[i]).map(sourceWidth).filter(Boolean);
      const reasons=manual ? [] : evaluateLive(m,widths);
      // Reusing an accepted member or a human source can anchor a union, but
      // a group entirely made of rejected observations cannot create evidence.
      if (!manual && group.members.length>1) {
        const members=group.members.flatMap((label,i) => {
          if (!parts[i]) return [];
          label.singleton ||= {members:[label]};
          return [assess(label.singleton,camera,surface)];
        });
        if (!members.some(m => m.status==="accepted")) reasons.unshift("no_verified_foreground_observation");
        else if (members.some(m => m.reasons.some(r => ["source_target_appearance_mismatch",
          "verified_spatial_correspondence_required","excessive_projection_clipping"].includes(r)))) {
          reasons.unshift("group_member_evidence_unresolved");
        }
      }
      decision={region,...m,status:reasons.length?"ignored":"accepted",manual,basis:"live",reasons};
    }
  }
  group.assessments.set(surface,decision);
  return decision;
}

export function regionImage(region, rgb, ignored, emphasized=false) {
  region.images ||= new Map();
  const key=ignored ? "black" : rgb.join(",")+(emphasized?"/active":"");
  if (region.images.has(key)) return region.images.get(key);
  const canvas=document.createElement("canvas");
  canvas.width=region.width; canvas.height=region.height;
  const ctx=canvas.getContext("2d");
  const image=ctx.createImageData(canvas.width,canvas.height), values=image.data;
  const {data,width,height}=region;
  const color=ignored ? [0,0,0] : rgb;
  for (let y=0,i=0;y<height;y++) {
    for (let x=0;x<width;x++,i++) {
      if (!data[i]) continue;
      const edge=x<2 || y<2 || x>=width-2 || y>=height-2 ||
        Math.min(data[i-2],data[i+2],data[i-2*width],data[i+2*width])<128;
      const p=4*i;
      values[p]=color[0]; values[p+1]=color[1]; values[p+2]=color[2];
      values[p+3]=data[i]*(ignored || edge ? 1 : emphasized ? .52 : .37);
    }
  }
  ctx.putImageData(image,0,0);
  region.images.set(key,canvas);
  return canvas;
}
