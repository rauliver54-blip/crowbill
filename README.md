# CROWN BILLIARDS

Публичный сайт премиального бильярдного клуба и закрытый Telegram-бот для управления заведением.

## Утверждённая архитектура

- **Публичный сайт:** `https://crown-billiards.top`
- **Управление:** Telegram-бот `@Crowbiladmbot`. Отдельную веб-админку не создаём.
- **Frontend:** React + TypeScript + Vite; целевое размещение — Cloudflare Pages.
- **Backend / database:** Supabase Postgres и Edge Functions.
- **Платежи:** настраиваемые администратором реквизиты/ссылки; подтверждение поступления денег выполняется администратором вручную.

## Неизменяемые правила бронирования

- Каждый зал — отдельный ресурс и содержит ровно один бильярдный стол.
- Бронируется зал целиком.
- Предоплата — 50% от полной суммы; остаток оплачивается на месте.
- Нажатие клиентом «Я оплатил» не подтверждает поступление денег.
- Пересечения интервалов блокируются ограничением PostgreSQL, а не только интерфейсом.
- Цена и сумма предоплаты рассчитываются на сервере по актуальным ценам в базе.

## Что уже добавлено в репозиторий

- Начальный React/Vite frontend-каркас.
- `supabase/migrations/202612230001_initial_schema.sql` — таблицы залов, услуг, связей услуг с залами, способов оплаты, бронирований, платежей, промокодов, контента, настроек и списка Telegram-администраторов; RLS и запрет пересекающихся броней.
- `supabase/migrations/202612230002_booking_rpc.sql` — атомарное создание брони с серверным расчётом стоимости, 50% предоплатой и 10-минутным удержанием слота.
- `supabase/migrations/202612230003_maintenance_permissions.sql` — дополнительные права и обслуживание базы.
- `supabase/migrations/202612230004_payment_workflow.sql` — отправка оплаты на ручную проверку и подтверждение администратором.
- `supabase/migrations/202612230005_opening_hours.sql` — недельное расписание клуба.
- `supabase/migrations/202612230006_availability.sql` — проверка рабочих часов на уровне БД и получение свободных временных интервалов.
- `supabase/migrations/202612230007_rate_limits_and_cron.sql` — лимиты запросов с хешированием идентификатора клиента, автоматическое снятие неоплаченных удержаний каждую минуту через pg_cron и ежедневная очистка счётчиков.
- `supabase/functions/create-booking/index.ts` — Edge Function создания брони.
- `supabase/functions/availability/index.ts` — Edge Function получения свободных интервалов по залу, дате и длительности.
- `supabase/functions/submit-payment/index.ts` — отправка выбранного способа оплаты администратору; не подтверждает платёж.
- Публичные Edge Functions читают JSON-поток с жёстким ограничением размера тела запроса (не полагаются только на заголовок `Content-Length`).
- `supabase/functions/telegram-admin/index.ts` — защищённый webhook Telegram для управления залами, услугами, способами оплаты, расписанием, часовым поясом и проверкой платежей.
- Telegram webhook принимает только личные чаты (не группы и каналы), ограничивает тело запроса 32 КБ при потоковом чтении и игнорирует сообщения от ботов.
- `src/components/BookingForm.tsx` — форма получает свободное время с backend; клиент не вводит произвольное время вручную.
- `supabase/config.toml` — конфигурация Edge Functions.

## Настройка Supabase

Требуется установленный Supabase CLI и созданный проект Supabase.

1. Связать локальную папку проекта с Supabase-проектом:
   ```bash
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   ```
2. Применить миграции:
   ```bash
   supabase db push
   ```
3. Задать секреты Edge Functions:
   ```bash
   supabase secrets set TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... OWNER_TELEGRAM_ID=...
   ```
   Секреты вводятся в терминале владельца или в защищённом интерфейсе Supabase. Не отправлять токен бота и service-role key в чат, GitHub или frontend.
4. Развернуть функции:
   ```bash
   supabase functions deploy create-booking
   supabase functions deploy availability
   supabase functions deploy submit-payment
   supabase functions deploy telegram-admin
   ```
5. Для Telegram webhook использовать URL:
   `https://YOUR_PROJECT_REF.supabase.co/functions/v1/telegram-admin`
   Установить webhook через Telegram Bot API с параметром `secret_token`, равным значению `TELEGRAM_WEBHOOK_SECRET`. Этот секрет должен быть случайной строкой допустимого Telegram формата.

Переменные frontend:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

В frontend допустим только anon/publishable key с включённым RLS. Service-role key и токен Telegram никогда не должны иметь префикс `VITE_`.

## Локальная разработка

Требуется Node.js 20 или новее.

```bash
npm install
cp .env.example .env
npm run dev
```

## Текущий статус и ограничения

Это промежуточная реализация, не готовый к приёму реальных клиентов сайт. Перед запуском необходимо:
- развернуть Supabase и применить миграции;
- добавить реальные залы, тарифы, услуги, часы работы и контент;
- настроить часовой пояс и часы работы через Telegram-команды `/timezone`, `/hours_set`, `/hours_closed`;
- добавить реальные залы, тарифы, услуги и способы оплаты через Telegram;
- завершить управление меню, контентом и промокодами;
- проверить, что миграция 007 успешно включила pg_cron и создала задания `crown-expire-booking-holds` и `crown-clean-rate-limits` в Supabase Cron;
- настроить дополнительную антибот-защиту (например, Turnstile) перед публичным запуском и протестировать нагрузку/гонки;
- собрать frontend и проверить production-сборку;
- подключить домен и проверить HTTPS.

Интервалы доступности рассчитываются с шагом 30 минут; длительность брони должна быть кратна 30 минутам. Один интервал не может выходить за границы одного местного календарного дня. Ночные часы через полночь пока не поддерживаются.

Не использовать демонстрационные данные и не принимать реальные бронирования до завершения этих проверок.
