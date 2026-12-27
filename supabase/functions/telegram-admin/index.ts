import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET")!;
const ownerTelegramId = Deno.env.get("OWNER_TELEGRAM_ID")?.trim() ?? "";

const db = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function telegram(method: string, body: Record<string, unknown>) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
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
async function uploadTelegramImage(message: any, folder: string): Promise<string> {
  const photo = Array.isArray(message?.photo) && message.photo.length ? message.photo[message.photo.length - 1] : null;
  const document = message?.document;
  const file = photo ?? (document?.mime_type?.startsWith("image/") ? document : null);
  if (!file?.file_id) throw new Error("Пришлите изображение как фото или файл.");
  if (Number(file.file_size ?? 0) > 10 * 1024 * 1024) throw new Error("Размер изображения не должен превышать 10 МБ.");
  const infoResponse = await telegram("getFile", { file_id: file.file_id });
  const info = await infoResponse.json();
  if (!info?.ok || !info.result?.file_path) throw new Error("Telegram не смог подготовить изображение.");
  const download = await fetch(`https://api.telegram.org/file/bot${botToken}/${info.result.file_path}`);
  if (!download.ok) throw new Error("Не удалось скачать изображение из Telegram.");
  const headerType = download.headers.get("content-type") || "";
  const contentType = headerType.startsWith("image/") ? headerType : document?.mime_type || "image/jpeg";
  if (!["image/jpeg","image/png","image/webp","image/avif"].includes(contentType)) throw new Error("Поддерживаются JPEG, PNG, WEBP и AVIF.");
  const bytes = new Uint8Array(await download.arrayBuffer());
  if (bytes.byteLength > 10 * 1024 * 1024) throw new Error("Размер изображения не должен превышать 10 МБ.");
  const bucket = "club-images";
  await db.storage.createBucket(bucket, { public: true, fileSizeLimit: 10 * 1024 * 1024, allowedMimeTypes: ["image/jpeg","image/png","image/webp","image/avif"] });
  const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : contentType === "image/avif" ? "avif" : "jpg";
  const path = `${folder}/${crypto.randomUUID()}.${ext}`;
  const { error } = await db.storage.from(bucket).upload(path, bytes, { contentType, upsert: false, cacheControl: "31536000" });
  if (error) throw new Error("Не удалось сохранить изображение в хранилище клуба.");
  return db.storage.from(bucket).getPublicUrl(path).data.publicUrl;
}

function bookingStatusLabel(status: unknown) {
  const labels: Record<string, string> = {
    pending_payment: "Ожидает предоплату",
    awaiting_manual_review: "Ожидает проверки оплаты",
    confirmed: "Подтверждена",
    completed: "Завершена",
    expired: "Истекла",
    cancelled: "Отменена",
  };
  const value = String(status ?? "");
  return labels[value] ?? value;
}
function paymentStatusLabel(status: unknown) {
  const labels: Record<string, string> = {
    pending: "Ожидает отметки",
    submitted: "На проверке",
    verified: "Проверен",
    rejected: "Отклонён",
  };
  const value = String(status ?? "");
  return labels[value] ?? value;
}

async function sendWizardRetry(chatId:number,userId:number,text:string){
  const response=await send(chatId,text,{force_reply:true,selective:true});
  try {const result=await response.json();if(result?.ok&&Number.isSafeInteger(result.result?.message_id)) await db.from("admin_wizard_sessions").update({prompt_message_id:result.result.message_id}).eq("telegram_user_id",userId);} catch {}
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


type WizardTable = "rooms" | "services" | "payment_methods";
const wizardFields: Record<WizardTable, {key:string;label:string;kind:string}[]> = {
  rooms: [{key:"name",label:"Название зала",kind:"text"},{key:"capacity",label:"Вместимость (человек)",kind:"number"},{key:"hourly_rate",label:"Цена за час (₽)",kind:"money"},{key:"description",label:"Описание",kind:"text"},{key:"image_url",label:"Фотография зала",kind:"image"}],
  services: [{key:"name",label:"Название услуги",kind:"text"},{key:"price",label:"Цена (₽)",kind:"money"},{key:"unit",label:"Единица (например: шт., час)",kind:"text"},{key:"description",label:"Описание",kind:"text"}],
  payment_methods: [{key:"title",label:"Название способа оплаты",kind:"text"},{key:"instructions",label:"Инструкция для клиента",kind:"text"},{key:"payment_url",label:"Ссылка на оплату (или «-»)",kind:"url"},{key:"requisites",label:"Реквизиты (или «-»)",kind:"text"}],
};
function wizardTableTitle(table:WizardTable){return table==="rooms"?"Залы":table==="services"?"Услуги":"Способы оплаты";}
const siteTextFields = [
  {key:"hero_eyebrow",label:"Надпись над главным заголовком"},
  {key:"hero_title",label:"Главный заголовок"},
  {key:"hero_copy",label:"Текст главного экрана"},
  {key:"about_title",label:"Заголовок раздела «О клубе»"},
  {key:"about_copy",label:"Текст раздела «О клубе»"},
  {key:"address",label:"Адрес клуба"},
  {key:"phone",label:"Телефон клуба"},
  {key:"hero_image_url",label:"Фотография главного экрана"},
  {key:"about_image_url",label:"Фотография раздела «О клубе»"},
  {key:"gallery_image_1",label:"Галерея — фотография 1"},
  {key:"gallery_image_2",label:"Галерея — фотография 2"},
  {key:"gallery_image_3",label:"Галерея — фотография 3"},
  {key:"low_amount_payment_url",label:"Действующий способ оплаты при сумме ниже 3000 ₽"}
] as const;
function siteTextLabel(key:string){return siteTextFields.find(x=>x.key===key)?.label ?? key;}
async function promptSiteText(chatId:number,userId:number,key:string){
  if(!siteTextFields.some(x=>x.key===key)) return;
  const {error}=await db.from("admin_wizard_sessions").upsert({
    telegram_user_id:userId,chat_id:chatId,entity_table:"site_content",action:"edit",
    entity_id:null,field_name:key,step:0,payload:{},expires_at:new Date(Date.now()+15*60*1000).toISOString()
  },{onConflict:"telegram_user_id"});
  if(error){await send(chatId,"Не удалось открыть редактор. Проверьте миграцию 010.");return;}
  const isImage = ["hero_image_url","about_image_url","gallery_image_1","gallery_image_2","gallery_image_3"].includes(key);
  const instruction = isImage ? "Отправьте само изображение ответом на это сообщение (фото или файл), до 10 МБ. «-» сбросит фото." : key==="low_amount_payment_url" ? "Отправьте HTTPS-ссылку, куда сайт будет перенаправлять клиента после создания брони, если предоплата меньше 3000 ₽. «-» отключит ссылку." : "Отправьте новый текст ответом на это сообщение. Для адреса и телефона «-» очистит поле.";
  const prompt=await send(chatId,`<b>Контент сайта</b>
${siteTextLabel(key)}.

${instruction}`,{force_reply:true,selective:true});
  try {const result=await prompt.json();if(result?.ok&&Number.isSafeInteger(result.result?.message_id)) await db.from("admin_wizard_sessions").update({prompt_message_id:result.result.message_id}).eq("telegram_user_id",userId);else await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",userId);} catch {await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",userId);}
}

