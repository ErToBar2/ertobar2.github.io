import {cameraMatrix,clamp,depthAt,projectPoint,visible} from "./bridge-geometry.js";
import {pickSurface,pointOnSurface,projectRegion,surfaceLabel} from "./bridge-surfaces.js";
import {assess,describeReason,regionImage} from "./bridge-quality.js";
import {drawGuides,frameSize,imageControls,orbitControls} from "./bridge-controls.js";
import {fitImage,fullImage,green,imagePages,insertObservation,instance,instanceFocus,minImageSize} from "./bridge-review.js";
import {cameraRanker} from "./bridge-ranking.js";
import {meshRenderer} from "./bridge-renderer.js";

const directory=new URL("./bridge-demo/",import.meta.url);
const asset=name => new URL(name,directory).href;
async function fetchFile(name) {
  const response=await fetch(asset(name));
  if (!response.ok) throw Error(`Could not load ${name}`);
  return response;
}
async function arrayFile(name,Type,length) {
  const values=new Type(await (await fetchFile(name)).arrayBuffer());
  if (values.length!==length) throw Error(`Unexpected size of ${name}`);
  return values;
}
async function imageFile(name) {
  const image=new Image();
  image.src=asset(name); await image.decode();
  return image;
}
async function loadMesh(m) {
  const [positions,indices,colors,uvs,texture]=await Promise.all([
    arrayFile(m.positions,Float32Array,m.vertexCount*3),arrayFile(m.indices,Uint16Array,m.triangleCount*3),
    arrayFile(m.colors,Uint8Array,m.vertexCount*3),m.uvs && arrayFile(m.uvs,Float32Array,m.vertexCount*2),
    m.texture && imageFile(m.texture)
  ]);
  return {positions,indices,colors,uvs,texture};
}
function loadEvidence(camera) {
  const d=camera.depth,e=camera.evidence;
  return camera.evidenceRequest ||= Promise.all([arrayFile(d.file,Uint16Array,d.width*d.height),
    arrayFile(e.file,Uint8Array,e.width*e.height*e.channels)]).then(([depth,data]) => {
    d.data=depth; e.data=data;
  }).catch(error => {camera.evidenceRequest=null;throw error;});
}
function loadImage(camera) {
  return camera.imageRequest ||= Promise.all([imageFile(camera.image),loadEvidence(camera)]).then(([image]) => {
    if (image.naturalWidth!==camera.width || image.naturalHeight!==camera.height) throw Error("Image dimensions differ from calibration");
    camera.photo=image;
  }).catch(error => {camera.imageRequest=null;throw error;});
}

