import { supabase } from "./supabase";

type AnalyticsMetadata = Record<string, string | number | boolean | null>;

const VISITOR_KEY = "crown_site_visitor_id";

function getVisitorId(): string {
  try {
    let value = sessionStorage.getItem(VISITOR_KEY) ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(value)) {
      value = crypto.randomUUID();
      sessionStorage.setItem(VISITOR_KEY, value);
    }
    return value;
  } catch {
    return crypto.randomUUID();
  }
}

function safePagePath(): string {
  return `${window.location.pathname}${window.location.hash}`.slice(0, 300);
}

function getElementLabel(element: Element): string {
  const explicit = element.getAttribute("aria-label") || element.getAttribute("title");
  if (explicit) return explicit.trim().replace(/\s+/g, " ").slice(0, 140);
  const text = (element instanceof HTMLInputElement && element.type !== "button" && element.type !== "submit")
    ? (element.getAttribute("placeholder") || element.getAttribute("name") || element.id)
    : (element.textContent || "");
  return text.trim().replace(/\s+/g, " ").slice(0, 140) || element.tagName.toLowerCase();
}

export function trackSiteEvent(
  eventType: string,
  elementLabel = "",
  metadata: AnalyticsMetadata = {},
): void {
  if (!supabase || typeof window === "undefined") return;
  const payload = {
    visitor_id: getVisitorId(),
    event_type: eventType,
    element_label: elementLabel.slice(0, 140),
    page_path: safePagePath(),
    referrer: (() => {
      try {
        if (!document.referrer) return "";
        const ref = new URL(document.referrer);
        return `${ref.origin}${ref.pathname}`.slice(0, 500);
      } catch { return ""; }
    })(),
    metadata: {
      ...metadata,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      language: navigator.language || "",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    },
  };
  void supabase.functions.invoke("site-analytics", { body: payload })
    .then(({ error }) => {
      if (error) console.warn("CROWN site analytics event was not delivered", error.message);
    });
}

export function installSiteTracking(): () => void {
  const onClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const element = target?.closest("button,a,input,select,textarea,label,[role='button'],[role='link']");
    if (!element) return;
    trackSiteEvent("click", getElementLabel(element), {
      target_tag: element.tagName.toLowerCase(),
      target_id: element.id || "",
      target_class: typeof element.className === "string" ? element.className.slice(0, 120) : "",
      input_type: element instanceof HTMLInputElement ? element.type : "",
    });
  };

  const onChange = (event: Event) => {
    const element = event.target;
    if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) return;
    trackSiteEvent("field_change", getElementLabel(element), {
      target_tag: element.tagName.toLowerCase(),
      target_id: element.id || "",
      input_type: element instanceof HTMLInputElement ? element.type : element.tagName.toLowerCase(),
    });
  };

  const onSubmit = (event: Event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    trackSiteEvent("form_submit", form.getAttribute("aria-label") || form.id || form.className || "Форма", {
      target_id: form.id || "",
      target_class: String(form.className || "").slice(0, 120),
    });
  };

  const onHashChange = () => trackSiteEvent("navigation", window.location.hash || "Главная");
  const onPageHide = () => trackSiteEvent("page_exit", "Покидание страницы");

  trackSiteEvent("page_view", "Открытие сайта", {
    screen: `${window.screen.width}x${window.screen.height}`,
  });

  document.addEventListener("click", onClick, true);
  document.addEventListener("change", onChange, true);
  document.addEventListener("submit", onSubmit, true);
  window.addEventListener("hashchange", onHashChange);
  window.addEventListener("pagehide", onPageHide);

  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("submit", onSubmit, true);
    window.removeEventListener("hashchange", onHashChange);
    window.removeEventListener("pagehide", onPageHide);
  };
}
