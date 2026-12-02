// Only the orbiting mesh needs a graphics context. Each image composites
// its cached group footprints in 2D, including on devices with no WebGL.
import {cameraMatrix, rasterize} from "./bridge-geometry.js";
import {projectRegion, unionRegions} from "./bridge-surfaces.js";
import {regionImage} from "./bridge-quality.js";

const vertex = `#version 300 es
in vec3 position;
in vec3 color;
in vec2 uv;
uniform mat4 destination;
out vec3 world;
out vec3 rgb;
out vec2 texcoord;
void main() {
  world=position; rgb=color; texcoord=uv;
  vec3 p=(destination*vec4(world,1)).xyz;
  gl_Position=vec4(2.0*p.x-p.z,p.z-2.0*p.y,1.00025*p.z-0.05000625,p.z);
}`;

const fragment = `#version 300 es
precision highp float;
precision highp usampler2D;
in vec3 world;
in vec3 rgb;
in vec2 texcoord;
uniform bool overlay, textured;
uniform vec3 ink;
uniform float emphasis;
uniform mat4 source;
uniform sampler2D mask, atlas;
uniform usampler2D sourceDepth;
uniform vec2 units;
out vec4 outColor;
void main() {
  if(!overlay) {
    outColor=vec4(textured ? texture(atlas,texcoord).rgb : rgb,1);
    return;
  }
  vec3 p=(source*vec4(world,1)).xyz;
  if(p.z<=0.025) discard;
  vec2 pixel=p.xy/p.z;
  if(any(lessThan(pixel,vec2(0))) || any(greaterThanEqual(pixel,vec2(1)))) discard;
  float front=float(texture(sourceDepth,pixel).r)*units.x;
  if(front<=0.0 || p.z>front+units.y) discard;
  float opacity=texture(mask,pixel).a;
  if(opacity<0.01) discard;
  outColor=vec4(ink,min(1.0,opacity*emphasis));
}`;

