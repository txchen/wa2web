import { loadManifest, type Manifest } from "./manifest.ts";
import { exportProfileSnapshot, persistentProfileKeys, previewProfile } from "./profile.ts";

export { notifyStorageChange, type StorageChangeDetail, type StorageChangeKind } from "./storageEvents.ts";

let boundManifest: Manifest | null = null;

async function resolveScenes(): Promise<string[]> {
  if (!boundManifest) boundManifest = await loadManifest();
  return boundManifest.scripts.root;
}

export function installHostBridge(manifest?: Manifest | null): void {
  if (manifest) boundManifest = manifest;
  if (typeof window === "undefined") return;
  if (window.__WA2_PROFILE__) return;

  window.__WA2_PROFILE__ = {
    exportAll(): string {
      return exportProfileSnapshot(boundManifest?.scripts.root);
    },
    async importAll(raw: string): Promise<void> {
      const scenes = await resolveScenes();
      const preview = await previewProfile(raw, scenes);
      preview.restore();
    },
    keys(): string[] {
      return persistentProfileKeys(boundManifest?.scripts.root);
    },
  };
}
