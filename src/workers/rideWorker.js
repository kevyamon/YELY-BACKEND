// src/workers/rideWorker.js
// WORKER DE NETTOYAGE - Surveillance des Timeouts, Extension de zone & Purge 24h des codes
// CSCSM Level: Bank Grade

const { Worker } = require('bullmq');
const rideLifecycleService = require('../services/ride/rideLifecycleService');
const logger = require('../config/logger');
const { env } = require('../config/env');
const Ride = require('../models/Ride');
const Order = require('../models/Order');
const Ledger = require('../models/Ledger');

const startRideWorker = (io) => {
  const worker = new Worker(
    'ride-cleanup',
    async (job) => {
      try {
        if (job.name === 'expand-search') {
          const { rideId } = job.data;
          logger.info(`[WORKER] Verification et agrandissement du rayon pour : ${rideId}`);
          await rideLifecycleService.expandSearchRadius(io, rideId);
        } else if (job.name === 'check-stuck-negotiation') {
          const { rideId } = job.data;
          logger.info(`[WORKER] Liberation du chauffeur muet pour la course : ${rideId}`);
          await rideLifecycleService.releaseStuckNegotiations(io, rideId);
        } else if (job.name === 'check-search-timeout') {
          const { rideId } = job.data;
          logger.info(`[WORKER] Fin definitive du temps de recherche pour la course : ${rideId}`);
          await rideLifecycleService.cancelSearchTimeout(io, rideId);
        } else if (job.name === 'retry-delivery-search') {
          const { orderId } = job.data;
          logger.info(`[WORKER] Relance automatique de la recherche de livreur pour la commande : ${orderId}`);
          await rideLifecycleService.retryDeliverySearch(io, orderId);
        }
      } catch (error) {
        logger.error(`[WORKER ERROR] Job ${job.name} a echoue : ${error.message}`);
        throw error;
      }
    },
    {
      connection: { url: env.REDIS_URL },
      concurrency: 5,
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 500 },
    }
  );

  worker.on('completed', (job) => {
    logger.debug(`[WORKER] Job ${job.name} termine avec succes.`);
  });

  worker.on('failed', (job, err) => {
    logger.error(`[WORKER] Job ${job.name} a echoue en boucle : ${err.message}`);
  });

  logger.info('Worker de nettoyage et dispatch des courses actif');

  const purgeOldRides = async () => {
    try {
      logger.info('[CRON] Demarrage de la purge des courses abandonnees ou annulees (> 30 jours)...');
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      const result = await Ride.deleteMany({
        status: { $in: ['cancelled', 'searching'] },
        createdAt: { $lt: thirtyDaysAgo },
      });

      if (result.deletedCount > 0) {
        logger.info(`[CRON] Purge terminee : ${result.deletedCount} courses mortes supprimees.`);
      } else {
        logger.info('[CRON] Purge terminee : Aucune course morte a supprimer.');
      }
    } catch (error) {
      logger.error(`[CRON ERROR] Echec de la purge des courses : ${error.message}`);
    }
  };

  // Purge securisee : ne supprime jamais les codes d'une course ou commande encore active
  const purgeExpiredCodes = async () => {
    try {
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      const rideRes = await Ride.updateMany(
        {
          $or: [
            { pickupCode: { $exists: true, $ne: null } },
            { completionCode: { $exists: true, $ne: null } },
          ],
          $and: [
            {
              $or: [
                {
                  status: { $in: ['completed', 'cancelled'] },
                  updatedAt: { $lt: twentyFourHoursAgo },
                },
                {
                  updatedAt: { $lt: sevenDaysAgo },
                },
              ],
            },
          ],
        },
        {
          $unset: { pickupCode: 1, completionCode: 1, codesGeneratedAt: 1 },
        }
      );

      const orderPickupDeliveryRes = await Order.updateMany(
        {
          $or: [
            { pickupCode: { $exists: true, $ne: null } },
            { deliveryCode: { $exists: true, $ne: null } },
          ],
          $and: [
            {
              $or: [
                {
                  status: { $in: ['delivered', 'cancelled', 'cancelled_no_driver', 'rejected'] },
                  updatedAt: { $lt: twentyFourHoursAgo },
                },
                {
                  updatedAt: { $lt: thirtyDaysAgo },
                },
              ],
            },
          ],
        },
        {
          $unset: { pickupCode: 1, deliveryCode: 1 },
        }
      );

      // Ne jamais supprimer settlementCode tant qu'une dette vendeur est en attente
      const orderSettlementRes = await Order.updateMany(
        {
          settlementCode: { $exists: true, $ne: null },
          status: { $in: ['delivered', 'cancelled', 'cancelled_no_driver', 'rejected'] },
          settlementStatus: { $ne: 'pending' },
          updatedAt: { $lt: twentyFourHoursAgo },
        },
        {
          $unset: { settlementCode: 1, codesGeneratedAt: 1 },
        }
      );

      const ledgerSettlementRes = await Ledger.updateMany(
        {
          settlementCode: { $exists: true, $ne: null },
          status: 'cleared',
          createdAt: { $lt: twentyFourHoursAgo },
        },
        {
          $unset: { settlementCode: 1 },
        }
      );

      const modifiedTotal =
        (rideRes.modifiedCount || 0) +
        (orderPickupDeliveryRes.modifiedCount || 0) +
        (orderSettlementRes.modifiedCount || 0) +
        (ledgerSettlementRes.modifiedCount || 0);

      if (modifiedTotal > 0) {
        logger.info(`[CRON CODES] Purge 24h effectuée : ${modifiedTotal} documents nettoyés sans perte d'historique.`);
      }
    } catch (error) {
      logger.error(`[CRON CODES ERROR] Echec de la purge des codes : ${error.message}`);
    }
  };

  setTimeout(purgeOldRides, 10000);
  setTimeout(purgeExpiredCodes, 15000);

  setInterval(purgeOldRides, 24 * 60 * 60 * 1000);
  setInterval(purgeExpiredCodes, 30 * 60 * 1000);

  return worker;
};

module.exports = startRideWorker;
