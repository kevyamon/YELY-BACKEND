// src/utils/shopStatusHelper.js
// UTILITAIRE HORAIRES & STATUT BOUTIQUE (Ouvert / Fermé + Horaires WhatsApp Business)
// STANDARD: Industriel / Bank Grade (Fuseau fixe Côte d'Ivoire UTC+0)

const DAY_NAMES_FR = [
  'Dimanche',
  'Lundi',
  'Mardi',
  'Mercredi',
  'Jeudi',
  'Vendredi',
  'Samedi'
];

const TIME_FORMAT_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

const buildDefaultWeeklyHours = () => [
  { day: 1, isOpen: true, openTime: '08:00', closeTime: '21:00' },
  { day: 2, isOpen: true, openTime: '08:00', closeTime: '21:00' },
  { day: 3, isOpen: true, openTime: '08:00', closeTime: '21:00' },
  { day: 4, isOpen: true, openTime: '08:00', closeTime: '21:00' },
  { day: 5, isOpen: true, openTime: '08:00', closeTime: '21:00' },
  { day: 6, isOpen: true, openTime: '08:00', closeTime: '21:00' },
  { day: 0, isOpen: true, openTime: '09:00', closeTime: '19:00' }
];

const parseTimeToMinutes = (timeStr, fallback = 480) => {
  if (!timeStr || !TIME_FORMAT_REGEX.test(String(timeStr).trim())) return fallback;
  const [h, m] = String(timeStr).trim().split(':').map(Number);
  return h * 60 + m;
};

const validateAndNormalizeWeeklyHours = (weeklyHours) => {
  const defaults = buildDefaultWeeklyHours();
  if (!Array.isArray(weeklyHours) || weeklyHours.length === 0) {
    return defaults;
  }

  const byDay = new Map();
  for (const def of defaults) {
    byDay.set(def.day, { ...def });
  }

  for (const entry of weeklyHours) {
    const day = Number(entry?.day);
    if (!Number.isInteger(day) || day < 0 || day > 6) continue;
    const openTime = TIME_FORMAT_REGEX.test(String(entry?.openTime || '').trim())
      ? String(entry.openTime).trim()
      : byDay.get(day).openTime;
    const closeTime = TIME_FORMAT_REGEX.test(String(entry?.closeTime || '').trim())
      ? String(entry.closeTime).trim()
      : byDay.get(day).closeTime;

    byDay.set(day, {
      day,
      isOpen: entry?.isOpen !== undefined ? Boolean(entry.isOpen) : true,
      openTime,
      closeTime
    });
  }

  return defaults.map((d) => byDay.get(d.day));
};

// Côte d'Ivoire est en UTC+0 toute l'année (pas de changement d'heure)
const getAbidjanNowParts = (now = new Date()) => {
  const dateObj = now instanceof Date ? now : new Date(now);
  return {
    day: dateObj.getUTCDay(),
    minutes: dateObj.getUTCHours() * 60 + dateObj.getUTCMinutes()
  };
};

const findNextOpeningLabel = (weeklyHours, currentDay, currentMinutes) => {
  const scheduleMap = new Map(weeklyHours.map((item) => [item.day, item]));

  for (let offset = 0; offset <= 7; offset++) {
    const candidateDay = (currentDay + offset) % 7;
    const entry = scheduleMap.get(candidateDay);
    if (!entry || !entry.isOpen) continue;

    const openMin = parseTimeToMinutes(entry.openTime, 480);
    if (offset === 0 && openMin <= currentMinutes) {
      continue;
    }

    if (offset === 0) return `Ouvre aujourd'hui à ${entry.openTime}`;
    if (offset === 1) return `Ouvre demain à ${entry.openTime}`;
    return `Ouvre ${DAY_NAMES_FR[candidateDay]} à ${entry.openTime}`;
  }

  return null;
};

