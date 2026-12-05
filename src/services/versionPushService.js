// src/services/versionPushService.js
// DIFFUSION AUTOMATIQUE PUSH - Nouvelle version Play Store pilotée par Render
// STANDARD: Industriel / Bank Grade (Verrou atomique anti-spam & curseur borné)

const admin = require('../config/firebase');
const User = require('../models/User');
const Settings = require('../models/Settings');
const Notification = require('../models/Notification');
const logger = require('../config/logger');

const FCM_BATCH_LIMIT = 500;
const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

/**
 * Construit le contenu FCM et les métadonnées à partir des variables Render
 */
const buildVersionPayload = (targetVersionCode, settings) => {
  const latestVersion = (process.env.LATEST_VERSION || settings?.latestVersion || String(targetVersionCode)).trim();
  const forceUpdate = process.env.FORCE_UPDATE !== undefined
    ? process.env.FORCE_UPDATE === 'true'
    : Boolean(settings?.mandatoryUpdate);
  const storeUrl = (process.env.STORE_URL || settings?.updateUrl || 'https://play.google.com/store/apps/details?id=com.yely.app').trim();
  const title = (process.env.UPDATE_TITLE || 'Nouvelle mise à jour Yély disponible').trim();
  const body = (
    process.env.UPDATE_MESSAGE ||
    `La version ${latestVersion} est disponible sur le Play Store. Mettez à jour votre application pour profiter des dernières améliorations.`
  ).trim();

  return {
    title,
    body,
    data: {
      type: 'SYSTEM_UPDATE',
      latestVersion: String(latestVersion),
      latestVersionCode: String(targetVersionCode),
      mandatoryUpdate: String(forceUpdate),
      updateUrl: String(storeUrl),
      isOta: 'false',
      click_action: 'FLUTTER_NOTIFICATION_CLICK',
    },
  };
};

/**
 * Envoie un lot FCM multicast et persiste les notifications in-app associées
 */
const dispatchBatch = async (usersBatch, payload, io) => {
  if (!usersBatch.length) return { sent: 0, failed: 0 };

  const tokens = usersBatch.map((u) => u.fcmToken);
  const multicastMessage = {
    tokens,
    notification: { title: payload.title, body: payload.body },
    android: {
      priority: 'high',
      notification: {
        sound: 'push.wav',
        channelId: 'default',
      },
    },
    apns: {
      payload: { aps: { sound: 'push.wav', badge: 1 } },
    },
    data: payload.data,
  };

  const response = await admin.messaging().sendEachForMulticast(multicastMessage);
  const invalidUserIds = [];

  response.responses.forEach((res, idx) => {
    if (!res.success && INVALID_TOKEN_CODES.has(res.error?.code)) {
      invalidUserIds.push(usersBatch[idx]._id);
    }
  });

  if (invalidUserIds.length > 0) {
    await User.updateMany(
      { _id: { $in: invalidUserIds } },
      { $unset: { fcmToken: 1 } }
    ).catch(() => {});
  }

  const docs = usersBatch.map((u) => ({
    recipient: u._id,
    title: payload.title,
    message: payload.body,
    type: 'SYSTEM_UPDATE',
    metadata: payload.data,
  }));

  const inserted = await Notification.insertMany(docs, { ordered: false }).catch(() => []);
  if (io && Array.isArray(inserted)) {
    inserted.forEach((notif) => {
      io.to(notif.recipient.toString()).emit('notification_received', notif);
    });
  }

  return { sent: response.successCount, failed: response.failureCount };
};

/**
 * Vérifie au démarrage Render si LATEST_VERSION_CODE a progressé et notifie
 * uniquement les utilisateurs dont appVersionCode < LATEST_VERSION_CODE.
 */
const notifyOutdatedUsersIfNeeded = async (io = null) => {
  const rawCode = process.env.LATEST_VERSION_CODE;
  const targetVersionCode = parseInt(rawCode, 10);

  if (!rawCode || isNaN(targetVersionCode) || targetVersionCode <= 0) {
    return { skipped: true, reason: 'LATEST_VERSION_CODE_UNSET' };
  }

  if (!admin.apps || admin.apps.length === 0) {
    logger.warn('[VERSION_PUSH] Firebase Admin non initialisé, notification de version ignorée.');
    return { skipped: true, reason: 'FIREBASE_NOT_READY' };
  }

  let settings = await Settings.findOne();
  if (!settings) {
    settings = await Settings.create({});
  }

  // Verrou atomique : empêche tout doublon même en cas de redémarrages multiples sur Render
  const claimed = await Settings.findOneAndUpdate(
    {
      _id: settings._id,
      $or: [
        { lastNotifiedVersionCode: { $lt: targetVersionCode } },
        { lastNotifiedVersionCode: { $exists: false } },
      ],
    },
    { $set: { lastNotifiedVersionCode: targetVersionCode } },
    { new: true }
  );

  if (!claimed) {
    logger.info(`[VERSION_PUSH] Version ${targetVersionCode} déjà notifiée précédemment.`);
    return { skipped: true, reason: 'ALREADY_NOTIFIED' };
  }

  const payload = buildVersionPayload(targetVersionCode, claimed);
  const query = {
    isDeleted: false,
    isBanned: false,
    fcmToken: { $nin: [null, ''] },
    appPlatform: { $ne: 'web' },
    $or: [
      { appVersionCode: { $lt: targetVersionCode } },
      { appVersionCode: { $exists: false } },
      { appVersionCode: null },
    ],
  };

  let totalSent = 0;
  let totalFailed = 0;
  let batch = [];

  const cursor = User.find(query)
    .select('_id fcmToken appVersionCode')
    .lean()
    .cursor({ batchSize: FCM_BATCH_LIMIT });

  for await (const user of cursor) {
    batch.push(user);
    if (batch.length >= FCM_BATCH_LIMIT) {
      const stats = await dispatchBatch(batch, payload, io);
      totalSent += stats.sent;
      totalFailed += stats.failed;
      batch = [];
    }
  }

  if (batch.length > 0) {
    const stats = await dispatchBatch(batch, payload, io);
    totalSent += stats.sent;
    totalFailed += stats.failed;
  }

  logger.info(`[VERSION_PUSH] Diffusion versionCode ${targetVersionCode} terminée : ${totalSent} envoyée(s), ${totalFailed} échec(s).`);
  return { skipped: false, targetVersionCode, totalSent, totalFailed };
};

module.exports = { notifyOutdatedUsersIfNeeded };
