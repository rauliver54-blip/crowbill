import { useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";

type Room = { id: string; name: string; capacity: number; hourly_rate: number; description: string };
type Service = { id: string; name: string; price: number; unit: string };
type PaymentMethod = { id: string; title: string; instructions: string; payment_url: string | null; requisites: string | null };

export default function BookingForm() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [roomId, setRoomId] = useState("");
  const [date, setDate] = useState("");
  const [availableSlots, setAvailableSlots] = useState<{ starts_at: string; local_time: string }[]>([]);
  const [selectedStartAt, setSelectedStartAt] = useState("");
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [duration, setDuration] = useState(60);
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [booking, setBooking] = useState<{ booking_code: string; total_amount: number; deposit_amount: number; discount_total: number; hold_expires_at: string } | null>(null);
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState("");
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);
  const [paymentSubmitted, setPaymentSubmitted] = useState(false);

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    Promise.all([
      supabase.from("rooms").select("id,name,capacity,hourly_rate,description").eq("is_active", true).order("sort_order"),
      supabase.from("services").select("id,name,price,unit").eq("is_active", true).order("sort_order"),
      supabase.from("payment_methods").select("id,title,instructions,payment_url,requisites").eq("is_active", true).order("sort_order"),
    ]).then(([roomResult, serviceResult, methodResult]) => {
      if (!alive) return;
      if (roomResult.error) setError("Не удалось загрузить список залов.");
      else {
        setRooms(roomResult.data ?? []);
        setRoomId(roomResult.data?.[0]?.id ?? "");
      }
      if (serviceResult.error || methodResult.error) setError("Не удалось загрузить дополнительные данные.");
      setServices(serviceResult.data ?? []);
      setMethods(methodResult.data ?? []);
    });
    return () => { alive = false; };
  }, []);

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
    supabase.functions.invoke("availability", {
      body: { room_id: roomId, local_date: date, duration_minutes: duration },
    }).then(({ data, error: invokeError }) => {
      if (!alive) return;
      if (invokeError || data?.error) {
        setError(data?.error ?? "Не удалось загрузить свободное время.");
        setAvailableSlots([]);
        return;
      }
      const slots = Array.isArray(data?.slots) ? data.slots : [];
      setAvailableSlots(slots);
      setSelectedStartAt(slots[0]?.starts_at ?? "");
    }).finally(() => {
      if (alive) setAvailabilityLoading(false);
    });
    return () => { alive = false; };
  }, [roomId, date, duration]);

  const selectedRoom = rooms.find((room) => room.id === roomId);
  const roomCost = useMemo(() => selectedRoom ? Number(selectedRoom.hourly_rate) * duration / 60 : 0, [selectedRoom, duration]);
  const serviceCost = services.filter((service) => selectedServices.includes(service.id)).reduce((sum, service) => sum + Number(service.price), 0);
  const estimate = roomCost + serviceCost;
  const clubDateParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const clubDate = Object.fromEntries(clubDateParts.map((part) => [part.type, part.value]));
  const minDate = `${clubDate.year}-${clubDate.month}-${clubDate.day}`;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setBooking(null);
    if (!supabase) {
      setError("Подключение Supabase ещё не настроено.");
      return;
    }
    if (!roomId || !date || !selectedStartAt || !customerName.trim() || !phone.trim()) {
      setError("Заполните обязательные поля.");
      return;
    }
    const startsAt = new Date(selectedStartAt);
    if (!Number.isFinite(startsAt.getTime()) || startsAt <= new Date()) {
      setError("Выберите доступное время в будущем.");
      return;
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
        promo_code: promoCode.trim(),
        services: selectedServices.map((service_id) => ({ service_id, quantity: 1 })),
      },
    });
    setLoading(false);
    if (invokeError || data?.error) {
      setError(data?.error ?? "Не удалось отправить бронь. Проверьте соединение и попробуйте снова.");
      return;
    }
    setBooking(data);
    setSelectedPaymentMethodId(methods[0]?.id ?? "");
    setPaymentSubmitted(false);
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

  return (
    <div className="booking-form-wrap">
      {!supabase && <p className="form-alert">Для онлайн-бронирования необходимо подключить проект Supabase.</p>}
      <form className="booking-form" onSubmit={submit}>
        <label>Зал
          <select value={roomId} onChange={(e) => setRoomId(e.target.value)} required>
            <option value="">Выберите зал</option>
            {rooms.map((room) => <option value={room.id} key={room.id}>{room.name} · до {room.capacity} гостей · {room.hourly_rate} ₽/час</option>)}
          </select>
        </label>
        {selectedRoom?.description && <p className="form-hint">{selectedRoom.description}</p>}
        <div className="form-row">
          <label>Дата<input type="date" min={minDate} value={date} onChange={(e) => setDate(e.target.value)} required /></label>
          <label>Свободное время
            <select value={selectedStartAt} onChange={(e) => setSelectedStartAt(e.target.value)} required disabled={!date || availabilityLoading || availableSlots.length === 0}>
              <option value="">{availabilityLoading ? "Загружаем время..." : !date ? "Сначала выберите дату" : availableSlots.length ? "Выберите время" : "Свободного времени нет"}</option>
              {availableSlots.map((slot) => <option value={slot.starts_at} key={slot.starts_at}>{slot.local_time}</option>)}
            </select>
          </label>
        </div>
        <label>Продолжительность
          <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {[60, 90, 120, 150, 180, 240, 300, 360].map((minutes) => <option value={minutes} key={minutes}>{minutes / 60} ч.</option>)}
          </select>
        </label>
        {services.length > 0 && <fieldset className="service-options"><legend>Дополнительные услуги</legend>
          {services.map((service) => <label className="service-option" key={service.id}>
            <span><input type="checkbox" checked={selectedServices.includes(service.id)} onChange={(e) => setSelectedServices((current) => e.target.checked ? [...current, service.id] : current.filter((id) => id !== service.id))} /> {service.name}</span>
            <small>{service.price} ₽ / {service.unit}</small>
          </label>)}
        </fieldset>}
        <div className="form-row">
          <label>Ваше имя<input value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={120} autoComplete="name" required /></label>
          <label>Телефон<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="tel" required /></label>
        </div>
        <label>Промокод <span className="optional">(необязательно)</span><input value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24))} maxLength={24} autoCapitalize="characters" placeholder="Введите промокод" /></label>
        <label>Комментарий <span className="optional">(необязательно)</span><textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={3} /></label>
        <div className="estimate"><span>Предварительная стоимость</span><strong>{estimate.toLocaleString("ru-RU")} ₽</strong><span>Предоплата 50%: {(estimate * 0.5).toLocaleString("ru-RU")} ₽</span></div>
        {error && <p className="form-alert" role="alert">{error}</p>}
        {date && !availabilityLoading && availableSlots.length === 0 && <p className="form-hint">На выбранную дату нет доступного времени для этой продолжительности.</p>}
        <button className="gold-button form-submit" disabled={loading || availabilityLoading || !selectedStartAt || !supabase}>{loading ? "Отправка..." : "Создать бронь"} <span>↗</span></button>
        <p className="form-hint">Сумма на экране предварительная. Итоговую стоимость и предоплату рассчитывает сервер по действующим тарифам. Время будет удерживаться 10 минут после создания брони.</p>
      </form>
      {booking && <section className="booking-success" aria-live="polite">
        <p className="eyebrow">ЗАЯВКА СОЗДАНА</p>
        <h3>Бронь {booking.booking_code}</h3>
        {booking.discount_total > 0 && <p>Скидка по промокоду: <b>−{Number(booking.discount_total).toLocaleString("ru-RU")} ₽</b></p>}
        <p>Итого: <b>{Number(booking.total_amount).toLocaleString("ru-RU")} ₽</b></p>
        <p>Предоплата 50%: <b>{Number(booking.deposit_amount).toLocaleString("ru-RU")} ₽</b></p>
        <p>Время удерживается до {new Date(booking.hold_expires_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}.</p>
        <p>Для оплаты и подтверждения бронирования свяжитесь с администратором клуба и назовите код заявки.</p>
        {methods.length > 0 && !paymentSubmitted && <div className="payment-choices">
          <p><b>Выберите способ предоплаты</b></p>
          {methods.map((method) => <label className="payment-instruction" key={method.id}>
            <span><input type="radio" name="payment_method" checked={selectedPaymentMethodId === method.id} onChange={() => setSelectedPaymentMethodId(method.id)} /> <b>{method.title}</b></span>
            {method.instructions && <p>{method.instructions}</p>}
            {method.payment_url && <a href={method.payment_url} target="_blank" rel="noreferrer">Перейти к оплате ↗</a>}
            {method.requisites && <p>{method.requisites}</p>}
          </label>)}
          <button type="button" className="gold-button form-submit" onClick={submitPayment} disabled={!selectedPaymentMethodId || paymentSubmitting}>
            {paymentSubmitting ? "Отправка..." : "Я оплатил — отправить на проверку"} <span>↗</span>
          </button>
          <p className="form-hint">Эта кнопка только передаёт администратору заявку на проверку. Бронь подтвердится после фактической проверки поступления денег.</p>
        </div>}
        {paymentSubmitted && <p className="payment-pending">Заявка на проверку оплаты отправлена. Бронь ожидает подтверждения администратора.</p>}
        {methods.length === 0 && <p className="form-hint">Способы оплаты пока не настроены. Свяжитесь с администратором, назвав код брони.</p>}
        {error && <p className="form-alert" role="alert">{error}</p>}
      </section>}
    </div>
  );
}
