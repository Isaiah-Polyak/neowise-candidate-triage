import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./app.mjs";
import { createSubmit, toView } from "./page.mjs";

const MANUAL = { status: "manual_review", topic: null, draft: null };

async function post(t, body, options) {
  const server = createApp(options).listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/triage`;
  const reply = await fetch(url, { method: "POST", body });
  return { http: reply.status, body: await reply.json() };
}
const postText = (t, text, options) => post(t, JSON.stringify({ text }), options);

// Вход

const badBodies = {
  "пустая строка": '{"text":""}',
  "одни пробелы": '{"text":" \\n\\t "}',
  "нет поля text": "{}",
  "text число": '{"text":42}',
  "text null": '{"text":null}',
  "тело null": "null",
  "массив": "[]",
  "битый JSON": "{oops",
  "пустое тело": "",
};
for (const [name, body] of Object.entries(badBodies)) {
  test(`400: ${name}`, async (t) => {
    let called = false;
    const classify = async () => {
      called = true;
      return "{}";
    };
    assert.deepEqual(await post(t, body, { classify }), { http: 400, body: { status: "invalid_input" } });
    assert.equal(called, false, "модель не должна вызываться");
  });
}

// Успех

for (const [text, topic] of [["Когда доставка?", "delivery"], ["Какая цена?", "pricing"], ["Привет", "other"]]) {
  test(`ready: ${topic}`, async (t) => {
    assert.deepEqual(await postText(t, text), {
      http: 200,
      body: { status: "ready", topic, draft: "Спасибо за обращение. Уточним детали заявки." },
    });
  });
}

test("лишние поля модели не попадают в ответ", async (t) => {
  const classify = async () => '{"status":"hacked","topic":"other","draft":"ok","secret":1}';
  const { body } = await postText(t, "Привет", { classify });
  assert.deepEqual(body, { status: "ready", topic: "other", draft: "ok" });
});

// Сбои

for (const tag of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`manual_review: ${tag}`, async (t) => {
    const startedAt = performance.now();
    assert.deepEqual(await postText(t, `Доставка ${tag}`), { http: 200, body: MANUAL });
    assert.ok(performance.now() - startedAt < 1_000, "ответ не должен ждать модель 1,2 с");
  });
}

const oddReplies = {
  "null": "null",
  "массив": "[]",
  "тема toString": '{"topic":"toString","draft":"x"}',
  "тема массивом": '{"topic":["other"],"draft":"x"}',
  "нет черновика": '{"topic":"other"}',
  "черновик числом": '{"topic":"other","draft":1}',
  "ничего": undefined,
};
for (const [name, reply] of Object.entries(oddReplies)) {
  test(`manual_review: ответ модели ${name}`, async (t) => {
    assert.deepEqual(await postText(t, "Привет", { classify: async () => reply }), { http: 200, body: MANUAL });
  });
}

test("manual_review: модель падает синхронно", async (t) => {
  const classify = () => {
    throw new Error("boom");
  };
  assert.deepEqual((await postText(t, "Привет", { classify })).body, MANUAL);
});

test("manual_review: модель игнорирует отмену", async (t) => {
  let signal;
  const classify = (_, options) => {
    signal = options.signal;
    return new Promise(() => {});
  };
  const startedAt = performance.now();
  assert.deepEqual((await postText(t, "Привет", { classify })).body, MANUAL);
  const elapsed = performance.now() - startedAt;
  assert.ok(elapsed >= 280 && elapsed < 1_000, `ждали ${elapsed} мс`);
  assert.equal(signal.aborted, true);
});

// Страница

const ready = (draft) => ({ status: "ready", topic: "other", draft });

test("страница: сбой убирает прошлый черновик и показывает сообщение", async () => {
  const replies = [ready("старый черновик"), MANUAL];
  const views = [];
  const submit = createSubmit({ send: async () => replies.shift(), show: (view) => views.push(view) });
  await submit("1");
  assert.equal(views.at(-1).draft, "старый черновик");
  const pending = submit("2");
  assert.equal(views.at(-1).draft, "", "черновик убран уже во время ожидания");
  await pending;
  assert.equal(views.at(-1).draft, "");
  assert.equal(views.at(-1).topic, "");
  assert.match(views.at(-1).message, /вручную/);
});

test("страница: ошибка сети ведёт к ручному разбору", async () => {
  let view;
  const send = async () => {
    throw new Error("offline");
  };
  await createSubmit({ send, show: (next) => (view = next) })("1");
  assert.equal(view.draft, "");
  assert.match(view.message, /вручную/);
});

test("страница: поздний ответ старого запроса не затирает свежий", async () => {
  const resolvers = [];
  let view;
  const submit = createSubmit({
    send: () => new Promise((resolve) => resolvers.push(resolve)),
    show: (next) => (view = next),
  });
  const first = submit("A");
  const second = submit("B");
  resolvers[1](ready("B"));
  await second;
  resolvers[0](ready("A"));
  await first;
  assert.equal(view.draft, "B");
});

test("страница: пустой ввод и неизвестный статус", () => {
  assert.match(toView({ status: "invalid_input" }).message, /Введите/);
  assert.match(toView({ status: "server_error" }).message, /вручную/);
});
