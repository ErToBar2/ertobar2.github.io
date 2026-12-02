// Pixel centres start at (0,0). Camera axes point right, down and forward.
export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const unit = v => v.map(x => x / Math.hypot(...v));
export const near = 0.025;

export function homeOrbit(view) {
  const d = view.eye.map((x, i) => x - view.target[i]);
  return {target: [...view.target], distance: Math.hypot(...d), azimuth: Math.atan2(d[1], d[0]),
    elevation: Math.atan2(d[2], Math.hypot(d[0], d[1])), up: view.up};
}

export function orbitCamera(orbit, width, height, verticalFov=40) {
  const {azimuth, elevation, distance, target, up} = orbit;
  const horizontal = Math.cos(elevation);
  const offset = [horizontal*Math.cos(azimuth), horizontal*Math.sin(azimuth), Math.sin(elevation)];
  const center = target.map((x, i) => x + distance*offset[i]);
  const forward = offset.map(x => -x);
  const right = unit(cross(forward, up));
  const down = cross(forward, right);
  const focal = height / (2*Math.tan(verticalFov*Math.PI/360));
  return {width, height, center, rotation: [...right, ...down, ...forward],
    fx: focal, fy: focal, cx: (width-1)/2, cy: (height-1)/2};
}

// Column-major transform into (u*z, v*z, z), with u,v normalized to the image edges.
export function cameraMatrix(camera) {
  const {rotation: r, center, width, height, fx, fy, cx, cy} = camera;
  const z = r.slice(6);
  const u = z.map((value, i) => (fx*r[i] + (cx+0.5)*value) / width);
  const v = z.map((value, i) => (fy*r[3+i] + (cy+0.5)*value) / height);
  return new Float32Array([u[0],v[0],z[0],0, u[1],v[1],z[1],0, u[2],v[2],z[2],0,
    -dot(u,center),-dot(v,center),-dot(z,center),1]);
}

export function projectPoint(matrix, [x, y, z]) {
  const depth = matrix[2]*x + matrix[6]*y + matrix[10]*z + matrix[14];
  return [(matrix[0]*x + matrix[4]*y + matrix[8]*z + matrix[12])/depth,
    (matrix[1]*x + matrix[5]*y + matrix[9]*z + matrix[13])/depth, depth];
}

export function unproject(camera, u, v, z) {
  const x = (u*camera.width - 0.5 - camera.cx)*z/camera.fx;
  const y = (v*camera.height - 0.5 - camera.cy)*z/camera.fy;
  const r = camera.rotation;
  return camera.center.map((c, i) => c + r[i]*x + r[3+i]*y + r[6+i]*z);
}

// Native-image coordinates relative to the principal point. BR-01 has zero
// skew and Brown k4. Omitting the constant offset preserves all distances.
export function nativePixel(camera,u,v) {
  const {fx,fy,cx,cy,width,height,sampleScale=1}=camera;
  const x=(u*width-.5-cx)/fx, y=(v*height-.5-cy)/fy;
  const [k1,k2,p1,p2,k3]=camera.brown || [0,0,0,0,0];
  const r=x*x+y*y, radial=1+r*(k1+r*(k2+r*k3));
  return [fx*sampleScale*(x*radial+2*p1*x*y+p2*(r+2*x*x)),
    fy*sampleScale*(y*radial+p1*(r+2*y*y)+2*p2*x*y)];
}

export function faceTangents(mesh,face) {
  mesh.tangents ||= new Map();
  if (mesh.tangents.has(face)) return mesh.tangents.get(face);
  const corners=[0,1,2].map(k => mesh.positions.subarray(3*mesh.indices[face+k],3*mesh.indices[face+k]+3));
  const [a,b,c]=corners, u=unit(Array.from(b,(x,i) => x-a[i]));
  const normal=unit(cross(u,Array.from(c,(x,i) => x-a[i])));
  const tangents={u,v:cross(normal,u),center:[0,1,2].map(i => (a[i]+b[i]+c[i])/3)};
  mesh.tangents.set(face,tangents);
  return tangents;
}

// The reviewer uses the determinant for GSD and the smaller singular value
// for the metric uncertainty of a two-native-pixel annotation boundary.
export function surfaceMetric(camera,point,tangents) {
  const matrix=cameraMatrix(camera), h=.0001;
  function derivative(direction) {
    const samples=[-h,h].map(dx => {
      const [u,v,z]=projectPoint(matrix,point.map((x,i) => x+dx*direction[i]));
      return z>near ? nativePixel(camera,u,v) : [NaN,NaN];
    });
    return samples[1].map((x,i) => (x-samples[0][i])/(2*h));
  }
  const a=derivative(tangents.u), b=derivative(tangents.v);
  const det=Math.abs(a[0]*b[1]-a[1]*b[0]);
  if (!(det>1e-12)) return {gsd:Infinity,uncertainty:Infinity};
  const aa=a[0]**2+a[1]**2, bb=b[0]**2+b[1]**2, ab=a[0]*b[0]+a[1]*b[1];
  const largest=Math.sqrt((aa+bb+Math.hypot(aa-bb,2*ab))/2);
  return {gsd:1/Math.sqrt(det),uncertainty:2*largest/det};
}

export function depthAt(map, u, v) {
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
  return map.data[Math.floor(v*map.height)*map.width + Math.floor(u*map.width)] * map.scale;
}

export function visible(map, u, v, z) {
  const front = depthAt(map, u, v);
  return front > 0 && z >= near && z <= front + map.tolerance;
}

