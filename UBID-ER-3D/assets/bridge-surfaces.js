import {cameraMatrix, clamp, depthAt, faceTangents, makeMask, nativePixel, near, projectPoint, rasterize, surfaceMetric, unproject, visible} from "./bridge-geometry.js";

// Each occupied pixel identifies a physical triangle of the cropped bridge.
// The full-bridge depth additionally removes occluders outside the crop.
export function pickSurface(mesh, camera, width = camera.width, height = camera.height) {
  const surface = rasterize(mesh, camera, width, height);
  if (camera.depth) {
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        if (surface.faces[i] < 0) continue;
        if (!visible(camera.depth, (x + .5) / width, (y + .5) / height, surface.data[i] * surface.scale)) {
          surface.faces[i] = -1;
          surface.data[i] = 0;
        }
      }
    }
  }
  return surface;
}

export function pointOnSurface(camera, surface, u, v) {
  const z = depthAt(surface, u, v);
  return z > 0 ? unproject(camera, u, v, z) : null;
}

function alphaAt(label, u, v) {
  const {left, top, width, height, data} = label.interior;
  const x = Math.floor(u * label.canvas.width) - left;
  const y = Math.floor(v * label.canvas.height) - top;
  return x >= 0 && x < width && y >= 0 && y < height ? data[y * width + x] : 0;
}

export function surfaceLabel(mesh, camera, pick, points) {
  const label = makeMask(camera, points);
  const {left, top, width, height} = label.interior;
  const sx = pick.width / label.canvas.width, sy = pick.height / label.canvas.height;
  const faces = new Set();
  for (let y = Math.floor(top * sy); y < Math.ceil((top + height) * sy); y++) {
    for (let x = Math.floor(left * sx); x < Math.ceil((left + width) * sx); x++) {
      const face = pick.faces[y * pick.width + x];
      if (face >= 0 && alphaAt(label, (x + .5) / pick.width, (y + .5) / pick.height) >= 128) faces.add(face);
    }
  }
  if (!faces.size) return null;
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const face of faces) {
    for (let corner = 0; corner < 3; corner++) {
      const i = 3 * mesh.indices[face + corner];
      for (let axis = 0; axis < 3; axis++) {
        low[axis] = Math.min(low[axis], mesh.positions[i + axis]);
        high[axis] = Math.max(high[axis], mesh.positions[i + axis]);
      }
    }
  }
  return Object.assign(label, {faces, low, high, pick, regions: new WeakMap(), links: new WeakMap()});
}

function screenBounds(label, camera, width, height) {
  const m = cameraMatrix(camera);
  const projected = [];
  for (const x of [label.low[0], label.high[0]]) {
    for (const y of [label.low[1], label.high[1]]) {
      for (const z of [label.low[2], label.high[2]]) projected.push(projectPoint(m, [x, y, z]));
    }
  }
  if (projected.every(p => p[2] < near)) return [0, 0, 0, 0];
  if (projected.some(p => p[2] < near)) return [0, 0, width, height];
  const x = projected.map(p => p[0] * width), y = projected.map(p => p[1] * height);
  return [clamp(Math.floor(Math.min(...x)) - 1, 0, width), clamp(Math.floor(Math.min(...y)) - 1, 0, height),
    clamp(Math.ceil(Math.max(...x)) + 1, 0, width), clamp(Math.ceil(Math.max(...y)) + 1, 0, height)];
}

function rayTransform(target, matrix) {
  const ray = (u, v) => unproject(target, u, v, 1).map((x, i) => x - target.center[i]);
  function transform(v, point) {
    return [0, 1, 2].map(i => matrix[i]*v[0] + matrix[4+i]*v[1] + matrix[8+i]*v[2] + point*matrix[12+i]);
  }
  const start = ray(0, 0);
  return {eye: transform(target.center, 1), a: transform(start, 0),
    b: transform(ray(1, 0).map((x, i) => x - start[i]), 0),
    c: transform(ray(0, 1).map((x, i) => x - start[i]), 0)};
}

// Project the filled support first. Outlines, group unions and quality all use
// this same footprint; GUI line thickness cannot make two nearby labels touch.
export function projectRegion(label, camera, surface) {
  const {width, height} = surface;
  if (label.regions.has(surface)) return label.regions.get(surface);
  const [left, top, right, bottom] = screenBounds(label, camera, width, height);
  const w = right - left, h = bottom - top;
  const data = new Uint8Array(w * h);
  const same = camera === label.camera;
  const {eye, a, b, c} = rayTransform(camera, label.matrix);
  let count = 0;
  for (let y = top; y < bottom; y++) {
    const v = (y + .5) / height;
    for (let x = left; x < right; x++) {
      const i = y * width + x;
      if (!label.faces.has(surface.faces[i])) continue;
      const u = (x + .5) / width;
      let su = u, sv = v;
      if (!same) {
        const depth = surface.data[i] * surface.scale;
        const z = eye[2] + depth*(a[2] + b[2]*u + c[2]*v);
        if (z < near) continue;
        su = (eye[0] + depth*(a[0] + b[0]*u + c[0]*v)) / z;
        sv = (eye[1] + depth*(a[1] + b[1]*u + c[1]*v)) / z;
        if (!visible(label.depth, su, sv, z)) continue;
      }
      const value = alphaAt(label, su, sv);
      if (value) data[(y - top)*w + x - left] = value;
      if (value >= 128) count++;
    }
  }
  const region = count ? {left, top, width: w, height: h, data, count} : null;
  label.regions.set(surface, region);
  return region;
}

