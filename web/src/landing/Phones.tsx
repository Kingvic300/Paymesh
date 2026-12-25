import type { ReactNode } from "react";

import { Icon, type IconName, Logo } from "../components/icons";
import { Purl, Till } from "./Art";

// Product mock-ups in live HTML. Sizes are in em, and 1em is a thirtieth of the phone's width, so each phone scales as one piece.
// The figures are sample data; model prices match deployments/devnet.json.

function Phone({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`phone ${className}`} role="img" aria-label={label}>
      <div className="phone-screen" aria-hidden>
        <span className="phone-notch" />
        {children}
      </div>
    </div>
  );
}

function Brand() {
  return (
    <div className="ph-brand">
      <Logo size={16} /> Paymesh
    </div>
  );
}

function Title({ children }: { children: ReactNode }) {
  return (
    <div className="ph-title">
      <Icon name="back" size={14} /> {children}
    </div>
  );
}

function Bar({ pct }: { pct: number }) {
  return (
    <span className="ph-bar">
      <i style={{ width: `${pct}%` }} />
    </span>
  );
}

function Tile({ icon, label, on = false }: { icon: IconName; label: string; on?: boolean }) {
  return (
    <span className={on ? "ph-tile on" : "ph-tile"}>
      <Icon name={icon} size={16} />
      {label}
    </span>
  );
}

export function VaultPhone({ className }: { className?: string }) {
  return (
    <Phone className={className} label="Paymesh vault holding 248.50 USDC, with three sessions that each have a spending cap">
      <Brand />
      <div className="ph-balance">
        <Purl holdsKey className="ph-purl" />
        <small>Vault balance</small>
        <strong>
          $248<em>.50</em>
        </strong>
        <span className="ph-pill">
          <Icon name="shield" size={11} /> $213.50 free to withdraw
        </span>
      </div>
      <div className="ph-tiles">
        <Tile icon="down" label="Deposit" on />
        <Tile icon="up" label="Withdraw" />
        <Tile icon="sessions" label="Session" />
        <Tile icon="key" label="Key" />
      </div>
      <div className="ph-head">What can spend</div>
      <div className="ph-stack">
        <div className="ph-layer l1">
          <span>Aider</span>
          <span>$10.00 left</span>
        </div>
        <div className="ph-layer l2">
          <span>Cline</span>
          <span>$3.20 left</span>
        </div>
        <OpenCodeCard />
      </div>
    </Phone>
  );
}

function OpenCodeCard() {
  return (
    <div className="ph-spend">
      <div className="ph-spend-head">
        <span className="ph-avatar">
          <Icon name="code" size={14} />
        </span>
        <span>
          <b>OpenCode</b>
          <small>deepseek-v3, llama-3.3-70b</small>
        </span>
      </div>
      <strong>
        $14<em>.60</em> <small>left of $20</small>
      </strong>
      <Bar pct={27} />
      <span className="ph-note">
        <Icon name="shield" size={10} /> Cap set on Solana
        <i>6h left</i>
      </span>
    </div>
  );
}

const KEYS = [
  { name: "OpenCode", left: "$14.60 left", cap: "$20.00", pct: 27 },
  { name: "Cline", left: "$3.20 left", cap: "$5.00", pct: 36 },
  { name: "Aider", left: "$10.00 left", cap: "$10.00", pct: 0 },
];

export function KeysPhone({ className }: { className?: string }) {
  return (
    <Phone className={`${className ?? ""} ph-keys`} label="API keys for OpenCode, Cline and Aider, each tied to its own capped session">
      <div className="ph-sky">
        <small>API keys</small>
        <strong>One key per tool, one cap per key</strong>
        <span className="ph-faces">
          <i>
            <Icon name="wallet" size={13} />
          </i>
          <i>
            <Icon name="code" size={13} />
          </i>
          <i>
            <Icon name="chat" size={13} />
          </i>
          <i>
            <Icon name="key" size={13} />
          </i>
        </span>
      </div>
      <div className="ph-sheet">
        <div className="ph-head">Your keys</div>
        {KEYS.map((key) => (
          <div key={key.name} className="ph-key">
            <span className="ph-avatar">
              <Icon name="key" size={13} />
            </span>
            <span className="ph-key-main">
              <b>{key.name}</b>
              <small>{key.left}</small>
              <Bar pct={key.pct} />
            </span>
            <span className="ph-key-cap">
              <b>{key.cap}</b>
              <small>cap</small>
            </span>
          </div>
        ))}
      </div>
    </Phone>
  );
}

const SPEND: Record<number, string> = { 3: "$0.42", 4: "$1.10", 8: "$0.67", 11: "$2.05", 15: "$0.31", 16: "$1.84", 17: "$0.90", 22: "$1.36" };

export function ActivityPhone({ className }: { className?: string }) {
  return (
    <Phone className={className} label="A month of model spending shown day by day">
      <Brand />
      <Title>Activity</Title>
      <div className="ph-month">
        <strong>December</strong>
        <small>
          Spent <b>$8.65</b> across 8 days
        </small>
      </div>
      <div className="ph-cal">
        {["M", "T", "W", "T", "F", "S", "S"].map((day, index) => (
          <small key={index}>{day}</small>
        ))}
        <span className="off" />
        {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
          <span key={day} className={day === 22 ? "today" : day > 22 ? "later" : SPEND[day] ? "spent" : ""}>
            {day}
            {SPEND[day] ? <i>{SPEND[day]}</i> : null}
          </span>
        ))}
      </div>
    </Phone>
  );
}

function Row({ left, right }: { left: string; right: string }) {
  return (
    <span className="ph-row">
      <span>{left}</span>
      <b>{right}</b>
    </span>
  );
}

export function ReceiptPhone({ className }: { className?: string }) {
  return (
    <Phone className={className} label="A settlement receipt listing token counts and rates">
      <Brand />
      <Title>Receipt</Title>
      <div className="ph-receipt">
        <small>Charged</small>
        <strong>$0.6758</strong>
        <div className="ph-list">
          <Row left="Model" right="deepseek-v3" />
          <Row left="Input" right="1,240,000" />
          <Row left="Input rate" right="$0.27 / M" />
          <Row left="Output" right="310,000" />
          <Row left="Output rate" right="$1.10 / M" />
          <Row left="Returned" right="$4.3242" />
        </div>
      </div>
    </Phone>
  );
}

export function ReclaimPhone({ className }: { className?: string }) {
  return (
    <Phone className={className} label="Reclaiming 10 dollars from an expired session">
      <Brand />
      <Title>Session #9</Title>
      <div className="ph-receipt">
        <small>Expired, never settled</small>
        <strong>$10.00</strong>
        <div className="ph-list">
          <Row left="Status" right="Expired" />
          <Row left="Charged" right="$0.00" />
          <Row left="Returns to" right="Your vault" />
        </div>
      </div>
      <span className="ph-cta">
        Reclaim <Icon name="undo" size={13} />
      </span>
    </Phone>
  );
}
