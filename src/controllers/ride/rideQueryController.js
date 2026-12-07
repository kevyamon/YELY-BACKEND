// src/controllers/ride/rideQueryController.js
// SOUS-CONTROLEUR RIDE - Estimations, état en cours et requêtes
// STANDARD: Industriel / Bank Grade

const rideService = require('../../services/ride/rideLifecycleService');
const AppError = require('../../utils/AppError');
const { successResponse } = require('../../utils/responseHandler');
const Ride = require('../../models/Ride');
const { buildSafeOrderSummary, sanitizeRideForUser } = require('../../utils/orderCodeHelper');
const pricingService = require('../../services/pricingService');

const formatRidePayload = (rideDoc, viewerRole) => {
  const safeRide = sanitizeRideForUser(rideDoc, viewerRole);
  if (!safeRide) return null;

  return {
    ...safeRide,
    id: safeRide._id,
    rideId: safeRide._id,
    orderId: safeRide.orderId?._id || safeRide.orderId || null,
    orderSummary:
      safeRide.orderId && typeof safeRide.orderId === 'object'
        ? buildSafeOrderSummary(safeRide.orderId)
        : null,
    searchRadius: safeRide.currentSearchRadius,
    riderName: safeRide.rider?.name,
    riderPhone: safeRide.rider?.phone,
    riderProfilePicture: safeRide.rider?.profilePicture,
    driverName: safeRide.driver?.name,
    driverPhone: safeRide.driver?.phone,
    driverProfilePicture: safeRide.driver?.profilePicture,
    driverLocation: safeRide.driver?.currentLocation,
    vehicle: safeRide.driver?.vehicle || null,
    driverVerificationStatus: safeRide.driver?.verificationStatus || 'none',
  };
};

const estimateRide = async (req, res, next) => {
  try {
    let { pickupLat, pickupLng, dropoffLat, dropoffLng, passengersCount, weather } = req.query;

    if (!pickupLat || !pickupLng || !dropoffLat || !dropoffLng) {
      throw new AppError("Coordonnees GPS manquantes pour l'estimation", 400);
    }

    if (typeof pickupLat === 'string') pickupLat = pickupLat.replace(',', '.');
    if (typeof pickupLng === 'string') pickupLng = pickupLng.replace(',', '.');
    if (typeof dropoffLat === 'string') dropoffLat = dropoffLat.replace(',', '.');
    if (typeof dropoffLng === 'string') dropoffLng = dropoffLng.replace(',', '.');

    const origin = [parseFloat(pickupLng), parseFloat(pickupLat)];
    const destination = [parseFloat(dropoffLng), parseFloat(dropoffLat)];

    if (origin.some(isNaN) || destination.some(isNaN)) {
      throw new AppError('Format de coordonnees GPS invalide', 400);
    }

    const distance = await rideService.getRouteDistance(origin, destination);

    const pricingResult = await pricingService.generatePriceOptions(
      origin,
      destination,
      distance,
      passengersCount || 1,
      false,
      weather || 'sunny'
    );

    const ecoPrice = pricingResult.options.find((o) => o.label === 'ECO')?.amount || 200;
    const vipPrice = pricingResult.options.find((o) => o.label === 'VIP')?.amount || 700;

    const vehicles = [
      { id: '1', type: 'echo', name: 'Partagé', duration: Math.max(1, Math.ceil(distance * 3)), price: ecoPrice },
      { id: '2', type: 'vip', name: 'Privé (Seul)', duration: Math.max(1, Math.ceil(distance * 1.5)), price: vipPrice },
    ];

    return successResponse(res, { distance, vehicles }, 'Estimation reussie');
  } catch (error) {
    return next(error);
  }
};

const getCurrentRide = async (req, res, next) => {
  try {
    const query = {
      status: { $in: ['searching', 'negotiating', 'accepted', 'arrived', 'in_progress'] },
    };

    const isDriverLike = ['driver', 'courier'].includes(req.user.role);
    const viewerRole = isDriverLike ? 'driver' : 'rider';
    if (req.user.role === 'rider' || req.user.role === 'seller') {
      query.rider = req.user._id;
    } else if (isDriverLike) {
      query.driver = req.user._id;
    }

    if (isDriverLike) {
      const rides = await Ride.find(query)
        .sort({ createdAt: 1 })
        .populate('rider', 'name phone profilePicture')
        .populate('driver', 'name phone vehicle currentLocation profilePicture verificationStatus')
        .populate('collectionPoints.seller', 'name phone profilePicture address')
        .populate('orderId', '_id status itemsPrice deliveryPrice totalPrice cashCollectedByDriver settlementStatus')
        .lean();

      if (!rides || rides.length === 0) {
        return successResponse(res, null, 'Aucune course en cours');
      }

      const formattedList = rides.map((r) => formatRidePayload(r, 'driver'));
      return successResponse(
        res,
        {
          ...formattedList[0],
          activeRides: formattedList,
        },
        'Courses en cours recuperees'
      );
    }

    const currentRide = await Ride.findOne(query)
      .sort({ createdAt: -1 })
      .populate('rider', 'name phone profilePicture')
      .populate('driver', 'name phone vehicle currentLocation profilePicture verificationStatus')
      .populate('collectionPoints.seller', 'name phone profilePicture address')
      .populate('orderId', '_id status itemsPrice deliveryPrice totalPrice cashCollectedByDriver settlementStatus')
      .lean();

    if (!currentRide) {
      return successResponse(res, null, 'Aucune course en cours');
    }

    return successResponse(res, formatRidePayload(currentRide, viewerRole), 'Course en cours recuperee');
  } catch (error) {
    return next(error);
  }
};

const getRideById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const ride = await Ride.findById(id)
      .populate('rider', 'name phone profilePicture')
      .populate('driver', 'name phone vehicle currentLocation profilePicture verificationStatus')
      .populate('collectionPoints.seller', 'name phone profilePicture address')
      .populate('orderId', '_id status itemsPrice deliveryPrice totalPrice cashCollectedByDriver settlementStatus')
      .lean();

    if (!ride) {
      return successResponse(res, null, 'Course introuvable');
    }

    const viewerRole = ['driver', 'courier'].includes(req.user.role)
      ? 'driver'
      : req.user.role === 'admin' || req.user.role === 'superadmin'
        ? 'admin'
        : 'rider';
    return successResponse(res, formatRidePayload(ride, viewerRole), 'Course récupérée avec succès');
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  estimateRide,
  getCurrentRide,
  getRideById,
};