export function unionRegions(regions) {
  const parts = regions.filter(Boolean);
  if (parts.length <= 1) return parts[0] || null;
  const left = Math.min(...parts.map(p => p.left)), top = Math.min(...parts.map(p => p.top));
  const width = Math.max(...parts.map(p => p.left + p.width)) - left;
  const height = Math.max(...parts.map(p => p.top + p.height)) - top;
  const data = new Uint8Array(width * height);
  let count = 0;
  for (const part of parts) {
    for (let y = 0; y < part.height; y++) {
      let start = (part.top - top + y)*width + part.left - left;
      for (let x = 0; x < part.width; x++, start++) {
        const value = part.data[y*part.width + x];
        if (data[start] < 128 && value >= 128) count++;
        if (value > data[start]) data[start] = value;
      }
    }
  }
  return {left, top, width, height, data, count};
}

function coreCovers(label, xyz) {
  const [u, v, z] = projectPoint(label.matrix, xyz);
  if (!visible(label.depth,u,v,z) || alphaAt(label,u,v)<128) return false;
  const [x,y]=nativePixel(label.camera,u,v);
  const p=label.nativeRing ||= label.points.map(([u,v]) => nativePixel(label.camera,u,v));
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const ax=x-p[j][0], ay=y-p[j][1], dx=p[i][0]-p[j][0], dy=p[i][1]-p[j][1];
    const t = clamp((ax*dx + ay*dy) / (dx*dx + dy*dy || 1), 0, 1);
    if ((ax-t*dx)**2+(ay-t*dy)**2<=4) return false;
  }
  return true;
}

function vertex(mesh, index) {
  return mesh.positions.subarray(3*index, 3*index + 3);
}

function interiorOverlap(a, b) {
  const {width, height, faces} = a.pick;
  const box = a.interior;
  const [left, top, right, bottom] = screenBounds(b,a.camera,width,height);
  const x0 = Math.max(left,Math.floor(box.left*width/a.canvas.width));
  const y0 = Math.max(top,Math.floor(box.top*height/a.canvas.height));
  const x1 = Math.min(right,Math.ceil((box.left+box.width)*width/a.canvas.width));
  const y1 = Math.min(bottom,Math.ceil((box.top+box.height)*height/a.canvas.height));
  for (let y=y0; y<y1; y++) {
    for (let x=x0; x<x1; x++) {
      const face = faces[y*width+x];
      if (!a.faces.has(face) || !b.faces.has(face)) continue;
      const u=(x+.5)/width, v=(y+.5)/height;
      if (alphaAt(a,u,v)<128) continue;
      const point=pointOnSurface(a.camera,a.pick,u,v);
      const [bu,bv]=projectPoint(b.matrix,point);
      if (bu<0 || bv<0 || bu>=1 || bv>=1) continue;
      const targetFace=b.pick.faces[Math.floor(bv*b.pick.height)*b.pick.width+Math.floor(bu*b.pick.width)];
      if (face===targetFace && coreCovers(b,point) && coreCovers(a,point)) return true;
    }
  }
  return false;
}

// UV seams duplicate positions. Canonical geometric edges are shared by both
// sides of a triangle boundary, even when the texture has separate vertices.
function meshEdges(mesh) {
  if (mesh.geometricEdges) return mesh.geometricEdges;
  const ids = new Map(), index = new Uint32Array(mesh.positions.length / 3);
  for (let i = 0; i < index.length; i++) {
    const key = vertex(mesh, i).join(",");
    if (!ids.has(key)) ids.set(key, ids.size);
    index[i] = ids.get(key);
  }
  const edges = new Int32Array(mesh.indices.length).fill(-1), owners = new Map();
  for (let face = 0; face < mesh.indices.length; face += 3) {
    for (let i = 0; i < 3; i++) {
      const a = index[mesh.indices[face+i]], b = index[mesh.indices[face+(i+1)%3]];
      const key = Math.min(a,b)*ids.size + Math.max(a,b);
      const other = owners.get(key);
      if (other === undefined) owners.set(key, face+i);
      else if (other >= 0) {
        edges[face+i] = other; edges[other] = face+i; owners.set(key, -other-2);
      } else {
        // More than two incident triangles have ambiguous surface ownership.
        const first = -other-2;
        if (edges[first] >= 0) edges[edges[first]] = -1;
        edges[first] = -1;
      }
    }
  }
  mesh.geometricEdges = edges;
  return edges;
}

