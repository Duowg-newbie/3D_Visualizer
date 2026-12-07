import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PCDLoader } from 'three/examples/jsm/loaders/PCDLoader.js';
import { XYZLoader } from 'three/examples/jsm/loaders/XYZLoader.js';
import { VIDEO_EXT } from './dataset';
import type { AssetEntry, ModelLoadInfo } from './types';

const SPLAT_EXT = new Set(['splat', 'ksplat', 'spz']);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const TEXTURE_HINT = /tex|albedo|diffuse|color|colour|base|uv/i;

const VIEW_DIRS: Record<string, [number, number, number]> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
};

interface FileLike extends Blob {
  name?: string;
}

async function resolveFile(entry: AssetEntry): Promise<FileLike> {
  if (!entry.isServer && entry.file) return entry.file;
  if (!entry.serverUrl) throw new Error(`Thiếu đường dẫn cho ${entry.name}`);
  const res = await fetch(entry.serverUrl);
  if (!res.ok) throw new Error(`Không tải được ${entry.serverUrl} (${res.status})`);
  const blob: FileLike = await res.blob();
  blob.name = entry.name;
  return blob;
}

function directUrl(entry: AssetEntry, blobUrls: Map<Blob, string>): string {
  if (entry.isServer && entry.serverUrl) return entry.serverUrl;
  if (!entry.file) return '';
  let u = blobUrls.get(entry.file);
  if (!u) {
    u = URL.createObjectURL(entry.file);
    blobUrls.set(entry.file, u);
  }
  return u;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SplatViewerLike = THREE.Object3D & {
  addSplatScene?: (path: string, opts?: Record<string, unknown>) => Promise<void>;
  dispose?: () => Promise<void> | void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  viewer?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  splatMesh?: any;
};

export class ThreeViewer {
  container: HTMLElement;
  renderer: THREE.WebGLRenderer;
  video: HTMLVideoElement;
  isVideo = false;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  spin = { on: false, rpm: 12, dir: 1, dragging: false };
  clock: THREE.Clock;
  hemi: THREE.HemisphereLight;
  headlight: THREE.DirectionalLight;
  pivot: THREE.Group;
  content: THREE.Group;
  grid: THREE.GridHelper;
  axes: THREE.AxesHelper;
  localBox: THREE.Box3;
  radius = 1;
  settings = {
    shading: 'original' as 'original' | 'shaded' | 'normal',
    wireframe: false,
    doubleSide: true,
    pointSize: 1,
    light: 1,
  };
  splatViewer: SplatViewerLike | null = null;
  object: THREE.Object3D | null = null;
  blobUrls = new Map<Blob, string>();
  resourceEntries = new Map<string, AssetEntry>();
  resources = new Map<string, File | null>();
  missing = new Set<string>();
  loadToken = 0;
  onAngleChange?: (deg: number, fromUser: boolean) => void;
  private lastEmittedDeg = -1;

  private sharedMats: { shaded: THREE.MeshStandardMaterial; normal: THREE.MeshNormalMaterial };
  private resizeObserver: ResizeObserver;
  private onWindowMouseMove: (e: MouseEvent) => void;
  private onWindowMouseUp: () => void;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.video = document.createElement('video');
    this.video.className = 'video-player hidden';
    this.video.crossOrigin = 'anonymous';
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.loop = true;
    this.video.preload = 'auto';
    container.appendChild(this.video);

    let vDrag = false;
    let vStartX = 0;
    let vStartYaw = 0;

    this.video.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      vDrag = true;
      vStartX = e.clientX;
      vStartYaw = this.getCurrentYawDeg();
      this.spin.dragging = true;
      if (this.spin.on) this.video.pause();
      e.preventDefault();
    });

    this.onWindowMouseMove = (e: MouseEvent) => {
      if (!vDrag) return;
      const dx = e.clientX - vStartX;
      let deg = (vStartYaw - dx * 0.5) % 360;
      if (deg < 0) deg += 360;
      this.setYawDeg(deg);
      this.emitAngle(Math.round(deg) % 360, true);
    };

    this.onWindowMouseUp = () => {
      if (!vDrag) return;
      vDrag = false;
      this.spin.dragging = false;
      if (this.spin.on) this.video.play().catch(() => {});
    };

    window.addEventListener('mousemove', this.onWindowMouseMove);
    window.addEventListener('mouseup', this.onWindowMouseUp);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#171a21');
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
    this.camera.position.set(0, 0, 3);
    this.scene.add(this.camera);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;

    this.controls.addEventListener('start', () => {
      this.spin.dragging = true;
    });
    this.controls.addEventListener('end', () => {
      this.spin.dragging = false;
    });
    this.controls.addEventListener('change', () => {
      if (this.spin.dragging && this.onAngleChange) {
        this.emitAngle(this.getCurrentYawDeg(), true);
      }
    });

    this.clock = new THREE.Clock();

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x50505a, 1.1);
    this.scene.add(this.hemi);
    this.headlight = new THREE.DirectionalLight(0xffffff, 1.6);
    this.headlight.position.set(0.4, 0.5, 1);
    this.headlight.target.position.set(0, 0, -1);
    this.camera.add(this.headlight, this.headlight.target);

    this.pivot = new THREE.Group();
    this.content = new THREE.Group();
    this.pivot.add(this.content);
    this.scene.add(this.pivot);

    this.grid = new THREE.GridHelper(1, 20, 0x555a66, 0x30333b);
    this.axes = new THREE.AxesHelper(1);
    this.axes.visible = false;
    this.scene.add(this.grid, this.axes);

    this.localBox = new THREE.Box3(
      new THREE.Vector3(-0.5, -0.5, -0.5),
      new THREE.Vector3(0.5, 0.5, 0.5),
    );

    this.sharedMats = {
      shaded: new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 0.65, metalness: 0 }),
      normal: new THREE.MeshNormalMaterial(),
    };

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.renderer.setAnimationLoop(() => {
      if (this.disposed) return;
      const dt = Math.min(this.clock.getDelta(), 0.1);
      if (this.isVideo) {
        if (this.spin.on && !this.spin.dragging && this.video.duration && !this.video.paused) {
          this.emitAngle(this.getCurrentYawDeg(), false);
        }
        return;
      }
      if (this.spin.on && !this.spin.dragging && this.object) {
        this.orbitBy((this.spin.dir || 1) * (this.spin.rpm / 60) * Math.PI * 2 * dt);
        this.emitAngle(this.getCurrentYawDeg(), false);
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  private emitAngle(deg: number, fromUser: boolean) {
    if (!fromUser && deg === this.lastEmittedDeg) return;
    this.lastEmittedDeg = deg;
    this.onAngleChange?.(deg, fromUser);
  }

  resize() {
    if (this.disposed) return;
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  async load(
    entry: AssetEntry,
    related: AssetEntry[],
    initialRotation: [number, number, number] = [0, 0, 0],
  ): Promise<ModelLoadInfo | null> {
    const token = ++this.loadToken;
    await this.clear();
    if (this.disposed) return null;

    const ext = entry.ext;

    if (entry.kind === 'video' || VIDEO_EXT.has(ext)) {
      this.isVideo = true;
      this.renderer.domElement.style.display = 'none';
      this.video.classList.remove('hidden');

      const src = directUrl(entry, this.blobUrls);
      this.video.src = src;

      await new Promise<void>((resolve) => {
        let finished = false;
        const done = () => {
          if (!finished) {
            finished = true;
            resolve();
          }
        };
        this.video.onloadedmetadata = done;
        this.video.onerror = done;
        setTimeout(done, 10000);
      });

      if (token !== this.loadToken || this.disposed) return null;

      this.setRotateSpeed(this.spin.rpm);
      if (this.spin.on) {
        this.video.play().catch(() => {});
      } else {
        this.video.pause();
      }

      const dur = this.video.duration || 0;
      const w = this.video.videoWidth || 0;
      const h = this.video.videoHeight || 0;

      return {
        file: entry.path,
        type: `Video 360° (${ext.toUpperCase()})`,
        resolution: w && h ? `${w} × ${h}` : 'Chuẩn MP4',
        duration: dur ? `${dur.toFixed(1)}s` : 'Vòng lặp 360°',
      };
    }

    this.isVideo = false;
    this.video.classList.add('hidden');
    this.video.pause();
    this.renderer.domElement.style.display = 'block';

    this.resourceEntries = new Map(related.map((r) => [r.name.toLowerCase(), r]));
    this.resources = new Map(related.map((r) => [r.name.toLowerCase(), r.file]));
    this.missing = new Set();

    let object: THREE.Object3D;
    const info: ModelLoadInfo = { file: entry.path, type: ext.toUpperCase() };

    try {
      if (SPLAT_EXT.has(ext)) {
        const f = await resolveFile(entry);
        object = await this.loadSplat(f, ext, info);
      } else if (ext === 'ply') {
        const f = await resolveFile(entry);
        const buf = await f.arrayBuffer();
        const header = readPlyHeader(buf);
        if (/property\s+\w+\s+(f_dc_0|scale_0|rot_0)/.test(header)) {
          object = await this.loadSplat(f, 'ply', info);
        } else {
          object = this.loadPly(buf, header, info);
        }
      } else {
        object = await this.loadMesh(entry, related, info);
      }
    } catch (e) {
      if (token !== this.loadToken || this.disposed) return null;
      throw e;
    }

    if (token !== this.loadToken || this.disposed) {
      if (object?.userData?.isSplat) (object as SplatViewerLike).dispose?.();
      else disposeObject(object);
      return null;
    }

    if (!object.userData.isSplat) {
      object.updateMatrixWorld(true);
      this.localBox = new THREE.Box3().setFromObject(object);
      this.prepareMaterials(object);
    }
    if (this.localBox.isEmpty()) {
      this.localBox.set(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
    }
    const center = this.localBox.getCenter(new THREE.Vector3());
    this.content.position.copy(center).negate();
    this.content.add(object);
    this.object = object;
    this.radius = Math.max(this.localBox.getSize(new THREE.Vector3()).length() / 2, 1e-6);

    this.applySettings();
    this.setRotationDeg(initialRotation[0], initialRotation[1], initialRotation[2]);
    this.frame('front');

    const size = this.localBox.getSize(new THREE.Vector3());
    info.size = `${fmt(size.x)} × ${fmt(size.y)} × ${fmt(size.z)}`;
    if (!info.splats) Object.assign(info, countGeometry(object));
    info.uv = hasUv(object);
    if (this.missing.size) info.missing = [...this.missing];
    return info;
  }

  urlFor(entryOrBlob: AssetEntry | Blob): string {
    if ('isServer' in entryOrBlob && entryOrBlob.isServer && entryOrBlob.serverUrl) {
      return entryOrBlob.serverUrl;
    }
    const blob = 'file' in entryOrBlob ? entryOrBlob.file : entryOrBlob;
    if (!blob) return '';
    let u = this.blobUrls.get(blob);
    if (!u) {
      u = URL.createObjectURL(blob);
      this.blobUrls.set(blob, u);
    }
    return u;
  }

  private makeManager(): THREE.LoadingManager {
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      if (/^(blob:|data:|https?:)/.test(url)) return url;
      let base = url.split(/[?#]/)[0].split(/[\\/]/).pop() || url;
      try {
        base = decodeURIComponent(base);
      } catch {
        // keep original
      }
      const re = this.resourceEntries.get(base.toLowerCase());
      if (re) return this.urlFor(re);
      const f = this.resources.get(base.toLowerCase());
      if (!f) {
        this.missing.add(base);
        return url;
      }
      return this.urlFor(f);
    });
    return manager;
  }

  private async loadMesh(
    entry: AssetEntry,
    related: AssetEntry[],
    info: ModelLoadInfo,
  ): Promise<THREE.Object3D> {
    const manager = this.makeManager();
    const ext = entry.ext;

    if (ext === 'obj') {
      const f = await resolveFile(entry);
      const text = await f.text();
      const loader = new OBJLoader(manager);
      const mtlName = (text.match(/^mtllib\s+(.+)$/m) || [])[1]?.trim();
      const mtlEntry =
        (mtlName &&
          related.find(
            (r) => r.name.toLowerCase() === (mtlName.split(/[\\/]/).pop() || '').toLowerCase(),
          )) ||
        related.find((r) => r.ext === 'mtl' && stem(r.name) === stem(entry.name));
      if (mtlEntry) {
        const mf = await resolveFile(mtlEntry);
        const materials = new MTLLoader(manager).parse(await mf.text(), '');
        materials.preload();
        loader.setMaterials(materials);
        info.mtl = mtlEntry.name;
      }
      const obj = loader.parse(text);
      if (!mtlEntry && hasUv(obj)) {
        const tex = guessTexture(entry, related);
        if (tex) {
          const tf = await resolveFile(tex);
          this.applyTextureTo(obj, await this.loadTexture(tf));
          info.autoTexture = tex.name;
        }
      }
      return obj;
    }

    const f = await resolveFile(entry);
    const buf = await f.arrayBuffer();
    if (ext === 'glb' || ext === 'gltf') {
      const gltf = await new Promise<{ scene: THREE.Object3D }>((res, rej) =>
        new GLTFLoader(manager).parse(buf, '', res, rej),
      );
      return gltf.scene;
    }
    if (ext === 'fbx') return new FBXLoader(manager).parse(buf, '');
    if (ext === 'stl') {
      const geo = new STLLoader().parse(buf);
      return makeMesh(geo);
    }
    if (ext === 'pcd') {
      const pts = new PCDLoader().parse(buf);
      pts.userData.isPoints = true;
      return pts;
    }
    if (ext === 'xyz') {
      const geo = await new Promise<THREE.BufferGeometry>((res, rej) => {
        new XYZLoader(manager).load(this.urlFor(entry), res, undefined, rej);
      });
      return makePoints(geo);
    }
    throw new Error(`Định dạng .${ext} chưa được hỗ trợ`);
  }

  private loadPly(buf: ArrayBuffer, header: string, info: ModelLoadInfo): THREE.Object3D {
    const geo = new PLYLoader().parse(buf);
    const faces = /element\s+face\s+(\d+)/.exec(header);
    if (!geo.index && !(faces && +faces[1] > 0)) {
      info.type = 'PLY (point cloud)';
      return makePoints(geo);
    }
    info.type = 'PLY (mesh)';
    const mesh = makeMesh(geo);
    const texName = (/comment\s+TextureFile\s+(.+)/i.exec(header) || [])[1]?.trim();
    if (texName && geo.attributes.uv) {
      const key = (texName.split(/[\\/]/).pop() || '').toLowerCase();
      const re = this.resourceEntries.get(key);
      const f = re ? null : this.resources.get(key);
      if (re || f) {
        (re ? resolveFile(re) : Promise.resolve(f!))
          .then((tf) => this.loadTexture(tf))
          .then((t) => this.applyTextureTo(mesh, t));
        info.autoTexture = texName;
      } else {
        this.missing.add(texName);
      }
    }
    return mesh;
  }

  private async loadSplat(file: Blob, ext: string, info: ModelLoadInfo): Promise<SplatViewerLike> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const GS: any = await import('@mkkellogg/gaussian-splats-3d');
    const formats: Record<string, number> = {
      ply: GS.SceneFormat.Ply,
      splat: GS.SceneFormat.Splat,
      ksplat: GS.SceneFormat.KSplat,
      spz: GS.SceneFormat.Spz,
    };
    const viewer: SplatViewerLike = new GS.DropInViewer({
      sharedMemoryForWorkers: false,
      dynamicScene: true,
      gpuAcceleratedSort: false,
    });
    this.splatViewer = viewer;
    await viewer.addSplatScene!(this.urlFor(file), {
      format: formats[ext],
      showLoadingUI: false,
      progressiveLoad: false,
      splatAlphaRemovalThreshold: 5,
    });
    viewer.userData.isSplat = true;

    const mesh = viewer.viewer?.splatMesh || viewer.splatMesh;
    const count = mesh?.getSplatCount?.() ?? 0;
    info.type = `Gaussian Splat (${ext.toUpperCase()})`;
    info.splats = count;
    this.localBox = robustSplatBox(mesh, count);
    return viewer;
  }

  private async loadTexture(file: Blob): Promise<THREE.Texture> {
    const tex = await new THREE.TextureLoader().loadAsync(this.urlFor(file));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return tex;
  }

  private applyTextureTo(object: THREE.Object3D, texture: THREE.Texture) {
    object.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry.attributes.uv) return;
      const mat = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.8, metalness: 0 });
      mesh.material = mat;
      if (mesh.userData.orig) mesh.userData.orig = mat;
    });
    this.applySettings();
  }

  async clear() {
    if (this.splatViewer) {
      const v = this.splatViewer;
      this.splatViewer = null;
      v.parent?.remove(v);
      try {
        await v.dispose?.();
      } catch {
        // ignore
      }
    }
    for (const child of [...this.content.children]) {
      this.content.remove(child);
      disposeObject(child);
    }
    for (const url of this.blobUrls.values()) URL.revokeObjectURL(url);
    this.blobUrls.clear();
    this.object = null;

    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
      this.video.classList.add('hidden');
    }
    this.isVideo = false;
    this.renderer.domElement.style.display = 'block';
  }

  private prepareMaterials(object: THREE.Object3D) {
    object.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
        mesh.userData.orig = mesh.material;
      }
    });
  }

  private eachMesh(fn: (mesh: THREE.Mesh) => void) {
    this.object?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.userData.orig) fn(mesh);
    });
  }

  applySettings() {
    const s = this.settings;
    const side = s.doubleSide ? THREE.DoubleSide : THREE.FrontSide;
    for (const m of Object.values(this.sharedMats)) {
      m.wireframe = s.wireframe;
      m.side = side;
      m.needsUpdate = true;
    }
    this.eachMesh((o) => {
      if (s.shading === 'shaded') o.material = this.sharedMats.shaded;
      else if (s.shading === 'normal') o.material = this.sharedMats.normal;
      else o.material = o.userData.orig;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        const std = m as THREE.MeshStandardMaterial;
        if ('wireframe' in std) std.wireframe = s.wireframe;
        std.side = side;
        std.needsUpdate = true;
      }
    });
    this.object?.traverse((o) => {
      const pts = o as THREE.Points;
      if (!pts.isPoints) return;
      const mat = pts.material as THREE.PointsMaterial;
      mat.size = this.radius * 0.004 * s.pointSize;
      mat.sizeAttenuation = true;
    });
    this.hemi.intensity = 1.1 * s.light;
    this.headlight.intensity = 1.6 * s.light;
  }

  setBackground(color: string) {
    this.scene.background = new THREE.Color(color);
  }
  setGrid(v: boolean) {
    this.grid.visible = v;
  }
  setAxes(v: boolean) {
    this.axes.visible = v;
  }
  setFov(v: number) {
    this.camera.fov = v;
    this.camera.updateProjectionMatrix();
  }

  /** Xoay hệ trục của mô hình quanh tâm bbox (đơn vị: độ). */
  setRotationDeg(rx: number, ry: number, rz: number) {
    this.pivot.rotation.set(
      THREE.MathUtils.degToRad(rx),
      THREE.MathUtils.degToRad(ry),
      THREE.MathUtils.degToRad(rz),
    );
    this.pivot.updateMatrixWorld(true);
    this.updateHelpers();
  }

  setAutoRotate(v: boolean) {
    this.spin.on = v;
    if (this.isVideo && this.video) {
      if (v) this.video.play().catch(() => {});
      else this.video.pause();
    }
  }

  setRotateSpeed(rpm: number) {
    this.spin.rpm = rpm;
    if (this.isVideo && this.video && this.video.duration) {
      const rate = (this.video.duration * rpm) / 60;
      this.video.playbackRate = Math.max(0.1, Math.min(4.0, rate || 1));
    }
  }

  setRotateDirection(dir: number) {
    this.spin.dir = dir;
  }

  getCurrentYawDeg(): number {
    if (this.isVideo) {
      if (!this.video || !this.video.duration) return 0;
      const progress = this.video.currentTime / this.video.duration;
      let deg = Math.round(progress * 360) % 360;
      if (this.spin.dir === -1) deg = (360 - deg) % 360;
      return (deg + 360) % 360;
    }
    const t = this.controls.target;
    const dx = this.camera.position.x - t.x;
    const dz = this.camera.position.z - t.z;
    let deg = Math.round(THREE.MathUtils.radToDeg(Math.atan2(dx, dz))) % 360;
    if (deg < 0) deg += 360;
    return deg;
  }

  setYawDeg(deg: number) {
    let norm = ((Math.round(deg) % 360) + 360) % 360;
    if (this.isVideo) {
      if (!this.video || !this.video.duration || this.video.readyState < 1) return;
      if (this.spin.dir === -1) norm = (360 - norm) % 360;
      const t = Math.max(0, Math.min(this.video.duration - 0.001, (norm / 360) * this.video.duration));
      if (Math.abs(this.video.currentTime - t) > 0.015) {
        this.video.currentTime = t;
      }
      return;
    }
    const t = this.controls.target;
    const rad = THREE.MathUtils.degToRad(norm);
    const dx = this.camera.position.x - t.x;
    const dz = this.camera.position.z - t.z;
    const horizDist = Math.max(Math.hypot(dx, dz), this.radius || 1);
    this.camera.position.x = t.x + horizDist * Math.sin(rad);
    this.camera.position.z = t.z + horizDist * Math.cos(rad);
    this.camera.lookAt(t);
    this.controls.update();
  }

  orbitBy(angle: number) {
    const t = this.controls.target;
    this.camera.position.sub(t).applyAxisAngle(Y_AXIS, angle).add(t);
    this.camera.lookAt(t);
  }

  async recordTurntable(
    durationSec = 5,
    onProgress: (p: number) => void = () => {},
  ): Promise<{ blob: Blob; ext: string }> {
    if (this.isVideo && this.video && this.video.src) {
      onProgress(0.4);
      const res = await fetch(this.video.src);
      const blob = await res.blob();
      onProgress(1.0);
      return { blob, ext: 'mp4' };
    }

    return new Promise((resolve, reject) => {
      const canvas = this.renderer.domElement;
      if (!canvas.captureStream) {
        return reject(new Error('Trình duyệt không hỗ trợ captureStream'));
      }
      const stream = canvas.captureStream(30);
      let mimeType = 'video/webm;codecs=vp9';
      let ext = 'webm';
      if (!MediaRecorder.isTypeSupported(mimeType)) {
        mimeType = 'video/webm';
        if (!MediaRecorder.isTypeSupported(mimeType)) {
          mimeType = 'video/mp4';
          ext = 'mp4';
          if (!MediaRecorder.isTypeSupported(mimeType)) mimeType = '';
        }
      }
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      } catch (e) {
        return reject(e);
      }
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
        resolve({ blob, ext });
      };
      recorder.onerror = (e) => reject(e);

      const prevSpin = { ...this.spin };
      this.spin.on = true;
      this.spin.rpm = 60 / durationSec;
      this.spin.dir = 1;
      this.frame('front');

      const startTime = performance.now();
      const totalMs = durationSec * 1000;
      recorder.start();

      const interval = setInterval(() => {
        const elapsed = performance.now() - startTime;
        const p = Math.min(elapsed / totalMs, 1);
        onProgress(p);
        if (p >= 1) {
          clearInterval(interval);
          if (recorder.state !== 'inactive') recorder.stop();
          Object.assign(this.spin, prevSpin);
        }
      }, 100);
    });
  }

  worldBox(): THREE.Box3 {
    const half = this.localBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    const box = new THREE.Box3(half.clone().negate(), half);
    this.pivot.updateMatrixWorld(true);
    return box.applyMatrix4(this.pivot.matrixWorld);
  }

  updateHelpers() {
    const box = this.worldBox();
    const s = this.radius * 4;
    this.grid.scale.setScalar(s);
    this.grid.position.set(0, box.min.y, 0);
    this.axes.scale.setScalar(this.radius * 1.2);
  }

  frame(view = 'front') {
    if (this.isVideo) return;
    const dir = new THREE.Vector3(...(VIEW_DIRS[view] || VIEW_DIRS.front)).normalize();
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect));
    const dist = (this.radius / Math.sin(fit / 2)) * 1.05;
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(dir.multiplyScalar(dist));
    this.camera.near = Math.max(dist / 1000, 1e-5);
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  screenshot(): string {
    if (this.isVideo && this.video) {
      const c = document.createElement('canvas');
      c.width = this.video.videoWidth || 640;
      c.height = this.video.videoHeight || 640;
      const ctx = c.getContext('2d');
      ctx?.drawImage(this.video, 0, 0, c.width, c.height);
      return c.toDataURL('image/png');
    }
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  dispose() {
    this.disposed = true;
    this.loadToken++;
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    window.removeEventListener('mousemove', this.onWindowMouseMove);
    window.removeEventListener('mouseup', this.onWindowMouseUp);
    this.clear().catch(() => {});
    this.controls.dispose();
    this.sharedMats.shaded.dispose();
    this.sharedMats.normal.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
    if (this.video.parentNode === this.container) {
      this.container.removeChild(this.video);
    }
  }
}

