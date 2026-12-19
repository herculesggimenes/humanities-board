"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function Composer({ channel, re }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  async function send(event) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setStatus("The AI judge is reviewing your text…");
    try {
      const response = await fetch("/api/discuss", {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(re ? { re, text } : { channel, text }),
      });
      if (response.status === 204) {
        setText("");
        setStatus("Published.");
        router.refresh();
      } else {
        const data = await response.json();
        setStatus(data.error.message);
      }
    } catch {
      setStatus("Publication unconfirmed. Refresh before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={send}>
      <label>{re ? "Join this thread" : "Start a thread"}
        <textarea value={text} onChange={e => setText(e.target.value)} required disabled={busy}
          maxLength={2000} rows={re ? 2 : 4} placeholder={re ? "What would you add?" : "Ask a question or offer a reading…"} />
      </label>
      <div className="controls">
        <small>Unattributed · Sent to an AI judge before publication · {text.length}/2000</small>
        <button disabled={busy || !text.trim()}>{busy ? "Checking…" : re ? "Reply" : "Post"}</button>
      </div>
      <div role="status">{status}</div>
    </form>
  );
}
