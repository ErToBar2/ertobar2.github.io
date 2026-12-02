import {instanceFocus, rankRecords, viewRecord} from "./bridge-review.js";
import {sourceWidth} from "./bridge-quality.js";

function calibration(c) {
  const {id,width,height,center,rotation,fx,fy,cx,cy,brown,sampleScale,quality,evidence}=c;
  const {width:w,height:h,data,scale,tolerance}=c.depth;
  return {id,width,height,center,rotation,fx,fy,cx,cy,brown,sampleScale,quality,evidence,depth:{width:w,height:h,data,scale,tolerance}};
}

// Keep the interactive orbit and editing thread free while screening the
// other cameras. The worker only needs calibration, geometry and native grids.
export function cameraRanker(mesh,cameras,loadEvidence,surfaceFor) {
  let worker=null,request=0,unavailable=false,warming=null;
  const sent=new Set(),pending=new Map();
  function clearWorker() {
    unavailable=true;
    worker?.terminate(); worker=null;
    for (const task of pending.values()) task.reject(Error("Background screening unavailable"));
    pending.clear();
  }
  function inWorker(group,available,focus) {
    let geometry;
    if (!worker) {
      worker=new Worker(new URL("./bridge-rank-worker.js",import.meta.url),{type:"module"});
      geometry={positions:mesh.positions,indices:mesh.indices};
      worker.onerror=clearWorker;
      worker.onmessage=({data}) => {
        const task=pending.get(data.request);
        if (!task) return;
        pending.delete(data.request);
        if (data.error) task.reject(Error(data.error)); else task.resolve(data.ids);
      };
    }
    const added=available.filter(c => !sent.has(c.id));
    const members=group?.members.map(label => ({
      cameraId:label.camera.id,orbit:label.camera.id ? undefined : calibration(label.camera),
      canvas:{width:label.canvas.width,height:label.canvas.height},interior:label.interior,matrix:label.matrix,
      faces:label.faces,low:label.low,high:label.high,sourceWidth:sourceWidth(label),published:!!label.published
    }));
    const id=++request;
    return new Promise((resolve,reject) => {
      pending.set(id,{resolve,reject});
      try {
        worker.postMessage({request:id,mesh:geometry,cameras:added.map(calibration),members,focus});
        for (const c of added) sent.add(c.id);
      } catch (error) {pending.delete(id); reject(error);}
    });
  }
  async function availableCameras() {
    const loaded=await Promise.allSettled(cameras.map(loadEvidence));
    return cameras.filter((_,i) => loaded[i].status==="fulfilled");
  }
  async function rank(group) {
    if (group.members.length===1 && group.members[0].published) {
      const saved=cameras.filter(c => c.referenceMaskCropPixels>0 && c.referenceNativeBox);
      return rankRecords(saved.map(c => ({id:c.id,source:c.quality.referenceHasOriginal,
        accepted:c.quality.referenceDecision==="accepted",area:c.referenceNativeBox[2]*c.referenceNativeBox[3]})),true).map(r => r.id);
    }
    const available=await availableCameras();
    const focus=instanceFocus(group,mesh);
    let ids;
    if (!unavailable) {
      try {ids=await inWorker(group,available,focus);}
      catch {clearWorker();}
    }
    if (!ids) {
      const records=[];
      for (const c of available) {
        await new Promise(resolve => setTimeout(resolve,0));
        records.push(viewRecord(group,c,surfaceFor(c),mesh,focus));
      }
      ids=rankRecords(records,group.members.length===1 && group.members[0].published).map(r => r.id);
    }
    if (available.length!==cameras.length) group.ranking=null;
    return ids;
  }
  return {
    rank: group => group.ranking ||= rank(group).catch(error => {group.ranking=null;throw error;}),
    prepare() {
      if (!unavailable && !warming) warming=availableCameras().then(available => inWorker(null,available,null)).catch(clearWorker);
    }
  };
}
