/**
 * New Dawn — WebGL2 Analytical Hex Map Renderer
 * Uploads 400x200 SoA hex buffers as GPU data textures and draws at 60 FPS.
 */

import { MAP_W, MAP_H, TOTAL_HEXES } from '../core/constants.js';
import { HEX_VERTEX_SHADER, HEX_FRAGMENT_SHADER } from './hexShaders.js';

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

export class WebGLHexMap {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 is required to run New Dawn.');
    }
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, HEX_VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, HEX_FRAGMENT_SHADER);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
    }
    this.program = prog;
    this.vao = gl.createVertexArray();

    this.uniforms = {
      uStaticTex: gl.getUniformLocation(prog, 'uStaticTex'),
      uDynamicTex: gl.getUniformLocation(prog, 'uDynamicTex'),
      uResolution: gl.getUniformLocation(prog, 'uResolution'),
      uCamPos: gl.getUniformLocation(prog, 'uCamPos'),
      uZoom: gl.getUniformLocation(prog, 'uZoom'),
      uMapMode: gl.getUniformLocation(prog, 'uMapMode'),
      uGridOpacity: gl.getUniformLocation(prog, 'uGridOpacity'),
      uReliefStrength: gl.getUniformLocation(prog, 'uReliefStrength'),
      uHoverHex: gl.getUniformLocation(prog, 'uHoverHex'),
      uSelectedHex: gl.getUniformLocation(prog, 'uSelectedHex'),
      uTime: gl.getUniformLocation(prog, 'uTime'),
    };

    this.staticTex = this._createTexture(gl.RGBA8UI, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE);
    this.dynamicTex = this._createTexture(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);

    this.mapMode = 0;
    this.gridOpacity = 0.65;
    this.reliefStrength = 0.85;
    this.hoverHex = { col: -1, row: -1 };
    this.selectedHex = { col: -1, row: -1 };
    this.cssWidth = 1;
    this.cssHeight = 1;
  }

  _createTexture(internalFormat, format, type) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, MAP_W, MAP_H, 0, format, type, null);
    return tex;
  }

  uploadWorldData(world) {
    const gl = this.gl;
    const staticBuf = new Uint8Array(TOTAL_HEXES * 4);
    const dynBuf = new Uint8Array(TOTAL_HEXES * 4);

    // Log scale denominator: log10(38,000,000 + 1) ~= 7.58
    const logMin = Math.log10(150);
    const logMax = Math.log10(32_000_000);
    const logSpan = logMax - logMin;

    for (let i = 0; i < TOTAL_HEXES; i++) {
      const o = i * 4;
      const flags = world.geoFlags[i];
      staticBuf[o]     = world.terrain[i];
      staticBuf[o + 1] = world.elevation[i];
      staticBuf[o + 2] = flags & 0xFF;
      staticBuf[o + 3] = (flags >> 8) & 0xFF;

      const pop = world.basePop[i];
      let popNorm = 0;
      if (pop > 0) {
        popNorm = Math.max(0, Math.min(1, (Math.log10(pop + 1) - logMin) / logSpan));
      }
      dynBuf[o]     = Math.round(popNorm * 255);
      dynBuf[o + 1] = 0;
      dynBuf[o + 2] = 255;
      dynBuf[o + 3] = 255;
    }

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.bindTexture(gl.TEXTURE_2D, this.staticTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAP_W, MAP_H, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, staticBuf);

    gl.bindTexture(gl.TEXTURE_2D, this.dynamicTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAP_W, MAP_H, gl.RGBA, gl.UNSIGNED_BYTE, dynBuf);
  }

  resize(cssW, cssH, dpr = window.devicePixelRatio || 1) {
    this.cssWidth = Math.max(1, cssW);
    this.cssHeight = Math.max(1, cssH);
    const clampedDpr = Math.min(dpr, 2.0);
    this.canvas.width = Math.round(this.cssWidth * clampedDpr);
    this.canvas.height = Math.round(this.cssHeight * clampedDpr);
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  render(camera, timeSec) {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.staticTex);
    gl.uniform1i(this.uniforms.uStaticTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.dynamicTex);
    gl.uniform1i(this.uniforms.uDynamicTex, 1);

    gl.uniform2f(this.uniforms.uResolution, this.cssWidth, this.cssHeight);
    gl.uniform2f(this.uniforms.uCamPos, camera.x, camera.y);
    gl.uniform1f(this.uniforms.uZoom, camera.zoom);
    gl.uniform1i(this.uniforms.uMapMode, this.mapMode);
    gl.uniform1f(this.uniforms.uGridOpacity, this.gridOpacity);
    gl.uniform1f(this.uniforms.uReliefStrength, this.reliefStrength);
    gl.uniform2i(this.uniforms.uHoverHex, this.hoverHex.col, this.hoverHex.row);
    gl.uniform2i(this.uniforms.uSelectedHex, this.selectedHex.col, this.selectedHex.row);
    gl.uniform1f(this.uniforms.uTime, timeSec);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
