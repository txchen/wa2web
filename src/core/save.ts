import type { SoundState } from "./sound.ts";
import type { SpriteStyle } from "./cast.ts";
import type { LayerTime } from "./overlays.ts";
import type { Weather } from "./weather.ts";

export interface SaveMeta {
  scene: string;
  scope: string;
  idx: number;
  label: string;
  at: string;
}

export interface SaveBlob extends SaveMeta {
  note?: string;
  version?: 1;
  cursor?: { kind: "line" | "movie" | "choice"; token: number };
  history?: HistoryLine[];
  sound?: SoundState;
  route?: import("./flow").Route;
  speaker?: number;
  bgStems?: string[] | null;
  tod?: number | null;
  chroma?: import("./types").Chroma;
  sprites: Record<string, string>;
  spriteStyle?: SpriteStyle;
  positions?: Record<string, number>;
  zoom?: number;
  exposure?: number;
  offsetY?: number;
  clockMs?: number;
  layerTimes?:LayerTime[];
  paragraph?: number;
  readOffset?: number;
  camera?: import("./camera").Camera;
  weather?: Weather | null;
  bg: string | null;
  filter: string | null;
}

export interface HistoryLine {
  speaker: string | null;
  text: string;
  voice?: string | null;
  stop?: Omit<SaveBlob,"history">;
}