// ------------------------------------------------------------------ helpers

function stem(name: string): string {
  const i = name.lastIndexOf('.');
  return (i < 0 ? name : name.slice(0, i)).toLowerCase();
}

function guessTexture(entry: AssetEntry, related: AssetEntry[]): AssetEntry | null {
  const images = related.filter((r) => r.kind === 'image');
  const dir = entry.parts.slice(0, -1).join('/');
  return (
    images.find((im) => stem(im.name) === stem(entry.name)) ||
    images.find((im) => TEXTURE_HINT.test(im.name) && im.parts.slice(0, -1).join('/') === dir) ||
    images.find((im) => TEXTURE_HINT.test(im.name)) ||
    null
  );
}

function readPlyHeader(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf, 0, Math.min(buf.byteLength, 65536));
  const text = new TextDecoder('latin1').decode(bytes);
  const end = text.indexOf('end_header');
  return end < 0 ? text : text.slice(0, end);
}

function makeMesh(geo: THREE.BufferGeometry): THREE.Mesh {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: geo.attributes.color ? 0xffffff : 0xc8c8c8,
    vertexColors: Boolean(geo.attributes.color),
    roughness: 0.7,
    metalness: 0,
  });
  return new THREE.Mesh(geo, mat);
}

function makePoints(geo: THREE.BufferGeometry): THREE.Points {
  const mat = new THREE.PointsMaterial({
    size: 0.005,
    vertexColors: Boolean(geo.attributes.color),
    color: geo.attributes.color ? 0xffffff : 0xdddddd,
  });
  const pts = new THREE.Points(geo, mat);
  pts.userData.isPoints = true;
  return pts;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function robustSplatBox(mesh: any, count: number): THREE.Box3 {
  const box = new THREE.Box3();
  if (!mesh || !count || !mesh.getSplatCenter) return box;
  const n = Math.min(count, 50000);
  const step = count / n;
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  const zs = new Float32Array(n);
  const c = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    mesh.getSplatCenter(Math.floor(i * step), c, false);
    xs[i] = c.x;
    ys[i] = c.y;
    zs[i] = c.z;
  }
  const q = (arr: Float32Array, p: number) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))];
  for (const a of [xs, ys, zs]) a.sort();
  box.min.set(q(xs, 0.02), q(ys, 0.02), q(zs, 0.02));
  box.max.set(q(xs, 0.98), q(ys, 0.98), q(zs, 0.98));
  return box;
}

function hasUv(object: THREE.Object3D): boolean {
  let uv = false;
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.geometry?.attributes?.uv) uv = true;
  });
  return uv;
}

function countGeometry(object: THREE.Object3D): { vertices?: number; faces?: number; points?: number } {
  let vertices = 0;
  let faces = 0;
  let points = 0;
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const pts = o as THREE.Points;
    const g = mesh.geometry || pts.geometry;
    if (!g?.attributes?.position) return;
    const n = g.attributes.position.count;
    if (pts.isPoints) points += n;
    else if (mesh.isMesh) {
      vertices += n;
      faces += (g.index ? g.index.count : n) / 3;
    }
  });
  return {
    vertices: vertices || undefined,
    faces: Math.round(faces) || undefined,
    points: points || undefined,
  };
}

function disposeObject(obj: THREE.Object3D | null | undefined) {
  obj?.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const mats = [mesh.material, mesh.userData?.orig].flat().filter(Boolean);
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial;
      std.map?.dispose?.();
      std.normalMap?.dispose?.();
      std.roughnessMap?.dispose?.();
      std.dispose?.();
    }
  });
}

function fmt(n: number): string {
  return Math.abs(n) >= 10 ? n.toFixed(1) : n.toPrecision(3);
}
