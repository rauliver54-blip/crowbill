import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CalendarDays, Check, Clock3, Crown, Users } from "lucide-react";
import { supabase } from "../lib/supabase";
import { trackSiteEvent } from "../lib/siteAnalytics";
import "./BookingForm.css";

type Room = { id: string; name: string; capacity: number; hourly_rate: number; description: string };
type Service = { id: string; name: string; price: number; unit: string };
type PaymentMethod = { id: string; title: string; instructions: string; payment_url: string | null; requisites: string | null };
type Booking = { booking_code: string; total_amount: number; deposit_amount: number; hold_expires_at: string };

const PROPERTY_DEPOSIT = 2000;
const DEPOSIT_RATE = 0.70;
// Temporary site-only routing; restore to false to re-enable the previous B PAY threshold.
const SUPPORT_PAYMENT_ONLY = true;

const durations = [60, 90, 120, 150, 180, 240, 300, 360];

export default function BookingForm({ initialRoomId = "" }: { initialRoomId?: string }) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [lowAmountPaymentUrl, setLowAmountPaymentUrl] = useState("");
  const [step, setStep] = useState(1);
  const [roomId, setRoomId] = useState("");
  const [date, setDate] = useState("");
  const [availableSlots, setAvailableSlots] = useState<{ starts_at: string; local_time: string }[]>([]);
  const [selectedStartAt, setSelectedStartAt] = useState("");
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [duration, setDuration] = useState(60);
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [booking, setBooking] = useState<Booking | null>(null);
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState("");
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [bpaySubmitting, setBpaySubmitting] = useState(false);
  const [paymentSubmitted, setPaymentSubmitted] = useState(false);
  const wizardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    Promise.all([
      supabase.from("rooms").select("id,name,capacity,hourly_rate,description").eq("is_active", true).order("sort_order"),
      supabase.from("services").select("id,name,price,unit").eq("is_active", true).order("sort_order"),
      supabase.from("payment_methods").select("id,title,instructions,payment_url,requisites").eq("is_active", true).order("sort_order"),
      supabase.from("site_content").select("value").eq("key", "low_amount_payment_url").maybeSingle(),
    ]).then(([roomResult, serviceResult, methodResult, paymentUrlResult]) => {
      if (!alive) return;
      if (roomResult.error) setError("Не удалось загрузить список залов.");
      else {
        setRooms(roomResult.data ?? []);
        setRoomId(initialRoomId && roomResult.data?.some((room) => room.id === initialRoomId) ? initialRoomId : roomResult.data?.[0]?.id ?? "");
      }
      if (serviceResult.error || methodResult.error) setError("Не удалось загрузить дополнительные данные.");
      setServices(serviceResult.data ?? []);
      setMethods(methodResult.data ?? []);
      const configuredUrl = paymentUrlResult.data?.value?.text;
      setLowAmountPaymentUrl(typeof configuredUrl === "string" && configuredUrl.startsWith("https://") ? configuredUrl : "");
    });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (initialRoomId && rooms.some((room) => room.id === initialRoomId)) {
      setRoomId(initialRoomId);
      setStep(1);
    }
  }, [initialRoomId, rooms]);

  useEffect(() => {
    if (!supabase || !roomId || !date) {
      setAvailableSlots([]);
      setSelectedStartAt("");
      return;
    }
    let alive = true;
    setAvailabilityLoading(true);
    setError("");
    setAvailableSlots([]);
    setSelectedStartAt("");
    const availabilityUrl = new URL("/functions/v1/availability", String(import.meta.env.VITE_SUPABASE_URL ?? "")).toString();
    const availabilityKey = String(import.meta.env.VITE_SUPABASE_ANON_KEY ?? "");
    fetch(availabilityUrl, {
      method: "POST",
      mode: "cors",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "apikey": availabilityKey,
        "Authorization": `Bearer ${availabilityKey}`,
      },
      body: JSON.stringify({ room_id: roomId, local_date: date, duration_minutes: duration }),
    }).then(async (response) => {
      let responseData: any = {};
      try { responseData = await response.json(); } catch { responseData = {}; }
      return {
        data: responseData,
        error: response.ok ? null : {
          name: "AvailabilityHttpError",
          message: responseData?.error ?? `HTTP ${response.status} ${response.statusText}`,
          context: new Response(JSON.stringify(responseData), {
            status: response.status,
            statusText: response.statusText,
            headers: { "Content-Type": "application/json" },
          }),
        },
      };
    }).then(async ({ data, error: invokeError }) => {
      if (!alive) return;
      if (invokeError || data?.error) {
        const context = (invokeError as any)?.context;
        let responseBody = "";
        let responseStatus = "";
        if (context instanceof Response) {
          responseStatus = `HTTP ${context.status} ${context.statusText}`.trim();
          try {
            const raw = await context.clone().text();
            try { responseBody = JSON.stringify(JSON.parse(raw), null, 2); }
            catch { responseBody = raw; }
          } catch (readError) {
            responseBody = readError instanceof Error ? readError.message : String(readError);
          }
        } else if (context && typeof context === "object") {
          responseStatus = context.status ? `HTTP ${context.status} ${context.statusText ?? ""}`.trim() : "";
          try { responseBody = JSON.stringify(context, null, 2); } catch { responseBody = String(context); }
        } else if (typeof context === "string") {
          responseBody = context;
        }

        const diagnostic = [
          "Не удалось загрузить свободное время.",
          "",
          "ТЕХНИЧЕСКИЕ ДЕТАЛИ",
          `Функция: availability`,
          `Адрес функции: ${String(import.meta.env.VITE_SUPABASE_URL ?? "не задан").replace(/\/$/, "")}/functions/v1/availability`,
          `Зал ID: ${roomId}`,
          `Дата: ${date}`,
          `Продолжительность: ${duration} мин.`,
          `Время ошибки: ${new Date().toISOString()}`,
          `Соединение браузера: ${typeof navigator !== "undefined" && navigator.onLine ? "онлайн" : "офлайн"}`,
          `Тип ошибки: ${invokeError?.name ?? "нет данных"}`,
          `Сообщение SDK: ${invokeError?.message ?? data?.error ?? "нет"}`,
          responseStatus ? `Статус ответа: ${responseStatus}` : "",
          responseBody ? `Тело ответа:\n${responseBody}` : "",
          "",
          "Если указано «Load failed» без HTTP-статуса, браузер не получил доступный ответ. Возможные причины: сетевой сбой, CORS или недоступность Edge Function."
        ].filter(Boolean).join("\\n");
        console.error("CROWN availability diagnostic", { invokeError, context, data, roomId, date, duration, responseStatus, responseBody });
        setError(diagnostic);
        setAvailableSlots([]);
        return;
      }
      const slots = Array.isArray(data?.slots) ? data.slots : [];
      setAvailableSlots(slots);
      setSelectedStartAt(slots[0]?.starts_at ?? "");
    }).catch((requestError) => {
      if (!alive) return;
      const diagnostic = [
        "Не удалось выполнить запрос availability.",
        "",
        `Тип ошибки: ${requestError?.name ?? "неизвестно"}`,
        `Сообщение: ${requestError?.message ?? String(requestError)}`,
        `Зал ID: ${roomId}`,
        `Дата: ${date}`,
        `Продолжительность: ${duration} мин.`,
        `Время: ${new Date().toISOString()}`,
        "",
        "Запрос не вернул нормальный ответ. Проверьте сеть, CORS и доступность Supabase Edge Function."
      ].join("\\n");
      console.error("CROWN availability transport failure", requestError);
      setError(diagnostic);
      setAvailableSlots([]);
    }).finally(() => {
      if (alive) setAvailabilityLoading(false);
    });
    return () => { alive = false; };
  }, [roomId, date, duration]);

  const selectedRoom = rooms.find((room) => room.id === roomId);
  const roomCost = useMemo(() => selectedRoom ? Number(selectedRoom.hourly_rate) * duration / 60 : 0, [selectedRoom, duration]);
  const serviceCost = services.filter((service) => selectedServices.includes(service.id)).reduce((sum, service) => sum + Number(service.price), 0);
  const estimate = selectedRoom ? roomCost + serviceCost + (step === 3 ? PROPERTY_DEPOSIT : 0) : 0;
  const upfrontAmount = Math.round(estimate * DEPOSIT_RATE * 100) / 100;
  const remainingAmount = estimate - upfrontAmount;
  const clubDateParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const clubDate = Object.fromEntries(clubDateParts.map((part) => [part.type, part.value]));
  const minDate = `${clubDate.year}-${clubDate.month}-${clubDate.day}`;
  const selectedSlot = availableSlots.find((slot) => slot.starts_at === selectedStartAt);

  function bookingAnalyticsMetadata(bookingStep: string, totalAmount = estimate, depositAmount = upfrontAmount, remaining = remainingAmount) {
    return {
      booking_step: bookingStep,
      room_name: selectedRoom?.name ?? "",
      booking_date: date,
      start_time: selectedSlot?.local_time ?? "",
      duration_minutes: duration,
      services: services.filter((service) => selectedServices.includes(service.id)).map((service) => service.name).join(", "),
      total_amount: totalAmount,
      deposit_amount: depositAmount,
      remaining_amount: remaining,
    };
  }

  useEffect(() => {
    if ((step > 1 && !booking) || booking) requestAnimationFrame(() => wizardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [step, booking]);

  function continueStep() {
    setError("");
    if (step === 1 && !roomId) { setError("Сначала выберите зал."); return; }
    if (step === 2) {
      if (!date) { setError("Выберите дату посещения."); return; }
      if (!selectedStartAt) { setError("Выберите свободное время."); return; }
      const startsAt = new Date(selectedStartAt);
      if (!Number.isFinite(startsAt.getTime()) || startsAt <= new Date()) { setError("Выберите доступное время в будущем."); return; }
    }
    const stepNames: Record<number, string> = {
      1: "Зал выбран",
      2: "Дата и время выбраны",
    };
    void trackSiteEvent("booking_step", stepNames[step] ?? "Продолжение бронирования", bookingAnalyticsMetadata(stepNames[step] ?? "Продолжение бронирования"));
    setStep((current) => Math.min(3, current + 1));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (!supabase) { setError("Подключение Supabase ещё не настроено."); return; }
    if (!roomId || !date || !selectedStartAt || !customerName.trim() || !phone.trim()) {
      setError("Заполните обязательные поля."); return;
    }
    const startsAt = new Date(selectedStartAt);
    if (!Number.isFinite(startsAt.getTime()) || startsAt <= new Date()) {
      setStep(2); setError("Выбранное время уже недоступно. Выберите другое."); return;
    }
    setLoading(true);
    const { data, error: invokeError } = await supabase.functions.invoke("create-booking", {
      body: {
        room_id: roomId,
        starts_at: startsAt.toISOString(),
        duration_minutes: duration,
        customer_name: customerName.trim(),
        customer_phone: phone.trim(),
        customer_note: note.trim(),
        services: selectedServices.map((service_id) => ({ service_id, quantity: 1 })),
      },
    });
    setLoading(false);
    if (invokeError || data?.error) {
      let responseStatus = "";
      let responseBody = "";
      const context = (invokeError as any)?.context;
      if (context instanceof Response) {
        responseStatus = `HTTP ${context.status} ${context.statusText}`.trim();
        try {
          const raw = await context.clone().text();
          try { responseBody = JSON.stringify(JSON.parse(raw), null, 2); }
          catch { responseBody = raw; }
        } catch (readError) {
          responseBody = readError instanceof Error ? readError.message : String(readError);
        }
      } else if (context && typeof context === "object") {
        responseStatus = context.status ? `HTTP ${context.status} ${context.statusText ?? ""}`.trim() : "";
        try { responseBody = JSON.stringify(context, null, 2); } catch { responseBody = String(context); }
      } else if (typeof context === "string") {
        responseBody = context;
      }
      const message = [
        data?.error ?? "Не удалось отправить бронь.",
        "",
        "ТЕХНИЧЕСКИЕ ДЕТАЛИ",
        "Функция: create-booking",
        `Зал ID: ${roomId}`,
        `Дата и время: ${startsAt.toISOString()}`,
        `Продолжительность: ${duration} мин.`,
        `Время ошибки: ${new Date().toISOString()}`,
        `Тип ошибки: ${invokeError?.name ?? "HTTPError"}`,
        `Сообщение: ${invokeError?.message ?? data?.error ?? "нет"}`,
        responseStatus,
        responseBody,
      ].filter(Boolean).join("\\n");
      console.error("CROWN create-booking diagnostic", { invokeError, context, data, roomId, startsAt: startsAt.toISOString(), duration });
      setError(message);
      return;
    }
    setBooking(data);
    if (SUPPORT_PAYMENT_ONLY) openPaymentSupport(data);
    const actualTotal = Number(data.total_amount);
    const actualDeposit = Number(data.deposit_amount);
    await trackSiteEvent("booking_created", "Бронирование создано", bookingAnalyticsMetadata(
      "Бронь создана",
      actualTotal,
      actualDeposit,
      actualTotal - actualDeposit,
    ));
    if (SUPPORT_PAYMENT_ONLY) {
      void trackSiteEvent("payment_started", "Переход к оплате через поддержку", bookingAnalyticsMetadata("Открыт чат поддержки для оплаты", actualTotal, actualDeposit, actualTotal - actualDeposit));
      return;
    }
    if (Number(data.deposit_amount) < 3000) {
      if (lowAmountPaymentUrl) {
        await trackSiteEvent("payment_started", "Переход к оплате", bookingAnalyticsMetadata("Открыта страница оплаты", actualTotal, actualDeposit, actualTotal - actualDeposit));
        window.location.assign(lowAmountPaymentUrl);
        return;
      }
      setError("Ссылка действующего способа оплаты для суммы ниже 3000 ₽ не настроена. Свяжитесь с администратором клуба.");
    }
    setSelectedPaymentMethodId(methods[0]?.id ?? "");
    setPaymentSubmitted(false);
  }

  function openPaymentSupport(current: Booking) {
    const amount = Number(current.deposit_amount).toLocaleString("ru-RU");
    window.dispatchEvent(new CustomEvent("crown:open-support", {
      detail: { draft: `Здравствуйте! Хочу оплатить бронь ${current.booking_code}. К оплате: ${amount} ₽.` },
    }));
  }

  async function startBpayPayment() {
    if (SUPPORT_PAYMENT_ONLY || !supabase || !booking || Number(booking.deposit_amount) < 3000) return;
    setBpaySubmitting(true);
    setError("");
    await trackSiteEvent("payment_started", "Переход к оплате B PAY", bookingAnalyticsMetadata("Запрошена оплата B PAY", Number(booking.total_amount), Number(booking.deposit_amount), Number(booking.total_amount) - Number(booking.deposit_amount)));
    const { data, error: invokeError } = await supabase.functions.invoke("create-bpay-payment", {
      body: { booking_code: booking.booking_code },
    });
    setBpaySubmitting(false);
    if (invokeError || data?.error || typeof data?.payment_url !== "string") {
      let responseStatus = "";
      let responseBody = "";
      const context = (invokeError as any)?.context;
      if (context instanceof Response) {
        responseStatus = `HTTP ${context.status} ${context.statusText}`.trim();
        try {
          const raw = await context.clone().text();
          try { responseBody = JSON.stringify(JSON.parse(raw), null, 2); }
          catch { responseBody = raw; }
        } catch (readError) {
          responseBody = readError instanceof Error ? readError.message : String(readError);
        }
      } else if (context && typeof context === "object") {
        responseStatus = context.status ? `HTTP ${context.status} ${context.statusText ?? ""}`.trim() : "";
        try { responseBody = JSON.stringify(context, null, 2); } catch { responseBody = String(context); }
      } else if (typeof context === "string") {
        responseBody = context;
      }
      const diagnostic = [
        data?.error ?? "Не удалось создать платёж B PAY.",
        "",
        "ТЕХНИЧЕСКИЕ ДЕТАЛИ",
        "Функция: create-bpay-payment",
        `Бронь: ${booking.booking_code}`,
        `Время: ${new Date().toISOString()}`,
        `Тип ошибки: ${invokeError?.name ?? "HTTPError"}`,
        `Сообщение SDK: ${invokeError?.message ?? data?.error ?? "нет"}`,
        responseStatus,
        responseBody,
        "",
        "Не повторяйте оплату, пока администратор не проверит статус платежа."
      ].filter(Boolean).join("\\n");
      console.error("CROWN B PAY diagnostic", { invokeError, context, data, responseStatus, responseBody, bookingCode: booking.booking_code });
      setError(diagnostic);
      return;
    }
    if (!data.payment_url.startsWith("https://")) {
      setError("B PAY вернул некорректную ссылку оплаты. Обратитесь к администратору.");
      return;
    }
    window.location.assign(data.payment_url);
  }

  async function submitPayment() {
    if (!supabase || !booking || !selectedPaymentMethodId) return;
    setPaymentSubmitting(true);
    setError("");
    const { data, error: invokeError } = await supabase.functions.invoke("submit-payment", {
      body: { booking_code: booking.booking_code, payment_method_id: selectedPaymentMethodId },
    });
    setPaymentSubmitting(false);
    if (invokeError || data?.error) {
      setError(data?.error ?? "Не удалось отправить отметку об оплате.");
      return;
    }
    setPaymentSubmitted(true);
  }

  const formattedDate = date ? new Date(date + "T12:00:00").toLocaleDateString("ru-RU", { day: "numeric", month: "long", weekday: "short" }) : "Не выбрана";

  return (
    <div className="booking-form-wrap booking-wizard" ref={wizardRef}>
      {!supabase && <p className="form-alert">Для онлайн-бронирования необходимо подключить проект Supabase.</p>}
      {!booking && <>
        <div className="booking-progress" aria-label={`Шаг ${step} из 3`}>
          {[{ n: 1, title: "Зал" }, { n: 2, title: "Время" }, { n: 3, title: "Контакты" }].map((item) => (
            <div className={`booking-progress-step ${step === item.n ? "active" : ""} ${step > item.n ? "complete" : ""}`} key={item.n}>
              <span>{step > item.n ? <Check size={15} /> : item.n}</span><small>{item.title}</small>
            </div>
          ))}
          <div className="booking-progress-track"><i style={{ width: `${((step - 1) / 2) * 100}%` }} /></div>
        </div>

        <form className="booking-form" onSubmit={submit}>
          {step === 1 && <section className="booking-step" aria-labelledby="booking-step-title">
            <div className="booking-step-heading"><span>01 / ВЫБОР ПРОСТРАНСТВА</span><h3 id="booking-step-title">Какой зал выбираете?</h3><p>Выберите зал, который подходит для вашей встречи.</p></div>
            {rooms.length === 0 ? <p className="form-hint">Загружаем доступные залы…</p> : <div className="booking-room-options">
              {rooms.map((room, index) => <button type="button" key={room.id} className={`booking-room-choice ${roomId === room.id ? "selected" : ""}`} onClick={() => { setRoomId(room.id); setError(""); requestAnimationFrame(() => wizardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })); }}>
                <span className="booking-room-index">CROWN · {String(index + 1).padStart(2, "0")}</span>
                <span className="booking-room-name">{room.name}</span>
                <span className="booking-room-meta"><span><Users size={14} /> До {room.capacity} гостей</span><b>{Number(room.hourly_rate).toLocaleString("ru-RU")} ₽ <small>/ час</small></b></span>
                {room.description && <span className="booking-room-description">{room.description}</span>}
                <span className="booking-room-check">{roomId === room.id ? <Check size={16} /> : null}</span>
              </button>)}
            </div>}
          </section>}

          {step === 2 && <section className="booking-step" aria-labelledby="booking-step-title">
            <div className="booking-step-heading"><span>02 / ДАТА И ВРЕМЯ</span><h3 id="booking-step-title">Когда планируете игру?</h3><p>{selectedRoom?.name ?? "Выбранный зал"} · выберите дату и свободный интервал.</p></div>
            <label className="booking-date-field"><span><CalendarDays size={16} /> Дата посещения</span><input type="date" min={minDate} value={date} onChange={(e) => setDate(e.target.value)} required /></label>
            <div className="booking-duration-block"><span className="booking-field-title"><Clock3 size={16} /> Продолжительность</span><div className="booking-duration-options">
              {durations.map((minutes) => <button type="button" key={minutes} className={duration === minutes ? "selected" : ""} onClick={() => setDuration(minutes)}>{minutes < 120 ? `${minutes} мин` : `${minutes / 60} ч`}</button>)}
            </div></div>
            <div className="booking-slots-block"><span className="booking-field-title">Свободное время</span>
              {!date ? <p className="booking-inline-note">Сначала выберите дату.</p> : availabilityLoading ? <p className="booking-inline-note">Проверяем доступность…</p> : error ? <p className="booking-inline-note">Не удалось проверить расписание. Подробности указаны ниже.</p> : availableSlots.length ? <div className="booking-time-options">
                {availableSlots.map((slot) => <button type="button" key={slot.starts_at} className={selectedStartAt === slot.starts_at ? "selected" : ""} onClick={() => setSelectedStartAt(slot.starts_at)}>{slot.local_time}</button>)}
              </div> : <p className="booking-inline-note">На эту дату нет свободного времени для выбранной продолжительности.</p>}
            </div>
          </section>}

          {step === 3 && <section className="booking-step" aria-labelledby="booking-step-title">
            <div className="booking-step-heading"><span>03 / ДЕТАЛИ БРОНИРОВАНИЯ</span><h3 id="booking-step-title">Осталось немного</h3><p>Добавьте услуги и оставьте контактные данные для подтверждения.</p></div>
            {services.length > 0 && <fieldset className="service-options"><legend>Дополнительные услуги</legend>
              {services.map((service) => <label className="service-option" key={service.id}>
                <span><input type="checkbox" checked={selectedServices.includes(service.id)} onChange={(e) => setSelectedServices((current) => e.target.checked ? [...current, service.id] : current.filter((id) => id !== service.id))} /> {service.name}</span>
                <small>{Number(service.price).toLocaleString("ru-RU")} ₽ / {service.unit}</small>
              </label>)}
            </fieldset>}
            <div className="form-row">
              <label>Ваше имя<input value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={120} autoComplete="name" required /></label>
              <label>Телефон<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="tel" required /></label>
            </div>
            <label>Комментарий <span className="optional">(необязательно)</span><textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={3} /></label>
            <div className="booking-review">
              <div><small>ЗАЛ</small><b>{selectedRoom?.name ?? "—"}</b></div>
              <div><small>ДАТА И ВРЕМЯ</small><b>{formattedDate} · {selectedSlot?.local_time ?? "—"}</b></div>
              <div><small>ПРОДОЛЖИТЕЛЬНОСТЬ</small><b>{duration / 60} ч.</b></div>
            </div>
            <div className="booking-receipt">
              <div><span>Аренда зала · {duration / 60} ч.</span><b>{roomCost.toLocaleString("ru-RU")} ₽</b></div>
              {serviceCost > 0 && <div><span>Дополнительные услуги</span><b>{serviceCost.toLocaleString("ru-RU")} ₽</b></div>}
              <div><span>Возвратный залог за имущество</span><b>{PROPERTY_DEPOSIT.toLocaleString("ru-RU")} ₽</b></div>
              <div className="booking-receipt-total"><span>Итого</span><b>{estimate.toLocaleString("ru-RU")} ₽</b></div>
              <div><span>Предоплата · 70%</span><b>{upfrontAmount.toLocaleString("ru-RU")} ₽</b></div>
              <div><span>Остаток к оплате в клубе</span><b>{remainingAmount.toLocaleString("ru-RU")} ₽</b></div>
            </div>
            <p className="form-hint">Возвратный залог за имущество — 2 000 ₽. Он возвращается полностью по окончании бронирования комнаты после проверки имущества. Залог включён в сумму бронирования. После создания заявки время удерживается 10 минут.</p>
          </section>}

          <div className="booking-live-total" aria-live="polite">
            <div><span>Предоплата к оплате сейчас · 70%</span><strong>{upfrontAmount.toLocaleString("ru-RU")} ₽</strong></div>
            <small>Полная стоимость {step === 3 ? "бронирования с возвратным залогом" : "аренды и выбранных услуг"}: {estimate.toLocaleString("ru-RU")} ₽ · остаток в клубе: {remainingAmount.toLocaleString("ru-RU")} ₽{step === 3 ? ". Включён возвратный залог 2 000 ₽." : ". Залог будет добавлен на шаге 3 после перехода к контактным данным."}</small>
          </div>
          {error && <pre className="form-alert" role="alert" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", textAlign: "left", fontSize: "12px", lineHeight: 1.55 }}>{error}</pre>}
          <div className="booking-wizard-actions">
            {step > 1 && <button type="button" className="booking-back" onClick={() => { setError(""); setStep((current) => current - 1); }}><ArrowLeft size={16} /> Назад</button>}
            {step < 3 ? <button type="button" className="gold-button form-submit" onClick={continueStep} disabled={!supabase || (step === 1 && rooms.length === 0) || (step === 2 && (availabilityLoading || !selectedStartAt))}>Далее <ArrowRight size={17} /></button> : <button type="submit" className="gold-button form-submit" disabled={loading || !supabase}>{loading ? "Создаём заявку…" : "Перейти к оплате"} <ArrowRight size={17} /></button>}
          </div>
        </form>
      </>}

      {booking && <section className="booking-success" aria-live="polite">
        <p className="eyebrow">ЗАЯВКА СОЗДАНА</p>
        <h3>Бронь {booking.booking_code}</h3>
        <div className="booking-receipt booking-receipt-final">
          <div><span>Аренда зала · {duration / 60} ч.</span><b>{roomCost.toLocaleString("ru-RU")} ₽</b></div>
          {serviceCost > 0 && <div><span>Дополнительные услуги</span><b>{serviceCost.toLocaleString("ru-RU")} ₽</b></div>}
          <div><span>Возвратный залог за имущество</span><b>{PROPERTY_DEPOSIT.toLocaleString("ru-RU")} ₽</b></div>
          <div className="booking-receipt-total"><span>Итого по бронированию</span><b>{Number(booking.total_amount).toLocaleString("ru-RU")} ₽</b></div>
          <div><span>К оплате сейчас · 70%</span><b>{Number(booking.deposit_amount).toLocaleString("ru-RU")} ₽</b></div>
          <div><span>Остаток в клубе</span><b>{(Number(booking.total_amount) - Number(booking.deposit_amount)).toLocaleString("ru-RU")} ₽</b></div>
        </div>
        <p>Время удерживается до {new Date(booking.hold_expires_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}.</p>
        <p><b>Возвратный залог за имущество — 2 000 ₽.</b> Залог возвращается полностью по окончании бронирования комнаты после проверки имущества.</p>
        <p>Для оплаты и подтверждения бронирования свяжитесь с администратором клуба и назовите код заявки.</p>
        {SUPPORT_PAYMENT_ONLY && <div className="payment-choices">
          <p><b>Оплата через поддержку</b></p>
          <p>Администратор подскажет, как внести предоплату, и подтвердит бронирование после проверки.</p>
          <button type="button" className="gold-button form-submit" onClick={() => openPaymentSupport(booking)}>
            Перейти к оплате в поддержку <span>↗</span>
          </button>
        </div>}
        {!SUPPORT_PAYMENT_ONLY && Number(booking.deposit_amount) >= 3000 && !paymentSubmitted && <div className="payment-choices">
          <p><b>Онлайн-оплата через B PAY</b></p>
          <p>После перехода на защищённую страницу B PAY оплатите предоплату. Бронь подтвердится автоматически после получения и проверки уведомления от платёжной системы.</p>
          <button type="button" className="gold-button form-submit" onClick={startBpayPayment} disabled={bpaySubmitting}>
            {bpaySubmitting ? "Создаём платёж..." : `Оплатить ${Number(booking.deposit_amount).toLocaleString("ru-RU")} ₽ через B PAY`} <span>↗</span>
          </button>
        </div>}
        {paymentSubmitted && <p className="payment-pending">Заявка на проверку оплаты отправлена. Бронь ожидает подтверждения администратора.</p>}
        {!SUPPORT_PAYMENT_ONLY && Number(booking.deposit_amount) < 3000 && !lowAmountPaymentUrl && <p className="form-hint">Ссылка для оплаты пока не настроена. Свяжитесь с администратором, назвав код брони {booking.booking_code}.</p>}
        {error && <p className="form-alert" role="alert">{error}</p>}
      </section>}
    </div>
  );
}
