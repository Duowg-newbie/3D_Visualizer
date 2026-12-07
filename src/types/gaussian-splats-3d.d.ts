declare module '@mkkellogg/gaussian-splats-3d' {
  export const SceneFormat: {
    Ply: number;
    Splat: number;
    KSplat: number;
    Spz: number;
  };

  export class DropInViewer {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(options?: Record<string, any>);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    addSplatScene(path: string, options?: Record<string, any>): Promise<void>;
    dispose(): Promise<void> | void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }
}
