(function (global) {
  'use strict';

  const memStore = Object.create(null);

  function getLocalTodayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function cloneFallback(val) {
    if (val === null || typeof val !== 'object') return val;
    try {
      return JSON.parse(JSON.stringify(val));
    } catch (_) {
      return Array.isArray(val) ? [] : {};
    }
  }

  function safeGet(key, fallback) {
    try {
      let raw = null;
      if (global.localStorage) {
        raw = global.localStorage.getItem(key);
      }
      if (raw === null && Object.prototype.hasOwnProperty.call(memStore, key)) {
        raw = memStore[key];
      }
      if (raw === null || raw === undefined || raw === '') {
        return cloneFallback(fallback);
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(fallback)) {
        return Array.isArray(parsed) ? parsed : cloneFallback(fallback);
      }
      if (fallback !== null && typeof fallback === 'object') {
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed
          : cloneFallback(fallback);
      }
      return parsed;
    } catch (_) {
      return cloneFallback(fallback);
    }
  }

  function safeSet(key, value) {
    try {
      const json = JSON.stringify(value);
      memStore[key] = json;
      if (global.localStorage) {
        global.localStorage.setItem(key, json);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const RU_MONTHS = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
  ];

  function formatDateRu(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
    if (!m) return dateStr;
    const year = Number(m[1]);
    const monthIdx = Number(m[2]) - 1;
    const day = Number(m[3]);
    if (monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) return dateStr;
    return `${day} ${RU_MONTHS[monthIdx]} ${year}`;
  }

  function initWaterByDate(todayStr) {
    const today = todayStr || getLocalTodayISO();
    const map = safeGet('gb_water_by_date', {});
    if (typeof map[today] !== 'number' || Number.isNaN(map[today]) || map[today] < 0) {
      map[today] = 0;
      safeSet('gb_water_by_date', map);
    }
    return map;
  }

  function initCalendar(todayStr) {
    const today = todayStr || getLocalTodayISO();
    const Data = global.GlowBiteData || {};
    const tpl = Array.isArray(Data.DEFAULT_TODAY_TEMPLATE) ? Data.DEFAULT_TODAY_TEMPLATE : [];
    const cal = safeGet('gb_calendar_by_date', null);

    if (!cal || typeof cal !== 'object' || Array.isArray(cal)) {
      const initial = {};
      initial[today] = tpl.map((item, idx) => ({ ...item, id: `init_${idx}_${Date.now()}` }));
      safeSet('gb_calendar_by_date', initial);
      return initial;
    }

    if (cal[today] === undefined) {
      cal[today] = tpl.map((item, idx) => ({ ...item, id: `init_${idx}_${Date.now()}` }));
      safeSet('gb_calendar_by_date', cal);
    }

    return cal;
  }

  function getAllRecipes(customRecipes) {
    const Data = global.GlowBiteData || {};
    const builtIn = (Array.isArray(Data.RECIPES) ? Data.RECIPES : []).map(r => ({
      ...r,
      isCustom: false
    }));
    const custom = (Array.isArray(customRecipes) ? customRecipes : []).map(r => ({
      ...r,
      isCustom: true
    }));
    return [...custom, ...builtIn];
  }

  function clamp(num, min, max, fallback) {
    const n = Number(num);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  /**
   * Расчёт дневной нормы КБЖУ по формуле Миффлина — Сан Жеора.
   */
  function calculateDailyNorm(params) {
    const p = params || {};
    const gender = p.gender === 'male' ? 'male' : 'female';
    const age = clamp(p.age, 14, 100, 25);
    const weight = clamp(p.weight, 30, 250, 62);
    const height = clamp(p.height, 120, 230, 168);
    const activity = clamp(p.activity, 1.2, 2.2, 1.375);
    const goal = p.goal === 'lose' || p.goal === 'gain' ? p.goal : 'maintain';

    const bmrRaw = 10 * weight + 6.25 * height - 5 * age + (gender === 'male' ? 5 : -161);
    const bmr = Math.round(bmrRaw);
    const tdee = Math.round(bmrRaw * activity);

    const multiplier = goal === 'lose' ? 0.85 : goal === 'gain' ? 1.15 : 1.0;
    let kcal = Math.round(tdee * multiplier);
    let clamped = false;

    const minSafe = gender === 'male' ? 1400 : 1200;
    if (goal === 'lose' && kcal < minSafe) {
      if (tdee > minSafe) {
        kcal = minSafe;
        clamped = true;
      } else {
        kcal = Math.max(1000, Math.round(tdee * 0.9));
        clamped = true;
      }
    }

    const proteinPerKg = goal === 'maintain' ? 1.5 : 1.8;
    const desiredProtein = Math.round(weight * proteinPerKg);
    const desiredFat = Math.round(Math.max(weight * 0.8, (kcal * 0.27) / 9));

    let proteinG, fatG, carbsG;
    if (desiredProtein * 4 + desiredFat * 9 <= kcal * 0.75) {
      proteinG = desiredProtein;
      fatG = desiredFat;
      carbsG = Math.max(0, Math.round((kcal - proteinG * 4 - fatG * 9) / 4));
    } else {
      const shares = goal === 'lose'
        ? { p: 0.30, f: 0.28, c: 0.42 }
        : goal === 'gain'
          ? { p: 0.26, f: 0.25, c: 0.49 }
          : { p: 0.25, f: 0.28, c: 0.47 };
      proteinG = Math.round((kcal * shares.p) / 4);
      fatG = Math.round((kcal * shares.f) / 9);
      carbsG = Math.max(0, Math.round((kcal - proteinG * 4 - fatG * 9) / 4));
    }

    const waterMl = Math.round(weight * 30);

    return {
      kcal,
      p: proteinG,
      f: fatG,
      c: carbsG,
      bmr,
      tdee,
      waterMl,
      clamped
    };
  }

  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildFoodIndex(foods) {
    const entries = [];
    (foods || []).forEach(food => {
      const keys = new Set();
      if (food.name) keys.add(normalizeText(food.name.replace(/\(.*?\)/g, '')));
      (food.aliases || []).forEach(a => keys.add(normalizeText(a)));
      keys.forEach(k => {
        if (k) entries.push({ key: k, food });
      });
    });
    // Длинные и более точные совпадения проверяем первыми
    entries.sort((a, b) => b.key.length - a.key.length);
    return entries;
  }

  function matchFood(segmentText, foodIndex) {
    const norm = normalizeText(segmentText);
    if (!norm) return null;

    // 1. Точное вхождение с кириллическими границами
    for (let i = 0; i < foodIndex.length; i++) {
      const entry = foodIndex[i];
      const idx = norm.indexOf(entry.key);
      if (idx === -1) continue;
      const before = idx === 0 ? ' ' : norm[idx - 1];
      const after = idx + entry.key.length >= norm.length ? ' ' : norm[idx + entry.key.length];
      const leftOk = !/[a-zа-я0-9]/i.test(before);
      const rightOk = !/[a-zа-я0-9]/i.test(after) || entry.key.length >= 5;
      if (leftOk && rightOk) {
        return entry.food;
      }
    }

    // 2. Поиск по корням слов (>= 4 символов)
    const words = norm.split(/[^a-zа-я0-9]+/i).filter(w => w.length >= 4);
    for (let wIdx = 0; wIdx < words.length; wIdx++) {
      const stem = words[wIdx].slice(0, Math.min(words[wIdx].length, 5));
      for (let i = 0; i < foodIndex.length; i++) {
        if (foodIndex[i].key.includes(stem)) {
          return foodIndex[i].food;
        }
      }
    }
    return null;
  }

  function parseQuantityFromSegment(segment, matchedFood) {
    const text = normalizeText(segment);
    // 1. Явные единицы массы/объёма (учитывая кириллицу без \b)
    const explicitRe = /(\d+(?:[.,]\d+)?)\s*(кг|мл|л|гр|г|грамм(?:а|ов)?|миллилитр(?:а|ов)?|литр(?:а|ов)?)(?=$|[\s,;.!?)%+—–-])/i;
    const mExp = explicitRe.exec(text);
    if (mExp) {
      const val = parseFloat(mExp[1].replace(',', '.'));
      const unit = mExp[2].toLowerCase();
      let grams = val;
      if (unit === 'кг' || unit.startsWith('литр') || unit === 'л') {
        grams = val * 1000;
      }
      return {
        grams: Math.max(1, Math.round(grams)),
        displayQty: `${mExp[1].replace(',', '.')} ${unit}`,
        cleaned: text.replace(mExp[0], ' ')
      };
    }

    // 2. Ложки, стаканы, куски, штуки
    const measureRe = /(\d+(?:[.,]\d+)?)\s*(ч\.?\s*л\.?|ст\.?\s*л\.?|чайн\w*\s+лож\w*|столов\w*\s+лож\w*|стакан(?:а|ов)?|шт\.?|штук(?:и|а)?|кусоч\w*|куск\w*|ломтик\w*|порци\w*)(?=$|[\s,;.!?)%+—–-])/i;
    const mMeas = measureRe.exec(text);
    if (mMeas) {
      const val = parseFloat(mMeas[1].replace(',', '.'));
      const u = mMeas[2].replace(/\s+/g, '');
      let grams = val * 100;
      if (u.startsWith('ч') && u.includes('л')) grams = val * 5;
      else if (u.startsWith('ст') && u.includes('л')) grams = val * 15;
      else if (u.startsWith('стак')) grams = val * 250;
      else if (u.startsWith('кус') || u.startsWith('ломт')) grams = val * 30;
      else if (u.startsWith('порц')) grams = val * 150;
      else if (u.startsWith('шт')) {
        grams = val * (matchedFood && matchedFood.unitWeight ? matchedFood.unitWeight : 100);
      }
      return {
        grams: Math.max(1, Math.round(grams)),
        displayQty: `${Math.round(grams)} г`,
        cleaned: text.replace(mMeas[0], ' ')
      };
    }

    // 3. Просто число перед/после продукта (например: "2 яйца", "1 банан")
    const bareRe = /(?:^|[\s—–-])(\d+(?:[.,]\d+)?)(?=$|[\s—–-])/i;
    const mBare = bareRe.exec(text);
    if (mBare) {
      const val = parseFloat(mBare[1].replace(',', '.'));
      if (val > 0 && val <= 20 && matchedFood && matchedFood.unitWeight) {
        const grams = Math.round(val * matchedFood.unitWeight);
        return {
          grams,
          displayQty: `${mBare[1]} шт (${grams} г)`,
          cleaned: text.replace(mBare[0], ' ')
        };
      }
      if (val > 0) {
        const grams = val <= 10 && (!matchedFood || !matchedFood.unitWeight) ? val * 100 : val;
        return {
          grams: Math.max(1, Math.round(grams)),
          displayQty: `${Math.round(grams)} г`,
          cleaned: text.replace(mBare[0], ' ')
        };
      }
    }

    // 4. Без числа — стандартная порция
    const defaultGrams = matchedFood && matchedFood.unitWeight ? matchedFood.unitWeight : 100;
    return {
      grams: defaultGrams,
      displayQty: `${defaultGrams} г (по умолч.)`,
      cleaned: text
    };
  }

  /**
   * Подсчёт калорий и БЖУ по свободному описанию блюда на русском языке.
   */
  function estimateCaloriesFromDescription(description) {
    const Data = global.GlowBiteData || {};
    const foods = Array.isArray(Data.FOOD_DATABASE) ? Data.FOOD_DATABASE : [];
    const foodIndex = buildFoodIndex(foods);

    const raw = String(description || '').trim();
    if (!raw) {
      return { totalKcal: 0, totalP: 0, totalF: 0, totalC: 0, found: [], items: [] };
    }

    // Разделяем по запятой (не внутри десятичных дробей 1,5), точке с запятой, переносу, '+' или ' и '
    const segments = raw
      .split(/(?:,(?!\d)|;|\n|\+|\s+и\s+)/i)
      .map(s => s.trim())
      .filter(Boolean);

    let totalKcal = 0;
    let totalP = 0;
    let totalF = 0;
    let totalC = 0;
    const found = [];
    const items = [];

    segments.forEach(seg => {
      // Убираем скобки только для очистки, но сохраняем числа (например "(55 г)") для граммовки
      const cleanForMatch = seg
        .replace(/(\d+(?:[.,]\d+)?)\s*(кг|мл|л|гр|г|грамм(?:а|ов)?|ч\.?\s*л\.?|ст\.?\s*л\.?|шт\.?|стакан\w*)/gi, ' ')
        .replace(/[()—–-]/g, ' ');

      const food = matchFood(cleanForMatch, foodIndex) || matchFood(seg, foodIndex);
      if (!food) return;

      const qty = parseQuantityFromSegment(seg, food);
      const factor = qty.grams / 100;
      const kcal = Math.round(food.kcal * factor);
      const p = +(food.p * factor).toFixed(1);
      const f = +(food.f * factor).toFixed(1);
      const c = +(food.c * factor).toFixed(1);

      totalKcal += kcal;
      totalP += p;
      totalF += f;
      totalC += c;

      const label = `${food.name} (${qty.displayQty}) — ${kcal} ккал (Б:${p} Ж:${f} У:${c})`;
      found.push(label);
      items.push({ name: food.name, grams: qty.grams, kcal, p, f, c });
    });

    return {
      totalKcal: Math.round(totalKcal),
      totalP: +totalP.toFixed(1),
      totalF: +totalF.toFixed(1),
      totalC: +totalC.toFixed(1),
      found,
      items
    };
  }

  global.GlowBiteEngine = {
    get todayISO() {
      return getLocalTodayISO();
    },
    getLocalTodayISO,
    safeGet,
    safeSet,
    escapeHtml,
    formatDateRu,
    initWaterByDate,
    initCalendar,
    getAllRecipes,
    calculateDailyNorm,
    estimateCaloriesFromDescription
  };
})(window);
