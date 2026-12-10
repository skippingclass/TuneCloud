/**
 * Pure WebGL1 implementation of @kawarp/core's liquid domain-warped artwork ambience
 * (ported from spicylyrics/mobile's KawarpBackground / KawarpBlurCore / KawarpEngine).
 */

export const KAWARP_BLUR_SIZE = 128;

export const KAWARP_DEFAULTS = {
  warpIntensity: 1.0,
  blurPasses: 8,
  playingSpeed: 1.45,
  pausedSpeed: 0.16,
  transitionDurationMs: 1000,
  saturation: 1.5,
  postSaturation: 2.25,
  brightness: 0.62,
  dithering: 0.008,
  tintColor: [0.11, 0.11, 0.17],
  tintIntensity: 0.12,
  scale: 1.04,
};

/**
 * Separable Kawase blur + dark-area tint on a 128x128 RGBA float buffer.
 * Runs once per cover change (< 2ms in modern JS engines).
 */
export function kawarpBlurRgba(srcUint8, srcW, srcH, {
  blurPasses = KAWARP_DEFAULTS.blurPasses,
  tintColor = KAWARP_DEFAULTS.tintColor,
  tintIntensity = KAWARP_DEFAULTS.tintIntensity,
} = {}) {
  const n = KAWARP_BLUR_SIZE;
  const len = n * n * 4;
  let read = new Float32Array(len);
  const temp = new Float32Array(len);
  let write = new Float32Array(len);

  const wMax = Math.max(0, srcW - 1);
  const hMax = Math.max(0, srcH - 1);

  // Pass 0: bilinear downsample to 128x128 + subtle dark-area tint.
  let idx = 0;
  for (let y = 0; y < n; y++) {
    const py = ((y + 0.5) / n) * srcH - 0.5;
    const y0 = Math.max(0, Math.min(hMax, Math.floor(py)));
    const y1 = Math.max(0, Math.min(hMax, y0 + 1));
    const fy = Math.max(0, Math.min(1, py - Math.floor(py)));

    for (let x = 0; x < n; x++) {
      const px = ((x + 0.5) / n) * srcW - 0.5;
      const x0 = Math.max(0, Math.min(wMax, Math.floor(px)));
      const x1 = Math.max(0, Math.min(wMax, x0 + 1));
      const fx = Math.max(0, Math.min(1, px - Math.floor(px)));

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const topR = srcUint8[i00] + (srcUint8[i10] - srcUint8[i00]) * fx;
      const botR = srcUint8[i01] + (srcUint8[i11] - srcUint8[i01]) * fx;
      let r = (topR + (botR - topR) * fy) / 255;

      const topG = srcUint8[i00 + 1] + (srcUint8[i10 + 1] - srcUint8[i00 + 1]) * fx;
      const botG = srcUint8[i01 + 1] + (srcUint8[i11 + 1] - srcUint8[i01 + 1]) * fx;
      let g = (topG + (botG - topG) * fy) / 255;

      const topB = srcUint8[i00 + 2] + (srcUint8[i10 + 2] - srcUint8[i00 + 2]) * fx;
      const botB = srcUint8[i01 + 2] + (srcUint8[i11 + 2] - srcUint8[i01 + 2]) * fx;
      let b = (topB + (botB - topB) * fy) / 255;

      if (tintIntensity > 0) {
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const t = Math.max(0, Math.min(1, luma / 0.5));
        const darkMask = 1 - t * t * (3 - 2 * t);
        const k = darkMask * tintIntensity;
        r += (tintColor[0] - r) * k;
        g += (tintColor[1] - g) * k;
        b += (tintColor[2] - b) * k;
      }

      read[idx] = r;
      read[idx + 1] = g;
      read[idx + 2] = b;
      read[idx + 3] = 1;
      idx += 4;
    }
  }

  // Separable Kawase passes: ±(i + 0.5) texels split horizontally then vertically.
  const passes = Math.max(1, Math.min(40, Math.round(blurPasses)));
  const last = n - 1;
  for (let i = 0; i < passes; i++) {
    for (let y = 0; y < n; y++) {
      const row = y * n;
      for (let x = 0; x < n; x++) {
        const a = (row + Math.max(0, Math.min(last, x - i - 1))) * 4;
        const b = (row + Math.max(0, Math.min(last, x - i))) * 4;
        const c = (row + Math.max(0, Math.min(last, x + i))) * 4;
        const d = (row + Math.max(0, Math.min(last, x + i + 1))) * 4;
        const o = (row + x) * 4;
        temp[o] = (read[a] + read[b] + read[c] + read[d]) * 0.25;
        temp[o + 1] = (read[a + 1] + read[b + 1] + read[c + 1] + read[d + 1]) * 0.25;
        temp[o + 2] = (read[a + 2] + read[b + 2] + read[c + 2] + read[d + 2]) * 0.25;
        temp[o + 3] = 1;
      }
    }
    for (let y = 0; y < n; y++) {
      const a = Math.max(0, Math.min(last, y - i - 1)) * n;
      const b = Math.max(0, Math.min(last, y - i)) * n;
      const c = Math.max(0, Math.min(last, y + i)) * n;
      const d = Math.max(0, Math.min(last, y + i + 1)) * n;
      for (let x = 0; x < n; x++) {
        const o = (y * n + x) * 4;
        const ia = (a + x) * 4;
        const ib = (b + x) * 4;
        const ic = (c + x) * 4;
        const id = (d + x) * 4;
        write[o] = (temp[ia] + temp[ib] + temp[ic] + temp[id]) * 0.25;
        write[o + 1] = (temp[ia + 1] + temp[ib + 1] + temp[ic + 1] + temp[id + 1]) * 0.25;
        write[o + 2] = (temp[ia + 2] + temp[ib + 2] + temp[ic + 2] + temp[id + 2]) * 0.25;
        write[o + 3] = 1;
      }
    }
    const swap = read;
    read = write;
    write = swap;
  }

  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Math.max(0, Math.min(255, Math.round(read[i] * 255)));
  }
  return out;
}

