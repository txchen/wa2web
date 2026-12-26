import type { SaveBlob } from "../io/store";
export interface LibraryProps {
  scenes: string[];
  current?: SaveBlob | null;
  save?: (slot: number) => boolean;
  mode?: "save" | "load" | "journey";
  load: (blob: SaveBlob) => void;
}