function shaderProgram(gl) {
  const program=gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
    const shader=gl.createShader(type);
    gl.shaderSource(shader,source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  return program;
}

function gpuRenderer(canvas, gl, mesh) {
  const program=shaderProgram(gl);
  const uniform=Object.fromEntries(["destination","overlay","ink","emphasis","source","units","atlas","mask","sourceDepth","textured"]
    .map(name => [name,gl.getUniformLocation(program,name)]));
  function attribute(name,data,size,type,normalized=false) {
    const index=gl.getAttribLocation(program,name);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index,size,type,normalized,0,0);
  }
  attribute("position",mesh.positions,3,gl.FLOAT);
  attribute("color",mesh.colors,3,gl.UNSIGNED_BYTE,true);
  if (mesh.uvs) attribute("uv",mesh.uvs,2,gl.FLOAT);
  const meshIndices=gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,meshIndices);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,mesh.indices,gl.STATIC_DRAW);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(0,0,0,0);
  function texture(unit,filter) {
    gl.activeTexture(gl.TEXTURE0+unit);
    const handle=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,handle);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);
    return handle;
  }
  gl.uniform1i(uniform.mask,0);
  gl.uniform1i(uniform.sourceDepth,1);
  gl.uniform1i(uniform.atlas,2);
  const emptyMask=texture(0,gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
  const emptyDepth=texture(1,gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.R16UI,1,1,0,gl.RED_INTEGER,gl.UNSIGNED_SHORT,new Uint16Array(1));
  texture(2,gl.LINEAR);
  if (mesh.texture) {
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,mesh.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  } else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,1,1,0,gl.RGB,gl.UNSIGNED_BYTE,new Uint8Array(3));
  gl.uniform1i(uniform.textured,!!(mesh.texture && mesh.uvs));
  const labelCache=new Map(), depthCache=new Map();
  function useLabel(label) {
    let entry=labelCache.get(label);
    if (!entry) {
      const handle=texture(0,gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,label.canvas);
      // Only triangles reached by the original drawing can carry its mask.
      const indices=new Uint16Array(label.faces.size*3);
      let n=0;
      for (const face of label.faces) {
        indices.set(mesh.indices.subarray(face,face+3),n);
        n+=3;
      }
      entry={handle,indices:gl.createBuffer(),count:indices.length};
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,entry.indices);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
      labelCache.set(label,entry);
    } else {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,entry.handle);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,entry.indices);
    }
    const depth=label.depth;
    if (!depthCache.has(depth)) {
      depthCache.set(depth,texture(1,gl.NEAREST));
      gl.texImage2D(gl.TEXTURE_2D,0,gl.R16UI,depth.width,depth.height,0,gl.RED_INTEGER,gl.UNSIGNED_SHORT,depth.data);
    } else {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D,depthCache.get(depth));
    }
    gl.uniform2f(uniform.units,depth.scale,depth.tolerance);
    gl.uniformMatrix4fv(uniform.source,false,label.matrix);
    return entry.count;
  }
  return (camera,groups,width,height,selected) => {
    if (canvas.width!==width || canvas.height!==height) {canvas.width=width; canvas.height=height;}
    gl.viewport(0,0,width,height);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(uniform.destination,false,cameraMatrix(camera));
    gl.uniform1i(uniform.overlay,0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,meshIndices);
    gl.drawElements(gl.TRIANGLES,mesh.indices.length,gl.UNSIGNED_SHORT,0);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1i(uniform.overlay,1);
    const usedMasks=new Set(), usedDepths=new Set();
    for (const group of groups) {
      // The stencil makes overlapping members one translucent surface.
      if (group.members.length>1) {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.stencilFunc(gl.EQUAL,0,0xff);
        gl.stencilOp(gl.KEEP,gl.KEEP,gl.INCR);
      } else gl.disable(gl.STENCIL_TEST);
      gl.uniform3f(uniform.ink,...group.color.map(v => v/255));
      gl.uniform1f(uniform.emphasis,group===selected ? .52/.37 : 1);
      for (const label of group.members) {
        const count=useLabel(label);
        usedMasks.add(label); usedDepths.add(label.depth);
        gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,0);
      }
    }
    for (const [label,entry] of labelCache) {
      if (usedMasks.has(label)) continue;
      gl.deleteTexture(entry.handle); gl.deleteBuffer(entry.indices);
      labelCache.delete(label);
    }
    for (const [depth,handle] of depthCache) {
      if (usedDepths.has(depth)) continue;
      gl.deleteTexture(handle); depthCache.delete(depth);
    }
    if (!labelCache.size) {
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,emptyMask);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D,emptyDepth);
    }
  };
}

function softwareRenderer(canvas, mesh) {
  const ctx=canvas.getContext("2d");
  let previous,surface,base;
  return (camera,groups,requestedWidth,requestedHeight,selected) => {
    const scale=Math.min(1,500/Math.max(requestedWidth,requestedHeight));
    const width=Math.max(1,Math.round(requestedWidth*scale)), height=Math.max(1,Math.round(requestedHeight*scale));
    if (canvas.width!==width || canvas.height!==height) {canvas.width=width; canvas.height=height;}
    if (previous!==camera || surface.width!==width || surface.height!==height) {
      surface=rasterize(mesh,camera,width,height);
      previous=camera;
      base=ctx.createImageData(width,height);
      for (let i=0;i<surface.faces.length;i++) {
        const face=surface.faces[i];
        if (face<0) continue;
        const j=3*mesh.indices[face];
        base.data[4*i]=mesh.colors[j]; base.data[4*i+1]=mesh.colors[j+1];
        base.data[4*i+2]=mesh.colors[j+2]; base.data[4*i+3]=255;
      }
    }
    ctx.putImageData(base,0,0);
    for (const group of groups) {
      const region=unionRegions(group.members.map(label => projectRegion(label,camera,surface)));
      if (region) ctx.drawImage(regionImage(region,group.color,false,group===selected),region.left,region.top);
    }
  };
}

export function meshRenderer(canvas,mesh) {
  const gl=canvas.getContext("webgl2",{alpha:true,antialias:true,stencil:true,premultipliedAlpha:false,powerPreference:"low-power"});
  return gl ? gpuRenderer(canvas,gl,mesh) : softwareRenderer(canvas,mesh);
}
