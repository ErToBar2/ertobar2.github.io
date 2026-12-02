import {pickSurface} from "./bridge-surfaces.js";
import {rankRecords,viewRecord} from "./bridge-review.js";

const cameras=new Map(), surfaces=new Map();
let mesh;
self.onmessage=({data}) => {
  const {request}=data;
  try {
    if (data.mesh) mesh=data.mesh;
    for (const camera of data.cameras) cameras.set(camera.id,camera);
    for (const camera of cameras.values()) {
      if (!surfaces.has(camera.id)) surfaces.set(camera.id,pickSurface(mesh,camera));
    }
    if (!data.members) {self.postMessage({request,ids:[]});return;}
    const members=data.members.map(({cameraId,orbit,...label}) => {
      const camera=cameras.get(cameraId) || orbit;
      return {...label,camera,depth:camera.depth,regions:new WeakMap()};
    });
    const group={members};
    const records=[...cameras.values()].map(camera => {
      return viewRecord(group,camera,surfaces.get(camera.id),mesh,data.focus);
    });
    self.postMessage({request,ids:rankRecords(records,members.length===1 && members[0].published).map(r => r.id)});
  } catch (error) {
    self.postMessage({request,error:error.message});
  }
};
