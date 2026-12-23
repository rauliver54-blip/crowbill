import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET")!;
const ownerTelegramId = Deno.env.get("OWNER_TELEGRAM_ID")!;

const db = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function telegram(method: string, body: Record<string, unknown>) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) console.error("Telegram API error", method, response.status);
  return response;
}

async function send(chatId: number, text: string, replyMarkup?: Record<string, unknown>) {
  return telegram("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

async function answerCallback(callbackId: string, text?: string) {
  return telegram("answerCallbackQuery", {
    callback_query_id: callbackId,
    ...(text ? { text, show_alert: true } : {}),
  });
}

async function editMessage(chatId: number, messageId: number, text: string, keyboard: unknown[][]) {
  return telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: keyboard },
  });
}

function localDateAtOffset(timezone: string, offset: number) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const base = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day) + offset));
  return base.toISOString().slice(0, 10);
}

async function showAvailabilityGrid(chatId: number, messageId: number, roomId: string, offset: number) {
  const [{ data: room, error: roomError }, { data: tzRow, error: tzError }] = await Promise.all([
    db.from("rooms").select("name").eq("id", roomId).maybeSingle(),
    db.from("club_settings").select("value").eq("key", "timezone").maybeSingle(),
  ]);
  if (roomError || tzError || !room || !tzRow?.value?.timezone) {
    await editMessage(chatId, messageId, "Не удалось загрузить зал или часовой пояс клуба.", []);
    return;
  }
  const timezone = String(tzRow.value.timezone);
  const date = localDateAtOffset(timezone, offset);
  const { data: hours, error } = await db.rpc("get_room_hour_grid", {
    p_room_id: roomId, p_local_date: date,
  });
  if (error || !Array.isArray(hours)) {
    await editMessage(chatId, messageId, "Не удалось загрузить доступность. Проверьте применение миграции 009.", [
      [{ text: "Назад к датам", callback_data: `av:r:${roomId}` }],
    ]);
    return;
  }

  const statusLabels: Record<string, string> = {
    available: "🟢 свободно",
    blocked: "🔴 закрыто вручную",
    booked: "❌ бронь",
    outside_hours: "⚫ вне графика",
    past: "▫️ прошло",
  };
  const dateLabel = new Date(date + "T12:00:00Z").toLocaleDateString("ru-RU", {
    timeZone: timezone, weekday: "long", day: "2-digit", month: "long",
  });
  const lines = hours.map((item: any) =>
    `${String(item.hour_number).padStart(2, "0")}:00 — ${statusLabels[item.status] ?? "недоступно"}`
  );
  const keyboard: any[][] = [];
  for (let i = 0; i < 24; i += 4) {
    keyboard.push(hours.slice(i, i + 4).map((item: any) => {
      const hour = Number(item.hour_number);
      const icon = item.status === "available" ? "🟢" :
        item.status === "blocked" ? "🔴" :
        item.status === "booked" ? "❌" :
        item.status === "past" ? "▫️" : "⚫";
      return {
        text: `${icon} ${String(hour).padStart(2, "0")}`,
        callback_data: `av:t:${roomId}:${offset}:${hour}`,
      };
    }));
  }
  keyboard.push([
    { text: "← Залы", callback_data: "av:rooms" },
    { text: "← Даты", callback_data: `av:r:${roomId}` },
  ]);
  await editMessage(chatId, messageId,
    `<b>${escapeHtml(room.name)}</b>\n${escapeHtml(dateLabel)}\n\n${lines.join("\n")}\n\nНажмите на зелёный час, чтобы закрыть его, или на красный — чтобы снова открыть в пределах графика. Брони и часы работы имеют приоритет.`,
    keyboard);
}


