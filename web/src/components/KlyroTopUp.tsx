import { useState } from "react";

import type { AppData } from "../context";
import { formatUnits, parseAmount } from "../format";
import { payWithKlyro } from "../klyro";
import { checkTopUp, createTopUp, type TopUp } from "../relayer";
import { Purl } from "../landing/Art";
import { Icon } from "./icons";
import { Choice, Modal, useRunner } from "./ui";

const AMOUNTS = ["5", "10", "25", "50"];
const DECIMALS = 6;

const PROGRESS: Record<TopUp["status"], string> = {
  waiting: "Waiting for your payment in Klyro.",
  paid: "Paid. Sending USDC to your Solana wallet.",
  sending: "Paid. The transfer to your Solana wallet is confirming.",
  delivered: "The USDC is in your wallet. Deposit it to use it in a session.",
  closed: "This payment expired or was refunded. Start a new one.",
};

export function KlyroTopUp({ app, onClose, onDeposit }: { app: AppData; onClose: () => void; onDeposit: () => void }) {
  const { identity, klyroApp, notify, refresh } = app;
  const { busy, run } = useRunner(notify);
  const [amount, setAmount] = useState("10");
  const [topUp, setTopUp] = useState<TopUp | null>(null);

  if (!klyroApp) {
    return (
      <Modal title="Add money with Klyro" onClose={onClose}>
        <div className="sheet-empty">
          <Purl mood="happy" className="sheet-face" />
          <strong>Opens with mainnet</strong>
          <p className="muted">
            Klyro moves real USDC, and Paymesh still runs on test money. Once Paymesh is on mainnet you can pay here with your fingerprint or
            face, and add naira inside Klyro if you’re short.
          </p>
        </div>
        <button className="primary block" onClick={onDeposit}>
          Deposit from this wallet instead
        </button>
      </Modal>
    );
  }

  async function pay() {
    try {
      const units = parseAmount(amount, DECIMALS);
      if (units < 1_000_000n || units > 500_000_000n) throw new Error("Enter an amount from 1 to 500 USDC.");
    } catch (error) {
      return notify({ kind: "error", text: (error as Error).message });
    }
    // The window has to open inside this click, so the request is created while it loads.
    const created = createTopUp(identity, amount.trim()).then((value) => {
      setTopUp(value);
      return value;
    });
    const paid = await run("pay", () => payWithKlyro(klyroApp!, created.then((value) => value.request_id)));
    if (paid) await check((await created).id);
  }

  async function check(id: string) {
    const latest = await run("check", () => checkTopUp(identity, id));
    if (!latest) return;
    setTopUp(latest);
    if (latest.status === "delivered") await refresh();
  }

  return (
    <Modal title="Add money with Klyro" onClose={onClose}>
      {topUp ? (
        <>
          <div className="sheet-empty" role="status">
            <Purl mood={topUp.status === "delivered" ? "happy" : "awake"} className="sheet-face" />
            <strong>{formatUnits(BigInt(topUp.amount), DECIMALS)} USDC</strong>
            <p className="muted">{PROGRESS[topUp.status]}</p>
          </div>
          {topUp.status === "delivered" ? (
            <button className="primary block" onClick={onDeposit}>
              Deposit into your vault
            </button>
          ) : topUp.status === "closed" ? (
            <button className="primary block" onClick={() => setTopUp(null)}>
              Start again
            </button>
          ) : (
            <button className="primary block" disabled={busy !== null} onClick={() => check(topUp.id)}>
              {busy === "pay" ? "Finish in the Klyro window…" : busy ? "Checking…" : "Check payment"}
            </button>
          )}
        </>
      ) : (
        <>
          <div className="field">
            <div className="big-input">
              <input autoFocus aria-label="Amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
              <span>USDC</span>
            </div>
            <Choice options={AMOUNTS.map((value) => ({ value, label: `$${value}` }))} value={amount} onChange={setAmount} />
          </div>
          <p className="hint">
            You pay in Klyro, and Klyro adds its fee there. Paymesh then sends the same USDC to your Solana wallet. Until it arrives, Paymesh is
            holding the money.
          </p>
          <button className="primary block" disabled={busy !== null || !amount} onClick={pay}>
            <Icon name="wallet" size={17} /> Pay with Klyro
          </button>
        </>
      )}
    </Modal>
  );
}
