// Klyro Connect's popup protocol: paying one request, and signing with the Solana address Klyro makes for this app. It follows @klyro/sdk/connect, which is not on npm.
const KLYRO_URL: string = (import.meta.env.VITE_KLYRO_URL ?? "https://klyro.usestakesync.xyz").replace(/\/$/, "");

export class KlyroError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

type Action =
  | { action: "pay"; requestId: string }
  | { action: "solana_connect" }
  | { action: "solana_message"; address: string; message: string }
  | { action: "solana_transaction"; address: string; transaction: string };

type Reply<T> = { type?: string; result?: T; error?: { message: string; code: string } };

/** Call from a click handler. The window opens at once and waits while `request` is being created. */
function ask<T>(appId: string, request: Promise<Action>): Promise<T> {
  const [width, height] = [440, 680];
  const left = Math.max(0, (window.screen.width - width) / 2);
  const top = Math.max(0, (window.screen.height - height) / 2);
  const popup = window.open(
    `${KLYRO_URL}/connect?app=${encodeURIComponent(appId)}`,
    "klyro-connect",
    `popup,width=${width},height=${height},left=${left},top=${top}`,
  );
  const origin = new URL(KLYRO_URL).origin;

  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      window.removeEventListener("message", onMessage);
      clearInterval(watch);
      settle();
    };
    // Only Klyro's own window may answer, and only it is told which request to pay.
    const onMessage = (event: MessageEvent<Reply<T>>) => {
      if (event.origin !== origin || event.source !== popup) return;
      const { type, result, error } = event.data ?? {};
      if (type === "klyro:ready") {
        request.then((action) => popup?.postMessage({ type: "klyro:request", ...action }, origin)).catch(() => {});
      } else if (type === "klyro:result") {
        finish(() => (error || !result ? reject(new KlyroError(error?.message ?? "Klyro sent no result", error?.code ?? "failed")) : resolve(result)));
      }
    };
    const watch = setInterval(() => {
      if (popup?.closed) finish(() => reject(new KlyroError("The Klyro window was closed", "cancelled")));
    }, 500);
    window.addEventListener("message", onMessage);
    request.catch((error: unknown) =>
      finish(() => {
        popup?.close();
        reject(error);
      }),
    );
    if (!popup) finish(() => reject(new KlyroError("Popup blocked", "popup_blocked")));
  });
}

export const payWithKlyro = (appId: string, requestId: Promise<string>) =>
  ask<{ hash: string }>(appId, requestId.then((id) => ({ action: "pay", requestId: id })));

/** Closing the window while signing in or signing means something else than closing it while paying. */
const signing = <T>(appId: string, request: Promise<Action>) =>
  ask<T>(appId, request).catch((error: unknown) => {
    throw error instanceof KlyroError && error.code === "cancelled" ? new KlyroError(error.message, "klyro_closed") : error;
  });

export const connectKlyroSolana = (appId: string) => signing<{ address: string; network: string }>(appId, Promise.resolve({ action: "solana_connect" }));

export const signMessageWithKlyro = (appId: string, address: string, message: string) =>
  signing<{ signature: string }>(appId, Promise.resolve({ action: "solana_message", address, message }));

export const signTransactionWithKlyro = (appId: string, address: string, transaction: Promise<string>) =>
  signing<{ transaction: string }>(appId, transaction.then((base64) => ({ action: "solana_transaction", address, transaction: base64 })));