function faceHasCore(mesh,label,face) {
  label.coreFaces ||= new Map();
  if (label.coreFaces.has(face)) return label.coreFaces.get(face);
  const {width,height,faces}=label.pick;
  const points=[0,1,2].map(k => projectPoint(label.matrix,vertex(mesh,mesh.indices[face+k])));
  const front=points.every(p => p[2]>=near);
  const xs=points.map(p => p[0]*width), ys=points.map(p => p[1]*height);
  const x0=front ? clamp(Math.floor(Math.min(...xs)),0,width) : 0;
  const x1=front ? clamp(Math.ceil(Math.max(...xs)),0,width) : width;
  const y0=front ? clamp(Math.floor(Math.min(...ys)),0,height) : 0;
  const y1=front ? clamp(Math.ceil(Math.max(...ys)),0,height) : height;
  for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++) {
    if (faces[y*width+x]!==face) continue;
    const point=pointOnSurface(label.camera,label.pick,(x+.5)/width,(y+.5)/height);
    if (coreCovers(label,point)) {label.coreFaces.set(face,true); return true;}
  }
  label.coreFaces.set(face,false);
  return false;
}

function boundaryContains(ring,x,y) {
  let inside=false;
  for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const [ax,ay]=ring[j], [bx,by]=ring[i], dx=bx-ax,dy=by-ay;
    if (Math.abs(dx*(y-ay)-dy*(x-ax))<=1e-8 &&
      x>=Math.min(ax,bx)-1e-8 && x<=Math.max(ax,bx)+1e-8 && y>=Math.min(ay,by)-1e-8 && y<=Math.max(ay,by)+1e-8) return true;
    if ((ay>y)!==(by>y) && x<ax+(y-ay)*dx/dy) inside=!inside;
  }
  return inside;
}

// Intersect the actual drawing contour with a physical edge. Fractions along
// the image segment must be converted back to fractions along the 3D edge.
function paintedIntervals(label,a,b) {
  const p=projectPoint(label.matrix,a), q=projectPoint(label.matrix,b);
  if (p[2]<near || q[2]<near) return [];
  const dx=q[0]-p[0], dy=q[1]-p[1], cuts=[0,1], ring=label.points;
  if (dx*dx+dy*dy<1e-18) return [];
  for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const [x,y]=ring[j], ex=ring[i][0]-x,ey=ring[i][1]-y;
    const ax=x-p[0],ay=y-p[1], cross=dx*ey-dy*ex;
    if (Math.abs(cross)<1e-12) {
      if (Math.abs(ax*dy-ay*dx)>1e-8) continue;
      cuts.push(clamp((ax*dx+ay*dy)/(dx*dx+dy*dy),0,1),clamp(((ax+ex)*dx+(ay+ey)*dy)/(dx*dx+dy*dy),0,1));
    } else {
      const t=(ax*ey-ay*ex)/cross, v=(ax*dy-ay*dx)/cross;
      if (t>0 && t<1 && v>=0 && v<=1) cuts.push(t);
    }
  }
  const physical=t => t*p[2]/((1-t)*q[2]+t*p[2]);
  cuts.sort((x,y) => x-y);
  const ranges=[];
  for (let i=1;i<cuts.length;i++) {
    if (cuts[i]-cuts[i-1]<1e-10) continue;
    const t=(cuts[i]+cuts[i-1])/2, u=p[0]+t*dx,v=p[1]+t*dy;
    if (boundaryContains(ring,u,v) && visible(label.depth,u,v,p[2]+physical(t)*(q[2]-p[2]))) {
      ranges.push([physical(cuts[i-1]),physical(cuts[i])]);
    }
  }
  return ranges;
}

function supportedEdge(mesh, a, b) {
  const edges = meshEdges(mesh);
  for (const face of a.faces) {
    for (let k = 0; k < 3; k++) {
      const edge = edges[face+k], other = edge - edge%3;
      if (edge < 0 || !b.faces.has(other)) continue;
      const v0 = vertex(mesh, mesh.indices[face+k]), v1 = vertex(mesh, mesh.indices[face+(k+1)%3]);
      const length = Math.hypot(...v1.map((x,i) => x-v0[i]));
      const aa=paintedIntervals(a,v0,v1), bb=paintedIntervals(b,v0,v1);
      let contact=0;
      for (const [lo,hi] of aa) for (const [s,t] of bb) contact+=length*Math.max(0,Math.min(hi,t)-Math.max(lo,s));
      if (contact<=1e-12) continue;
      const ta=faceTangents(mesh,face),tb=faceTangents(mesh,other);
      const uncertainty=surfaceMetric(a.camera,ta.center,ta).uncertainty+surfaceMetric(b.camera,tb.center,tb).uncertainty;
      if (contact>uncertainty && faceHasCore(mesh,a,face) && faceHasCore(mesh,b,other)) return true;
    }
  }
  return false;
}

export function shareSurface(mesh, a, b) {
  if (a.links.has(b)) return a.links.get(b);
  const intersects = a.low.every((x,i) => x <= b.high[i] + 1e-6 && b.low[i] <= a.high[i] + 1e-6);
  const [small, large] = a.faces.size < b.faces.size ? [a,b] : [b,a];
  const linked = intersects && (interiorOverlap(small,large) || supportedEdge(mesh,small,large));
  a.links.set(b,linked); b.links.set(a,linked);
  return linked;
}