type WizardTable = "rooms" | "services" | "payment_methods" | "promo_codes";
const wizardFields: Record<WizardTable, {key:string;label:string;kind:string}[]> = {
  rooms: [{key:"name",label:"Название зала",kind:"text"},{key:"capacity",label:"Вместимость (человек)",kind:"number"},{key:"hourly_rate",label:"Цена за час (₽)",kind:"money"},{key:"description",label:"Описание",kind:"text"}],
  services: [{key:"name",label:"Название услуги",kind:"text"},{key:"price",label:"Цена (₽)",kind:"money"},{key:"unit",label:"Единица (например: шт., час)",kind:"text"},{key:"description",label:"Описание",kind:"text"}],
  payment_methods: [{key:"title",label:"Название способа оплаты",kind:"text"},{key:"instructions",label:"Инструкция для клиента",kind:"text"},{key:"payment_url",label:"Ссылка на оплату (или «-»)",kind:"url"},{key:"requisites",label:"Реквизиты (или «-»)",kind:"text"}],
  promo_codes: [{key:"code",label:"Промокод (3–24 символа: A–Z, 0–9, _ или -)",kind:"code"},{key:"discount_type",label:"Тип скидки: percent или fixed",kind:"choice"},{key:"discount_value",label:"Размер скидки",kind:"money"},{key:"max_uses",label:"Лимит использований (или «-» без лимита)",kind:"optional_number"}],
};
function wizardTableTitle(table:WizardTable){return table==="rooms"?"Залы":table==="services"?"Услуги":table==="payment_methods"?"Способы оплаты":"Промокоды";}
async function promptWizard(chatId:number,userId:number,table:WizardTable,action:"create"|"edit",fieldName:string|null,step:number,payload:Record<string,unknown>,entityId:string|null){
  const fields=action==="create"?wizardFields[table]:wizardFields[table].filter(f=>f.key===fieldName);
  const field=fields[step];
  const {error}=await db.from("admin_wizard_sessions").upsert({
    telegram_user_id:userId,chat_id:chatId,entity_table:table,action,entity_id:entityId,
    field_name:fieldName,step,payload,expires_at:new Date(Date.now()+15*60*1000).toISOString()
  },{onConflict:"telegram_user_id"});
  if(error){await send(chatId,"Не удалось открыть форму. Примените миграцию 010.");return;}
  await send(chatId,`<b>${wizardTableTitle(table)} · ${action==="create"?"Создание":"Изменение"}</b>\n${field.label}.\n\n${field.kind==="choice"?"Введите percent для процента или fixed для фиксированной суммы.":"Отправьте значение одним сообщением. Для необязательного поля отправьте «-»."}`,{force_reply:true,selective:true});
}
async function showEntityCard(chatId:number,messageId:number,table:WizardTable,id:string){
  const {data:item,error}=await db.from(table).select("*").eq("id",id).maybeSingle();
  if(error||!item){await editMessage(chatId,messageId,"Запись не найдена.",[[{text:"← К списку",callback_data:`menu:${table==="payment_methods"?"payments":table}`}]]);return;}
  const label=table==="payment_methods"?item.title:table==="promo_codes"?item.code:item.name;
  const details=table==="rooms"?`Вместимость: ${item.capacity}\nЦена: ${item.hourly_rate} ₽/час\nОписание: ${escapeHtml(item.description??"")}`:
    table==="services"?`Цена: ${item.price} ₽\nЕдиница: ${escapeHtml(item.unit)}\nОписание: ${escapeHtml(item.description??"")}`:
    table==="payment_methods"?`Инструкция: ${escapeHtml(item.instructions??"")}\nСсылка: ${escapeHtml(item.payment_url??"—")}\nРеквизиты: ${escapeHtml(item.requisites??"—")}`:
    `Скидка: ${item.discount_type==="percent"?item.discount_value+"%":item.discount_value+" ₽"}\nИспользований: ${item.uses_count??0}${item.max_uses==null?"":" / "+item.max_uses}`;
  const fields=wizardFields[table];
  const keyboard=fields.map(field=>[{text:`Изменить: ${field.label}`,callback_data:`field:${table==="rooms"?"r":table==="services"?"s":table==="payment_methods"?"p":"c"}:${id}:${field.key}`}]);
  keyboard.push([{text:item.is_active?"Выключить":"Включить",callback_data:`toggle:${table}:${id}`}]);
  keyboard.push([{text:"← К списку",callback_data:`menu:${table==="payment_methods"?"payments":table}`}]);
  await editMessage(chatId,messageId,`<b>${escapeHtml(label)}</b>\nСтатус: ${item.is_active?"🟢 включено":"⚪ выключено"}\n${details}`,keyboard);
}
Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!botToken || !webhookSecret || !ownerTelegramId || !supabaseUrl || !serviceRoleKey) {
    console.error("Telegram bot secrets are not configured");
    return new Response("Not configured", { status: 500 });
  }

  if (req.headers.get("x-telegram-bot-api-secret-token") !== webhookSecret) {
    return new Response("Forbidden", { status: 403 });
  }

  // Telegram webhook payloads should be small. Enforce the limit while reading,
  // rather than trusting Content-Length, which may be absent.
  const reader = req.body?.getReader();
  if (!reader) return new Response("Bad request", { status: 400 });
  const chunks: Uint8Array[] = [];
  let total = 0;
  let raw = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 32768) {
        await reader.cancel();
        return new Response("Payload too large", { status: 413 });
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    raw = new TextDecoder().decode(bytes);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  let update: any;
  try {
    update = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const callback = update?.callback_query;
  const message = update?.message ?? callback?.message;
  const actor = callback?.from ?? message?.from;
  // Admin commands and button callbacks are accepted only in private chats.
  if (message?.chat?.type !== "private") return new Response("ok");
  const fromId = actor?.id;
  const chatId = message?.chat?.id;
  const text = typeof message?.text === "string" ? message.text.trim() : "";
  if (!Number.isSafeInteger(fromId) || !Number.isSafeInteger(chatId) ||
      (!callback && !text) || actor?.is_bot) {
    return new Response("ok");
  }

  // The owner ID is provisioned from a server secret; no public self-registration.
  if (String(fromId) === ownerTelegramId) {
    await db.from("admin_users").upsert({
      telegram_user_id: fromId,
      display_name: [actor.first_name, actor.last_name].filter(Boolean).join(" "),
      is_active: true,
    }, { onConflict: "telegram_user_id" });
  }

  const { data: admin } = await db.from("admin_users")
    .select("telegram_user_id")
    .eq("telegram_user_id", fromId)
    .eq("is_active", true)
    .maybeSingle();

  if (!admin) {
    if (callback?.id) await answerCallback(callback.id, "Доступ закрыт.");
    else await send(chatId, "Доступ закрыт. Этот аккаунт не добавлен в список администраторов.");
    return new Response("ok");
  }

  if (!callback && text && message?.reply_to_message?.from?.is_bot === true) {
    const {data:session}=await db.from("admin_wizard_sessions").select("*")
      .eq("telegram_user_id",fromId).eq("chat_id",chatId).gt("expires_at",new Date().toISOString()).maybeSingle();
    if(session) {
      const table=session.entity_table as WizardTable;
      const field=session.action==="create"?wizardFields[table][session.step]:wizardFields[table].find(x=>x.key===session.field_name);
      if(!field){await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",fromId);await send(chatId,"Форма устарела. Откройте раздел заново.");return new Response("ok");}
      const value=text.trim();
      let parsed:unknown=value;
      if(value.length>1200){await send(chatId,"Слишком длинное значение. Повторите ввод.",{force_reply:true});return new Response("ok");}
      if(field.kind==="code") { if(!/^[A-Z0-9_-]{3,24}$/.test(value.toUpperCase())){await send(chatId,"Код: 3–24 символа A–Z, 0–9, _ или -.",{force_reply:true});return new Response("ok");} parsed=value.toUpperCase(); }
      else if(field.kind==="choice") { const v=value.toLowerCase(); if(!["percent","fixed"].includes(v)){await send(chatId,"Введите percent или fixed.",{force_reply:true});return new Response("ok");} parsed=v; }
      else if(field.kind==="optional_number" && value==="-") parsed=null;
      else if(field.kind==="number"||field.kind==="money"||field.kind==="optional_number"){
        const n=Number(value.replace(",","."));
        if(!Number.isFinite(n)||(field.kind==="number"&&(!Number.isInteger(n)||n<1||n>100))||(field.kind==="money"&&n<0)||(field.kind==="optional_number"&&(!Number.isInteger(n)||n<1||n>1000000))){
          await send(chatId,field.kind==="number"?"Введите целое число от 1 до 100.":"Введите неотрицательную сумму.",{force_reply:true});return new Response("ok");
        }
        parsed=n;
        if(field.key==="discount_value" && (n<=0 || (session.payload?.discount_type==="percent" && n>100))){await send(chatId,"Для процента укажите значение от 1 до 100; для фиксированной скидки — больше 0.",{force_reply:true});return new Response("ok");}
      } else if(field.kind==="url"){
        if(value!=="-"){try{const u=new URL(value);if(!["https:","http:"].includes(u.protocol))throw new Error();parsed=u.toString();}catch{await send(chatId,"Введите корректную ссылку http(s) или «-».",{force_reply:true});return new Response("ok");}}
        else parsed=null;
      } else {
        if(value==="-"&&["description","instructions","requisites"].includes(field.key)) parsed="";
        else if(!value){await send(chatId,"Значение не должно быть пустым. Повторите ввод.",{force_reply:true});return new Response("ok");}
        else parsed=value.slice(0,field.key==="unit"?30:field.key==="description"||field.key==="instructions"||field.key==="requisites"?1000:100);
      }
      const payload={...(session.payload??{}),[field.key]:parsed};
      if(session.action==="create"&&session.step+1<wizardFields[table].length){
        await promptWizard(chatId,fromId,table,"create",null,session.step+1,payload,null);
      } else {
        if(table==="payment_methods" && session.action==="create" && !payload.payment_url && !payload.requisites && !payload.instructions){await send(chatId,"Добавьте хотя бы один вариант: инструкцию, ссылку или реквизиты. Форма закрыта; начните добавление заново.");return new Response("ok");}
        if(table==="promo_codes" && session.action==="create" && payload.discount_type==="percent" && Number(payload.discount_value)>100){await send(chatId,"Процент скидки не может превышать 100%. Форма закрыта; начните заново.");return new Response("ok");}
        const write= session.action==="create"
          ? await db.from(table).insert({...payload,is_active:false}).select("id").single()
          : await db.from(table).update(payload).eq("id",session.entity_id).select("id").maybeSingle();
        await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",fromId);
        if(write.error||!write.data) await send(chatId,"Не удалось сохранить изменения. Проверьте обязательные поля и повторите попытку.");
        else {
          await send(chatId,session.action==="create"?"Запись создана и выключена. Включите её кнопкой в карточке.":"Изменения сохранены.",{inline_keyboard:[[{text:"Открыть запись",callback_data:`item:${table}:${write.data.id}`}],[{text:"К списку",callback_data:`menu:${table==="payment_methods"?"payments":table}`}]]});
        }
      }
      return new Response("ok");
    }
  }

  if (callback) {
    const data = typeof callback.data === "string" ? callback.data : "";
    const messageId = message?.message_id;
    if (!Number.isSafeInteger(messageId) || typeof callback.id !== "string") return new Response("ok");

    if (data === "menu:home") {
      await editMessage(chatId,messageId,"<b>CROWN BILLIARDS</b>\nПанель управления. Выберите раздел:",[
        [{text:"Свободное время",callback_data:"av:rooms"}],
        [{text:"Бронирования",callback_data:"menu:bookings"}],
        [{text:"Залы",callback_data:"menu:rooms"},{text:"Услуги",callback_data:"menu:services"}],
        [{text:"Способы оплаты",callback_data:"menu:payments"}],
        [{text:"Промокоды",callback_data:"menu:promos"}],
        [{text:"Расписание клуба",callback_data:"menu:hours"}]
      ]);
      await answerCallback(callback.id);
    } else if (data === "menu:availability") {
      await editMessage(chatId,messageId,"<b>Свободное время</b>\nВыберите зал:",[[{text:"← Меню",callback_data:"menu:home"}],[{text:"Обновить список залов",callback_data:"av:rooms"}]]);
      await answerCallback(callback.id);
    } else if (data === "menu:rooms" || data === "menu:services" || data === "menu:payments" || data === "menu:promos") {
      const table:WizardTable=data==="menu:rooms"?"rooms":data==="menu:services"?"services":data==="menu:payments"?"payment_methods":"promo_codes";
      const field=table==="payment_methods"?"title":table==="promo_codes"?"code":"name";
      const {data:items,error}=await db.from(table).select("*").order("sort_order");
      if(error) await answerCallback(callback.id,"Не удалось загрузить список.");
      else {
        const keyboard=(items??[]).map((item:any)=>[{text:`${item.is_active?"🟢":"⚪"} ${String(item[field]).slice(0,48)}`,callback_data:`item:${table}:${item.id}`}]);
        keyboard.push([{text:"+ Добавить",callback_data:`add:${table}`}]);
        keyboard.push([{text:"← Меню",callback_data:"menu:home"}]);
        await editMessage(chatId,messageId,`<b>${wizardTableTitle(table)}</b>\nВыберите запись для настройки или добавьте новую.`,keyboard);
        await answerCallback(callback.id);
      }
    } else if (data.startsWith("add:")) {
      const table=data.slice(4) as WizardTable;
      if(!["rooms","services","payment_methods","promo_codes"].includes(table)) await answerCallback(callback.id,"Неизвестный раздел.");
      else {await promptWizard(chatId,fromId,table,"create",null,0,{},null);await answerCallback(callback.id);}
    } else if (data.startsWith("item:")) {
      const match=data.match(/^item:(rooms|services|payment_methods|promo_codes):([0-9a-f-]{36})$/i);
      if(!match) await answerCallback(callback.id,"Некорректная запись.");
      else {await showEntityCard(chatId,messageId,match[1] as WizardTable,match[2]);await answerCallback(callback.id);}
    } else if (data.startsWith("field:")) {
      const match=data.match(/^field:(r|s|p|c):([0-9a-f-]{36}):([a-z_]+)$/i);
      if(!match) await answerCallback(callback.id,"Некорректное поле.");
      else {
        const table=(match[1]==="r"?"rooms":match[1]==="s"?"services":match[1]==="p"?"payment_methods":"promo_codes") as WizardTable,field=wizardFields[table].find(x=>x.key===match[3]);
        if(!field) await answerCallback(callback.id,"Поле недоступно.");
        else {await promptWizard(chatId,fromId,table,"edit",field.key,0,{},match[2]);await answerCallback(callback.id);}
      }
    } else if (data.startsWith("toggle:")) {
      const match=data.match(/^toggle:(rooms|services|payment_methods|promo_codes):([0-9a-f-]{36})$/i);
      if(!match) await answerCallback(callback.id,"Некорректная кнопка.");
      else {
        const table=match[1] as WizardTable,id=match[2];
        const {data:item,error}=await db.from(table).select("is_active").eq("id",id).maybeSingle();
        if(error||!item) await answerCallback(callback.id,"Запись не найдена.");
        else {
          const {error:updateError}=await db.from(table).update({is_active:!item.is_active}).eq("id",id);
          if(updateError) await answerCallback(callback.id,"Не удалось изменить статус.");
          else {await answerCallback(callback.id,item.is_active?"Выключено.":"Включено.");await showEntityCard(chatId,messageId,table,id);}
        }
      }
    } else if (data === "menu:hours") {
      const [{data:rows},{data:tz}]=await Promise.all([
        db.from("opening_hours").select("weekday,opens_at,closes_at,is_closed").order("weekday"),
        db.from("club_settings").select("value").eq("key","timezone").maybeSingle()
      ]);
      const days=["Пн","Вт","Ср","Чт","Пт","Сб","Вс"],map=new Map((rows??[]).map((x:any)=>[x.weekday,x]));
      const keyboard=days.map((day,i)=>{const x:any=map.get(i+1);const state=!x?"⚪ не настроен":x.is_closed?"🔴 выходной":`🟢 ${String(x.opens_at).slice(0,5)}–${String(x.closes_at).slice(0,5)}`;return [{text:`${day} · ${state}`,callback_data:`hrs:day:${i+1}`}];});
      keyboard.push([{text:"← Меню",callback_data:"menu:home"}]);
      await editMessage(chatId,messageId,"<b>Расписание клуба</b>\nЧасовой пояс: <code>"+escapeHtml(String(tz?.value?.timezone??"не задан"))+"</code>\n\nВыберите день:",keyboard);
      await answerCallback(callback.id);
    } else if (data.startsWith("hrs:day:")) {
      const day=Number(data.slice(8));
      if(!Number.isInteger(day)||day<1||day>7) await answerCallback(callback.id,"Некорректный день.");
      else {
        const {data:row}=await db.from("opening_hours").select("opens_at,closes_at,is_closed").eq("weekday",day).maybeSingle();
        const dayName=["","Понедельник","Вторник","Среда","Четверг","Пятница","Суббота","Воскресенье"][day];
        const state=!row?"Не настроен":row.is_closed?"Выходной":`${String(row.opens_at).slice(0,5)}–${String(row.closes_at).slice(0,5)}`;
        await editMessage(chatId,messageId,`<b>${dayName}</b>\nТекущее расписание: ${state}\nВыберите действие:`,[
          [{text:"Установить часы работы",callback_data:`hrs:open:${day}`}],
          [{text:"Отметить выходным",callback_data:`hrs:closed:${day}`}],
          [{text:"← К дням",callback_data:"menu:hours"}]
        ]);
        await answerCallback(callback.id);
      }
    } else if (data.startsWith("hrs:closed:")) {
      const day=Number(data.slice(11));
      if(!Number.isInteger(day)||day<1||day>7) await answerCallback(callback.id,"Некорректный день.");
      else {
        const {error}=await db.from("opening_hours").upsert({weekday:day,opens_at:null,closes_at:null,is_closed:true,updated_at:new Date().toISOString()},{onConflict:"weekday"});
        if(error) await answerCallback(callback.id,"Не удалось сохранить выходной.");
        else {await answerCallback(callback.id,"День отмечен выходным.");await editMessage(chatId,messageId,"<b>Расписание обновлено</b>",[[{text:"← К расписанию",callback_data:"menu:hours"}],[{text:"В меню",callback_data:"menu:home"}]]);}
      }
    } else if (data.startsWith("hrs:open:")) {
      const day=Number(data.slice(9));
      if(!Number.isInteger(day)||day<1||day>7) await answerCallback(callback.id,"Некорректный день.");
      else {
        const keyboard:any[][]=[];
        for(let h=0;h<23;h+=4) keyboard.push(Array.from({length:Math.min(4,23-h)},(_,i)=>h+i).map(hour=>({text:`${String(hour).padStart(2,"0")}:00`,callback_data:`hrs:close:${day}:${hour}`})));
        keyboard.push([{text:"← Назад",callback_data:`hrs:day:${day}`}]);
        await editMessage(chatId,messageId,"<b>Время открытия</b>\nВыберите час:",keyboard);
        await answerCallback(callback.id);
      }
    } else if (data.startsWith("hrs:close:")) {
      const match=data.match(/^hrs:close:([1-7]):([0-2]?[0-9])$/);
      if(!match) await answerCallback(callback.id,"Некорректное время.");
      else {
        const day=Number(match[1]),open=Number(match[2]);
        if(open>22) await answerCallback(callback.id,"Время открытия должно быть раньше 23:00.");
        else {
          const keyboard:any[][]=[];
          for(let h=open+1;h<=23;h+=4) keyboard.push(Array.from({length:Math.min(4,24-h)},(_,i)=>h+i).map(hour=>({text:`${String(hour).padStart(2,"0")}:00`,callback_data:`hrs:save:${day}:${open}:${hour}`})));
          keyboard.push([{text:"← Назад",callback_data:`hrs:open:${day}`}]);
          await editMessage(chatId,messageId,"<b>Время закрытия</b>\nВыберите час:",keyboard);
          await answerCallback(callback.id);
        }
      }
    } else if (data.startsWith("hrs:save:")) {
      const match=data.match(/^hrs:save:([1-7]):([0-2]?[0-9]):([0-2]?[0-9])$/);
      if(!match) await answerCallback(callback.id,"Некорректное расписание.");
      else {
        const day=Number(match[1]),open=Number(match[2]),close=Number(match[3]);
        if(open>=close||close>23) await answerCallback(callback.id,"Время закрытия должно быть позже открытия.");
        else {
          const pad=(n:number)=>String(n).padStart(2,"0");
          const {error}=await db.from("opening_hours").upsert({weekday:day,opens_at:`${pad(open)}:00`,closes_at:`${pad(close)}:00`,is_closed:false,updated_at:new Date().toISOString()},{onConflict:"weekday"});
          if(error) await answerCallback(callback.id,"Не удалось сохранить часы работы.");
          else {await answerCallback(callback.id,"Расписание сохранено.");await editMessage(chatId,messageId,`<b>Сохранено</b>\n${pad(open)}:00–${pad(close)}:00`,[[{text:"← К расписанию",callback_data:"menu:hours"}],[{text:"В меню",callback_data:"menu:home"}]]);}
        }
      }
    } else if (data === "menu:bookings") {
      const [{data:rows,error},{data:tz}]=await Promise.all([
        db.from("bookings").select("public_code,customer_name,starts_at,duration_minutes,status,deposit_amount").in("status",["pending_payment","awaiting_manual_review","confirmed"]).gte("starts_at",new Date().toISOString()).order("starts_at").limit(10),
        db.from("club_settings").select("value").eq("key","timezone").maybeSingle()
      ]);
      const zone=tz?.value?.timezone;
      const lines=(rows??[]).map((b:any)=>`<b>${escapeHtml(b.public_code)}</b> — ${escapeHtml(b.customer_name)}\n${new Date(b.starts_at).toLocaleString("ru-RU",{timeZone:zone})}, ${b.duration_minutes} мин.\n${escapeHtml(b.status)} · предоплата ${b.deposit_amount} ₽`);
      const keyboard:any[][]=[];
      for(const b of (rows??[])) if(b.status==="awaiting_manual_review") keyboard.push([{text:`Подтвердить ${b.public_code}`,callback_data:`booking:approve:${b.public_code}`},{text:"Отклонить",callback_data:`booking:reject:${b.public_code}`}]);
      keyboard.push([{text:"Обновить",callback_data:"menu:bookings"},{text:"← Меню",callback_data:"menu:home"}]);
      await editMessage(chatId,messageId,error||!zone?"Не удалось загрузить бронирования.":"<b>Ближайшие бронирования</b>\n\n"+(lines.join("\n\n")||"Активных броней нет."),keyboard);
      await answerCallback(callback.id);
    } else if (data.startsWith("booking:")) {
      const match=data.match(/^booking:(approve|reject):([A-F0-9]{8,16})$/i);
      if(!match) await answerCallback(callback.id,"Некорректное действие.");
      else {
        const approve=match[1]==="approve",code=match[2];
        const {error}=await db.rpc("admin_review_booking_payment",{p_telegram_user_id:fromId,p_booking_code:code,p_approve:approve,p_comment:approve?"Подтверждено администратором в Telegram":"Отклонено администратором в Telegram"});
        if(error) await answerCallback(callback.id,"Не удалось обработать оплату. Обновите список.");
        else {await answerCallback(callback.id,approve?"Оплата подтверждена.":"Оплата отклонена.");await editMessage(chatId,messageId,approve?`Бронь <b>${escapeHtml(code)}</b> подтверждена.`:`Оплата брони <b>${escapeHtml(code)}</b> отклонена. Клиенту доступно повторное внесение предоплаты в течение 10 минут.`,[[{text:"К списку бронирований",callback_data:"menu:bookings"}],[{text:"В меню",callback_data:"menu:home"}]]);}
      }
    } else if (data === "av:rooms") {
      const { data: rooms, error } = await db.from("rooms")
        .select("id, name").eq("is_active", true).order("sort_order");
      if (error || !rooms?.length) {
        await answerCallback(callback.id, "Активные залы не найдены.");
      } else {
        const keyboard = rooms.map((room: any) => [{
          text: room.name.slice(0, 60), callback_data: `av:r:${room.id}`,
        }]);
        await editMessage(chatId, messageId, "<b>Свободное время</b>\nВыберите зал:", keyboard);
        await answerCallback(callback.id);
      }
    } else if (data.startsWith("av:r:")) {
      const roomId = data.slice(5);
      if (!/^[0-9a-f-]{36}$/i.test(roomId)) {
        await answerCallback(callback.id, "Некорректный зал.");
      } else {
        const { data: room } = await db.from("rooms").select("name").eq("id", roomId).eq("is_active", true).maybeSingle();
        if (!room) await answerCallback(callback.id, "Зал не найден или выключен.");
        else {
          await editMessage(chatId, messageId, `<b>${escapeHtml(room.name)}</b>\nВыберите дату:`, [[
            { text: "Сегодня", callback_data: `av:d:${roomId}:0` },
            { text: "Завтра", callback_data: `av:d:${roomId}:1` },
            { text: "Послезавтра", callback_data: `av:d:${roomId}:2` },
          ], [{ text: "← Залы", callback_data: "av:rooms" }]]);
          await answerCallback(callback.id);
        }
      }
    } else if (data.startsWith("av:d:")) {
      const match = data.match(/^av:d:([0-9a-f-]{36}):([0-2])$/i);
      if (!match) await answerCallback(callback.id, "Некорректная дата.");
      else {
        await showAvailabilityGrid(chatId, messageId, match[1], Number(match[2]));
        await answerCallback(callback.id);
      }
    } else if (data.startsWith("av:t:")) {
      const match = data.match(/^av:t:([0-9a-f-]{36}):([0-2]):(\d|1\d|2[0-3])$/i);
      if (!match) await answerCallback(callback.id, "Некорректный час.");
      else {
        const roomId = match[1];
        const offset = Number(match[2]);
        const hour = Number(match[3]);
        const timezoneResult = await db.from("club_settings").select("value").eq("key", "timezone").maybeSingle();
        const timezone = timezoneResult.data?.value?.timezone;
        if (!timezone) await answerCallback(callback.id, "Сначала настройте часовой пояс клуба.");
        else {
          const date = localDateAtOffset(String(timezone), offset);
          const { data: grid, error: gridError } = await db.rpc("get_room_hour_grid", {
            p_room_id: roomId, p_local_date: date,
          });
          const current = Array.isArray(grid) ? grid.find((item: any) => Number(item.hour_number) === hour) : null;
          if (gridError || !current) {
            await answerCallback(callback.id, "Не удалось проверить статус часа.");
          } else if (current.status !== "available" && current.status !== "blocked") {
            const reason = current.status === "booked" ? "На этот час уже есть бронь." :
              current.status === "outside_hours" ? "Этот час вне расписания клуба." : "Прошедшее время нельзя изменить.";
            await answerCallback(callback.id, reason);
          } else {
            const { error } = await db.rpc("set_room_hour_block", {
              p_room_id: roomId, p_local_date: date, p_hour: hour,
              p_blocked: current.status === "available", p_telegram_user_id: fromId,
            });
            if (error) await answerCallback(callback.id, error.message.includes("booking") ?
              "Нельзя закрыть час: он пересекается с существующей бронью." :
              "Не удалось изменить доступность часа.");
            else {
              await showAvailabilityGrid(chatId, messageId, roomId, offset);
              await answerCallback(callback.id, current.status === "available" ? "Час закрыт." : "Час снова доступен.");
            }
          }
        }
      }
    } else {
      await answerCallback(callback.id, "Кнопка устарела. Вернитесь в главное меню.");
    }
    return new Response("ok");
  }

  if (text === "/start" || text === "/help") {
    await send(chatId,"<b>CROWN BILLIARDS</b>\nПанель управления. Выберите раздел:",{
      inline_keyboard:[
        [{text:"Свободное время",callback_data:"av:rooms"}],
        [{text:"Бронирования",callback_data:"menu:bookings"}],
        [{text:"Залы",callback_data:"menu:rooms"},{text:"Услуги",callback_data:"menu:services"}],
        [{text:"Способы оплаты",callback_data:"menu:payments"}],
        [{text:"Расписание клуба",callback_data:"menu:hours"}]
      ]
    });
  } else if (text === "/hours") {
    const [{ data: rows, error: hoursError }, { data: tzRow, error: tzError }] = await Promise.all([
      db.from("opening_hours").select("weekday, opens_at, closes_at, is_closed").order("weekday"),
      db.from("club_settings").select("value").eq("key", "timezone").maybeSingle(),
    ]);
    if (hoursError || tzError) {
      await send(chatId, "Не удалось загрузить расписание. Проверьте, что миграция расписания применена.");
    } else {
      const days = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
      const byDay = new Map((rows ?? []).map((r: any) => [r.weekday, r]));
      const lines = days.map((day, index) => {
        const row: any = byDay.get(index + 1);
        if (!row) return "⚪ " + day + " — не настроен";
        if (row.is_closed) return "🔴 " + day + " — выходной";
        return "🟢 " + day + " — " + String(row.opens_at).slice(0, 5) + "–" + String(row.closes_at).slice(0, 5);
      });
      const timezone = tzRow?.value?.timezone ?? "НЕ ЗАДАН";
      await send(chatId, "<b>Расписание CROWN BILLIARDS</b>\nЧасовой пояс: <code>" +
        escapeHtml(String(timezone)) + "</code>\n\n" + lines.join("\n") +
        "\n\nДень: 1=Пн, 2=Вт, 3=Ср, 4=Чт, 5=Пт, 6=Сб, 7=Вс.");
    }
  } else if (text.startsWith("/hours_set ")) {
    const parts = text.slice(11).split("|").map((v: string) => v.trim());
    const weekday = Number(parts[0]);
    const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (parts.length !== 3 || !Number.isInteger(weekday) || weekday < 1 || weekday > 7 ||
        !timePattern.test(parts[1]) || !timePattern.test(parts[2]) || parts[2] <= parts[1]) {
      await send(chatId, "Формат: /hours_set ДЕНЬ | ЧЧ:ММ | ЧЧ:ММ\nПример: /hours_set 1 | 10:00 | 23:00\nДни: 1=Пн ... 7=Вс. Время закрытия должно быть позже времени открытия в тот же день.");
    } else {
      const { error } = await db.from("opening_hours").upsert({
        weekday, opens_at: parts[1], closes_at: parts[2], is_closed: false,
        updated_at: new Date().toISOString(),
      }, { onConflict: "weekday" });
      await send(chatId, error ? "Не удалось сохранить часы работы." :
        "Часы сохранены: " + ["", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"][weekday] +
        " " + parts[1] + "–" + parts[2] + ".");
    }
  } else if (text.startsWith("/hours_closed ")) {
    const weekday = Number(text.slice(14).trim());
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
      await send(chatId, "Формат: /hours_closed ДЕНЬ (1=Пн ... 7=Вс)");
    } else {
      const { error } = await db.from("opening_hours").upsert({
        weekday, opens_at: null, closes_at: null, is_closed: true,
        updated_at: new Date().toISOString(),
      }, { onConflict: "weekday" });
      await send(chatId, error ? "Не удалось отметить день выходным." :
        ["", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"][weekday] + " отмечен как выходной.");
    }
  } else if (text.startsWith("/timezone ")) {
    const timezone = text.slice(10).trim();
    let validTimezone = false;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
      validTimezone = true;
    } catch {
      validTimezone = false;
    }
    if (!validTimezone || timezone.length > 100) {
      await send(chatId, "Укажите действующий IANA часовой пояс. Пример формата: /timezone Europe/Moscow");
    } else {
      const { error } = await db.from("club_settings").upsert({
        key: "timezone", value: { timezone }, updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
      await send(chatId, error ? "Не удалось сохранить часовой пояс." :
        "Часовой пояс клуба сохранён: <code>" + escapeHtml(timezone) + "</code>.");
    }
  } else if (text === "/rooms") {
    const { data, error } = await db.from("rooms")
      .select("name, capacity, hourly_rate, is_active")
      .order("sort_order");
    if (error) {
      await send(chatId, "Не удалось загрузить залы.");
    } else if (!data?.length) {
      await send(chatId, "Залы ещё не добавлены. Добавьте их после настройки панели управления.");
    } else {
      const lines = data.map((room) =>
        `${room.is_active ? "🟢" : "⚪"} <b>${escapeHtml(room.name)}</b>\nВместимость: ${room.capacity}\nЦена/час: ${room.hourly_rate} ₽`
      );
      await send(chatId, lines.join("\n\n"));
    }
  } else if (text.startsWith("/room_add ")) {
    const parts = text.slice(10).split("|").map((v: string) => v.trim());
    const capacity = Number(parts[1]);
    const rate = Number(parts[2]);
    if (parts.length !== 3 || !parts[0] || !Number.isInteger(capacity) || capacity < 1 || capacity > 100 || !Number.isFinite(rate) || rate < 0) {
      await send(chatId, "Формат: /room_add Название | вместимость | цена/час");
    } else {
      const { data, error } = await db.from("rooms").insert({
        name: parts[0].slice(0, 100), capacity, hourly_rate: rate, is_active: false
      }).select("id, name").single();
      await send(chatId, error ? "Не удалось создать зал: " + escapeHtml(error.message) :
        `Создан зал <b>${escapeHtml(data.name)}</b>. ID: <code>${data.id}</code>. Он выключен до публикации командой /room_toggle.`);
    }
  } else if (text.startsWith("/room_price ")) {
    const parts = text.slice(12).split("|").map((v: string) => v.trim());
    const rate = Number(parts[1]);
    if (parts.length !== 2 || !/^[0-9a-f-]{36}$/i.test(parts[0]) || !Number.isFinite(rate) || rate < 0) {
      await send(chatId, "Формат: /room_price UUID | новая_цена_за_час");
    } else {
      const { data, error } = await db.from("rooms").update({ hourly_rate: rate }).eq("id", parts[0]).select("name").maybeSingle();
      await send(chatId, error ? "Ошибка изменения цены." : !data ? "Зал не найден." : `Цена зала <b>${escapeHtml(data.name)}</b> обновлена: ${rate} ₽/час.`);
    }
  } else if (text.startsWith("/room_toggle ")) {
    const id = text.slice(13).trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      await send(chatId, "Формат: /room_toggle UUID");
    } else {
      const { data: room, error: readError } = await db.from("rooms").select("is_active, name").eq("id", id).maybeSingle();
      if (readError || !room) await send(chatId, "Зал не найден.");
      else {
        const { error } = await db.from("rooms").update({ is_active: !room.is_active }).eq("id", id);
        await send(chatId, error ? "Не удалось изменить статус зала." :
          `Зал <b>${escapeHtml(room.name)}</b> теперь ${room.is_active ? "выключен" : "включён"}.`);
      }
    }
  } else if (text === "/services") {
    const { data, error } = await db.from("services").select("id, name, price, unit, is_active").order("sort_order");
    if (error) await send(chatId, "Не удалось загрузить услуги.");
    else if (!data?.length) await send(chatId, "Услуг пока нет.");
    else await send(chatId, data.map((s: any) =>
      `${s.is_active ? "🟢" : "⚪"} <b>${escapeHtml(s.name)}</b> — ${s.price} ₽ / ${escapeHtml(s.unit)}\nID: <code>${s.id}</code>`
    ).join("\n\n"));
  } else if (text.startsWith("/service_add ")) {
    const parts = text.slice(13).split("|").map((v: string) => v.trim());
    const price = Number(parts[1]);
    if (parts.length !== 3 || !parts[0] || !Number.isFinite(price) || price < 0 || !parts[2]) {
      await send(chatId, "Формат: /service_add Название | цена | единица");
    } else {
      const { data, error } = await db.from("services").insert({
        name: parts[0].slice(0, 100), price, unit: parts[2].slice(0, 30), is_active: false
      }).select("id, name").single();
      await send(chatId, error ? "Не удалось создать услугу: " + escapeHtml(error.message) :
        `Услуга <b>${escapeHtml(data.name)}</b> создана и выключена. ID: <code>${data.id}</code>. Включите её командой /service_toggle UUID.`);
    }
  } else if (text.startsWith("/service_price ")) {
    const parts = text.slice(14).split("|").map((v: string) => v.trim());
    const price = Number(parts[1]);
    if (parts.length !== 2 || !/^[0-9a-f-]{36}$/i.test(parts[0]) || !Number.isFinite(price) || price < 0) {
      await send(chatId, "Формат: /service_price UUID | новая_цена");
    } else {
      const { data, error } = await db.from("services").update({ price }).eq("id", parts[0]).select("name").maybeSingle();
      await send(chatId, error ? "Не удалось изменить цену услуги." : !data ? "Услуга не найдена." :
        `Цена услуги <b>${escapeHtml(data.name)}</b> обновлена: ${price} ₽.`);
    }
  } else if (text.startsWith("/service_toggle ")) {
    const id = text.slice(16).trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) await send(chatId, "Формат: /service_toggle UUID");
    else {
      const { data: item, error: readError } = await db.from("services").select("is_active, name").eq("id", id).maybeSingle();
      if (readError || !item) await send(chatId, "Услуга не найдена.");
      else {
        const { error } = await db.from("services").update({ is_active: !item.is_active }).eq("id", id);
        await send(chatId, error ? "Не удалось изменить статус услуги." :
          `Услуга <b>${escapeHtml(item.name)}</b> теперь ${item.is_active ? "выключена" : "включена"}.`);
      }
    }
  } else if (text === "/payments") {
    const { data, error } = await db.from("payment_methods").select("id, title, is_active").order("sort_order");
    if (error) await send(chatId, "Не удалось загрузить способы оплаты.");
    else if (!data?.length) await send(chatId, "Способы оплаты ещё не добавлены.");
    else await send(chatId, data.map((p: any) =>
      `${p.is_active ? "🟢" : "⚪"} <b>${escapeHtml(p.title)}</b>\nID: <code>${p.id}</code>`
    ).join("\n\n"));
  } else if (text.startsWith("/payment_toggle ")) {
    const id = text.slice(16).trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) await send(chatId, "Формат: /payment_toggle UUID");
    else {
      const { data: item, error: readError } = await db.from("payment_methods").select("is_active, title").eq("id", id).maybeSingle();
      if (readError || !item) await send(chatId, "Способ оплаты не найден.");
      else {
        const { error } = await db.from("payment_methods").update({ is_active: !item.is_active }).eq("id", id);
        await send(chatId, error ? "Не удалось изменить статус способа оплаты." :
          `Способ оплаты <b>${escapeHtml(item.title)}</b> теперь ${item.is_active ? "выключен" : "включён"}.`);
      }
    }
  } else if (text.startsWith("/payment_add ")) {
    const parts = text.slice(13).split("|").map((v: string) => v.trim());
    if (parts.length !== 4 || !parts[0] || (!parts[1] && !parts[2] && !parts[3])) {
      await send(chatId, "Формат: /payment_add Название | инструкция | ссылка | реквизиты");
    } else {
      const { data, error } = await db.from("payment_methods").insert({
        title: parts[0].slice(0, 100), instructions: parts[1].slice(0, 1000),
        payment_url: parts[2] || null, requisites: parts[3] || null, is_active: false
      }).select("id, title").single();
      await send(chatId, error ? "Не удалось сохранить способ оплаты: " + escapeHtml(error.message) :
        `Способ оплаты <b>${escapeHtml(data.title)}</b> сохранён выключенным. ID: <code>${data.id}</code>. Включите его командой /payment_toggle UUID.`);
    }
  } else if (text === "/bookings") {
    const [{ data, error }, { data: tzRow }] = await Promise.all([
      db.from("bookings")
        .select("public_code, customer_name, customer_phone, starts_at, duration_minutes, status, deposit_amount")
        .in("status", ["pending_payment", "awaiting_manual_review", "confirmed"])
        .gte("starts_at", new Date().toISOString())
        .order("starts_at")
        .limit(10),
      db.from("club_settings").select("value").eq("key", "timezone").maybeSingle(),
    ]);
    const timezone = tzRow?.value?.timezone;
    if (error) {
      await send(chatId, "Не удалось загрузить бронирования.");
    } else if (!data?.length) {
      await send(chatId, "Ближайших активных бронирований нет.");
    } else if (!timezone) {
      await send(chatId, "Сначала задайте часовой пояс клуба командой /timezone Region/City.");
    } else {
      const lines = data.map((b) =>
        `<b>${escapeHtml(b.public_code)}</b> — ${escapeHtml(b.customer_name)}\n${new Date(b.starts_at).toLocaleString("ru-RU", { timeZone: timezone })}, ${b.duration_minutes} мин.\nТелефон: ${escapeHtml(b.customer_phone)}\nСтатус: ${b.status}\nПредоплата: ${b.deposit_amount} ₽`
      );
      await send(chatId, lines.join("\n\n"));
    }
  } else if (text.startsWith("/confirm ") || text.startsWith("/reject ")) {
    const [command, code] = text.split(/\s+/, 2);
    if (!code || !/^[A-F0-9]{8,16}$/i.test(code)) {
      await send(chatId, "Формат: /confirm КОД или /reject КОД");
    } else {
      const approve = command === "/confirm";
      const { data, error } = await db.rpc("admin_review_booking_payment", {
        p_telegram_user_id: fromId,
        p_booking_code: code,
        p_approve: approve,
        p_comment: approve ? "Подтверждено администратором в Telegram" : "Отклонено администратором в Telegram",
      });
      if (error) {
        await send(chatId, "Не удалось обработать оплату: " + escapeHtml(error.message));
      } else {
        const result = Array.isArray(data) ? data[0] : data;
        await send(chatId, approve
          ? `Оплата брони <b>${escapeHtml(result.booking_code)}</b> подтверждена. Бронь активна.`
          : `Оплата брони <b>${escapeHtml(result.booking_code)}</b> отклонена. Клиенту нужно повторить оплату в течение 10 минут.`);
      }
    }
  } else {
    await send(chatId, "<b>CROWN BILLIARDS</b>\nВыберите действие на кнопках ниже:", { inline_keyboard: [\n      [{ text: "Свободное время", callback_data: "av:rooms" }],\n      [{ text: "Бронирования", callback_data: "menu:bookings" }],\n      [{ text: "Залы", callback_data: "menu:rooms" }, { text: "Услуги", callback_data: "menu:services" }],\n      [{ text: "Способы оплаты", callback_data: "menu:payments" }],\n      [{ text: "Расписание клуба", callback_data: "menu:hours" }]\n    ] });
  }

  return new Response("ok");
});

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
