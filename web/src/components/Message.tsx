import { type ReactNode, useEffect, useRef, useState } from "react";

import type { ChatMessage } from "../chats";
import type { TextFile } from "../files";
import { savePicture, usePicture } from "../pictures";
import { copyReply } from "../documents";
import { Brand, brandOf } from "./Brand";
import { Icon, type IconName } from "./icons";
import { Markdown } from "./Markdown";

export function Action({ icon, label, onClick, disabled, pressed }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <button type="button" className="chat-act" data-tip={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <Icon name={icon} size={16} />
    </button>
  );
}

function CopyAction({ copy }: { copy: () => Promise<void> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return <Action icon={copied ? "check" : "copy"} label={copied ? "Copied" : "Copy"} onClick={() => void copy().then(() => setCopied(true))} />;
}

export function FileChips({ files, onRemove }: { files: TextFile[]; onRemove?: (at: number) => void }) {
  return (
    <ul className="chat-files">
      {files.map((file, index) => (
        <li key={index}>
          <Icon name="file" size={18} />
          <span>{file.name}</span>
          {file.cut ? <small>{file.text ? "first part" : "text not kept"}</small> : null}
          {onRemove ? (
            <button type="button" className="chat-act" aria-label={`Remove ${file.name}`} onClick={() => onRemove(index)}>
              <Icon name="close" size={14} />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Picture({ id }: { id: string }) {
  const url = usePicture(id);
  if (url === null) return <p className="chat-picture gone">This picture is no longer in this browser.</p>;
  return (
    <figure className="chat-picture">
      {url ? <img src={url} alt="" /> : <span className="spinner" />}
      {url ? <Action icon="download" label="Save picture" onClick={() => void savePicture(url, "paymesh-picture")} /> : null}
    </figure>
  );
}

function Pictures({ ids }: { ids?: string[] }) {
  if (!ids?.length) return null;
  return <div className="chat-pictures">{ids.map((id) => <Picture key={id} id={id} />)}</div>;
}

/** Grows with its text up to the limit set in CSS. */
export function useAutoGrow(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [value]);
  return ref;
}

function Editor({ text, last, onSave, onCancel }: { text: string; last: boolean; onSave: (text: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(text);
  const box = useAutoGrow(value);
  useEffect(() => {
    box.current?.focus();
    box.current?.setSelectionRange(text.length, text.length);
  }, []);
  const ready = value.trim() !== "";
  return (
    <form
      className="chat-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSave(value);
      }}
    >
      <textarea
        ref={box}
        rows={1}
        aria-label="Edit your message"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (ready) onSave(value);
          }
        }}
      />
      <div>
        <span>{last ? "The reply is written again." : "Everything after this message is replaced."}</span>
        <button type="button" className="ghost small" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary small" disabled={!ready}>
          Send
        </button>
      </div>
    </form>
  );
}

export type MessageActions = {
  busy: boolean;
  /** Model the next reply comes from. */
  model: string;
  reading: boolean;
  onRead: (() => void) | null;
  onRetry: () => void;
  onBranch: () => void;
  onEdit: (text: string) => void;
  onVersion: (at: number) => void;
  onContinue: (() => void) | null;
  onCode: (at: number, code: string) => void;
};

export function Message({ message, typing, last, editing, setEditing, cost, actions }: {
  message: ChatMessage;
  /** This reply is still being written. */
  typing: boolean;
  /** Nothing but its own reply follows. */
  last: boolean;
  editing: boolean;
  setEditing: (on: boolean) => void;
  cost: ReactNode;
  actions: MessageActions;
}) {
  const { busy } = actions;
  if (message.role === "user") {
    if (editing)
      return (
        <div className="message user">
          <Editor text={message.content} last={last} onCancel={() => setEditing(false)} onSave={actions.onEdit} />
        </div>
      );
    return (
      <div className="message user">
        <div className="bubble">
          <Pictures ids={message.pictures} />
          {message.files?.length ? <FileChips files={message.files} /> : null}
          {message.content ? <div className="bubble-text">{message.content}</div> : null}
          <div className="chat-acts">
            <CopyAction copy={() => navigator.clipboard.writeText(message.content)} />
            <Action icon="edit" label="Edit" disabled={busy} onClick={() => setEditing(true)} />
          </div>
        </div>
      </div>
    );
  }
  const brand = brandOf(message.model ?? "");
  const count = message.versions?.length ?? 0;
  const at = message.version ?? 0;
  return (
    <div className="message assistant">
      <span className="avatar">{brand ? <Brand name={brand} size={20} /> : <Icon name="spark" />}</span>
      <div className="bubble">
        <Pictures ids={message.pictures} />
        {message.content || typing ? <div className="bubble-text">{message.content ? <Markdown text={message.content} onCode={busy ? undefined : actions.onCode} /> : <span className="typing" />}</div> : null}
        {typing ? null : (
          <>
            {actions.onContinue ? (
              <button type="button" className="chat-continue" disabled={busy} onClick={actions.onContinue}>
                Reached the length limit. Continue <Icon name="arrow" size={15} />
              </button>
            ) : null}
            <div className="chat-acts">
              {count > 1 ? (
                <span className="chat-versions">
                  <Action icon="back" label="Previous version" disabled={busy || at === 0} onClick={() => actions.onVersion(at - 1)} />
                  {at + 1}/{count}
                  <Action icon="next" label="Next version" disabled={busy || at === count - 1} onClick={() => actions.onVersion(at + 1)} />
                </span>
              ) : null}
              {message.content ? <CopyAction copy={() => copyReply(message.content)} /> : null}
              {actions.onRead && message.content ? <Action icon={actions.reading ? "stop" : "speaker"} label={actions.reading ? "Stop reading" : "Read aloud"} pressed={actions.reading} onClick={actions.onRead} /> : null}
              <Action icon="refresh" label={`Try again with ${actions.model}`} disabled={busy} onClick={actions.onRetry} />
              <Action icon="branch" label="Branch in a new chat" disabled={busy} onClick={actions.onBranch} />
              <span className="bubble-meta">{cost}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
