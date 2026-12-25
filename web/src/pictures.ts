import { useEffect, useState } from "react";

export const PICTURE_LIMITS = { count: 3, bytes: 15 * 1024 * 1024, side: 1024 };
export const PICTURE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
export const isPicture = (file: File) => file.type.startsWith("image/");
/** About what a vision model counts for a picture of the size sent here. */
export const PICTURE_TOKENS = 1_400;

// Pictures are too big for localStorage, so chats hold ids and the data sits in this browser's database.
const memory = new Map<string, string>();
let opening: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("paymesh.pictures", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pictures");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await database()).transaction("pictures", mode).objectStore("pictures");
  return new Promise((resolve, reject) => {
    const request = work(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function keepPicture(url: string): string {
  const id = `${Date.now()}-${crypto.randomUUID()}`;
  memory.set(id, url);
  // Private windows may refuse storage. The picture still shows for this visit.
  void run("readwrite", (store) => store.put(url, id)).catch(() => {});
  return id;
}

export async function loadPicture(id: string): Promise<string | null> {
  const known = memory.get(id);
  if (known) return known;
  const url = await run<string | undefined>("readonly", (store) => store.get(id)).catch(() => undefined);
  if (url) memory.set(id, url);
  return url ?? null;
}

const HOUR = 3_600_000;

/** Deletes pictures no saved chat mentions. Recent ones stay: another tab may not have saved its chat yet. */
export async function sweepPictures(): Promise<void> {
  try {
    const saved = Object.keys(localStorage).filter((key) => key.startsWith("paymesh.chats.")).map((key) => localStorage.getItem(key)).join();
    for (const id of await run("readonly", (store) => store.getAllKeys())) {
      if (Number(String(id).split("-")[0]) < Date.now() - HOUR && !saved.includes(String(id))) await run("readwrite", (store) => store.delete(id));
    }
  } catch {
    // Storage blocked; nothing was kept either.
  }
}

/** Undefined while it loads, null when this browser no longer has it. */
export function usePicture(id: string): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(() => memory.get(id));
  useEffect(() => {
    let left = false;
    void loadPicture(id).then((found) => !left && setUrl(found));
    return () => {
      left = true;
    };
  }, [id]);
  return url;
}

/** Shrinks a photo so it costs little to send. Redrawing it also drops its location and camera details. */
export async function readPicture(file: File): Promise<string> {
  if (!PICTURE_ACCEPT.split(",").includes(file.type)) throw new Error(`${file.name} can't be read. Use a PNG, JPEG, WebP or GIF picture.`);
  if (file.size > PICTURE_LIMITS.bytes) throw new Error(`${file.name} is over ${PICTURE_LIMITS.bytes / 1024 / 1024} MB.`);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(`${file.name} could not be opened. It may be damaged.`);
  }
  return shrink(bitmap, 0.85);
}

/** The most one picture may weigh when sent. Six of these and the words fit in the 4.5 MB a Vercel function takes. */
const SENT_CHARS = 600_000;

/** A picture as it is sent: a drawn one can be a PNG of several megabytes, so big ones are shrunk first. */
export async function toSendable(url: string): Promise<string> {
  let sent = url;
  for (const quality of [0.85, 0.6, 0.4]) {
    if (sent.length <= SENT_CHARS) break;
    try {
      sent = shrink(await createImageBitmap(await (await fetch(url)).blob()), quality);
    } catch {
      return url;
    }
  }
  return sent;
}

function shrink(bitmap: ImageBitmap, quality: number): string {
  const scale = Math.min(1, PICTURE_LIMITS.side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", quality);
}

export async function savePicture(url: string, name: string): Promise<void> {
  const link = document.createElement("a");
  const blob = await (await fetch(url)).blob();
  link.href = URL.createObjectURL(blob);
  link.download = `${name}.${blob.type === "image/jpeg" ? "jpg" : (blob.type.split("/")[1] ?? "png")}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
