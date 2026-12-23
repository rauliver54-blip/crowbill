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
- `supabase/migrations/202612230001_initial_schema.sql` — таблицы залов, услуг, связей услуг с залами, способов оплаты, бронирований, платежей, контента, настроек и списка Telegram-администраторов; RLS и запрет пересекающихся броней.
- `supabase/migrations/202612230002_booking_rpc.sql` — атомарное создание брони с серверным расчётом стоимости, 50% предоплатой и 10-минутным удержанием слота.
- `supabase/migrations/202612230003_maintenance_permissions.sql` — дополнительные права и обслуживание базы.
- `supabase/migrations/202612230004_payment_workflow.sql` — отправка оплаты на ручную проверку и подтверждение администратором.
- `supabase/migrations/202612230005_opening_hours.sql` — недельное расписание клуба.
- `supabase/migrations/202612230006_availability.sql` — проверка рабочих часов на уровне БД и получение свободных временных интервалов.
- `supabase/migrations/202612230007_rate_limits_and_cron.sql` — лимиты запросов с хешированием идентификатора клиента, автоматическое снятие неоплаченных удержаний каждую минуту через pg_cron и ежедневная очистка счётчиков.
- `supabase/migrations/202612230008_club_timezone.sql` — начальная настройка часового пояса клуба `Europe/Moscow` без перезаписи уже сохранённого значения.
- `supabase/migrations/202612230009_room_hour_controls.sql` — ручное закрытие часовых интервалов отдельно для каждого зала и даты; ручные блокировки учитываются при выдаче свободных получасовых слотов и проверяются на уровне БД при создании брони.
- `supabase/migrations/202612230010_admin_wizard_sessions.sql` — временное серверное хранение пошаговых форм Telegram-администратора с ограничением срока действия и RLS.
- `supabase/functions/create-booking/index.ts` — Edge Function создания брони и уведомления администратора о новой заявке.
- В Telegram-списке бронирований можно открыть карточку заявки с залом, контактами клиента, услугами, суммами и историей платежей; завершить посещение можно только после времени окончания брони.
- Уведомления администратору о новой брони и заявке на проверку оплаты содержат код заявки и ссылку на панель управления.
- `supabase/functions/availability/index.ts` — Edge Function получения свободных интервалов по залу, дате и длительности.
- `supabase/functions/submit-payment/index.ts` — отправка выбранного способа оплаты администратору; не подтверждает платёж.
- `supabase/functions/booking-reminders/index.ts` — уведомление администратора за час до подтверждённого посещения; повторные уведомления блокируются отметкой в бронировании.
- Публичные Edge Functions читают JSON-поток с жёстким ограничением размера тела запроса (не полагаются только на заголовок `Content-Length`).
- `supabase/functions/telegram-admin/index.ts` — защищённый webhook Telegram с кнопочным меню для бронирований, залов, услуг, способов оплаты, текстов сайта, расписания и доступности по каждому залу. В карточке брони доступны контакты клиента, состав заказа, платежи, подтверждение/отклонение оплаты и отметка завершённого посещения.
- Кнопка «Свободное время» открывает выбор зала, затем даты «Сегодня / Завтра / Послезавтра» и сетку из 24 часовых кнопок. Зелёный час можно закрыть, красный час, закрытый вручную, — снова открыть в пределах расписания. Занятые, прошедшие и находящиеся вне графика часы не переключаются.
- Telegram webhook принимает только личные чаты (не группы и каналы), ограничивает тело запроса 32 КБ при потоковом чтении и игнорирует сообщения от ботов.
- `/start` открывает кнопочное меню: свободное время, бронирования, залы, услуги, способы оплаты и расписание. Все административные операции выполняются кнопками и пошаговыми ответами на запросы бота; старые slash-команды управления удалены. Доступность залов настраивается календарём и 24 часовыми кнопками.
- Залы, услуги и способы оплаты можно создавать, редактировать и включать/выключать из Telegram. Новые записи создаются выключенными.
- В разделе «Тексты сайта» можно менять главный заголовок, подзаголовки, описание клуба, адрес и телефон. Каталог залов на сайте загружается из активных записей базы данных; фотографию зала можно задать ссылкой в карточке зала.
- `src/components/BookingForm.tsx` — форма получает свободное время с backend; клиент не вводит произвольное время вручную.
- `supabase/config.toml` — конфигурация Edge Functions.
- `.github/workflows/validate.yml` — автоматическая production-сборка frontend и проверка типов всех четырёх Supabase Edge Functions при push/PR.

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

6. Развернуть напоминания и настроить запуск каждые 15 минут:
   ```bash
   supabase functions deploy booking-reminders
   ```
   В Supabase SQL Editor включить `pg_net`, затем один раз сохранить URL функции и Supabase Secret Key проекта (service role) в Vault:
   ```sql
   create extension if not exists pg_net with schema extensions;
   select vault.create_secret('https://YOUR_PROJECT_REF.supabase.co/functions/v1/booking-reminders', 'crown_booking_reminder_url');
   select vault.create_secret('YOUR_SUPABASE_SECRET_KEY', 'crown_booking_reminder_service_role_key');
   ```
   Затем создать задание Cron:
   ```sql
   select cron.schedule(
     'crown-booking-reminders',
     '*/15 * * * *',
     $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'crown_booking_reminder_url'),
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'crown_booking_reminder_service_role_key')
       ),
       body := '{}'::jsonb,
       timeout_milliseconds := 60000
     );
     $$
   );
   ```
   Service role key хранить только в Vault; не помещать его в GitHub, frontend или сообщения.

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
- применить миграции 009–011, развернуть обновлённую `telegram-admin` и проверить кнопочное управление;
- настроить и проверить кнопочное управление доступностью после применения миграции 009 и развёртывания `telegram-admin`;
- добавить реальные залы, тарифы, услуги, способы оплаты через кнопочный интерфейс Telegram;
- проверить редактирование текстов сайта через Telegram после применения миграции 010;
- проверить, что миграция 007 создала задания `crown-expire-booking-holds` и `crown-clean-rate-limits`;
- развернуть `booking-reminders`, создать задание `crown-booking-reminders` по SQL выше и проверить доставку напоминаний;
- настроить дополнительную антибот-защиту (например, Turnstile) перед публичным запуском и протестировать нагрузку/гонки;
- проверить frontend и Telegram-бота на реальном тестовом Supabase-проекте;
- подключить домен и проверить HTTPS.

Интервалы доступности рассчитываются с шагом 30 минут; длительность брони должна быть кратна 30 минутам. Один интервал не может выходить за границы одного местного календарного дня. Ночные часы через полночь пока не поддерживаются.

Не использовать демонстрационные данные и не принимать реальные бронирования до завершения этих проверок.
