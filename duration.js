'use strict';

/**
 * Разбор длительности из свободного текста: "90", "1ч 30м", "1ч6м3в 3мин 25сек",
 * "45 мин", "2 часа 5 секунд" и т.п. Голое число без букв — считается минутами.
 * Возвращает миллисекунды или null, если ничего не разобрал.
 */
function parseDuration(raw) {
  const text = raw.trim().toLowerCase().replace(',', '.');
  if (!text) return null;

  const UNIT_MS = {
    ч: 3600000, час: 3600000, часа: 3600000, часов: 3600000, h: 3600000,
    м: 60000, мин: 60000, минута: 60000, минуты: 60000, минут: 60000, min: 60000, m: 60000,
    с: 1000, сек: 1000, секунда: 1000, секунды: 1000, секунд: 1000, s: 1000, sec: 1000,
  };

  const re = /(\d+(?:\.\d+)?)\s*([a-zа-я]+)?/g;
  let match;
  let totalMs = 0;
  let found = false;
  let allBare = true;

  while ((match = re.exec(text)) !== null) {
    const value = parseFloat(match[1]);
    const unitRaw = match[2];
    if (!unitRaw) {
      // голое число — запомним, обработаем после цикла (только если это единственное число)
      totalMs += value; // временно как "минуты*1", поправим ниже если allBare
      found = true;
      continue;
    }
    allBare = false;
    const unit = UNIT_MS[unitRaw];
    if (!unit) continue;
    totalMs += value * unit;
    found = true;
  }

  if (!found) return null;
  if (allBare) {
    // весь ввод был голыми числами без единиц — считаем как минуты
    totalMs = totalMs * 60000;
  }
  return totalMs > 0 ? Math.round(totalMs) : null;
}

function formatDuration(ms) {
  let s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const parts = [];
  if (h) parts.push(`${h}ч`);
  if (m) parts.push(`${m}мин`);
  if (s || !parts.length) parts.push(`${s}сек`);
  return parts.join(' ');
}

module.exports = { parseDuration, formatDuration };
