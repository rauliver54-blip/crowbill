import { supabase } from "./supabase";

type AnalyticsMetadata = Record<string, string | number | boolean | null>;

const VISITOR_KEY = "crown_site_visitor_id";
let memoryVisitorId = "";

function createVisitorId(): string {
  try {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
      return cryptoApi.randomUUID();
    }
    if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // Fall through to a non-cryptographic identifier. Analytics must never break the site.
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    return (char === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function getVisitorId(): string {
  if (memoryVisitorId) return memoryVisitorId;
  try {
    const stored = window.sessionStorage.getItem(VISITOR_KEY) ?? "";
    if (/^[0-9a-f-]{36}$/i.test(stored)) {
      memoryVisitorId = stored;
      return stored;
    }
  } catch {
    // Private browsing and restrictive storage settings are supported.
  }
  memoryVisitorId = createVisitorId();
  try {
    window.sessionStorage.setItem(VISITOR_KEY, memoryVisitorId);
  } catch {
    // Keep the in-memory ID for this page only.
  }
  return memoryVisitorId;
}

function safePagePath(): string {
  try {
    return `${window.location.pathname}${window.location.hash}`.slice(0, 300);
  } catch {
    return "/";
  }
}

function getElementLabel(element: Element): string {
  try {
    const explicit = element.getAttribute("aria-label") || element.getAttribute("title");
    if (explicit) return explicit.trim().replace(/\s+/g, " ").slice(0, 140);
    const text = element instanceof HTMLInputElement && element.type !== "button" && element.type !== "submit"
      ? (element.getAttribute("placeholder") || element.getAttribute("name") || element.id)
      : (element.textContent || "");
    return text.trim().replace(/\\s+/g, " ").slice(0, 140) || element.tagName.toLowerCase();
  } catch {
    return "Элемент страницы";
  }
}

function safeReferrer(): string {
  try {
    if (!document.referrer) return "";
    const ref = new URL(document.referrer);
    return `${ref.origin}${ref.pathname}`.slice(0, 500);
  } catch {
    return "";
  }
}

/**
 * Best-effort analytics. Every failure is isolated so tracking can never interrupt
 * rendering, navigation, booking, or payment flows.
 */
export function trackSiteEvent(
  eventType: string,
  elementLabel = "",
  metadata: AnalyticsMetadata = {},
): Promise<void> {
  try {
    if (!supabase || typeof window === "undefined") return Promise.resolve();

    const payload = {
      visitor_id: getVisitorId(),
      event_type: eventType,
      element_label: String(elementLabel).slice(0, 140),
      page_path: safePagePath(),
      referrer: safeReferrer(),
      metadata: {
        ...metadata,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        language: typeof navigator !== "undefined" ? navigator.language || "" : "",
        timezone: (() => {
          try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; }
          catch { return ""; }
        })(),
      },
    };

    return supabase.functions.invoke("site-analytics", { body: payload })
      .then(({ error }) => {
        if (error) console.warn("CROWN site analytics event was not delivered", error.message);
      })
      .catch((error: unknown) => {
        console.warn("CROWN site analytics request failed", error);
      });
  } catch (error) {
    console.warn("CROWN site analytics was safely skipped", error);
    return Promise.resolve();
  }
}

export function installSiteTracking(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};

  const safelyTrack = (eventType: string, label = "", metadata: AnalyticsMetadata = {}) => {
    try { trackSiteEvent(eventType, label, metadata); }
    catch (error) { console.warn("CROWN site analytics listener failed", error); }
  };

  const onClick = (event: MouseEvent) => {
    try {
      const target = event.target instanceof Element ? event.target : null;
      const element = target?.closest("button,a,input,select,textarea,label,[role='button'],[role='link']");
      if (!element) return;
      safelyTrack("click", getElementLabel(element), {
        target_tag: element.tagName.toLowerCase(),
        target_id: element.id || "",
        target_class: typeof element.className === "string" ? element.className.slice(0, 120) : "",
        input_type: element instanceof HTMLInputElement ? element.type : "",
      });
    } catch (error) {
      console.warn("CROWN click tracking skipped", error);
    }
  };

  const onChange = (event: Event) => {
    try {
      const element = event.target;
      if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) return;
      // Deliberately never collect the entered or selected field value.
      safelyTrack("field_change", getElementLabel(element), {
        target_tag: element.tagName.toLowerCase(),
        target_id: element.id || "",
        input_type: element instanceof HTMLInputElement ? element.type : element.tagName.toLowerCase(),
      });
    } catch (error) {
      console.warn("CROWN field tracking skipped", error);
    }
  };

  const onSubmit = (event: Event) => {
    try {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      safelyTrack("form_submit", form.getAttribute("aria-label") || form.id || "Форма", {
        target_id: form.id || "",
        target_class: String(form.className || "").slice(0, 120),
      });
    } catch (error) {
      console.warn("CROWN form tracking skipped", error);
    }
  };

  const onHashChange = () => safelyTrack("navigation", window.location.hash || "Главная");
  const onPageHide = () => safelyTrack("page_exit", "Покидание страницы");

  safelyTrack("page_view", "Открытие сайта", {
    screen: `${window.screen?.width ?? 0}x${window.screen?.height ?? 0}`,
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