const computeShopOpenState = (seller, now = new Date()) => {
  if (!seller || seller.role !== 'seller' || seller.isBanned || seller.isDeleted) {
    return {
      isShopOpen: false,
      statusMode: 'manual_closed',
      scheduleEnabled: false,
      statusLabel: 'Boutique indisponible',
      nextOpeningLabel: null,
      todayHoursLabel: null
    };
  }

  const shopStatus = seller.shopStatus || {};
  const mode = ['auto', 'manual_open', 'manual_closed'].includes(shopStatus.mode)
    ? shopStatus.mode
    : 'manual_open';
  const scheduleEnabled = Boolean(shopStatus.scheduleEnabled);
  const weeklyHours = validateAndNormalizeWeeklyHours(shopStatus.weeklyHours);
  const { day: currentDay, minutes: currentMinutes } = getAbidjanNowParts(now);

  const scheduleMap = new Map(weeklyHours.map((item) => [item.day, item]));
  const todayEntry = scheduleMap.get(currentDay);
  const prevDay = (currentDay + 6) % 7;
  const prevEntry = scheduleMap.get(prevDay);

  const todayHoursLabel = todayEntry
    ? (todayEntry.isOpen ? `${todayEntry.openTime} - ${todayEntry.closeTime}` : "Fermé aujourd'hui")
    : null;

  if (mode === 'manual_closed') {
    const nextOpeningLabel = scheduleEnabled
      ? findNextOpeningLabel(weeklyHours, currentDay, currentMinutes)
      : null;
    const reason = shopStatus.manualClosedReason?.trim();
    return {
      isShopOpen: false,
      statusMode: 'manual_closed',
      scheduleEnabled,
      statusLabel: reason || 'Fermée pour le moment',
      nextOpeningLabel,
      todayHoursLabel
    };
  }

  if (mode === 'manual_open' || !scheduleEnabled) {
    return {
      isShopOpen: true,
      statusMode: 'manual_open',
      scheduleEnabled,
      statusLabel: scheduleEnabled && todayEntry?.isOpen
        ? `Ouverte • Horaires habituels : ${todayEntry.openTime} - ${todayEntry.closeTime}`
        : 'Boutique ouverte',
      nextOpeningLabel: null,
      todayHoursLabel
    };
  }

  // Mode automatique selon les horaires configurés
  let isOpenNow = false;
  let activeCloseTime = todayEntry?.closeTime || '21:00';

  if (prevEntry && prevEntry.isOpen) {
    const prevOpenMin = parseTimeToMinutes(prevEntry.openTime, 480);
    const prevCloseMin = parseTimeToMinutes(prevEntry.closeTime, 1260);
    if (prevCloseMin <= prevOpenMin && currentMinutes < prevCloseMin) {
      isOpenNow = true;
      activeCloseTime = prevEntry.closeTime;
    }
  }

  if (!isOpenNow && todayEntry && todayEntry.isOpen) {
    const openMin = parseTimeToMinutes(todayEntry.openTime, 480);
    const closeMin = parseTimeToMinutes(todayEntry.closeTime, 1260);

    if (closeMin > openMin) {
      if (currentMinutes >= openMin && currentMinutes < closeMin) {
        isOpenNow = true;
        activeCloseTime = todayEntry.closeTime;
      }
    } else if (closeMin < openMin) {
      if (currentMinutes >= openMin) {
        isOpenNow = true;
        activeCloseTime = todayEntry.closeTime;
      }
    } else {
      // Ouvert 24h si openTime === closeTime
      isOpenNow = true;
    }
  }

  if (isOpenNow) {
    return {
      isShopOpen: true,
      statusMode: 'auto',
      scheduleEnabled: true,
      statusLabel: `Ouverte • Ferme à ${activeCloseTime}`,
      nextOpeningLabel: null,
      todayHoursLabel
    };
  }

  const nextOpeningLabel = findNextOpeningLabel(weeklyHours, currentDay, currentMinutes);
  return {
    isShopOpen: false,
    statusMode: 'auto',
    scheduleEnabled: true,
    statusLabel: nextOpeningLabel
      ? `Fermée pour le moment • ${nextOpeningLabel}`
      : 'Fermée pour le moment',
    nextOpeningLabel,
    todayHoursLabel
  };
};

module.exports = {
  DAY_NAMES_FR,
  buildDefaultWeeklyHours,
  validateAndNormalizeWeeklyHours,
  computeShopOpenState
};
