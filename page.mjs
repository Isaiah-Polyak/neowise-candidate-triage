const TOPIC_LABELS = { delivery: "Доставка", pricing: "Цена", other: "Другое" };

const EMPTY = { message: "", topic: "", draft: "" };
const MANUAL = {
  ...EMPTY,
  message: "Не удалось разобрать заявку автоматически. Прочитайте её и ответьте вручную.",
};

export function toView(reply) {
  if (reply?.status === "ready") {
    return {
      message: "Проверьте черновик перед отправкой.",
      topic: TOPIC_LABELS[reply.topic] ?? reply.topic,
      draft: reply.draft,
    };
  }
  if (reply?.status === "invalid_input") return { ...EMPTY, message: "Введите текст заявки." };
  return MANUAL;
}

// send(text) возвращает ответ API, show(view) рисует его на странице.
export function createSubmit({ send, show }) {
  let latest = 0;
  return async function submit(text) {
    const id = ++latest;
    show({ ...EMPTY, message: "Разбираем заявку…" }); // прошлый черновик убираем сразу
    let view;
    try {
      view = toView(await send(text));
    } catch {
      view = MANUAL; // сеть или сервер недоступны
    }
    if (id === latest) show(view); // поздний ответ на старый запрос игнорируем
  };
}