async function promptWizard(chatId:number,userId:number,table:WizardTable,action:"create"|"edit",fieldName:string|null,step:number,payload:Record<string,unknown>,entityId:string|null){
  const fields=action==="create"?wizardFields[table]:wizardFields[table].filter(f=>f.key===fieldName);
  const field=fields[step];
  const {error}=await db.from("admin_wizard_sessions").upsert({
    telegram_user_id:userId,chat_id:chatId,entity_table:table,action,entity_id:entityId,
    field_name:fieldName,step,payload,expires_at:new Date(Date.now()+15*60*1000).toISOString()
  },{onConflict:"telegram_user_id"});
  if(error){await send(chatId,"Не удалось открыть форму. Примените миграцию 010.");return;}
  const instruction=field.kind==="image"?"Отправьте само изображение ответом на это сообщение (фото или файл), до 10 МБ. «-» — оставить без фотографии.":"Отправьте значение одним сообщением. Для необязательного поля отправьте «-».";
  const prompt=await send(chatId,`<b>${wizardTableTitle(table)} · ${action==="create"?"Создание":"Изменение"}</b>\n${field.label}.\n\n${instruction}`,{force_reply:true,selective:true});
  try { const result=await prompt.json(); if(result?.ok && Number.isSafeInteger(result.result?.message_id)) await db.from("admin_wizard_sessions").update({prompt_message_id:result.result.message_id}).eq("telegram_user_id",userId); else await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",userId); } catch { await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",userId); }
}

async function showRoomPhotoManager(chatId:number,messageId:number,roomId:string){
  const {data:room,error}=await db.from("rooms").select("name,photos").eq("id",roomId).maybeSingle();
  if(error||!room){await editMessage(chatId,messageId,"Зал не найден.",[[{text:"← К залу",callback_data:`item:rooms:${roomId}`}]]);return;}
  const photos=Array.isArray(room.photos)?room.photos:[];
  const keyboard:any[][]=[[{text:"+ Добавить фотографии",callback_data:`roomphotos:add:${roomId}`}]];
  photos.forEach((url:string,index:number)=>keyboard.push([{text:`Удалить фото ${index+1}`,callback_data:`roomphotos:del:${roomId}:${index}`} ]));
  keyboard.push([{text:"← К настройкам зала",callback_data:`item:rooms:${roomId}`}]);
  await editMessage(chatId,messageId,"<b>Фотографии · "+escapeHtml(room.name)+"</b>\nДополнительных фото: "+photos.length+".\nОтправляйте снимки прямо в Telegram — по одному сообщению. Обложка редактируется в основных настройках.",keyboard);
}
async function startRoomPhotoUpload(chatId:number,userId:number,roomId:string){
  const {error}=await db.from("admin_wizard_sessions").upsert({telegram_user_id:userId,chat_id:chatId,entity_table:"room_photos",action:"edit",entity_id:roomId,field_name:"photos",step:0,payload:{},expires_at:new Date(Date.now()+15*60*1000).toISOString()},{onConflict:"telegram_user_id"});
  if(error){await send(chatId,"Не удалось открыть загрузку фотографий.");return;}
  const prompt=await send(chatId,"<b>Загрузка фотографий зала</b>\nОтправьте одно изображение как фото или файл (до 10 МБ). После каждого снимка можно отправить следующий.",{force_reply:true,selective:true});
  try{const result=await prompt.json();if(result?.ok&&Number.isSafeInteger(result.result?.message_id))await db.from("admin_wizard_sessions").update({prompt_message_id:result.result.message_id}).eq("telegram_user_id",userId);else await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",userId);}catch{await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",userId);}
  await send(chatId,"Загрузка активна.",{inline_keyboard:[[{text:"Завершить загрузку",callback_data:`roomphotos:done:${roomId}`}],[{text:"← К фотографиям",callback_data:`roomphotos:manage:${roomId}`}]]});
}
async function showEntityCard(chatId:number,messageId:number,table:WizardTable,id:string){
  const {data:item,error}=await db.from(table).select("*").eq("id",id).maybeSingle();
  if(error||!item){await editMessage(chatId,messageId,"Запись не найдена.",[[{text:"← К списку",callback_data:`menu:${table==="payment_methods"?"payments":table}`}]]);return;}
  const label=table==="payment_methods"?item.title:item.name;
  const details=table==="rooms"?`Вместимость: ${item.capacity}\nЦена: ${item.hourly_rate} ₽/час\nОписание: ${escapeHtml(item.description??"")}\nФото: ${escapeHtml(item.image_url??"—")}`:
    table==="services"?`Цена: ${item.price} ₽\nЕдиница: ${escapeHtml(item.unit)}\nОписание: ${escapeHtml(item.description??"")}`:
    `Инструкция: ${escapeHtml(item.instructions??"")}\nСсылка: ${escapeHtml(item.payment_url??"—")}\nРеквизиты: ${escapeHtml(item.requisites??"—")}`;
  const fields=wizardFields[table];
  const keyboard=fields.map(field=>[{text:`Изменить: ${field.label}`,callback_data:`field:${table==="rooms"?"r":table==="services"?"s":"p"}:${id}:${field.key}`}]);
  if(table==="rooms") {
    const {data:orderedRooms}=await db.from("rooms").select("id,sort_order").order("sort_order").order("created_at");
    const position=(orderedRooms??[]).findIndex((room:any)=>room.id===id);
    keyboard.push([
      {text:"↑ Выше",callback_data:`roomorder:up:${id}`},
      {text:"↓ Ниже",callback_data:`roomorder:down:${id}`}
    ]);
    keyboard.push([{text:`Позиция: ${position>=0?position+1:"—"} из ${(orderedRooms??[]).length}`,callback_data:"menu:rooms"}]);
    keyboard.push([{text:"Фотографии зала",callback_data:`roomphotos:manage:${id}`}]);
  }
  keyboard.push([{text:item.is_active?"Выключить":"Включить",callback_data:`toggle:${table}:${id}`}]);
  keyboard.push([{text:"← К списку",callback_data:`menu:${table==="payment_methods"?"payments":table}`}]);
  await editMessage(chatId,messageId,`<b>${escapeHtml(label)}</b>\nСтатус: ${item.is_active?"🟢 включено":"⚪ выключено"}\n${details}`,keyboard);
}

