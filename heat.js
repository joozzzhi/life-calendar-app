// Тепловая карта дня — одна формула для месяца и года. Крутить здесь, а цвета — в токенах --heat-* (style.css, :root).
// На входе сводка дня с сервера (/api/range): q — квестов, c — закрыто, b — сгорело, o — ещё открыто,
// avg — среднее по шкалам за день ({ mood: 6.5, … }).
// v7 «Годжо»: шкала оттенков фиолета. Доля закрытых среди решённых (закрыт или сгорел) ведёт оттенок и насыщенность:
//   0 — пыльная мальва (--heat-h0/s0), 1 — яркий Murasaki (--heat-h1/s1). Не коричневый и не зелёный.
//   Открытые квесты не в счёт: сегодняшний день не тускнеет, пока квест ещё можно закрыть.
// Светлота — среднее «настроение» за день: 1 — тёмная клетка (--heat-l0), 10 — светлая (--heat-l1).
// Квестов не было, есть только настроение — спокойный сине-фиолетовый (--heat-hm/sm).
// Нет ни решённых квестов, ни настроения — null: клетка нейтральная (поверхность).
(function (root) {
  'use strict';
  const MOOD = 'mood';           // slug шкалы из config/scales.json, от которой берётся яркость
  // запасные значения = токены style.css (если стиль ещё не применён)
  const DEF = { h0: 292, s0: 20, h1: 266, s1: 74, hm: 248, sm: 30, l0: 16, l1: 42, ln: 27 };
  let K = null;
  function tokens() {
    if (K) return K;
    const cs = root.getComputedStyle ? root.getComputedStyle(root.document.documentElement) : null;
    const k = {};
    let found = false;
    Object.keys(DEF).forEach(n => {
      const v = cs ? parseFloat(cs.getPropertyValue('--heat-' + n)) : NaN;
      if (isFinite(v)) found = true;
      k[n] = isFinite(v) ? v : DEF[n];
    });
    if (found) K = k; // стиль ещё не загружен — не кешируем, перечитаем в следующий раз
    return k;
  }

  function parts(day) {
    if (!day) return null;
    const done = (day.c || 0) + (day.b || 0);
    const share = done ? day.c / done : null;
    const m = day.avg && day.avg[MOOD] != null ? Number(day.avg[MOOD]) : null;
    if (share == null && m == null) return null;
    const k = tokens();
    const hue = share == null ? k.hm : k.h0 + (k.h1 - k.h0) * share;
    const sat = share == null ? k.sm : k.s0 + (k.s1 - k.s0) * share;
    const light = m == null ? k.ln : k.l0 + (k.l1 - k.l0) * (Math.min(10, Math.max(1, m)) - 1) / 9;
    return { hue, sat, light, share, mood: m };
  }

  // цвет заливки клетки (CSS) или null
  function color(day) {
    const p = parts(day);
    return p ? `hsl(${Math.round(p.hue)} ${Math.round(p.sat)}% ${Math.round(p.light)}%)` : null;
  }

  root.Heat = { color, parts, MOOD };
})(window);
