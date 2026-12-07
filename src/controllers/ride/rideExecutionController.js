// src/controllers/ride/rideExecutionController.js
// SOUS-CONTROLEUR - Execution : Arrivee, Demarrage, Cloture, Notation
// CSCSM Level: Bank Grade

const rideService = require('../../services/ride/rideExecutionService');
const notificationService = require('../../services/notificationService'); 
const User = require('../../models/User');
const Settings = require('../../models/Settings');
const AppError = require('../../utils/AppError');
const logger = require('../../config/logger');
const { successResponse } = require('../../utils/responseHandler');

const markAsArrived = async (req, res, next) => {
  try {
    const { rideId, deliveryCode, completionCode, cashConfirmed } = req.body;
    
    if (!rideId) {
      throw new AppError('L\'identifiant de la course est manquant.', 400);
    }

    const ride = await rideService.markRideAsArrived(req.user._id, rideId);
    
    req.app.get('socketio').to(ride.rider.toString()).emit('ride_arrived', { 
      rideId: ride._id, 
      arrivedAt: ride.arrivedAt 
    });

    notificationService.sendNotification(
      ride.rider, "Chauffeur sur place", "Votre chauffeur est arrivé au point de rendez-vous.", "DRIVER_ARRIVED", { rideId: ride._id.toString() }
    ).catch(() => {});
    
    logger.info(`[RIDE EXECUTION] Course ${rideId} - Chauffeur sur place (Statut: arrived). Driver ID: ${req.user._id}`);
    
    return successResponse(res, { status: 'arrived' }, 'Chauffeur sur place');
  } catch (error) {
    return next(error);
  }
};

const startRide = async (req, res, next) => {
  try {
    const { rideId, pickupCode } = req.body;
    
    if (!rideId) {
      throw new AppError('L\'identifiant de la course est manquant.', 400);
    }

    const ride = await rideService.startRideSession(req.user._id, rideId, req.app.get('socketio'), {
      pickupCode
    });
    
    req.app.get('socketio').to(ride.rider.toString()).emit('ride_started', { 
      rideId: ride._id, 
      startedAt: ride.startedAt,
      completionCode: ride.completionCode || undefined
    });

    notificationService.sendNotification(
      ride.rider,
      "Course démarrée",
      ride.completionCode
        ? `Votre trajet a commencé. Code de fin de course : ${ride.completionCode}. Bonne route !`
        : "Votre course a commencé. Bonne route !",
      "RIDE_STARTED",
      { rideId: ride._id.toString() }
    ).catch(() => {});
    
    logger.info(`[RIDE EXECUTION] Course ${rideId} demarree (Statut: in_progress). Driver ID: ${req.user._id}`);
    
    return successResponse(res, { rideId: ride._id, status: 'in_progress', startedAt: ride.startedAt }, 'En route');
  } catch (error) {
    return next(error);
  }
};

const completeRide = async (req, res, next) => {
  try {
    const { rideId, deliveryCode, completionCode, cashConfirmed } = req.body;
    
    if (!rideId) {
      throw new AppError('L\'identifiant de la course est manquant.', 400);
    }

    const io = req.app.get('socketio');
    const ride = await rideService.completeRideSession(req.user._id, rideId, io, {
      deliveryCode,
      completionCode,
      cashConfirmed
    });
    
    const updatedDriver = await User.findById(req.user._id).select('totalRides totalEarnings rating');

    io.to(ride.rider.toString()).emit('ride_completed', { 
      rideId: ride._id, 
      finalPrice: ride.price 
    });

    io.to(req.user._id.toString()).emit('ride_completed', { 
      rideId: ride._id, 
      finalPrice: ride.price,
      stats: {
        totalRides: updatedDriver.totalRides,
        totalEarnings: updatedDriver.totalEarnings,
        rating: updatedDriver.rating
      }
    });

    notificationService.sendNotification(
      ride.rider, "Course terminée", "Nous sommes arrivés à destination. Merci d'avoir voyagé avec Yely !", "RIDE_COMPLETED", { rideId: ride._id.toString() }
    ).catch(() => {});
    
    logger.info(`[RIDE EXECUTION] Course ${rideId} terminee. Driver ID: ${req.user._id}. Prix final: ${ride.price}`);

    try {
      const settings = await Settings.findOne();
      
      if (settings && !settings.isGlobalFreeAccess) {
        const driver = await User.findById(req.user._id).populate('subscription');
        
        if (!driver.subscription || !driver.subscription.isActive) {
          if (io) {
            io.to(driver._id.toString()).emit('FORCE_SUBSCRIPTION_LOCK', {
              message: "Votre période de grâce est terminée. Veuillez activer un Pass Yely pour continuer à recevoir des courses."
            });
            logger.info(`[SUBSCRIPTION LOCK] Chauffeur ${req.user._id} verrouille a la fin de la course.`);
          }
        }
      }
    } catch (lockError) {
      logger.error(`[RIDE SUBSCRIPTION CHECK] Erreur non bloquante: ${lockError.message}`);
    }
    
    return successResponse(res, { 
      rideId: ride._id,
      status: 'completed', 
      finalPrice: ride.price,
      stats: {
        totalRides: updatedDriver.totalRides,
        totalEarnings: updatedDriver.totalEarnings,
        rating: updatedDriver.rating
      }
    }, 'Course achevée');
  } catch (error) {
    return next(error);
  }
};

const rateRide = async (req, res, next) => {
  try {
    const rideId = req.params.id;
    const { rating, comment } = req.body;
    
    if (!rideId) throw new AppError('L\'identifiant de la course est manquant.', 400);
    if (!rating || rating < 1 || rating > 5) throw new AppError('La note doit être comprise entre 1 et 5.', 400);

    await rideService.submitRideRating(rideId, rating, comment);

    return successResponse(res, { status: 'rated' }, 'Note enregistrée avec succès');
  } catch (error) {
    return next(error);
  }
};

const getRideHistory = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    
    const result = await rideService.getRideHistory(req.user, page, limit);
    
    return successResponse(res, result, 'Historique récupéré');
  } catch (error) {
    return next(error);
  }
};

const hideFromHistory = async (req, res, next) => {
  try {
    const { id } = req.params;
    
    if (id === 'all') {
      await rideService.hideAllRidesFromHistory(req.user);
      return successResponse(res, null, 'Tout votre historique a été effacé.');
    }
    
    await rideService.hideRideFromHistory(req.user, id);
    return successResponse(res, null, 'Course supprimée de votre historique.');
  } catch (error) {
    return next(error);
  }
};

const collectPoint = async (req, res, next) => {
  try {
    const { rideId, sellerId, pickupCode } = req.body;
    const io = req.app.get('socketio');

    const result = await rideService.collectPointAction(rideId, req.user._id, sellerId, io, pickupCode);

    return successResponse(res, result, 'Collecte validée avec succès');
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  markAsArrived,
  startRide,
  completeRide,
  rateRide,
  getRideHistory,
  hideFromHistory,
  collectPoint
};