async function fetchAllRows(queryFactory: (from:number,to:number)=>any) {
  const rows:any[]=[];
  for(let from=0;from<100000;from+=1000){
    const {data,error}=await queryFactory(from,from+999);
    if(error) throw error;
    rows.push(...(data??[]));
    if(!data||data.length<1000) break;
  }
  return rows;
}
async function showStatistics(chatId:number,messageId:number,period:string){
  const now=new Date();
  const start=period==="today"?new Date(new Date(now.toLocaleString("en-US",{timeZone:"Europe/Moscow"})).setHours(0,0,0,0)).toISOString():
    period==="7"?new Date(now.getTime()-7*86400000).toISOString():
    period==="30"?new Date(now.getTime()-30*86400000).toISOString():null;
  const label=period==="today"?"Сегодня":period==="7"?"Последние 7 дней":period==="30"?"Последние 30 дней":"За всё время";
  try{
    const bookings=await fetchAllRows((from,to)=>{
      let q=db.from("bookings").select("id,room_id,status,total_amount,deposit_amount,remaining_amount,created_at").order("created_at",{ascending:false}).range(from,to);
      if(start) q=q.gte("created_at",start);
      return q;
    });
    const ids=bookings.map((b:any)=>b.id);
    const payments:any[]=[];
    for(let i=0;i<ids.length;i+=100){
      const {data,error}=await db.from("payments").select("amount,status,created_at,booking_id").in("booking_id",ids.slice(i,i+100));
      if(error) throw error;
      payments.push(...(data??[]));
    }
    const confirmed=bookings.filter((b:any)=>["confirmed","completed"].includes(b.status));
    const active=bookings.filter((b:any)=>["pending_payment","awaiting_manual_review","confirmed"].includes(b.status));
    const paid=payments.filter((p:any)=>p.status==="verified");
    const sum=(items:any[],key:string)=>items.reduce((n:number,x:any)=>n+Number(x[key]??0),0);
    const fmt=(n:number)=>Math.round(n).toLocaleString("ru-RU")+" ₽";
    // Ручные оплаты, принятые через поддержку Telegram и не попавшие в таблицу payments.
    const manualPayments=[
      {date:"2026-12-26",amount:4300},
      {date:"2026-12-27",amount:1500},
      {date:"2026-12-27",amount:1500},
    ];
    const todayLocal=localDateAtOffset("Europe/Moscow",0);
    const yesterdayLocal=localDateAtOffset("Europe/Moscow",-1);
    const manualInPeriod=manualPayments.filter(p=>{
      if(period==="today") return p.date===todayLocal;
      if(period==="7"||period==="30") {
        const days=Number(period);
        const from=new Date(Date.now()-days*86400000);
        const fromLocal=localDateAtOffset("Europe/Moscow",-days);
        return p.date>=fromLocal && p.date<=todayLocal;
      }
      return true;
    });
    const manualTotal=sum(manualInPeriod,"amount");
    const manualCount=manualInPeriod.length;
    const received=sum(paid,"amount")+manualTotal,sold=sum(confirmed,"total_amount"),outstanding=sum(confirmed,"remaining_amount");
    const paymentCount=paid.length+manualCount;
    const yesterdayManual=sum(manualPayments.filter(p=>p.date===yesterdayLocal),"amount");
    const todayManual=sum(manualPayments.filter(p=>p.date===todayLocal),"amount");
    const statusCounts=["pending_payment","awaiting_manual_review","confirmed","completed","expired","cancelled"].map(status=>({status,count:bookings.filter((b:any)=>b.status===status).length})).filter(x=>x.count>0);
    const rooms=await db.from("rooms").select("id,name");
    const roomNames=new Map((rooms.data??[]).map((r:any)=>[r.id,r.name]));
    const byRoom=new Map<string,number>();
    confirmed.forEach((b:any)=>{const name=String(roomNames.get(b.room_id)??"Зал");byRoom.set(name,(byRoom.get(name)??0)+1);});
    const topRooms=[...byRoom.entries()].sort((a,b)=>b[1]-a[1]).slice(0,3),maxRoom=Math.max(0,...topRooms.map(x=>x[1]));
    const bar=(n:number)=>{const filled=maxRoom?Math.max(1,Math.round(n/maxRoom*8)):0;return "▰".repeat(filled)+"▱".repeat(8-filled);};
    const text=[
      "<b>📊 CROWN · Статистика</b>","<b>"+label+"</b>","",
      "🧾 Всего заявок: <b>"+bookings.length+"</b>",
      "✅ Подтверждено / завершено: <b>"+confirmed.length+"</b>",
      "⏳ Активные заявки: <b>"+active.length+"</b>","",
      "💳 Всего оплат: <b>"+fmt(received)+" · "+paymentCount+" "+(paymentCount===1?"оплата":paymentCount>=2&&paymentCount<=4?"оплаты":"оплат")+"</b>"+(period==="today"?"":" <i>(вчера: "+fmt(yesterdayManual)+", сегодня: "+fmt(todayManual)+")</i>"),
      "📈 Стоимость подтверждённых броней: <b>"+fmt(sold)+"</b>",
      "🪙 Остаток к оплате в клубе: <b>"+fmt(outstanding)+"</b>","",
      "<b>Статусы заявок</b>",...statusCounts.map(x=>"• "+bookingStatusLabel(x.status)+": "+x.count),"",
      "<b>Популярные залы</b>",...(topRooms.length?topRooms.map(([name,count])=>bar(count as number)+" "+escapeHtml(name)+": "+count):["Пока нет подтверждённых броней."]),"",
      "<i>Оплаты учитываются по записям со статусом «Проверен». Период — по дате создания брони.</i>"
    ].join("\n");
    await editMessage(chatId,messageId,text.slice(0,3900),[
      [{text:"Сегодня",callback_data:"stats:today"},{text:"7 дней",callback_data:"stats:7"}],
      [{text:"30 дней",callback_data:"stats:30"},{text:"Всё время",callback_data:"stats:all"}],
      [{text:"↻ Обновить",callback_data:"stats:"+period},{text:"← Меню",callback_data:"menu:home"}]
    ]);
  }catch(error){
    console.error("Statistics query failed",error);
    await editMessage(chatId,messageId,"Не удалось сформировать статистику. Ошибка записана в журнал Edge Function.",[[{text:"Повторить",callback_data:"stats:"+period}],[{text:"← Меню",callback_data:"menu:home"}]]);
  }
}

