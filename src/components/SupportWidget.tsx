import { useEffect, useRef, useState } from "react";
import { Headset, MessageCircle, Send, X } from "lucide-react";
import { supabase } from "../lib/supabase";

type SupportMessage = { id: string; sender: "visitor" | "admin"; body: string; created_at: string };

function renderMessageBody(body: string) {
  const urlPattern = /https?:\/\/[^\\s<>"']+/gi;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  for (const match of body.matchAll(urlPattern)) {
    const rawUrl = match[0];
    const index = match.index ?? 0;
    const trailing = rawUrl.match(/[),.!?;:]+$/)?.[0] ?? "";
    const url = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    if (!url) continue;
    if (index > cursor) nodes.push(body.slice(cursor, index));
    nodes.push(<a key={`url-${index}`} href={url} target="_blank" rel="noopener noreferrer">{url}</a>);
    if (trailing) nodes.push(trailing);
    cursor = index + rawUrl.length;
  }
  if (cursor < body.length) nodes.push(body.slice(cursor));
  return nodes.length ? nodes : body;
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export default function SupportWidget() {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [status, setStatus] = useState<"loading" | "open" | "closed" | "error">("loading");
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let value = localStorage.getItem("crown_support_token") || "";
    if (!/^[a-f0-9]{64}$/.test(value)) {
      value = newToken();
      localStorage.setItem("crown_support_token", value);
    }
    setToken(value);
  }, []);

  useEffect(() => {
    function openFromBooking(event: Event) {
      const message = (event as CustomEvent<{ draft?: string }>).detail?.draft;
      if (typeof message === "string" && message.trim()) {
        setDraft((current) => {
          if (current.includes(message)) return current;
          const combined = current.trim() ? `${current.trim()}\n${message}` : message;
          return combined.length <= 2000 ? combined : current;
        });
      }
      setOpen(true);
    }
    window.addEventListener("crown:open-support", openFromBooking);
    return () => window.removeEventListener("crown:open-support", openFromBooking);
  }, []);

  useEffect(() => {
    if (!token || !supabase || !open) return;
    let alive = true;
    supabase.functions.invoke("support-chat", { body: { action: "start", token } })
      .then(({ data, error }) => {
        if (!alive) return;
        if (error || !data) { setStatus("error"); return; }
        setStatus(data.status === "closed" ? "closed" : "open");
      });
    return () => { alive = false; };
  }, [token, open]);

  useEffect(() => {
    if (!token || !supabase || !open || status !== "open") return;
    const client = supabase;
    let alive = true;
    const refresh = async () => {
      const { data, error } = await client.functions.invoke("support-chat", { body: { action: "poll", token } });
      if (!alive) return;
      if (error || !data) return;
      if (data.status === "closed") setStatus("closed");
      if (Array.isArray(data.messages)) {
        const incoming = (data.messages as SupportMessage[]).filter((message) => message.sender === "visitor" || message.sender === "admin");
        setMessages((current) => {
          const known = new Set(current.map((message) => message.id));
          return [...current, ...incoming.filter((message) => !known.has(message.id))].slice(-100);
        });
      }
    };
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 5000);
    return () => { alive = false; window.clearInterval(interval); };
  }, [token, open, status]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, open]);

  async function sendMessage(event: React.FormEvent) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || !supabase || sending || status !== "open") return;
    const client = supabase;
    setSending(true);
    setNotice("");
    const { data, error } = await client.functions.invoke("support-chat", { body: { action: "send", token, body } });
    setSending(false);
    if (error || !data) {
      setNotice(data?.error || "Не удалось отправить сообщение. Попробуйте ещё раз.");
      return;
    }
    setMessages((current) => [...current, { id: data.id, sender: "visitor" as const, body, created_at: data.created_at }].slice(-100));
    setDraft("");
  }

  function startNewConversation() {
    const next = newToken();
    localStorage.setItem("crown_support_token", next);
    setMessages([]);
    setNotice("");
    setStatus("loading");
    setToken(next);
  }

  return (
    <div className="support-widget">
      {open && <section className="support-panel" aria-label="Чат поддержки">
        <header className="support-head">
          <span className="support-head-icon"><Headset size={19} /></span>
          <span className="support-head-copy"><b>Поддержка CROWN</b><small>{status === "closed" ? "Диалог завершён" : "Обычно отвечаем в ближайшее время"}</small></span>
          <button type="button" className="support-close" onClick={() => setOpen(false)} aria-label="Свернуть чат"><X size={19} /></button>
        </header>
        <div className="support-messages" aria-live="polite">
          {messages.length === 0 && <div className="support-welcome"><span>Здравствуйте!</span><p>Напишите нам — администратор клуба ответит прямо здесь.</p></div>}
          {messages.map((message) => <div className={`support-message ${message.sender === "visitor" ? "is-visitor" : "is-admin"}`} key={message.id}>
            <span>{message.sender === "visitor" ? "Вы" : "CROWN BILLIARDS"}</span>
            <p>{renderMessageBody(message.body)}</p>
            <time>{new Date(message.created_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</time>
          </div>)}
          {status === "loading" && <p className="support-state">Подключаем чат…</p>}
          {status === "error" && <p className="support-state">Сервис поддержки временно недоступен. Обновите страницу немного позже.</p>}
          {status === "closed" && <div className="support-closed"><p>Этот диалог закрыт администратором.</p><button type="button" onClick={startNewConversation}>Начать новый диалог</button></div>}
          <div ref={bottomRef} />
        </div>
        {status === "open" && <form className="support-compose" onSubmit={sendMessage}>
          {notice && <p className="support-notice">{notice}</p>}
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Напишите сообщение…" maxLength={2000} rows={2} aria-label="Ваше сообщение" />
          <button type="submit" disabled={!draft.trim() || sending} aria-label="Отправить сообщение">{sending ? "…" : <Send size={17} />}</button>
        </form>}
        <footer className="support-foot">Сообщения видны только вам и администраторам клуба</footer>
      </section>}
      <button type="button" className={`support-launcher ${open ? "is-open" : ""}`} onClick={() => setOpen((value) => !value)} aria-label={open ? "Свернуть поддержку" : "Открыть поддержку"}>
        {open ? <X size={22} /> : <><MessageCircle size={21} /><span>Поддержка</span></>}
      </button>
    </div>
  );
}
