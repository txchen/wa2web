/// <reference types="vite-plus/client" />

declare const __RETURN_SITES__: Record<string, { scene: string; idx: number; label: number }[]>;
declare const __PACK_MODE__: boolean;
declare const __EXTERNAL_SW__: boolean;

interface Wa2ProfileBridge {
  exportAll(): string;
  importAll(raw: string): Promise<void>;
  keys(): string[];
}

interface Window {
  __WA2_BEFORE_BOOT__?: () => Promise<void> | void;
  __WA2_PROFILE__?: Wa2ProfileBridge;
}