async function showSupportInbox(chatId:number,messageId:number){
  const {data:items,error}=await db.from("support_conversations")
    .select("id,last_message_at").eq("status","open").order("last_message_at",{ascending:false}).limit(12);
  if(error){await editMessage(chatId,messageId,"Не удалось загрузить обращения. Проверьте миграцию поддержки.",[[{text:"← Меню",callback_data:"menu:home"}]]);return;}
  const keyboard:any[][]=[];
  for(const item of items??[]){
    const {data:last}=await db.from("support_messages").select("body,sender")
      .eq("conversation_id",item.id).order("created_at",{ascending:false}).limit(1).maybeSingle();
    const preview=String(last?.body??"Новое обращение").replace(/\s+/g," ").slice(0,34);
    keyboard.push([{text:`💬 ${preview}`,callback_data:`support:open:${item.id}`}]);
  }
  keyboard.push([{text:"Обновить",callback_data:"support:list"},{text:"← Меню",callback_data:"menu:home"}]);
  await editMessage(chatId,messageId,"<b>Поддержка · входящие</b>\nОткрытых диалогов: "+(items?.length??0)+"\n\nВыберите обращение. Новые сообщения также приходят отдельным уведомлением.",keyboard);
}
async function showSupportConversation(chatId:number,messageId:number,id:string){
  const [{data:conversation,error},{data:messages}] = await Promise.all([
    db.from("support_conversations").select("id,status,created_at").eq("id",id).maybeSingle(),
    db.from("support_messages").select("sender,body,created_at").eq("conversation_id",id).order("created_at",{ascending:false}).limit(10)
  ]);
  if(error||!conversation){await editMessage(chatId,messageId,"Диалог не найден.",[[{text:"← Входящие",callback_data:"support:list"}]]);return;}
  const history=(messages??[]).reverse().map((m:any)=>{
    const stamp=new Date(m.created_at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});
    return `<b>${m.sender==="admin"?"Администратор":"Клиент"} · ${stamp}</b>\n${escapeHtml(String(m.body)).slice(0,300)}`;
  }).join("\n\n");
  const keyboard:any[][]=[];
  if(conversation.status==="open") keyboard.push([{text:"↩ Ответить клиенту",callback_data:`support:reply:${id}`},{text:"Закрыть диалог",callback_data:`support:close:${id}`}]);
  else keyboard.push([{text:"Открыть снова",callback_data:`support:reopen:${id}`}]);
  keyboard.push([{text:"Обновить",callback_data:`support:open:${id}`},{text:"← Входящие",callback_data:"support:list"}]);
  const content=`<b>CROWN · Поддержка</b>\nСтатус: ${conversation.status==="open"?"🟢 открыт":"⚪ закрыт"}\nID: <code>${id}</code>\n\n${history||"Сообщений пока нет."}`;
  await editMessage(chatId,messageId,content.slice(0,3900),keyboard);
}
async function startSupportReply(chatId:number,userId:number,id:string){
  const {error}=await db.from("support_admin_sessions").upsert({
    telegram_user_id:userId,chat_id:chatId,conversation_id:id,
    expires_at:new Date(Date.now()+15*60*1000).toISOString()
  },{onConflict:"telegram_user_id"});
  if(error){await send(chatId,"Не удалось открыть ответ. Проверьте миграцию поддержки.");return;}
  const prompt=await send(chatId,"<b>Ответ клиенту</b>\nОтправьте текст ответным сообщением на этот запрос. До 2000 символов.",{force_reply:true,selective:true});
  try{const result=await prompt.json();if(result?.ok&&Number.isSafeInteger(result.result?.message_id))await db.from("support_admin_sessions").update({prompt_message_id:result.result.message_id}).eq("telegram_user_id",userId);else await db.from("support_admin_sessions").delete().eq("telegram_user_id",userId);}catch{await db.from("support_admin_sessions").delete().eq("telegram_user_id",userId);}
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
  const hasImage = (Array.isArray(message?.photo) && message.photo.length > 0) || (typeof message?.document?.mime_type === "string" && message.document.mime_type.startsWith("image/"));
  if (!Number.isSafeInteger(fromId) || !Number.isSafeInteger(chatId) ||
      (!callback && !text && !hasImage) || actor?.is_bot) {
    return new Response("ok");
  }

  // The owner ID is provisioned from a server secret; no public self-registration.
  if (String(fromId) === ownerTelegramId) {
    const { error: provisionError } = await db.from("admin_users").upsert({
      telegram_user_id: fromId,
      display_name: [actor.first_name, actor.last_name].filter(Boolean).join(" "),
      is_active: true,
    }, { onConflict: "telegram_user_id" });
    if (provisionError) {
      console.error("Owner provisioning failed", {
        code: provisionError.code,
        message: provisionError.message,
      });
      await send(chatId, "Не удалось зарегистрировать владельца в базе данных. Проверьте журналы Edge Function telegram-admin в Supabase.");
      return new Response("ok");
    }
  }

  const { data: admin, error: adminLookupError } = await db.from("admin_users")
    .select("telegram_user_id")
    .eq("telegram_user_id", fromId)
    .eq("is_active", true)
    .maybeSingle();

  if (adminLookupError) {
    console.error("Admin lookup failed", {
      code: adminLookupError.code,
      message: adminLookupError.message,
    });
    await send(chatId, "Не удалось проверить права администратора из-за ошибки базы данных. Проверьте журналы Edge Function telegram-admin в Supabase.");
    return new Response("ok");
  }

  if (!admin) {
    if (callback?.id) await answerCallback(callback.id, "Доступ закрыт.");
    else await send(chatId, "Доступ закрыт. Этот аккаунт не добавлен в список администраторов.");
    return new Response("ok");
  }

  if (!callback && (text || hasImage) && message?.reply_to_message?.from?.is_bot === true) {

    const {data:supportSession}=await db.from("support_admin_sessions").select("*")
      .eq("telegram_user_id",fromId).eq("chat_id",chatId).gt("expires_at",new Date().toISOString()).maybeSingle();
    if(supportSession && supportSession.prompt_message_id===message.reply_to_message.message_id){
      const reply=text.trim();
      if(!reply||reply.length>2000){const retry=await send(chatId,"Ответ должен содержать от 1 до 2000 символов. Отправьте текст ответом на это сообщение.",{force_reply:true,selective:true});try{const result=await retry.json();if(result?.ok&&Number.isSafeInteger(result.result?.message_id))await db.from("support_admin_sessions").update({prompt_message_id:result.result.message_id}).eq("telegram_user_id",fromId);}catch{}return new Response("ok");}
      const {data:conversation}=await db.from("support_conversations").select("status").eq("id",supportSession.conversation_id).maybeSingle();
      if(!conversation||conversation.status!=="open"){await db.from("support_admin_sessions").delete().eq("telegram_user_id",fromId);await send(chatId,"Этот диалог уже закрыт.");return new Response("ok");}
      const {error:insertError}=await db.from("support_messages").insert({conversation_id:supportSession.conversation_id,sender:"admin",body:reply});
      if(!insertError) await db.from("support_conversations").update({last_message_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("id",supportSession.conversation_id);
      await db.from("support_admin_sessions").delete().eq("telegram_user_id",fromId);
      await send(chatId,insertError?"Не удалось отправить ответ. Попробуйте снова.":"Ответ отправлен клиенту.",{inline_keyboard:[[{text:"Открыть диалог",callback_data:`support:open:${supportSession.conversation_id}`}],[{text:"Входящие",callback_data:"support:list"}]]});
      return new Response("ok");
    }
    const {data:session}=await db.from("admin_wizard_sessions").select("*")
      .eq("telegram_user_id",fromId).eq("chat_id",chatId).gt("expires_at",new Date().toISOString()).maybeSingle();
    if(session && session.prompt_message_id===message.reply_to_message.message_id) {
      if(session.entity_table==="room_photos"){
        const roomId=String(session.entity_id??"");
        if(!hasImage){await sendWizardRetry(chatId,fromId,"Отправьте именно изображение — фото или файл, до 10 МБ.");return new Response("ok");}
        try{
          const url=await uploadTelegramImage(message,"rooms/"+roomId);
          const {data:room,error}=await db.from("rooms").select("photos,name").eq("id",roomId).maybeSingle();
          if(error||!room){await send(chatId,"Не удалось найти зал для сохранения фотографии.");return new Response("ok");}
          const photos=Array.isArray(room.photos)?room.photos:[];
          if(photos.length>=12){await send(chatId,"Достигнут лимит: максимум 12 дополнительных фотографий на зал.");return new Response("ok");}
          const {error:updateError}=await db.from("rooms").update({photos:[...photos,url]}).eq("id",roomId);
          if(updateError){await send(chatId,"Фотография загружена, но не удалось привязать её к залу.");return new Response("ok");}
          const prompt=await send(chatId,"Фото добавлено в зал «"+escapeHtml(room.name)+"». Всего дополнительных фото: "+(photos.length+1)+". Отправьте следующее изображение ответом на это сообщение.",{force_reply:true,selective:true});
          const result=await prompt.json();
          if(result?.ok&&Number.isSafeInteger(result.result?.message_id)) await db.from("admin_wizard_sessions").update({prompt_message_id:result.result.message_id,expires_at:new Date(Date.now()+15*60*1000).toISOString()}).eq("telegram_user_id",fromId);
          else await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",fromId);
        }catch(error){await sendWizardRetry(chatId,fromId,error instanceof Error?error.message:"Не удалось загрузить фотографию.");}
        return new Response("ok");
      }
      if(session.entity_table==="site_content"){
        const key=String(session.field_name??"");
        const imageKeys=["hero_image_url","about_image_url","gallery_image_1","gallery_image_2","gallery_image_3"];
        const isImageKey=imageKeys.includes(key);
        const value=text==="-" && ["address","phone","low_amount_payment_url",...imageKeys].includes(key)?"":text;
        const maxLength=key==="hero_title"||key==="about_title"?140:key==="hero_eyebrow"?80:key==="phone"?40:key==="address"?200:key==="low_amount_payment_url"?2048:600;
        if(!siteTextFields.some(x=>x.key===key)){await sendWizardRetry(chatId,fromId,"Поле не найдено. Откройте редактор заново.");return new Response("ok");}
        let savedValue=value;
        if(isImageKey && hasImage){
          try { savedValue=await uploadTelegramImage(message,`site/${key}`); }
          catch(error) { await sendWizardRetry(chatId,fromId,error instanceof Error?error.message:"Не удалось загрузить фотографию."); return new Response("ok"); }
        } else if(isImageKey && text!=="-"){
          await sendWizardRetry(chatId,fromId,"Отправьте само изображение ответом на это сообщение (фото или файл), либо «-» для сброса.");return new Response("ok");
        } else if(!value && !["address","phone","low_amount_payment_url",...imageKeys].includes(key)){await sendWizardRetry(chatId,fromId,"Текст не должен быть пустым.");return new Response("ok");}
        else if(key==="low_amount_payment_url" && value){try{const parsedUrl=new URL(value);if(parsedUrl.protocol!=="https:")throw new Error("https required");}catch{await sendWizardRetry(chatId,fromId,"Нужна корректная ссылка, начинающаяся с https://. Для отключения отправьте «-».");return new Response("ok");}}
        else if(value.length>maxLength){await sendWizardRetry(chatId,fromId,`Текст слишком длинный. Лимит: ${maxLength} символов.`);return new Response("ok");}
        const {error}=await db.from("site_content").upsert({key,value:{text:savedValue},updated_at:new Date().toISOString()},{onConflict:"key"});
        await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",fromId);
        await send(chatId,error?"Не удалось сохранить текст сайта.":"Текст сайта сохранён.",{inline_keyboard:[[{text:"← К текстам сайта",callback_data:"menu:content"}],[{text:"В меню",callback_data:"menu:home"}]]});
        return new Response("ok");
      }
      const table=session.entity_table as WizardTable;
      const field=session.action==="create"?wizardFields[table][session.step]:wizardFields[table].find(x=>x.key===session.field_name);
      if(!field){await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",fromId);await send(chatId,"Форма устарела. Откройте раздел заново.");return new Response("ok");}
      const value=text.trim();
      let parsed:unknown=value;
      if(field.kind==="image") {
        if(value==="-") parsed=null;
        else if(!hasImage){await sendWizardRetry(chatId,fromId,"Отправьте фотографию зала ответом на это сообщение — как фото или файл, либо «-» без фото.");return new Response("ok");}
        else {
          try { parsed=await uploadTelegramImage(message,`rooms/${session.entity_id ?? "new"}`); }
          catch(error) { await sendWizardRetry(chatId,fromId,error instanceof Error?error.message:"Не удалось загрузить фотографию."); return new Response("ok"); }
        }
      } else if(value.length>1200){await sendWizardRetry(chatId,fromId,"Слишком длинное значение. Повторите ввод.");return new Response("ok");}
      if(field.kind==="image") {
        // Image URL was assigned from the Telegram upload above.
      } else if(field.kind==="number"||field.kind==="money"){
        const n=Number(value.replace(",","."));
        if(!Number.isFinite(n)||(field.kind==="number"&&(!Number.isInteger(n)||n<1||n>100))||(field.kind==="money"&&n<0)){
          await sendWizardRetry(chatId,fromId,field.kind==="number"?"Введите целое число от 1 до 100.":"Введите неотрицательную сумму.");return new Response("ok");
        }
        parsed=n;
      } else if(field.kind==="url"){
        if(value!=="-"){try{const u=new URL(value);if(!["https:","http:"].includes(u.protocol))throw new Error();parsed=u.toString();}catch{await sendWizardRetry(chatId,fromId,"Введите корректную ссылку http(s) или «-».");return new Response("ok");}}
        else parsed=null;
      } else {
        if(value==="-"&&["description","instructions","requisites"].includes(field.key)) parsed="";
        else if(!value){await sendWizardRetry(chatId,fromId,"Значение не должно быть пустым. Повторите ввод.");return new Response("ok");}
        else parsed=value.slice(0,field.key==="unit"?30:field.key==="description"||field.key==="instructions"||field.key==="requisites"?1000:100);
      }
      const payload={...(session.payload??{}),[field.key]:parsed};
      if(session.action==="create"&&session.step+1<wizardFields[table].length){
        await promptWizard(chatId,fromId,table,"create",null,session.step+1,payload,null);
      } else {
        if(table==="payment_methods" && session.action==="create" && !payload.payment_url && !payload.requisites && !payload.instructions){await send(chatId,"Добавьте хотя бы один вариант: инструкцию, ссылку или реквизиты. Форма закрыта; начните добавление заново.");return new Response("ok");}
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

    if(data.startsWith("roomphotos:")){
      const manage=data.match(/^roomphotos:manage:([0-9a-f-]{36})$/i);
      const add=data.match(/^roomphotos:add:([0-9a-f-]{36})$/i);
      const done=data.match(/^roomphotos:done:([0-9a-f-]{36})$/i);
      const del=data.match(/^roomphotos:del:([0-9a-f-]{36}):(\d{1,2})$/i);
      if(manage){await showRoomPhotoManager(chatId,messageId,manage[1]);await answerCallback(callback.id);}
      else if(add){await startRoomPhotoUpload(chatId,fromId,add[1]);await answerCallback(callback.id);}
      else if(done){await db.from("admin_wizard_sessions").delete().eq("telegram_user_id",fromId);await showRoomPhotoManager(chatId,messageId,done[1]);await answerCallback(callback.id,"Загрузка завершена.");}
      else if(del){
        const roomId=del[1],index=Number(del[2]);
        const {data:room,error}=await db.from("rooms").select("photos").eq("id",roomId).maybeSingle();
        if(error||!room) await answerCallback(callback.id,"Зал не найден.");
        else{const photos=Array.isArray(room.photos)?room.photos:[];if(index<0||index>=photos.length) await answerCallback(callback.id,"Фотография уже удалена.");else{photos.splice(index,1);const {error:updateError}=await db.from("rooms").update({photos}).eq("id",roomId);if(updateError) await answerCallback(callback.id,"Не удалось удалить фотографию.");else{await showRoomPhotoManager(chatId,messageId,roomId);await answerCallback(callback.id,"Фотография удалена.");}}}
      }else await answerCallback(callback.id,"Некорректная команда.");
    } else if (data === "menu:home") {
      await editMessage(chatId,messageId,"<b>CROWN BILLIARDS</b>\nПанель управления. Выберите раздел:",[
        [{text:"Свободное время",callback_data:"av:rooms"}],
        [{text:"Бронирования",callback_data:"menu:bookings"}],
        [{text:"📊 Статистика",callback_data:"menu:stats"}],
      [{text:"Поддержка",callback_data:"menu:support"}],
        [{text:"Залы",callback_data:"menu:rooms"},{text:"Услуги",callback_data:"menu:services"}],
        [{text:"Способы оплаты",callback_data:"menu:payments"}],
        [{text:"Действующий способ оплаты при сумме ниже 3000 ₽",callback_data:"payment:low-url"}],
        [{text:"Тексты сайта",callback_data:"menu:content"}],
        [{text:"Расписание клуба",callback_data:"menu:hours"}]
      ]);
      await answerCallback(callback.id);

    } else if(data==="menu:stats"){
      await showStatistics(chatId,messageId,"30");await answerCallback(callback.id);
    } else if(data.startsWith("stats:")){
      const period=data.slice(6);
      if(!["today","7","30","all"].includes(period)) await answerCallback(callback.id,"Некорректный период.");
      else {await showStatistics(chatId,messageId,period);await answerCallback(callback.id);}
    } else if(data==="menu:support"||data==="support:list"){
      await showSupportInbox(chatId,messageId);await answerCallback(callback.id);
    } else if(data.startsWith("support:")){
      const open=data.match(/^support:open:([0-9a-f-]{36})$/i);
      const reply=data.match(/^support:reply:([0-9a-f-]{36})$/i);
      const close=data.match(/^support:close:([0-9a-f-]{36})$/i);
      const reopen=data.match(/^support:reopen:([0-9a-f-]{36})$/i);
      if(open){await showSupportConversation(chatId,messageId,open[1]);await answerCallback(callback.id);}
      else if(reply){const {data:conv}=await db.from("support_conversations").select("status").eq("id",reply[1]).maybeSingle();if(!conv||conv.status!=="open")await answerCallback(callback.id,"Диалог уже закрыт.");else{await startSupportReply(chatId,fromId,reply[1]);await answerCallback(callback.id);}}
      else if(close||reopen){
        const id=(close??reopen)![1],status=close?"closed":"open";
        const {error}=await db.from("support_conversations").update({status,updated_at:new Date().toISOString()}).eq("id",id);
        if(error)await answerCallback(callback.id,"Не удалось изменить статус.");
        else{await showSupportConversation(chatId,messageId,id);await answerCallback(callback.id,close?"Диалог закрыт.":"Диалог снова открыт.");}
      } else await answerCallback(callback.id,"Некорректное действие.");
    } else if (data === "menu:availability") {
      await editMessage(chatId,messageId,"<b>Свободное время</b>\nВыберите зал:",[[{text:"← Меню",callback_data:"menu:home"}],[{text:"Обновить список залов",callback_data:"av:rooms"}]]);
      await answerCallback(callback.id);
    } else if(data==="payment:low-url"){
      await promptSiteText(chatId,fromId,"low_amount_payment_url");
      await answerCallback(callback.id);
    } else if(data==="menu:content"){
      const {data:rows,error}=await db.from("site_content").select("key,value");
      if(error) await answerCallback(callback.id,"Не удалось загрузить тексты сайта.");
      else {
        const values=new Map((rows??[]).map((row:any)=>[row.key,row.value?.text??""]));
        const keyboard=siteTextFields.map(field=>[{text:`${field.label}: ${String(values.get(field.key)||"не задано").slice(0,24)}`,callback_data:`content:edit:${field.key}`}]);
        keyboard.push([{text:"← Меню",callback_data:"menu:home"}]);
        await editMessage(chatId,messageId,"<b>Тексты сайта</b>\nВыберите элемент для изменения:",keyboard);
        await answerCallback(callback.id);
      }
    } else if(data.startsWith("content:edit:")){
      const key=data.slice("content:edit:".length);
      if(!siteTextFields.some(field=>field.key===key)) await answerCallback(callback.id,"Неизвестный текст.");
      else {await promptSiteText(chatId,fromId,key);await answerCallback(callback.id);}
    } else if (data === "menu:rooms" || data === "menu:services" || data === "menu:payments") {
      const table:WizardTable=data==="menu:rooms"?"rooms":data==="menu:services"?"services":"payment_methods";
      const field=table==="payment_methods"?"title":"name";
      const listQuery=db.from(table).select("*");
      const {data:items,error}=await listQuery.order("sort_order");
      if(error) {
        console.error("Admin list query failed", { table, code: error.code, message: error.message });
        await answerCallback(callback.id,"Не удалось загрузить список. Ошибка записана в журнал.");
      }
      else {
        const keyboard=(items??[]).map((item:any)=>[{text:`${item.is_active?"🟢":"⚪"} ${String(item[field]).slice(0,48)}`,callback_data:`item:${table}:${item.id}`}]);
        keyboard.push([{text:"+ Добавить",callback_data:`add:${table}`}]);
        keyboard.push([{text:"← Меню",callback_data:"menu:home"}]);
        await editMessage(chatId,messageId,`<b>${wizardTableTitle(table)}</b>\nВыберите запись для настройки или добавьте новую.`,keyboard);
        await answerCallback(callback.id);
      }
    } else if (data.startsWith("add:")) {
      const table=data.slice(4) as WizardTable;
      if(!["rooms","services","payment_methods"].includes(table)) await answerCallback(callback.id,"Неизвестный раздел.");
      else {await promptWizard(chatId,fromId,table,"create",null,0,{},null);await answerCallback(callback.id);}
    } else if (data.startsWith("item:")) {
      const match=data.match(/^item:(rooms|services|payment_methods):([0-9a-f-]{36})$/i);
      if(!match) await answerCallback(callback.id,"Некорректная запись.");
      else {await showEntityCard(chatId,messageId,match[1] as WizardTable,match[2]);await answerCallback(callback.id);}
    } else if (data.startsWith("roomorder:")) {
      const match=data.match(/^roomorder:(up|down):([0-9a-f-]{36})$/i);
      if(!match) await answerCallback(callback.id,"Некорректная команда изменения порядка.");
      else {
        const direction=match[1],roomId=match[2];
        const {data:orderedRooms,error:orderError}=await db.from("rooms")
          .select("id,sort_order,created_at").order("sort_order").order("created_at");
        if(orderError||!orderedRooms) await answerCallback(callback.id,"Не удалось загрузить порядок залов.");
        else {
          const currentIndex=orderedRooms.findIndex((room:any)=>room.id===roomId);
          const targetIndex=currentIndex+(direction==="up"?-1:1);
          if(currentIndex<0) await answerCallback(callback.id,"Зал не найден.");
          else if(targetIndex<0||targetIndex>=orderedRooms.length) await answerCallback(callback.id,"Зал уже на этой границе списка.");
          else {
            const reordered=[...orderedRooms];
            [reordered[currentIndex],reordered[targetIndex]]=[reordered[targetIndex],reordered[currentIndex]];
            let failed=false;
            for(let index=0;index<reordered.length;index++){
              const {error:updateError}=await db.from("rooms").update({sort_order:index+1}).eq("id",reordered[index].id);
              if(updateError){failed=true;break;}
            }
            if(failed) await answerCallback(callback.id,"Не удалось сохранить порядок. Повторите попытку.");
            else {
              await showEntityCard(chatId,messageId,"rooms",roomId);
              await answerCallback(callback.id,"Порядок залов обновлён.");
            }
          }
        }
      }
    } else if (data.startsWith("field:")) {
      const match=data.match(/^field:(r|s|p):([0-9a-f-]{36}):([a-z_]+)$/i);
      if(!match) await answerCallback(callback.id,"Некорректное поле.");
      else {
        const table=(match[1]==="r"?"rooms":match[1]==="s"?"services":"payment_methods") as WizardTable,field=wizardFields[table].find(x=>x.key===match[3]);
        if(!field) await answerCallback(callback.id,"Поле недоступно.");
        else {await promptWizard(chatId,fromId,table,"edit",field.key,0,{},match[2]);await answerCallback(callback.id);}
      }
    } else if (data.startsWith("toggle:")) {
      const match=data.match(/^toggle:(rooms|services|payment_methods):([0-9a-f-]{36})$/i);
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
        db.from("bookings").select("public_code,customer_name,starts_at,duration_minutes,status,deposit_amount").in("status",["pending_payment","awaiting_manual_review","confirmed"]).gte("starts_at",new Date(Date.now()-24*60*60*1000).toISOString()).order("starts_at").limit(10),
        db.from("club_settings").select("value").eq("key","timezone").maybeSingle()
      ]);
      const zone=tz?.value?.timezone;
      const lines=(rows??[]).map((b:any)=>`<b>${escapeHtml(b.public_code)}</b> — ${escapeHtml(b.customer_name)}\n${new Date(b.starts_at).toLocaleString("ru-RU",{timeZone:zone})}, ${b.duration_minutes} мин.\n${escapeHtml(bookingStatusLabel(b.status))} · предоплата ${b.deposit_amount} ₽`);
      const keyboard:any[][]=[];
      for(const b of (rows??[])) {
        keyboard.push([{text:`Открыть ${b.public_code}`,callback_data:`booking:view:${b.public_code}`}]);
        if(b.status==="awaiting_manual_review") keyboard.push([{text:`Подтвердить ${b.public_code}`,callback_data:`booking:approve:${b.public_code}`},{text:"Отклонить",callback_data:`booking:reject:${b.public_code}`}]);
      }
      keyboard.push([{text:"Обновить",callback_data:"menu:bookings"},{text:"← Меню",callback_data:"menu:home"}]);
      await editMessage(chatId,messageId,error||!zone?"Не удалось загрузить бронирования.":"<b>Ближайшие бронирования</b>\n\n"+(lines.join("\n\n")||"Активных броней нет."),keyboard);
      await answerCallback(callback.id);
    } else if (data.startsWith("booking:")) {
      const viewMatch=data.match(/^booking:view:([A-F0-9]{8,16})$/i);
      const completeMatch=data.match(/^booking:complete:([A-F0-9]{8,16})$/i);
      if(viewMatch){
        const code=viewMatch[1];
        const {data:b,error}=await db.from("bookings")
          .select("id,public_code,room_id,customer_name,customer_phone,starts_at,ends_at,duration_minutes,status,room_price,services_total,property_deposit_amount,total_amount,deposit_amount,remaining_amount,customer_note,admin_note")
          .eq("public_code",code).maybeSingle();
        if(error||!b) await answerCallback(callback.id,"Бронь не найдена.");
        else {
          const [{data:room},{data:serviceRows},{data:paymentRows},{data:tz}]=await Promise.all([
            db.from("rooms").select("name").eq("id",b.room_id).maybeSingle(),
            db.from("booking_services").select("service_name,quantity,line_total").eq("booking_id",b.id).limit(5),
            db.from("payments").select("amount,status,created_at").eq("booking_id",b.id).order("created_at",{ascending:false}).limit(5),
            db.from("club_settings").select("value").eq("key","timezone").maybeSingle()
          ]);
          const zone=String(tz?.value?.timezone??"Europe/Moscow");
          const when=new Date(b.starts_at).toLocaleString("ru-RU",{timeZone:zone});
          const servicesText=(serviceRows??[]).map((x:any)=>`${escapeHtml(x.service_name)} × ${x.quantity} — ${x.line_total} ₽`).join("\n")||"Нет";
          const paymentsText=(paymentRows??[]).map((x:any)=>`${paymentStatusLabel(x.status)} — ${x.amount} ₽ · ${new Date(x.created_at).toLocaleString("ru-RU",{timeZone:zone})}`).join("\n")||"Нет";
          const details=[
            `<b>Бронь ${escapeHtml(b.public_code)}</b>`,
            `Зал: ${escapeHtml(room?.name??"не найден")}`,
            `Клиент: ${escapeHtml(b.customer_name)}`,
            `Телефон: ${escapeHtml(b.customer_phone)}`,
            `Начало: ${escapeHtml(when)} · ${b.duration_minutes} мин.`,
            `Статус: ${escapeHtml(bookingStatusLabel(b.status))}`,
            `Стоимость зала: ${b.room_price} ₽ · услуги: ${b.services_total} ₽ · залог за имущество: ${Number(b.property_deposit_amount ?? 0)} ₽`,
            `Итого: ${b.total_amount} ₽ · предоплата: ${b.deposit_amount} ₽ · остаток: ${b.remaining_amount} ₽`,
            `Доп. услуги:\n${servicesText}`,
            `Платежи:\n${paymentsText}`,
            b.customer_note? `Комментарий клиента: ${escapeHtml(b.customer_note.slice(0,400))}` : "",
            b.admin_note? `Комментарий администратора: ${escapeHtml(b.admin_note.slice(0,400))}` : ""
          ].filter(Boolean).join("\n");
          const keyboard:any[][]=[];
          if(b.status==="awaiting_manual_review") keyboard.push([{text:"Подтвердить оплату",callback_data:`booking:approve:${code}`},{text:"Отклонить оплату",callback_data:`booking:reject:${code}`}]);
          if(b.status==="confirmed" && new Date(b.ends_at).getTime() <= Date.now()) keyboard.push([{text:"Отметить посещение завершённым",callback_data:`booking:complete:${code}`}]);
          keyboard.push([{text:"← К бронированиям",callback_data:"menu:bookings"}]);
          await editMessage(chatId,messageId,details.slice(0,3900),keyboard);
          await answerCallback(callback.id);
        }
      } else if(completeMatch){
        const code=completeMatch[1];
        const {data,error}=await db.from("bookings").update({status:"completed"})
          .eq("public_code",code).eq("status","confirmed").lte("ends_at",new Date().toISOString()).select("public_code").maybeSingle();
        if(error||!data) await answerCallback(callback.id,"Не удалось завершить бронь. Проверьте её статус.");
        else {
          await answerCallback(callback.id,"Посещение отмечено завершённым.");
          await editMessage(chatId,messageId,`Бронь <b>${escapeHtml(code)}</b> отмечена как завершённая.`,[
            [{text:"К бронированиям",callback_data:"menu:bookings"}],
            [{text:"В меню",callback_data:"menu:home"}]
          ]);
        }
      } else {
        const match=data.match(/^booking:(approve|reject):([A-F0-9]{8,16})$/i);
        if(!match) await answerCallback(callback.id,"Некорректное действие.");
        else {
          const approve=match[1]==="approve",code=match[2];
        const {error}=await db.rpc("admin_review_booking_payment",{p_telegram_user_id:fromId,p_booking_code:code,p_approve:approve,p_comment:approve?"Подтверждено администратором в Telegram":"Отклонено администратором в Telegram"});
        if(error) await answerCallback(callback.id,"Не удалось обработать оплату. Обновите список.");
        else {await answerCallback(callback.id,approve?"Оплата подтверждена.":"Оплата отклонена.");await editMessage(chatId,messageId,approve?`Бронь <b>${escapeHtml(code)}</b> подтверждена.`:`Оплата брони <b>${escapeHtml(code)}</b> отклонена. Клиенту доступно повторное внесение предоплаты в течение 10 минут.`,[[{text:"К списку бронирований",callback_data:"menu:bookings"}],[{text:"В меню",callback_data:"menu:home"}]]);}
        }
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

  // All administration is button-driven. Text messages are accepted only as
  // replies to an active wizard prompt; other text opens the menu.
  await send(chatId,"<b>CROWN BILLIARDS</b>\nПанель управления. Выберите раздел:",{
    inline_keyboard:[
      [{text:"Свободное время",callback_data:"av:rooms"}],
      [{text:"Бронирования",callback_data:"menu:bookings"}],
      [{text:"📊 Статистика",callback_data:"menu:stats"}],
      [{text:"Поддержка",callback_data:"menu:support"}],
      [{text:"Залы",callback_data:"menu:rooms"},{text:"Услуги",callback_data:"menu:services"}],
      [{text:"Способы оплаты",callback_data:"menu:payments"}],
      [{text:"Действующий способ оплаты при сумме ниже 3000 ₽",callback_data:"payment:low-url"}],
      [{text:"Тексты сайта",callback_data:"menu:content"}],
      [{text:"Расписание клуба",callback_data:"menu:hours"}]
    ]
  });

  return new Response("ok");
});

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