export class KawarpClock {
  constructor(options = {}) {
    this.playingSpeed = options.playingSpeed ?? KAWARP_DEFAULTS.playingSpeed;
    this.pausedSpeed = options.pausedSpeed ?? KAWARP_DEFAULTS.pausedSpeed;
    this.transitionDurationMs = options.transitionDurationMs ?? KAWARP_DEFAULTS.transitionDurationMs;
    this.currentSpeed = this.playingSpeed;
    this.targetSpeed = this.playingSpeed;
    this.accumulatedTime = 0;
    this.transitionStartMs = 0;
    this.isTransitioning = false;
  }

  setPlaying(isPlaying) {
    this._playing = Boolean(isPlaying);
    this.targetSpeed = (this._playing ? this.playingSpeed : this.pausedSpeed) * (this._speedScale ?? 1);
  }

  setSpeedScale(scale) {
    const clamped = Math.max(0.2, Math.min(2.5, Number.isFinite(scale) ? scale : 1));
    this._speedScale = clamped;
    this.targetSpeed = (this._playing !== false ? this.playingSpeed : this.pausedSpeed) * clamped;
  }

  tick(dtSeconds) {
    const dt = Math.max(0, Math.min(0.1, Number.isFinite(dtSeconds) ? dtSeconds : 0));
    this.currentSpeed += (this.targetSpeed - this.currentSpeed) * 0.05;
    this.accumulatedTime += dt * this.currentSpeed;
    return this.accumulatedTime;
  }

  startTransition(nowMs) {
    this.isTransitioning = true;
    this.transitionStartMs = nowMs;
  }

