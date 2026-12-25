import type { CSSProperties } from "react";

import type { View } from "../context";
import { MeshLand } from "../landing/MeshLand";

/** One grey shape standing in for text or a control. Sizes are the ones the real thing will have. */
function Bone({ w = "100%", h = 16, r = 9, className = "" }: { w?: number | string; h?: number | string; r?: number; className?: string }) {
  return <span className={`bone ${className}`} style={{ width: w, height: h, borderRadius: r } as CSSProperties} />;
}

const times = (count: number) => Array.from({ length: count }, (_, index) => index);

/** Stands in for any list of logo, two lines and an amount. */
export function RowsSkeleton({ rows = 4, label, boxed = false }: { rows?: number; label: string; boxed?: boolean }) {
  return (
    <div className={boxed ? "bone-rows boxed" : "bone-rows"} role="status" aria-label={label}>
      {times(rows).map((row) => (
        <div key={row}>
          <Bone w={44} h={44} r={14} />
          <span>
            <Bone w={`${[38, 52, 30, 45][row % 4]}%`} />
            <Bone w={`${[64, 48, 70, 55][row % 4]}%`} h={12} />
          </span>
          <Bone w={74} />
        </div>
      ))}
    </div>
  );
}

const Head = ({ action = false }: { action?: boolean }) => (
  <header className="page-head">
    <div>
      <Bone w={230} h="clamp(36px, 4vw, 52px)" r={16} />
      <Bone w="min(420px, 70vw)" className="bone-gap bone-sub" />
    </div>
    {action ? <Bone w={165} h={54} r={99} /> : null}
  </header>
);

const Slate = ({ rows = 3 }: { rows?: number }) => (
  <section className="slate">
    <Bone w={170} h={28} r={12} />
    <RowsSkeleton rows={rows} boxed label="Loading" />
  </section>
);

const Facts = () => (
  <div className="facts">
    {times(4).map((index) => (
      <div key={index}>
        <Bone w="55%" h={13} />
        <Bone w="75%" h={26} r={11} className="bone-gap" />
      </div>
    ))}
  </div>
);

/** The blue panel arrives at once; only the numbers inside it are still loading. */
const Sky = ({ facts }: { facts: boolean }) => (
  <section className={facts ? "vault" : "me"}>
    <MeshLand horizon={0.3} coins="right" />
    {facts ? null : <Bone w={210} h={150} r={60} />}
    <div>
      <Bone w={130} />
      <Bone w="min(420px, 70%)" h="clamp(62px, 8vw, 118px)" r={28} className="bone-gap" />
      {facts ? null : <Bone w={330} h={20} className="bone-gap" />}
      <div className={facts ? "vault-actions bone-line" : "me-actions"}>
        <Bone w={facts ? "" : 160} h={54} r={99} className={facts ? "act main" : ""} />
        <Bone w={130} h={54} r={99} />
        <Bone w={facts ? 170 : 150} h={54} r={99} />
      </div>
    </div>
    {facts ? (
      <div className="vault-side">
        <span className="vault-face" />
      </div>
    ) : null}
    {facts ? (
      <div className="vault-facts">
        {times(4).map((index) => (
          <div key={index}>
            <Bone w="50%" h={13} />
            <Bone w="35%" h={24} r={10} className="bone-gap" />
          </div>
        ))}
      </div>
    ) : null}
  </section>
);

/** Each page's own outline, so nothing jumps when the vault arrives. */
export function PageSkeleton({ view }: { view: View }) {
  const body = {
    overview: (
      <>
        <Sky facts />
        <div className="board settled">
          <Slate />
          <Slate rows={4} />
        </div>
      </>
    ),
    activity: (
      <div className="log">
        <Head />
        <section className="month">
          <Bone w={260} h={44} r={16} />
          <Facts />
          <div className="calendar">
            {times(35).map((day) => (
              <Bone key={day} h="auto" r={20} className="date" />
            ))}
          </div>
        </section>
        <Slate rows={5} />
      </div>
    ),
    sessions: (
      <div className="page">
        <Head action />
        <Facts />
        <div className="tanks">
          {times(3).map((tank) => (
            <div key={tank} className="tank">
              <Bone w={130} h={24} r={11} />
              <Bone w="55%" h={84} r={24} className="bone-gap" />
              <Bone w="70%" className="bone-gap" />
              <Bone h={50} r={99} className="bone-end" />
            </div>
          ))}
        </div>
        <Slate />
      </div>
    ),
    keys: (
      <div className="page">
        <Head action />
        <div className="keys-grid">
          <section className="slate">
            <Bone w={210} h={28} r={12} />
            <div className="tool-picker">
              {times(7).map((tool) => (
                <Bone key={tool} h={92} r={24} />
              ))}
            </div>
            <Bone w="70%" h={22} />
            <Bone w="60%" h={22} />
            <Bone h={300} r={28} />
          </section>
          <div className="keys-side">
            <Bone h={264} r={36} />
            <Slate />
          </div>
        </div>
      </div>
    ),
    playground: (
      <div className="playground-grid">
        <div className="chat-list">
          <Bone w={110} h={38} r={14} />
          <Bone h={54} r={99} />
          <Bone h={130} r={26} className="bone-end" />
        </div>
        <div className="chat-panel bone-chat">
          <Bone w={190} h={52} r={27} />
          <Bone h={58} r={28} className="bone-end" />
        </div>
      </div>
    ),
    you: (
      <div className="you">
        <Sky facts={false} />
        <div className="you-board">
          <Slate />
          <Slate />
          <Slate rows={4} />
        </div>
      </div>
    ),
  }[view];
  return (
    <div className="skeleton" role="status" aria-label="Loading your vault">
      <div aria-hidden>{body}</div>
    </div>
  );
}
