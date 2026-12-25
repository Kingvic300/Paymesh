import { type CSSProperties, useMemo, useRef, useState } from "react";

import type { SessionView } from "../chain";
import { ActivityList } from "../components/Activity";
import { Brand, type BrandName, brandOf } from "../components/Brand";
import { Icon } from "../components/icons";
import { RowsSkeleton } from "../components/Skeleton";
import { Meter, PageHeader } from "../components/ui";
import type { AppData } from "../context";
import { formatUnits, NO_EXPIRY } from "../format";
import { type FeedEntry, useActivityFeed, useSignedData } from "../hooks";
import { Purl } from "../landing/Art";
import { gsap, MOTION_OK, useGSAP } from "../motion";
import { listRelayerSessions } from "../relayer";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type Day = { spent: number; settled: number; entries: FeedEntry[]; ends: SessionView[] };
const EMPTY: Day = { spent: 0, settled: 0, entries: [], ends: [] };

const keyOf = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
const addMonths = (month: Date, by: number) => new Date(month.getFullYear(), month.getMonth() + by, 1);
const longDate = (date: Date) => date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

export function Activity({ app }: { app: AppData }) {
  const { mint, identity, sessions, go } = app;
  const { entries } = useActivityFeed(sessions, 200);
  const settled = useSignedData(app, "history", () => listRelayerSessions(identity));
  const today = new Date();
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [picked, setPicked] = useState<Date | null>(null);
  const calendar = useRef<HTMLDivElement>(null);

  // Open sessions count request by request; settled ones count once, on the day they settled.
  const ending = useMemo(() => sessions.filter((session) => session.data.expiresAt !== NO_EXPIRY), [sessions]);
  const days = useMemo(() => {
    const map = new Map<string, Day>();
    const at = (secs: number) => {
      const key = keyOf(new Date(secs * 1000));
      const day = map.get(key) ?? { spent: 0, settled: 0, entries: [], ends: [] };
      map.set(key, day);
      return day;
    };
    for (const entry of entries ?? []) {
      const day = at(entry.created_at);
      day.spent += entry.charge;
      day.entries.push(entry);
    }
    for (const entry of settled.data?.data ?? []) {
      if (entry.settled_at === null || !entry.settle_signature) continue;
      const day = at(entry.settled_at);
      day.spent += entry.pending;
      day.settled += entry.pending;
    }
    for (const session of ending) at(Number(session.data.expiresAt)).ends.push(session);
    return map;
  }, [entries, settled.data, ending]);

  const money = (units: number, digits = 2) => {
    const text = formatUnits(BigInt(units), mint.decimals, digits);
    return units > 0 && Number(text) === 0 ? "<0.01" : text;
  };

  const lead = (month.getDay() + 6) % 7;
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, index) => new Date(month.getFullYear(), month.getMonth(), index - lead + 1));
  const inMonth = cells.filter((date) => date.getMonth() === month.getMonth());
  const monthDays = inMonth.map((date) => ({ date, day: days.get(keyOf(date)) ?? EMPTY }));
  const spentDays = monthDays.filter(({ day }) => day.spent > 0);
  const total = spentDays.reduce((sum, { day }) => sum + day.spent, 0);
  const busiest = spentDays.reduce<(typeof spentDays)[number] | null>((best, item) => (best && best.day.spent >= item.day.spent ? best : item), null);
  const peak = busiest?.day.spent ?? 0;

  const thisMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const isThisMonth = month.getTime() === thisMonth.getTime();
  // The future opens up only as far as a session that ends there.
  const canGoOn = month < thisMonth || ending.some((session) => Number(session.data.expiresAt) * 1000 >= addMonths(month, 1).getTime());

  const show = (next: Date) => {
    setPicked(null);
    setMonth(next);
  };

  useGSAP(
    () => {
      gsap.matchMedia().add(MOTION_OK, () => {
        gsap.from(".date", { autoAlpha: 0, duration: 0.3, stagger: { grid: "auto", amount: 0.3, from: "start" }, clearProps: "all" });
        gsap.from(".date-fill", { scaleY: 0, transformOrigin: "50% 100%", duration: 0.9, delay: 0.25, stagger: 0.03, clearProps: "transform" });
        gsap.from(".date-face", { y: 26, autoAlpha: 0, duration: 0.6, delay: 0.5, ease: "back.out(2)", clearProps: "all" });
      });
    },
    { scope: calendar, dependencies: [month.getTime(), total > 0], revertOnUpdate: true },
  );

  // The side panel tells the story of the picked day, or of the whole month.
  const focus: Day = picked
    ? (days.get(keyOf(picked)) ?? EMPTY)
    : monthDays.reduce<Day>(
        (sum, { day }) => ({
          spent: sum.spent + day.spent,
          settled: sum.settled + day.settled,
          entries: [...sum.entries, ...day.entries],
          ends: [...sum.ends, ...day.ends],
        }),
        EMPTY,
      );
  const byModel = new Map<string, number>();
  for (const entry of focus.entries) byModel.set(entry.model, (byModel.get(entry.model) ?? 0) + entry.charge);
  const models = [...byModel].sort((a, b) => b[1] - a[1]);
  const newest = [...focus.entries].sort((a, b) => b.created_at - a.created_at);
  const monthName = month.toLocaleDateString("en-US", { month: "long" });

  return (
    <div className="log">
      <PageHeader title="Activity" subtitle="What your tools spent, day by day, and when each session ends." />

      <section className="month">
        <div className="month-head">
          <h2>
            {monthName} <span>{month.getFullYear()}</span>
          </h2>
          <div className="month-nav">
            {isThisMonth ? null : (
              <button className="small" onClick={() => show(thisMonth)}>
                Today
              </button>
            )}
            <button className="round" onClick={() => show(addMonths(month, -1))} aria-label="Previous month">
              <Icon name="back" />
            </button>
            <button className="round" onClick={() => show(addMonths(month, 1))} disabled={!canGoOn} aria-label="Next month">
              <Icon name="next" />
            </button>
          </div>
        </div>

        <dl className="facts">
          <div className="main">
            <dt>Spent</dt>
            <dd>
              {money(total)} <small>{mint.label}</small>
            </dd>
          </div>
          <div>
            <dt>Requests</dt>
            <dd>{monthDays.reduce((sum, { day }) => sum + day.entries.length, 0).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Days used</dt>
            <dd>
              {spentDays.length} <small>of {length}</small>
            </dd>
          </div>
          <div>
            <dt>Biggest day</dt>
            <dd>{busiest ? busiest.date.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "None yet"}</dd>
          </div>
        </dl>

        <div className="calendar" ref={calendar}>
          {WEEKDAYS.map((name) => (
            <span key={name} className="weekday">
              {name}
            </span>
          ))}
          {cells.map((date) => {
            const key = keyOf(date);
            if (date.getMonth() !== month.getMonth()) {
              return (
                <span key={key} className="date-out" aria-hidden>
                  {date.getDate()}
                </span>
              );
            }
            const day = days.get(key) ?? EMPTY;
            const isToday = key === keyOf(today);
            const later = date > today;
            const chosen = picked !== null && keyOf(picked) === key;
            const brands = [...new Set(day.entries.map((entry) => brandOf(entry.model)))].filter((brand): brand is BrandName => brand !== null);
            const names = day.ends.map((session) => `#${session.data.sessionId}`).join(", ");
            return (
              <button
                key={key}
                className={["date", isToday && "today", later && "later", chosen && "picked"].filter(Boolean).join(" ")}
                disabled={later && day.ends.length === 0}
                aria-pressed={chosen}
                aria-current={isToday ? "date" : undefined}
                aria-label={[longDate(date), day.spent ? `${money(day.spent)} ${mint.label} spent` : later ? "" : "nothing spent", names ? `session ${names} ends` : ""].filter(Boolean).join(", ")}
                onClick={() => setPicked(chosen ? null : date)}
              >
                {day.spent ? <span className="date-fill" style={{ "--level": `${22 + (day.spent / peak) * 78}%` } as CSSProperties} /> : null}
                {isToday ? <Purl mood="happy" className="date-face" /> : null}
                <span className="date-number">{date.getDate()}</span>
                {names ? (
                  <span className="date-end">
                    <Icon name="clock" size={13} /> <span>{names} ends</span>
                  </span>
                ) : null}
                {day.spent ? (
                  <span className="date-foot">
                    <b>{money(day.spent)}</b>
                    <span className="date-brands">
                      {brands.slice(0, 2).map((brand) => (
                        <Brand key={brand} name={brand} size={16} />
                      ))}
                    </span>
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <p className="month-key">
          <span>
            <i className="key-fill" /> The fuller the day, the more it cost
          </span>
          <span>
            <Icon name="clock" size={14} /> A session ends
          </span>
        </p>
      </section>

      <aside className="slate day" aria-live="polite">
        <div className="section-head">
          <h2>{picked ? longDate(picked) : `All of ${monthName}`}</h2>
          {picked ? (
            <button className="small" onClick={() => setPicked(null)}>
              Whole month
            </button>
          ) : null}
        </div>
        <p className="day-total">
          {money(focus.spent, 4)} <small>{mint.label}</small>
        </p>

        {models.length > 0 ? (
          <ul className="day-models">
            {models.map(([model, charge]) => {
              const brand = brandOf(model);
              return (
                <li key={model}>
                  <span className="day-logo">{brand ? <Brand name={brand} size={20} /> : <Icon name="chat" />}</span>
                  <div>
                    <p>
                      <strong>{model}</strong> <span>{money(charge, 4)}</span>
                    </p>
                    <Meter used={charge} total={focus.spent} />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
        {focus.settled > 0 ? (
          <p className="day-line">
            <Icon name="check" /> <span>Settled sessions</span> <b>{money(focus.settled, 4)}</b>
          </p>
        ) : null}
        {focus.ends.map((session) => {
          const time = new Date(Number(session.data.expiresAt) * 1000);
          return (
            <p key={session.address} className="day-line">
              <Icon name="clock" />
              <span>
                Session #{String(session.data.sessionId)} {time < today ? "ended" : "ends"}{" "}
                {time.toLocaleString("en-US", { ...(picked ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" })}
              </span>
              <button className="link" onClick={() => go("sessions")}>
                Open
              </button>
            </p>
          );
        })}
        {!settled.data && !settled.silent ? (
          <div className="day-line">
            <Icon name="shield" />
            <span>Settled sessions are missing. Sign a message to add them.</span>
            <button className="small" disabled={settled.loading} onClick={settled.load}>
              {settled.loading ? "Loading…" : "Add"}
            </button>
          </div>
        ) : null}

        {entries === null ? (
          <RowsSkeleton boxed rows={5} label="Loading requests" />
        ) : newest.length > 0 ? (
          <div className="day-list">
            <ActivityList entries={newest} mint={mint} showSession />
          </div>
        ) : (
          <div className="quiet-state">
            <Purl mood="happy" className="quiet-face" />
            <strong>No requests {picked ? "this day" : "this month"}</strong>
            <p className="muted small">Requests made with keys from this browser fill the calendar as they happen.</p>
            <button className="primary small" onClick={() => go(sessions.length > 0 ? "playground" : "sessions")}>
              {sessions.length > 0 ? "Send one from the chat" : "Open a session"}
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}
