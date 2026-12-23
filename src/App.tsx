import { ArrowUpRight, Clock3, Crown, MapPin, ShieldCheck } from "lucide-react";

const rooms = [
  { number: "01", name: "Основной зал", description: "Пространство для игры и встреч", tag: "CLASSIC" },
  { number: "02", name: "Приватный зал", description: "Уединённая атмосфера для компании", tag: "PRIVATE" },
  { number: "03", name: "VIP-зал", description: "Повышенный комфорт и сервис", tag: "VIP" }
];

export default function App() {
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
          <a href="#contacts">Контакты</a>
        </nav>
        <a className="header-cta" href="#booking">Забронировать <ArrowUpRight size={16} /></a>
      </header>

      <section className="hero">
        <div className="hero-shade" />
        <div className="hero-content">
          <p className="eyebrow"><span /> PREMIUM BILLIARD CLUB</p>
          <h1>ИСКУССТВО<br /><em>ТОЧНОГО</em> УДАРА</h1>
          <p className="hero-copy">Пространство, где встречаются мастерство, атмосфера и безупречный сервис.</p>
          <a className="gold-button" href="#booking">Выбрать зал <ArrowUpRight size={17} /></a>
        </div>
        <div className="hero-foot"><span>01 / 06</span><span>ИГРА НАЧИНАЕТСЯ ЗДЕСЬ</span><span>SCROLL TO EXPLORE ↓</span></div>
      </section>

      <section className="section rooms-section" id="rooms">
        <div className="section-heading">
          <div><p className="eyebrow">ПРОСТРАНСТВО CROWN</p><h2>НАШИ <em>ЗАЛЫ</em></h2></div>
          <p>Каждый зал — отдельное пространство<br />с собственным характером.</p>
        </div>
        <div className="room-grid">
          {rooms.map((room) => (
            <article className="room-card" key={room.number}>
              <div className={`room-image room-image-${room.number}`}>
                <span className="room-tag">{room.tag}</span>
                <span className="room-number">{room.number}</span>
              </div>
              <div className="room-info"><div><h3>{room.name}</h3><p>{room.description}</p></div><ArrowUpRight size={19} /></div>
            </article>
          ))}
        </div>
        <p className="note">Информация о залах, фотографии и стоимость будут настраиваться через Telegram-бота управления.</p>
      </section>

      <section className="booking-strip" id="booking">
        <div><p className="eyebrow">ВАШЕ ВРЕМЯ ЗА ИГРОЙ</p><h2>ЗАБРОНИРУЙТЕ <em>ЗАЛ</em></h2><p>Онлайн-бронирование с выбором даты, времени и дополнительных услуг появится на следующем этапе.</p></div>
        <div className="booking-side"><Clock3 size={25} /><span>БРОНИРОВАНИЕ<br />СКОРО ОТКРОЕТСЯ</span></div>
      </section>

      <section className="section about-section" id="about">
        <div className="about-symbol"><Crown size={54} strokeWidth={1} /></div>
        <div><p className="eyebrow">CROWN BILLIARDS</p><h2>БОЛЬШЕ, ЧЕМ<br /><em>ПРОСТО ИГРА</em></h2><p className="about-copy">Премиальная атмосфера, продуманные детали и пространство для тех, кто ценит качество отдыха.</p></div>
        <div className="trust"><ShieldCheck /><span>БРОНИРОВАНИЕ<br />С ПОДТВЕРЖДЕНИЕМ</span></div>
      </section>

      <footer id="contacts"><a className="brand" href="#"><span className="brand-mark"><Crown size={17} /></span><span>CROWN <i>BILLIARDS</i></span></a><span><MapPin size={14} /> Адрес клуба будет добавлен</span><small>© CROWN BILLIARDS</small></footer>
    </main>
  );
}