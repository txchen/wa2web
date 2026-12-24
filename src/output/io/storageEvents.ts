export type StorageChangeKind = "manual" | "auto" | "settings" | "progress" | "import";

export interface StorageChangeDetail {
  kind: StorageChangeKind;
  key: string | null;
  timestamp: number;
}

export function notifyStorageChange(kind: StorageChangeKind, key?: string): void {
  if (
    typeof window === "undefined" ||
    typeof window.dispatchEvent !== "function" ||
    typeof CustomEvent === "undefined"
  ) {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<StorageChangeDetail>("wa2:storage-change", {
      detail: { kind, key: key ?? null, timestamp: Date.now() },
    }),
  );
}
