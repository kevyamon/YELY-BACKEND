// src/services/ride/rideCompletionService.js
// SERVICE METIER - Clôture de course, calculs de dettes et ardoises ledger
// STANDARD: Industriel / Bank Grade

const mongoose = require('mongoose');
const Ride = require('../../models/Ride');
const User = require('../../models/User');
const userRepository = require('../../repositories/userRepository');
const poiController = require('../../controllers/poiController'); 
const notificationService = require('../notificationService'); 
const AppError = require('../../utils/AppError');
const logger = require('../../config/logger');
const { calculateHaversineDistance } = require('./rideHelpers');
const { ensureOrderCodes, sanitizeOrderForUser } = require('../../utils/orderCodeHelper');

const completeRideSession = async (driverId, rideId, io, options = {}) => {
  const session = await mongoose.startSession();
  let result;
  
  try {
    await session.withTransaction(async () => {
      const ride = await Ride.findOne({ _id: rideId, driver: driverId }).session(session);
      
      if (!ride) {
        throw new AppError('Course introuvable ou non assignee a ce chauffeur.', 404);
      }
      
      if (ride.status === 'completed') {
        logger.info(`[IDEMPOTENCE] Course ${rideId} deja cloturee. Renvoi silencieux du succes.`);
        result = ride;
        return; 
      }

      if (ride.status !== 'in_progress') {
        logger.warn(`[SECURITY] Tentative de cloture de course invalide. Status: ${ride.status}`);
        throw new AppError("Action impossible a ce stade de la course.", 403);
      }

      const driver = await User.findById(driverId).session(session);
      const isDeliveryWithCode = ride.type === 'DELIVERY' && !!ride.orderId && !!options?.deliveryCode;

      if (ride.type !== 'DELIVERY' && ride.completionCode) {
        const submittedCompletion = String(options?.completionCode || '').trim();
        if (!submittedCompletion || submittedCompletion !== String(ride.completionCode).trim()) {
          throw new AppError('Code de fin de course invalide. Demandez les 4 chiffres au passager.', 400);
        }
      } else if (!isDeliveryWithCode && driver?.currentLocation?.coordinates) {
        const dist = calculateHaversineDistance(
          driver.currentLocation.coordinates,
          ride.destination.coordinates
        );
        if (dist > 0.05) {
          logger.warn(`[SECURITY] Fraude evitee (Complete Ride). Driver: ${driverId}, Dist: ${dist}km`);
          throw new AppError(`Securite : Vous etes trop loin de la destination (${(dist * 1000).toFixed(0)}m). Tolerance : 50m.`, 403);
        }
      }

      // Suppression immédiate des codes de vérification dès clôture (économie stockage MongoDB)
      ride.status = 'completed';
      ride.completedAt = new Date();
      ride.pickupCode = undefined;
      ride.completionCode = undefined;
      ride.codesGeneratedAt = undefined;
      await ride.save({ session });
      
      // Pooling check : ne repasser disponible que si aucune autre course active n'existe
      const otherActiveRides = await Ride.findOne({
        driver: driverId,
        _id: { $ne: rideId },
        status: { $in: ['accepted', 'arrived', 'in_progress'] }
      }).session(session);

      if (!otherActiveRides) {
        await userRepository.updateDriverAvailability(driverId, true, session);
      } else {
        logger.info(`[POOLING] Chauffeur ${driverId} reste indisponible car il a d'autres courses actives.`);
      }
      
      await User.findByIdAndUpdate(driverId, {
        $inc: { 
          totalRides: 1, 
          totalEarnings: ride.price || 0
        }
      }, { session });

      // --- COUPLAGE D'ÉTAT MARKETPLACE (DELIVERED) & RECONCILIATION ---
      if (ride.type === 'DELIVERY' && ride.orderId) {
        const Order = require('../../models/Order');
        const Ledger = require('../../models/Ledger');
        
        const order = await Order.findById(ride.orderId).populate('items.product').session(session);
        if (order) {
          if (order.deliveryCode) {
            if (!options?.cashConfirmed) {
              throw new AppError("Veuillez confirmer avoir encaissé le montant total en espèces auprès du client.", 400);
            }
            const submittedCode = String(options?.deliveryCode || '').trim();
            if (!submittedCode || submittedCode !== String(order.deliveryCode).trim()) {
              throw new AppError("Code client invalide. Demandez les 4 chiffres affichés sur le téléphone du client.", 400);
            }
          }

          ensureOrderCodes(order);
          order.status = 'delivered';
          order.deliveredAt = Date.now();
          order.deliveryVerifiedAt = new Date();
          order.pickupCode = undefined;
          order.deliveryCode = undefined;
          order.cashCollectedByDriver = true;
          order.settlementStatus = 'pending';
          order.driver = ride.driver;
          order.history.push({
            status: 'delivered',
            comment: 'Colis livré et paiement encaissé (Code client vérifié)',
            timestamp: Date.now()
          });
          await order.save({ session });

          const sellerAmounts = new Map();
          for (const item of order.items) {
            const sellerId = item.product && item.product.seller
              ? item.product.seller.toString()
              : order.seller.toString();
            
            const itemTotal = item.price * item.quantity;
            sellerAmounts.set(sellerId, (sellerAmounts.get(sellerId) || 0) + itemTotal);
          }

          const ledgerEntries = [];
          for (const [sellerId, amount] of sellerAmounts.entries()) {
            ledgerEntries.push({
              driver: ride.driver,
              seller: sellerId,
              order: order._id,
              amount: amount,
              status: 'pending',
              settlementCode: order.settlementCode,
              note: `Création automatique suite à la livraison validée par code du Ride ${ride._id}`
            });
          }

          await Ledger.create(ledgerEntries, { session });

          const driverDoc = await User.findById(ride.driver).session(session);
          if (driverDoc) {
            driverDoc.ledger = driverDoc.ledger || {};
            driverDoc.ledger.currentCashDebt = (driverDoc.ledger.currentCashDebt || 0) + order.itemsPrice;
            
            if (driverDoc.ledger.currentCashDebt >= (driverDoc.ledger.maxCashDebt || 50000)) {
              driverDoc.ledger.isBlocked = true;
              logger.warn(`[SECURITY] Livreur ${driverDoc.email} bloqué automatiquement suite à dépassement de la dette maximale.`);
            }
            await driverDoc.save({ session });
          }
        }
      }
      
      result = ride;
    });
  } finally {
    await session.endSession();
  }

  if (result && io) {
    if (result.origin?.address) {
      await poiController.releasePendingPOI(result.origin.address, io);
    }
    if (result.destination?.address) {
      await poiController.releasePendingPOI(result.destination.address, io);
    }

    if (result.type === 'DELIVERY' && result.orderId) {
      try {
        const Order = require('../../models/Order');
        const order = await Order.findById(result.orderId).populate('customer seller driver');
        if (order) {
          io.to(order.customer._id.toString()).emit('order_updated', sanitizeOrderForUser(order, 'customer'));
          io.to(order.seller._id.toString()).emit('order_updated', sanitizeOrderForUser(order, 'seller'));
          io.to(order.seller._id.toString()).emit('ledger_updated', { orderId: order._id });
          io.to(ride.driver.toString()).emit('ledger_updated', { orderId: order._id });
          
          notificationService.sendNotification(
            order.customer._id, 
            'Commande livrée !', 
            'Votre commande a été livrée et confirmée par code. Merci de votre confiance !', 
            'ORDER_COMPLETE', 
            { orderId: order._id.toString() }
          ).catch(() => {});

          notificationService.sendNotification(
            order.seller._id, 
            'Paiement encaissé par le livreur', 
            `Le livreur ${order.driver?.name || 'Yély'} a validé le code client, encaissé ${order.totalPrice} FCFA et vous doit ${order.itemsPrice} FCFA (Commande #${order._id.toString().slice(-6)}). Code reversement : ${order.settlementCode}.`, 
            'ORDER_UPDATE', 
            { orderId: order._id.toString() }
          ).catch(() => {});
        }
      } catch (completeNotifyError) {
        logger.error(`[NOTIFY ERROR] Échec de l'envoi de notification de livraison : ${completeNotifyError.message}`);
      }
    }
  }

  return result;
};

module.exports = {
  completeRideSession
};