  blendFactor(nowMs) {
    if (!this.isTransitioning) return 1;
    if (this.transitionDurationMs <= 0) {
      this.isTransitioning = false;
      return 1;
    }
    const linear = Math.max(0, Math.min(1, (nowMs - this.transitionStartMs) / this.transitionDurationMs));
    if (linear >= 1) {
      this.isTransitioning = false;
      return 1;
    }
    // Smooth cubic ease-out crossfade.
    return 1 - Math.pow(1 - linear, 3);
  }
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;

varying vec2 vTexCoord;

uniform sampler2D uTexCur;
uniform sampler2D uTexNext;
uniform float uTime;
uniform float uBlend;
uniform float uIntensity;
uniform float uSaturation;
uniform float uPostSaturation;
uniform float uBrightness;
uniform float uDithering;
uniform float uScale;

vec3 mod289v3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289v2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289v3(((x * 34.0) + 1.0) * x); }

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                      -0.577350269189626, 0.024390243902439);
  vec2 i  = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289v2(i);
  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.y = a0.y * x12.x + h.y * x12.y;
  g.z = a0.z * x12.z + h.z * x12.w;
  return 130.0 * dot(m, g);
}

float hash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

void main() {
  vec2 uv = clamp((vTexCoord - 0.5) / uScale + 0.5, 0.0, 1.0);

  float t = uTime * 0.055;
  vec2 center = uv - 0.5;
  float centerWeight = 1.0 - smoothstep(0.0, 0.72, length(center));
  float n1 = snoise(uv * 0.35 + vec2(t, t * 0.7));
  float n2 = snoise(uv * 0.35 + vec2(-t * 0.8, t * 0.5) + vec2(50.0, 50.0));
  float n3 = snoise(uv * 0.9 + vec2(t * 1.2, -t) + vec2(100.0, 0.0));
  float n4 = snoise(uv * 0.9 + vec2(-t, t * 1.1) + vec2(0.0, 100.0));
  vec2 warp = vec2(n1 * 0.65 + n3 * 0.35, n2 * 0.65 + n4 * 0.35) * centerWeight;
  vec2 warpedUV = clamp(uv + warp * uIntensity, 0.0, 1.0);

  vec4 c1 = texture2D(uTexCur, warpedUV);
  vec4 c2 = texture2D(uTexNext, warpedUV);
  vec3 color = mix(c1.rgb, c2.rgb, uBlend);

  vec2 vc = vTexCoord - 0.5;
  float vignette = 1.0 - dot(vc, vc) * 0.32;
  color *= vignette;

  float gray = dot(color, vec3(0.299, 0.587, 0.114));
  color = mix(vec3(gray), color, uSaturation);

  float frame = floor(uTime * 60.0);
  float noise = hash(vec3(gl_FragCoord.xy, frame));
  color += (noise - 0.5) * uDithering;
  color = clamp(color, 0.0, 1.0);

  float cssGray = dot(color, vec3(0.213, 0.715, 0.072));
  color = mix(vec3(cssGray), color, uPostSaturation);
  color = clamp(color, 0.0, 1.0);
  color *= uBrightness;

  gl_FragColor = vec4(color, 1.0);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createAlbumTexture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const blank = new Uint8Array(KAWARP_BLUR_SIZE * KAWARP_BLUR_SIZE * 4);
  for (let i = 0; i < blank.length; i += 4) {
    blank[i] = 14;
    blank[i + 1] = 15;
    blank[i + 2] = 22;
    blank[i + 3] = 255;
  }
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, KAWARP_BLUR_SIZE, KAWARP_BLUR_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, blank);
  return tex;
}