// Clip straddling triangles before the perspective divide. A view can be inside the bridge.
function clipNear(points) {
  const result = [];
  let a = points.at(-1);
  for (const b of points) {
    if ((a[2] >= near) !== (b[2] >= near)) {
      const t = (near-a[2]) / (b[2]-a[2]);
      result.push([a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1]), near]);
    }
    if (b[2] >= near) result.push(b);
    a = b;
  }
  return result;
}

// This small z-buffer is also the pick surface. It only runs for a new drawing
// viewpoint or for the Canvas 2D renderer on devices without WebGL.
export function rasterize(mesh, camera, width, height) {
  const m = cameraMatrix(camera);
  const positions = mesh.positions;
  const projected = new Float32Array(positions.length);
  const homogeneous = new Float32Array(positions.length);
  const screen = ([u,v,z]) => [width*u/z-0.5, height*v/z-0.5, 1/z];
  for (let k=0; k<positions.length; k+=3) {
    const x=positions[k], y=positions[k+1], z=positions[k+2];
    const u=m[0]*x + m[4]*y + m[8]*z + m[12];
    const v=m[1]*x + m[5]*y + m[9]*z + m[13];
    const depth=m[2]*x + m[6]*y + m[10]*z + m[14];
    homogeneous[k]=u; homogeneous[k+1]=v; homogeneous[k+2]=depth;
    projected[k]=width*u/depth-0.5; projected[k+1]=height*v/depth-0.5; projected[k+2]=1/depth;
  }
  const inverse = new Float32Array(width*height);
  const faces = new Int32Array(width*height).fill(-1);
  function triangle(x0,y0,d0, x1,y1,d1, x2,y2,d2, face) {
    const ax=x1-x0, ay=y1-y0, bx=x2-x0, by=y2-y0;
    const det=ax*by-ay*bx;
    if (Math.abs(det)<1e-8) return;
    const minX=Math.max(0, Math.ceil(Math.min(x0,x1,x2))), maxX=Math.min(width-1, Math.floor(Math.max(x0,x1,x2)));
    const minY=Math.max(0, Math.ceil(Math.min(y0,y1,y2))), maxY=Math.min(height-1, Math.floor(Math.max(y0,y1,y2)));
    for (let y=minY; y<=maxY; y++) {
      for (let x=minX; x<=maxX; x++) {
        const l1=((x-x0)*by-(y-y0)*bx)/det;
        const l2=(ax*(y-y0)-ay*(x-x0))/det;
        if (l1<0 || l2<0 || l1+l2>1) continue;
        const d=d0+(d1-d0)*l1+(d2-d0)*l2, p=y*width+x;
        if (d>inverse[p]) { inverse[p]=d; faces[p]=face; }
      }
    }
  }
  const indices=mesh.indices, p=projected;
  for (let i=0; i<indices.length; i+=3) {
    const a=3*indices[i], b=3*indices[i+1], c=3*indices[i+2];
    if (homogeneous[a+2]>=near && homogeneous[b+2]>=near && homogeneous[c+2]>=near) {
      triangle(p[a],p[a+1],p[a+2], p[b],p[b+1],p[b+2], p[c],p[c+1],p[c+2], i);
    } else {
      const front=clipNear([a,b,c].map(k => homogeneous.subarray(k,k+3))).map(screen);
      for (let j=2; j<front.length; j++) triangle(...front[0], ...front[j-1], ...front[j], i);
    }
  }
  const scale=0.001;
  const data=Uint16Array.from(inverse, d => d>0 ? Math.min(65535,Math.round(1/(d*scale))) : 0);
  return {width,height,scale,tolerance:0.035,data,faces};
}

export function makeMask(camera, points) {
  const canvas=document.createElement("canvas");
  const scale=Math.min(1, 960/Math.max(camera.width,camera.height));
  canvas.width=Math.max(1,Math.round(camera.width*scale));
  canvas.height=Math.max(1,Math.round(camera.height*scale));
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  ctx.beginPath();
  points.forEach(([u,v],i) => ctx[i ? "lineTo" : "moveTo"](u*canvas.width,v*canvas.height));
  ctx.closePath();
  ctx.fillStyle="white";
  ctx.fill("evenodd");
  // Keep the actual interior separate from the thicker visual outline.
  const left=clamp(Math.floor(Math.min(...points.map(p => p[0]))*canvas.width)-1,0,canvas.width-1);
  const top=clamp(Math.floor(Math.min(...points.map(p => p[1]))*canvas.height)-1,0,canvas.height-1);
  const right=clamp(Math.ceil(Math.max(...points.map(p => p[0]))*canvas.width)+1,left+1,canvas.width);
  const bottom=clamp(Math.ceil(Math.max(...points.map(p => p[1]))*canvas.height)+1,top+1,canvas.height);
  const rgba=ctx.getImageData(left,top,right-left,bottom-top).data;
  const data=new Uint8Array(rgba.length/4);
  for (let i=0; i<data.length; i++) data[i]=rgba[4*i+3];
  const interior={left,top,width:right-left,height:bottom-top,data};
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle="rgba(255,255,255,.37)";
  ctx.fill("evenodd");
  ctx.lineWidth=Math.max(2,canvas.width/330);
  ctx.lineJoin="round";
  ctx.strokeStyle="white";
  ctx.stroke();
  return {canvas, camera, depth:camera.depth, matrix:cameraMatrix(camera),interior,points};
}
