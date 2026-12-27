import { useEffect, useState } from "react";
import { ArrowUpRight, Crown, MapPin, ShieldCheck, Phone, X, ChevronLeft, ChevronRight } from "lucide-react";
import BookingForm from "./components/BookingForm";
import SupportWidget from "./components/SupportWidget";
import PoolTable from "./components/PoolTable";
import { supabase } from "./lib/supabase";
import { installSiteTracking } from "./lib/siteAnalytics";

type RoomCard = {
  id: string;
  name: string;
  description: string;
  capacity: number;
  hourly_rate: number;
  image_url: string | null;
  photos: string[] | null;
};

type SiteText = Record<string, string>;

export default function App() {
  const [rooms, setRooms] = useState<RoomCard[]>([]);
  const [siteText, setSiteText] = useState<SiteText>({});
  const [openedRoom, setOpenedRoom] = useState<RoomCard | null>(null);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [bookingRoomId, setBookingRoomId] = useState("");
  const [galleryImages, setGalleryImages] = useState<string[]>([]);

  useEffect(() => installSiteTracking(), []);

  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    Promise.all([
      supabase.from("rooms")
        .select("id,name,description,capacity,hourly_rate,image_url,photos")
        .eq("is_active", true)
        .order("hourly_rate", { ascending: true }).order("name", { ascending: true }),
      supabase.from("site_content").select("key,value"),
    ]).then(([roomResult, textResult]) => {
      if (!alive) return;
      if (!roomResult.error) {
        const loadedRooms = roomResult.data ?? [];
        setRooms(loadedRooms);
        const allRoomPhotos = loadedRooms.flatMap((room) => [room.image_url, ...(room.photos ?? [])])
          .filter((url): url is string => Boolean(url));
        const uniquePhotos = [...new Set(allRoomPhotos)];
        for (let i = uniquePhotos.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [uniquePhotos[i], uniquePhotos[j]] = [uniquePhotos[j], uniquePhotos[i]];
        }
        setGalleryImages(uniquePhotos.slice(0, 3));
      }
      if (!textResult.error) {
        const values: SiteText = {};
        for (const row of textResult.data ?? []) {
          if (typeof row.value?.text === "string") values[row.key] = row.value.text.replaceAll("\\n", "\n");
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
  const displayText = (value: string) => value.replaceAll("\\n", "\n");
  const roomPhotos = openedRoom ? [openedRoom.image_url, ...(openedRoom.photos ?? [])].filter((url): url is string => Boolean(url)) : [];
  const imageStyle = (url?: string) => {
    if (!url) return undefined;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
      return { backgroundImage: `linear-gradient(0deg,#080c09aa,#080c0933), url(${JSON.stringify(parsed.href)})` };
    } catch { return undefined; }
  };
  const fallbackGalleryImages = [
    siteText.gallery_image_1 || "https://crookedcue.ca/mississauga/wp-content/uploads/photo-gallery/Crooked-Cue-Mississauga-Second-F-2.jpg?bwg=1669963853",
    siteText.gallery_image_2 || "https://www.sessionsbc.co.za/wp-content/uploads/2024/01/8P3A0106-Enhanced-NR-copy-copy-1.webp",
    siteText.gallery_image_3 || "https://s3-media0.fl.yelpcdn.com/bphoto/FXHXjutgp0ZkkSvAo5cVcg/l.jpg",
  ];
  const clubGalleryImages = galleryImages.length > 0 ? galleryImages : fallbackGalleryImages;

  return (
    <main>
      <header className="header">
        <a className="brand" href="#" aria-label="CROWN BILLIARDS — главная">
          <span className="brand-mark"><Crown size={19} /></span>
          <span>CROWN <i>BILLIARDS</i></span>
        </a>
        <nav>
          <a href="#rooms">Залы</a>
          <a href="#about">О клубе</a>
          <a href="#gallery">Галерея</a>
          <a href="#contacts">Контакты</a>
        </nav>
        <a className="header-cta" href="#booking">Забронировать <ArrowUpRight size={16} /></a>
      </header>

      <section className="hero hero-crown-scene" style={siteText.hero_image_url ? imageStyle(siteText.hero_image_url) : undefined}>
        <div className="hero-shade" />
        <div className="hero-content">
          <p className="eyebrow"><span /> {displayText(heroEyebrow)}</p>
          {siteText.hero_title
            ? <h1 className="custom-hero-title">{displayText(siteText.hero_title)}</h1>
            : <h1 className="hero-wide-title"><span>ИСКУССТВО</span><span><em>ТОЧНОГО</em></span><span><em>УДАРА</em></span></h1>}
          <p className="hero-copy">{displayText(heroCopy)}</p>
          <a className="gold-button" href="#booking">Выбрать зал <ArrowUpRight size={17} /></a>
        </div>
        <PoolTable />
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
                <button type="button" className="room-card-open" onClick={() => { setOpenedRoom(room); setPhotoIndex(0); }} aria-label={"Подробнее о зале " + room.name}>
                <div
                  className="room-image"
                  style={imageStyle(room.image_url || room.photos?.[0] || clubGalleryImages[index % clubGalleryImages.length])}
                >
                  <span className="room-tag">CROWN · {String(index + 1).padStart(2, "0")}</span>
                  <span className="room-number">{String(index + 1).padStart(2, "0")}</span>
                </div>
                <div className="room-info">
                  <div>
                    <h3>{room.name}</h3>
                    <p>{room.description || `Зал для игры и отдыха`}</p>
                    <small className="room-capacity">До {room.capacity} гостей</small><div className="room-price"><strong>{Number(room.hourly_rate).toLocaleString("ru-RU")} ₽</strong><span>/ час</span></div>
                  </div>
                  <span className="room-more">Подробнее <ArrowUpRight size={17} /></span>
                </div>
                </button>
                <a className="room-card-book" href="#booking" onClick={() => setBookingRoomId(room.id)}>Забронировать <ArrowUpRight size={14} /></a>
              </article>
            ))}
          </div>
        ) : (
          <p className="note">Залы появятся здесь после добавления и включения в панели управления.</p>
        )}
      </section>

      <section className="section gallery-section" id="gallery">
        <div className="section-heading"><div><p className="eyebrow">АТМОСФЕРА CROWN</p><h2>ПРОСТРАНСТВО <em>КЛУБА</em></h2></div><p>Детали, ради которых хочется возвращаться.</p></div>
        <div className="gallery-grid">{clubGalleryImages.map((url, index) => <div className="gallery-image" key={index} style={imageStyle(url)} aria-label={`Фотография клуба ${index + 1}`} />)}</div>
      </section>\n\n      <section className="booking-strip" id="booking">
        <div className="booking-intro"><p className="eyebrow">ВАШЕ ВРЕМЯ ЗА ИГРОЙ</p><h2>ЗАБРОНИРУЙТЕ <em>ЗАЛ</em></h2><p>Выберите зал, дату, время и дополнительные услуги. Зал бронируется целиком.</p></div>
        <BookingForm initialRoomId={bookingRoomId} />
      </section>

      <section className="section about-section" id="about">
        <div className="about-symbol"><Crown size={54} strokeWidth={1} /></div>
        <div className="about-copy-wrap"><p className="eyebrow">CROWN BILLIARDS</p>{siteText.about_title ? <h2 className="custom-about-title">{displayText(siteText.about_title)}</h2> : <h2>БОЛЬШЕ, ЧЕМ<br /><em>ПРОСТО ИГРА</em></h2>}<p className="about-copy">{displayText(aboutCopy)}</p></div>
        <div className="about-photo" style={imageStyle(siteText.about_image_url || clubGalleryImages[0])} /><div className="trust"><ShieldCheck /><span>БРОНИРОВАНИЕ<br />С ПОДТВЕРЖДЕНИЕМ</span></div>
      </section>

      {openedRoom && <div className="room-modal-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) setOpenedRoom(null); }}>
        <section className="room-modal" role="dialog" aria-modal="true" aria-labelledby="room-modal-title">
          <button type="button" className="room-modal-close" onClick={() => setOpenedRoom(null)} aria-label="Закрыть"><X /></button>
          <div className="room-modal-gallery">
            {roomPhotos.length > 0 ? <img src={roomPhotos[Math.min(photoIndex, roomPhotos.length - 1)]} alt={"Фотография зала " + openedRoom.name} /> : <div className="room-modal-empty" style={imageStyle(clubGalleryImages[0])} /> }
            {roomPhotos.length > 1 && <><button type="button" className="room-photo-prev" onClick={() => setPhotoIndex((i) => (i - 1 + roomPhotos.length) % roomPhotos.length)} aria-label="Предыдущее фото"><ChevronLeft /></button><button type="button" className="room-photo-next" onClick={() => setPhotoIndex((i) => (i + 1) % roomPhotos.length)} aria-label="Следующее фото"><ChevronRight /></button><span className="room-photo-count">{photoIndex + 1} / {roomPhotos.length}</span></>}
          </div>
          <div className="room-modal-content">
            <p className="eyebrow">CROWN BILLIARDS · ЗАЛ</p>
            <h2 id="room-modal-title">{displayText(openedRoom.name)}</h2>
            <p className="room-modal-description">{displayText(openedRoom.description || "Описание этого зала скоро появится.")}</p>
            <a className="gold-button room-modal-book" href="#booking" onClick={() => { setBookingRoomId(openedRoom.id); setOpenedRoom(null); }}>Забронировать этот зал <ArrowUpRight size={17} /></a>
            <div className="room-modal-facts"><span>Вместимость <b>до {openedRoom.capacity} гостей</b></span><span>Стоимость <b>{Number(openedRoom.hourly_rate).toLocaleString("ru-RU")} ₽ / час</b></span></div>
            {roomPhotos.length > 1 && <div className="room-photo-thumbs">{roomPhotos.map((url, index) => <button type="button" key={url + index} className={photoIndex === index ? "active" : ""} onClick={() => setPhotoIndex(index)}><img src={url} alt={"Миниатюра " + (index + 1)} /></button>)}</div>}
          </div>
        </section>
      </div>}
      <SupportWidget />
      <footer id="contacts">
        <a className="brand" href="#"><span className="brand-mark"><Crown size={17} /></span><span>CROWN <i>BILLIARDS</i></span></a>
        {address && <span><MapPin size={14} /> {displayText(address)}</span>}
        {siteText.phone && <span><Phone size={14} /> {siteText.phone}</span>}
        <small>© CROWN BILLIARDS</small>
        <small className="privacy-notice">Сайт использует технические данные о посещениях и действиях на странице для работы сервиса и улучшения обслуживания. Значения, вводимые в поля форм, не записываются.</small>
      </footer>
    </main>
  );
}
