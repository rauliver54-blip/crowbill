import { useEffect, useState } from "react";
import { ArrowUpRight, Crown, MapPin, ShieldCheck, Phone } from "lucide-react";
import BookingForm from "./components/BookingForm";
import { supabase } from "./lib/supabase";

type RoomCard = {
  id: string;
  name: string;
  description: string;
  capacity: number;
  hourly_rate: number;
  image_url: string | null;
};

type SiteText = Record<string, string>;

export default function App() {
  const [rooms, setRooms] = useState<RoomCard[]>([]);
  const [siteText, setSiteText] = useState<SiteText>({});

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    Promise.all([
      supabase.from("rooms")
        .select("id,name,description,capacity,hourly_rate,image_url")
        .eq("is_active", true)
        .order("sort_order"),
      supabase.from("site_content").select("key,value"),
    ]).then(([roomResult, textResult]) => {
      if (!alive) return;
      if (!roomResult.error) setRooms(roomResult.data ?? []);
      if (!textResult.error) {
        const values: SiteText = {};
        for (const row of textResult.data ?? []) {
          if (typeof row.value?.text === "string") values[row.key] = row.value.text;
        }
        setSiteText(values);
      }
    });
    return () => { alive = false; };
  }, []);

  const heroEyebrow = siteText.hero_eyebrow || "PREMIUM BILLIARD CLUB";
  const heroCopy = siteText.hero_copy || "Пространство, где встречаются мастерство, атмосфера и безупречный сервис.";
  const aboutCopy = siteText.about_copy || "Премиальная атмосфера, продуманные детали и пространство для тех, кто ценит качество отдыха.";
  const address = siteText.address ?? "Адрес клуба будет добавлен";
  const imageStyle = (url?: string) => {
    if (!url) return undefined;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
      return { backgroundImage: `linear-gradient(0deg,#080c09aa,#080c0933), url(${JSON.stringify(parsed.href)})` };
    } catch { return undefined; }
  };
  const galleryImages = [
    siteText.gallery_image_1 || "https://images.unsplash.com/photo-1606921231106-f108f2e7b7e7?auto=format&fit=crop&w=1200&q=85",
    siteText.gallery_image_2 || "https://images.unsplash.com/photo-1511192336575-5a79af67a629?auto=format&fit=crop&w=1200&q=85",
    siteText.gallery_image_3 || "https://images.unsplash.com/photo-1540747733934-8c6f4e1a5f5b?auto=format&fit=crop&w=1200&q=85",
  ];

  return (
    <main>
      <header className="header">
        <a className="brand" href="#" aria-label="CROWN BILLIARDS — главная">
          <span className="brand-mark"><Crown size={19} /></span>
          <span>CROWN <i>BILLIARDS</i></span>
        </a>
        <nav>
          <a href="#rooms">Залы</a>
          <a href="#about">О клубе</a>\n          <a href="#gallery">Галерея</a>
          <a href="#contacts">Контакты</a>
        </nav>
        <a className="header-cta" href="#booking">Забронировать <ArrowUpRight size={16} /></a>
      </header>

      <section className="hero" style={siteText.hero_image_url ? imageStyle(siteText.hero_image_url) : undefined}>
        <div className="hero-shade" />
        <div className="hero-content">
          <p className="eyebrow"><span /> {heroEyebrow}</p>
          {siteText.hero_title
            ? <h1 className="custom-hero-title">{siteText.hero_title}</h1>
            : <h1>ИСКУССТВО<br /><em>ТОЧНОГО</em> УДАРА</h1>}
          <p className="hero-copy">{heroCopy}</p>
          <a className="gold-button" href="#booking">Выбрать зал <ArrowUpRight size={17} /></a>
        </div>
        <div className="hero-foot"><span>01 / 06</span><span>ИГРА НАЧИНАЕТСЯ ЗДЕСЬ</span><span>SCROLL TO EXPLORE ↓</span></div>
      </section>

      <section className="section rooms-section" id="rooms">
        <div className="section-heading">
          <div><p className="eyebrow">ПРОСТРАНСТВО CROWN</p><h2>НАШИ <em>ЗАЛЫ</em></h2></div>
          <p>Каждый зал — отдельное пространство<br />с собственным характером.</p>
        </div>
        {rooms.length > 0 ? (
          <div className="room-grid">
            {rooms.map((room, index) => (
              <article className="room-card" key={room.id}>
                <div
                  className="room-image"
                  style={room.image_url ? { backgroundImage: `linear-gradient(0deg,#080c0966,#080c0922), url("${room.image_url}")` } : undefined}
                >
                  <span className="room-tag">CROWN · {String(index + 1).padStart(2, "0")}</span>
                  <span className="room-number">{String(index + 1).padStart(2, "0")}</span>
                </div>
                <div className="room-info">
                  <div>
                    <h3>{room.name}</h3>
                    <p>{room.description || `Зал для игры и отдыха`}</p>
                    <small>До {room.capacity} гостей · {Number(room.hourly_rate).toLocaleString("ru-RU")} ₽/час</small>
                  </div>
                  <ArrowUpRight size={19} />
                </div>
              </article>
            ))}
          </div>
        ) : (
          <p className="note">Залы появятся здесь после добавления и включения в панели управления.</p>
        )}
      </section>

      <section className="section gallery-section" id="gallery">\n        <div className="section-heading"><div><p className="eyebrow">АТМОСФЕРА CROWN</p><h2>ПРОСТРАНСТВО <em>КЛУБА</em></h2></div><p>Детали, ради которых хочется возвращаться.</p></div>\n        <div className="gallery-grid">{galleryImages.map((url, index) => <div className="gallery-image" key={index} style={imageStyle(url)} aria-label={`Фотография клуба ${index + 1}`} />)}</div>\n      </section>\n\n      <section className="booking-strip" id="booking">
        <div className="booking-intro"><p className="eyebrow">ВАШЕ ВРЕМЯ ЗА ИГРОЙ</p><h2>ЗАБРОНИРУЙТЕ <em>ЗАЛ</em></h2><p>Выберите зал, дату, время и дополнительные услуги. Зал бронируется целиком.</p></div>
        <BookingForm />
      </section>

      <section className="section about-section" id="about">
        <div className="about-symbol"><Crown size={54} strokeWidth={1} /></div>
        <div className="about-copy-wrap"><p className="eyebrow">CROWN BILLIARDS</p>{siteText.about_title ? <h2 className="custom-about-title">{siteText.about_title}</h2> : <h2>БОЛЬШЕ, ЧЕМ<br /><em>ПРОСТО ИГРА</em></h2>}<p className="about-copy">{aboutCopy}</p></div>
        <div className="about-photo" style={imageStyle(siteText.about_image_url || galleryImages[0])} /><div className="trust"><ShieldCheck /><span>БРОНИРОВАНИЕ<br />С ПОДТВЕРЖДЕНИЕМ</span></div>
      </section>

      <footer id="contacts">
        <a className="brand" href="#"><span className="brand-mark"><Crown size={17} /></span><span>CROWN <i>BILLIARDS</i></span></a>
        {address && <span><MapPin size={14} /> {address}</span>}
        {siteText.phone && <span><Phone size={14} /> {siteText.phone}</span>}
        <small>© CROWN BILLIARDS</small>
      </footer>
    </main>
  );
}