export function createKawarpRenderer(canvas, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  let gl = null;
  try {
    gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    });
  } catch {
    return null;
  }
  if (!gl) return null;

  const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    return null;
  }

  const program = gl.createProgram();
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.useProgram(program);
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const uniforms = {
    texCur: gl.getUniformLocation(program, 'uTexCur'),
    texNext: gl.getUniformLocation(program, 'uTexNext'),
    time: gl.getUniformLocation(program, 'uTime'),
    blend: gl.getUniformLocation(program, 'uBlend'),
    intensity: gl.getUniformLocation(program, 'uIntensity'),
    saturation: gl.getUniformLocation(program, 'uSaturation'),
    postSaturation: gl.getUniformLocation(program, 'uPostSaturation'),
    brightness: gl.getUniformLocation(program, 'uBrightness'),
    dithering: gl.getUniformLocation(program, 'uDithering'),
    scale: gl.getUniformLocation(program, 'uScale'),
  };

  let texCur = createAlbumTexture(gl);
  let texNext = createAlbumTexture(gl);
  let hasInitialTexture = false;
  let destroyed = false;

  const opts = { ...KAWARP_DEFAULTS, ...options };
  const clock = new KawarpClock(opts);

  gl.uniform1i(uniforms.texCur, 0);
  gl.uniform1i(uniforms.texNext, 1);
  gl.uniform1f(uniforms.intensity, opts.warpIntensity);
  gl.uniform1f(uniforms.saturation, opts.saturation);
  gl.uniform1f(uniforms.postSaturation, opts.postSaturation);
  gl.uniform1f(uniforms.brightness, opts.brightness);
  gl.uniform1f(uniforms.dithering, opts.dithering);
  gl.uniform1f(uniforms.scale, opts.scale);

  function uploadBlurredPixels(rgbaBytes, nowMs) {
    if (destroyed || gl.isContextLost?.()) return;
    if (hasInitialTexture) {
      const swap = texCur;
      texCur = texNext;
      texNext = swap;
      gl.bindTexture(gl.TEXTURE_2D, texNext);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, KAWARP_BLUR_SIZE, KAWARP_BLUR_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgbaBytes);
      clock.startTransition(nowMs);
    } else {
      hasInitialTexture = true;
      gl.bindTexture(gl.TEXTURE_2D, texCur);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, KAWARP_BLUR_SIZE, KAWARP_BLUR_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgbaBytes);
      gl.bindTexture(gl.TEXTURE_2D, texNext);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, KAWARP_BLUR_SIZE, KAWARP_BLUR_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgbaBytes);
    }
  }

  function clearTexture(nowMs) {
    if (destroyed || gl.isContextLost?.()) return;
    const blank = new Uint8Array(KAWARP_BLUR_SIZE * KAWARP_BLUR_SIZE * 4);
    for (let i = 0; i < blank.length; i += 4) {
      blank[i] = 16;
      blank[i + 1] = 18;
      blank[i + 2] = 28;
      blank[i + 3] = 255;
    }
    uploadBlurredPixels(blank, nowMs);
  }

  function render(dtSeconds, nowMs) {
    if (destroyed || gl.isContextLost?.()) return;
    const time = clock.tick(dtSeconds);
    const blend = clock.blendFactor(nowMs);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texCur);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texNext);
    gl.uniform1f(uniforms.time, time);
    gl.uniform1f(uniforms.blend, blend);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function setPlaying(isPlaying) {
    clock.setPlaying(isPlaying);
  }

  function setSpeedScale(scale) {
    clock.setSpeedScale(scale);
  }

  function setIntensityScale(scale) {
    if (destroyed || gl.isContextLost?.()) return;
    const clamped = Math.max(0.4, Math.min(1.4, Number.isFinite(scale) ? scale : 1));
    gl.useProgram(program);
    gl.uniform1f(uniforms.brightness, opts.brightness * clamped);
  }

  function destroy({ releaseContext = false } = {}) {
    if (destroyed) return;
    destroyed = true;
    if (!gl.isContextLost?.()) {
      gl.deleteTexture(texCur);
      gl.deleteTexture(texNext);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      if (releaseContext) {
        try {
          gl.getExtension?.('WEBGL_lose_context')?.loseContext?.();
        } catch {}
      }
    }
  }

  return { uploadBlurredPixels, clearTexture, render, setPlaying, setSpeedScale, setIntensityScale, destroy };
}

export function loadBlurredCoverPixels(imageUrl, options = {}) {
  return new Promise((resolve) => {
    if (!imageUrl || typeof Image === 'undefined' || typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const sampleSize = KAWARP_BLUR_SIZE;
        const offscreen = document.createElement('canvas');
        offscreen.width = sampleSize;
        offscreen.height = sampleSize;
        const ctx = offscreen.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
        const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);
        resolve(kawarpBlurRgba(data, sampleSize, sampleSize, options));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = imageUrl;
  });
}