const meshPane=-1;
const briefReasons={
  overexposed_damage_support:"Overexposed",group_overexposed:"Overexposed",
  underexposed_damage_support:"Underexposed",group_underexposed:"Underexposed",
  too_small_relative_to_source:"Too small",group_below_minimum_pixels:"Too small",
  group_below_main_width:"Too narrow",excessive_projection_clipping:"Clipped",
  group_low_absolute_contrast:"Low contrast",group_blurred:"Blurred",
  group_insufficient_visible_detail:"Insufficient detail",insufficient_p3_feature_cells:"Insufficient detail"
};
export async function start(root) {
  const get=id => root.querySelector("#"+id);
  const scene=await (await fetchFile("scene.json")).json(), cameras=scene.cameras;
  const byId=new Map(cameras.map(c => [c.id,c]));
  const original=byId.get(scene.reference.sourceCamera), opening=scene.defaultCameras.map(id => byId.get(id));
  const [mesh]=await Promise.all([loadMesh(scene.mesh),loadImage(original),
    Promise.allSettled(opening.filter(c => c!==original).map(loadImage))]);
  const meshStage=get("mesh-stage"),meshCanvas=get("mesh-canvas"),grid=get("image-grid");
  const status=get("demo-status"),overlay=get("demo-overlay"),filter=get("demo-filter"),tool=get("annotate");
  const idleHint=matchMedia("(pointer: coarse)").matches ? "Tap a view. Tap a label to focus." : "Click a view. Ctrl-click a label to focus.";
  const surfaces=new WeakMap();
  function surfaceFor(camera) {
    if (!surfaces.has(camera)) {
      const scale=camera.id ? 1 : Math.min(1,800/Math.max(camera.width,camera.height));
      surfaces.set(camera,pickSurface(mesh,camera,Math.max(1,Math.round(camera.width*scale)),Math.max(1,Math.round(camera.height*scale))));
    }
    return surfaces.get(camera);
  }
  const rankingService=cameraRanker(mesh,cameras,loadEvidence,surfaceFor);
  const seed=surfaceLabel(mesh,original,surfaceFor(original),scene.reference.pixels.map(([x,y]) =>
    [(x+.5)/original.width,(y+.5)/original.height]));
  if (!seed) throw Error("The reference polygon has no mesh support");
  Object.assign(seed,{number:1,published:true,classId:"exposed-reinforcement",color:green});
  const example=instance([seed]);
  const overview=() => imagePages(opening,cameras);
  let groups=[example],selected=example,nextNumber=2,history=[];
  let drafts=[],drawing=null,cursor=null,activePane=0,slots=[];
  let pages=overview(),pageIndex=0,framed=false,version=0,ranking=false;
  let frame=0,meshDirty=true,imagesDirty=true;
  let paintMesh=meshRenderer(meshCanvas,mesh);
  const orbit=orbitControls(meshStage,scene.view,() => redraw(true,false),() => activatePane(meshPane),
    (u,v,event) => clickView(orbit.camera(),u,v,event),event => drawingKey(event,meshStage,orbit.camera(),fullImage));
  const activeStage=() => activePane===meshPane ? meshStage : slots[activePane]?.stage;
  const activeCamera=() => activePane===meshPane ? orbit.camera() : slots[activePane]?.loaded && slots[activePane].camera;
  const draftFor=camera => camera && drafts.find(d => camera.id ? d.camera===camera : !d.camera.id);

  function redraw(meshChange=true,imageChange=true) {
    meshDirty ||= meshChange; imagesDirty ||= imageChange;
    if (frame || root.closest("[hidden]")) return;
    frame=requestAnimationFrame(() => {
      frame=0;
      if (root.closest("[hidden]")) return;
      const layers=overlay.checked ? [...groups,...drafts.flatMap(d => d.preview ? [d.preview] : [])] : [];
      if (meshDirty) {
        const c=orbit.camera();
        paintMesh(c,layers,...frameSize(meshStage),framed ? selected : null);
        drawGuides(get("mesh-guide"),meshStage,c,drafts.length ? surfaceFor(c) : null,drafts,drawing,cursor);
      }
      if (imagesDirty) for (const slot of slots) if (slot.loaded) renderImage(slot,layers);
      meshDirty=imagesDirty=false;
    });
  }

  function renderImage(slot,layers) {
    const {camera,canvas,stage}=slot, surface=surfaceFor(camera);
    if (canvas.width!==surface.width || canvas.height!==surface.height) {canvas.width=surface.width;canvas.height=surface.height;}
    const ctx=canvas.getContext("2d");
    ctx.clearRect(0,0,canvas.width,canvas.height);
    const projected=layers.map(group => ({group,decision:assess(group,camera,surface)})).filter(item => item.decision.region);
    const rejected=item => filter.checked && item.decision.status==="ignored";
    const accepted=projected.filter(item => !rejected(item)), ignored=projected.filter(rejected);
    function paint({group,decision},black) {
      const r=decision.region;
      ctx.drawImage(regionImage(r,green,black,framed && group===selected),r.left,r.top);
    }
    for (const item of ignored) paint(item,true);
    if (ignored.length && accepted.length) {
      ctx.globalCompositeOperation="destination-out";
      for (const item of accepted) paint(item,true);
      ctx.globalCompositeOperation="source-over";
    }
    for (const item of accepted) paint(item,false);
    drawGuides(slot.guide,stage,camera,camera.depth,drafts,drawing,cursor,slot.crop);
    const current=drawing ? drawing.preview : selected;
    const d=current && assess(current,camera,surface);
    slot.card.dataset.decision=d?.status || "";
    slot.caption.textContent=!d ? "" : d.status==="invisible" ? "Out of view" :
      d.status==="ignored" ? (briefReasons[d.reasons[0]] || "Insufficient quality") : d.manual ? "Source" : "Accepted";
    slot.caption.title=d ? [d.basis==="published" ? "Recorded decision" : d.basis==="live" ? "Live estimate" : "",
      ...d.reasons.map(describeReason),Number.isFinite(d.pixels) ? Math.round(d.pixels).toLocaleString("en")+" native pixels" : ""].filter(Boolean).join(" · ") : "";
  }

  function setCrop(slot,crop) {
    slot.crop=crop;
    slot.plane.style.transform=`scale(${1/crop.size}) translate(${-100*crop.x}%,${-100*crop.y}%)`;
    slot.stage.toggleAttribute("data-zoomed",crop.size<1);
    slot.zoomOut.disabled=crop.size>=1;
    slot.zoomIn.disabled=crop.size<=minImageSize;
  }
  function applyFraming(slot) {
    const surface=surfaceFor(slot.camera);
    const region=selected && framed && assess(selected,slot.camera,surface).region;
    setCrop(slot,region ? fitImage(region,surface.width,surface.height) : fullImage);
  }

  function updateTools() {
    const c=activeCamera();
    tool.disabled=!c;
    tool.setAttribute("aria-pressed",String(!!drawing));
    get("project-label").hidden=!drawing;
    get("project-label").disabled=!drawing?.preview;
    get("cancel-label").hidden=!drawing;
    get("undo-edit").hidden=!drawing && !history.length;
    get("undo-edit").disabled=drawing ? !drawing.points.length : !history.length;
    get("undo-edit").title=drawing ? "Undo the last point" : "Undo the last edit";
    overlay.disabled=!!drawing;
    root.dataset.instance=selected ? String(selected.id) : "";
    for (const [pane,stage,camera] of [[meshPane,meshStage,orbit.camera()],...slots.map(s => [s.index,s.stage,s.camera])]) {
      const own=draftFor(camera);
      stage.setAttribute("aria-current",String(activePane===pane));
      stage.classList.toggle("is-source",!!drawing && drawing===own);
      stage.classList.toggle("has-draft",!!own?.points.length);
      stage.classList.toggle("is-drawing",!!drawing && !!camera);
    }
    for (const [id,label] of [["previous-view","Previous"],["next-view","Next"]]) {
      const b=get(id);
      b.title=label+(activePane===meshPane ? " damage instance" : " images");
      b.disabled=activePane===meshPane ? !groups.length : ranking || pages.length<2;
    }
  }
  function activatePane(pane) {
    if (activePane!==pane) {activePane=pane;cursor=null;updateTools();}
  }
  meshStage.addEventListener("focus",() => activatePane(meshPane));

  function pause() {
    if (drawing && !drawing.points.length) drafts=drafts.filter(d => d!==drawing);
    drawing=null;cursor=null;
  }
  function stopLookup() {
    version++;ranking=false;grid.removeAttribute("aria-busy");
  }
  function annotate() {
    const camera=activeCamera();
    if (!camera) return;
    stopLookup();
    const own=draftFor(camera);
    if (drawing && own===drawing) {
      pause();status.textContent=idleHint;
    } else {
      pause();
      let d=draftFor(camera);
      if (!d) {
        const pick=surfaceFor(camera);
        if (!camera.id) camera.depth=pick;
        d={number:nextNumber++,camera,pick,points:[],anchors:[],preview:null};
        drafts.push(d);
      }
      drawing=d;overlay.checked=true;
      rankingService.prepare();
      status.textContent="Place vertices. Enter projects.";
    }
    updateTools();redraw();activeStage()?.focus({preventScroll:true});
  }
  function editDraft() {
    const d=drawing,p=d.points;
    const area=Math.abs(p.reduce((acc,[x,y],i) => {const q=p[(i+1)%p.length];return acc+x*q[1]-y*q[0];},0));
    const label=p.length>=3 && area>.000002 ? surfaceLabel(mesh,d.camera,d.pick,p) : null;
    d.preview=label ? instance([Object.assign(label,{number:d.number,classId:seed.classId,color:green})]) : null;
    status.textContent=d.preview ? "Enter projects." : "Place three or more vertices.";
    updateTools();redraw();
  }
  function addVertex(camera,u,v) {
    const d=drawing;
    if (!d) return;
    const xyz=pointOnSurface(camera,surfaceFor(camera),u,v);
    if (!xyz) {status.textContent="Choose a point on the visible surface.";return;}
    const [su,sv,z]=projectPoint(cameraMatrix(d.camera),xyz), front=depthAt(d.pick,su,sv);
    if (!(front && Math.abs(z-front)<=d.pick.tolerance) || !visible(d.camera.depth,su,sv,z)) {
      status.textContent="The drawing view cannot see this point.";return;
    }
    const last=d.points.at(-1);
    if (last && Math.hypot((su-last[0])*d.camera.width,(sv-last[1])*d.camera.height)<1) return;
    d.points.push([su,sv]);d.anchors.push(xyz);cursor=null;editDraft();
  }

  function showPage(index,preferred=null) {
    const paneHadFocus=document.activeElement?.classList.contains("bridge-stage");
    pageIndex=(index+pages.length)%pages.length;
    const images=pages[pageIndex];
    if (activePane!==meshPane) {
      const match=images.indexOf(preferred);
      activePane=match>=0 ? match : activePane<images.length ? activePane : 0;
    }
    for (const slot of slots) assign(slot,images[slot.index] || null);
    if (paneHadFocus) activeStage()?.focus({preventScroll:true});
    updateTools();redraw();
  }
  async function focusGroup(group,eye=null) {
    pause();stopLookup();selected=group;framed=true;
    const ticket=version, preferred=activePane===meshPane ? null : slots[activePane]?.camera;
    const focus=instanceFocus(group,mesh);
    orbit.fit(focus,eye || group.members[0].camera.center);
    overlay.checked=true;ranking=true;grid.setAttribute("aria-busy","true");
    status.textContent="Finding the best images…";updateTools();redraw();
    try {
      const ids=await rankingService.rank(group);
      if (ticket!==version) return;
      pages=imagePages(ids.map(id => byId.get(id)),cameras);
      ranking=false;grid.removeAttribute("aria-busy");
      status.textContent=ids.length ? idleHint : "No registered image sees this label.";
      showPage(0,preferred);
    } catch {
      if (ticket!==version) return;
      ranking=false;grid.removeAttribute("aria-busy");status.textContent="Image ranking unavailable. Select the label to retry.";updateTools();
    }
  }
  function commit() {
    if (!drawing?.preview) return;
    const d=drawing, label=d.preview.members[0];
    history.push({groups,selected});
    ({groups,selected}=insertObservation(groups,label,mesh));
    drafts=drafts.filter(item => item!==d);drawing=null;
    focusGroup(selected,d.camera.center);
  }
  function cancel() {
    if (!drawing) return;
    drafts=drafts.filter(d => d!==drawing);drawing=null;cursor=null;
    status.textContent=idleHint;updateTools();redraw();
  }
  function undo() {
    if (drawing) {
      if (drawing.points.length) {drawing.points.pop();drawing.anchors.pop();editDraft();}
    } else if (history.length) {
      ({groups,selected}=history.pop());
      if (selected) focusGroup(selected); else {stopLookup();pages=overview();framed=false;showPage(0);}
    }
  }

  function pickGroup(camera,u,v) {
    const surface=surfaceFor(camera), x=Math.floor(u*surface.width),y=Math.floor(v*surface.height);
    let best=null, priority=-1;
    for (const group of groups) {
      const decision=camera.id && assess(group,camera,surface);
      const regions=decision ? [decision.region] : group.members.map(label => projectRegion(label,camera,surface));
      const hit=regions.some(r => r && x>=r.left && y>=r.top && x<r.left+r.width && y<r.top+r.height &&
        r.data[(y-r.top)*r.width+x-r.left]>=128);
      if (!hit) continue;
      const score=Number(!filter.checked || decision?.status!=="ignored");
      if (score>=priority) {best=group;priority=score;}
    }
    return best;
  }
  function clickView(camera,u,v,event) {
    const modified=event.ctrlKey || event.metaKey, tap=event.pointerType==="touch" && !drawing;
    if (modified || tap) {
      const hit=overlay.checked && pickGroup(camera,u,v);
      if (hit) {focusGroup(hit,camera.center);return;}
      if (modified) {status.textContent="No label here.";return;}
    }
    addVertex(camera,u,v);
  }
  function step(direction) {
    if (activePane===meshPane) {
      if (groups.length) focusGroup(groups[(Math.max(0,groups.indexOf(selected))+direction+groups.length)%groups.length]);
    } else if (!ranking) {
      pause();status.textContent=idleHint;showPage(pageIndex+direction);
    }
  }
  function reset() {
    stopLookup();groups=[example];selected=example;drafts=[];drawing=null;history=[];nextNumber=2;cursor=null;
    activePane=0;framed=false;pages=overview();overlay.checked=filter.checked=true;
    orbit.reset();status.textContent=idleHint;showPage(0);
  }

  function drawingKey(event,stage,camera,crop) {
    if (!drawing || !camera || !["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"," "].includes(event.key)) return false;
    event.preventDefault();
    if (cursor?.stage!==stage || cursor.uv[0]<crop.x || cursor.uv[0]>crop.x+crop.size ||
        cursor.uv[1]<crop.y || cursor.uv[1]>crop.y+crop.size) {
      cursor={stage,uv:[crop.x+.5*crop.size,crop.y+.5*crop.size]};
    }
    if (event.key===" ") addVertex(camera,...cursor.uv);
    else {
      const axis=["ArrowLeft","ArrowRight"].includes(event.key)?0:1, start=axis ? crop.y : crop.x;
      const sign=["ArrowLeft","ArrowUp"].includes(event.key)?-1:1;
      cursor.uv[axis]=clamp(cursor.uv[axis]+sign*crop.size*(event.shiftKey ? .04 : .009),start+.001*crop.size,start+.999*crop.size);
      redraw();
    }
    return true;
  }
  document.addEventListener("keydown",event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || root.closest("[hidden]") || root.querySelector("fieldset").disabled) return;
    const t=event.target;
    if (t.closest?.("textarea,select,input:not([type=checkbox]),[contenteditable=true]")) return;
    if (!root.contains(t)) {
      const rect=root.getBoundingClientRect();
      if (t!==document.body || rect.bottom<0 || rect.top>=innerHeight) return;
    }
    const key=event.key.toLowerCase(), mod=event.ctrlKey || event.metaKey;
    if (!mod && !event.altKey && key==="w") {event.preventDefault();annotate();}
    else if (drawing && key==="enter" && (!t.closest?.("button,input,a") || t===get("project-label"))) {event.preventDefault();commit();}
    else if (drawing && key==="escape") {event.preventDefault();cancel();}
    else if ((drawing && key==="backspace") || (mod && key==="z")) {event.preventDefault();undo();}
    else if (key==="delete" && selected && !drawing) {
      event.preventDefault();history.push({groups,selected});groups=groups.filter(g => g!==selected);selected=groups[0] || null;
      if (selected) focusGroup(selected); else {stopLookup();framed=false;pages=overview();showPage(0);}
    }
  });
  tool.addEventListener("click",annotate);get("project-label").addEventListener("click",commit);
  get("undo-edit").addEventListener("click",undo);get("cancel-label").addEventListener("click",cancel);
  get("previous-view").addEventListener("click",() => step(-1));get("next-view").addEventListener("click",() => step(1));
  get("demo-reset").addEventListener("click",reset);
  overlay.addEventListener("change",() => redraw());filter.addEventListener("change",() => redraw(false,true));

  async function assign(slot,camera) {
    const change=++slot.version;
    if (slot.loaded && slot.camera===camera) {applyFraming(slot);return;}
    slot.camera=camera;slot.loaded=false;slot.plane.hidden=slot.guide.hidden=true;
    slot.retry.hidden=true;slot.caption.textContent="";slot.caption.title="";
    slot.card.dataset.decision="";slot.card.dataset.state=camera?"loading":"empty";
    slot.message.textContent=camera ? "Loading…" : "No visible image";slot.message.hidden=false;
    if (!camera) return;
    try {
      await loadImage(camera);
      if (slot.version!==change) return;
      slot.image.src=camera.photo.src;slot.plane.hidden=slot.guide.hidden=false;slot.message.hidden=true;
      slot.loaded=true;slot.card.dataset.state="ready";applyFraming(slot);updateTools();redraw(false,true);
    } catch {
      if (slot.version!==change) return;
      slot.message.hidden=true;slot.retry.hidden=false;slot.card.dataset.state="error";slot.caption.textContent="Image unavailable";
    }
  }
  function makeSlot(index) {
    const card=get("image-template").content.firstElementChild.cloneNode(true),part=s=>card.querySelector(s);
    const slot={index,card,stage:part(".image-stage"),plane:part(".image-plane"),image:part("img"),canvas:part(".image-labels"),
      zoomIn:part(".image-in"),zoomOut:part(".image-out"),
      guide:part(".drawing-guide"),caption:part(".image-caption"),message:part(".image-message"),retry:part(".image-retry"),crop:fullImage,version:0};
    card.dataset.slot=String(index+1);
    slot.stage.id=`bridge-image-${index+1}`;
    slot.stage.setAttribute("aria-label",`Image ${index+1}`);
    for (const button of [slot.zoomIn,slot.zoomOut]) button.setAttribute("aria-controls",slot.stage.id);
    part(".image-zoom").setAttribute("aria-label",`Image ${index+1} zoom`);
    slot.retry.addEventListener("click",() => assign(slot,slot.camera));
    slot.stage.addEventListener("focus",() => activatePane(index));
    slot.caption.addEventListener("click",() => {if (slot.loaded) {activatePane(index);slot.stage.focus({preventScroll:true});}});
    imageControls(slot,{
      changeCrop:crop => {
        setCrop(slot,crop);
        if (drafts.length) drawGuides(slot.guide,slot.stage,slot.camera,slot.camera.depth,drafts,drawing,cursor,crop);
      },
      isDrawing:() => !!drawing,
      click:(u,v,e) => clickView(slot.camera,u,v,e),
      drawKey:e => drawingKey(e,slot.stage,slot.camera,slot.crop)
    });
    grid.append(card);return slot;
  }
  meshCanvas.addEventListener("webglcontextlost",e => {e.preventDefault();status.textContent="Restoring the 3D view.";});
  meshCanvas.addEventListener("webglcontextrestored",() => {paintMesh=meshRenderer(meshCanvas,mesh);status.textContent=idleHint;redraw();});
  slots=[0,1,2,3].map(makeSlot);
  await Promise.all(slots.map((slot,i)=>assign(slot,opening[i])));
  get("demo-status").textContent=idleHint;root.querySelector("fieldset").disabled=false;
  updateTools();redraw();
  const resize=new ResizeObserver(() => redraw());
  resize.observe(meshStage);slots.forEach(s => resize.observe(s.stage));
  document.addEventListener("hero:change",() => redraw());
}
